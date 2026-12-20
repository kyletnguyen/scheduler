/**
 * The profile's weekend strip: for each weekend of a month, is the person working it, and
 * which weekdays around a worked weekend are their swing days off ("Off Thu 3 + Mon 7")?
 *
 * The planned pattern mirrors the schedule engine (server/src/services/scheduleGenerator.ts):
 *   - alternating weekends are anchored to the Saturday 2026-01-03 so group A / B carries
 *     across months: group A works the weekends whose index from that Saturday is even;
 *   - swing days: on a worked weekend the person is off Thu + Mon (pattern A) or Fri + Tue
 *     (pattern B), alternating every worked weekend; group B starts opposite to group A so
 *     Thursday and Friday stay covered; a fixed weekend_off_pattern overrides either side;
 *   - supervisors take turns: one ON each weekend, every N-th weekend.
 * The actual columns (worked / swingOff) come from the month's assignments.
 *
 * Pure: no React / DOM imports, so the server test suite can import it.
 */

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKEND_REFERENCE_SAT = '2026-01-03';

function utc(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function addDays(date: string, n: number): string {
  return new Date(utc(date) + n * 864e5).toISOString().slice(0, 10);
}
function dow(date: string): number {
  return new Date(utc(date)).getUTCDay();
}
const mod = (n: number, m: number) => ((n % m) + m) % m;

export function weekendIndex(sat: string): number {
  return Math.round((utc(sat) - utc(WEEKEND_REFERENCE_SAT)) / (7 * 864e5));
}

// ─── The rule ───

export interface StripConstraint { rule_type: string; rule_value: string }

export type WeekendRule =
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'alternating'; group: 'A' | 'B' | 'auto' }
  | { kind: 'rotation'; index: number; size: number }
  | { kind: 'once_a_month' };

/**
 * The person's weekend rule. Pass `supervisorRotation` (their place in the supervisors'
 * turn order) for a supervisor; without it a supervisor reads as "once a month".
 */
export function weekendRuleOf(
  constraints: StripConstraint[],
  opts: { supervisorRotation?: { index: number; size: number } } = {},
): WeekendRule {
  const avail = constraints.find(c => c.rule_type === 'weekend_availability')?.rule_value ?? 'alternating';
  if (avail === 'none') return { kind: 'none' };
  if (opts.supervisorRotation) return { kind: 'rotation', ...opts.supervisorRotation };
  if (avail === 'all') return { kind: 'all' };
  if (avail === 'once_a_month') return { kind: 'once_a_month' };
  const g = constraints.find(c => c.rule_type === 'weekend_group')?.rule_value;
  return { kind: 'alternating', group: g === 'A' || g === 'B' ? g : 'auto' };
}

/**
 * The supervisors' turn order, as the engine builds it: active supervisors whose weekend
 * availability isn't 'none', by id.
 */
export function supervisorRotation(
  employees: { id: number; role: string; constraints?: StripConstraint[] }[],
  employeeId: number,
): { index: number; size: number } | undefined {
  const sups = employees
    .filter(e => e.role === 'admin' && (e.constraints ?? []).find(c => c.rule_type === 'weekend_availability')?.rule_value !== 'none')
    .sort((a, b) => a.id - b.id);
  const index = sups.findIndex(e => e.id === employeeId);
  return index >= 0 ? { index, size: sups.length } : undefined;
}

/** Is this weekend ON by the rule? null when the rule doesn't fix it (auto group, once a month). */
export function plannedOn(sat: string, rule: WeekendRule): boolean | null {
  switch (rule.kind) {
    case 'none': return false;
    case 'all': return true;
    case 'rotation': return mod(weekendIndex(sat), rule.size) === rule.index;
    case 'alternating':
      if (rule.group === 'auto') return null;
      return mod(weekendIndex(sat), 2) === (rule.group === 'A' ? 0 : 1);
    case 'once_a_month': return null;
  }
}

/** The weekday swing days off for a worked weekend: [before (Thu/Fri), after (Mon/Tue)]. */
export function plannedSwingDays(sat: string, rule: WeekendRule, fixed?: { before?: string; after?: string } | null): string[] {
  let patternA: boolean;
  if (rule.kind === 'alternating') patternA = (mod(Math.floor(weekendIndex(sat) / 2), 2) === 0) === (rule.group !== 'B');
  else if (rule.kind === 'rotation') patternA = mod(Math.floor(weekendIndex(sat) / rule.size), 2) === 0;
  else patternA = mod(weekendIndex(sat), 2) === 0;
  const before = fixed?.before === 'thu' ? -2 : fixed?.before === 'fri' ? -1 : patternA ? -2 : -1;
  const after = fixed?.after === 'mon' ? 2 : fixed?.after === 'tue' ? 3 : patternA ? 2 : 3;
  return [addDays(sat, before), addDays(sat, after)];
}

export function offPatternOf(constraints: StripConstraint[]): { before?: string; after?: string } | null {
  const raw = constraints.find(c => c.rule_type === 'weekend_off_pattern')?.rule_value;
  if (!raw || raw === 'auto') return null;
  try { return JSON.parse(raw); } catch { return null; }
}

// ─── The strip ───

export interface WeekendStripItem {
  sat: string;
  sun: string;
  /** "Dec 5–6" */
  label: string;
  /** By the rule: 'on' / 'off', or null when the rule doesn't fix it. */
  planned: 'on' | 'off' | null;
  /** Saturday / Sunday actually scheduled. */
  worked: string[];
  /** 'working' / 'off' from the schedule; 'not-scheduled' when the month has no schedule yet. */
  status: 'working' | 'off' | 'not-scheduled';
  /** Expected swing days for an ON (or worked) weekend. */
  plannedSwing: string[];
  /** Thu/Fri before and Mon/Tue after a worked weekend that the person is actually off. */
  swingOff: string[];
  /** Leave in the Thu–Tue window around the weekend. */
  leave: { date: string; code: string }[];
  /** "Off Thu 3 + Mon 7", "Off Fri 18 (Tue 22 is PTO)", "Planned: off Thu 3 + Mon 7", "". */
  note: string;
}

export interface WeekendStripInput {
  /** yyyy-MM */
  month: string;
  rule: WeekendRule;
  offPattern?: { before?: string; after?: string } | null;
  /** Dates this person is scheduled (any shift). */
  workedDates: Iterable<string>;
  /** This person's full-day leave, with its printed code (PTO / S / LOA / J). */
  leave?: { date: string; code: string }[];
  /** Has the month been scheduled at all? (Otherwise the strip shows the plan.) */
  scheduled: boolean;
  /** Per-diem staff don't get swing days. */
  employmentType?: string;
  /** Dates outside [from, to] aren't known (not loaded) and are never called "off". Default: the month. */
  knownRange?: { from: string; to: string };
}

function monthBounds(month: string): { first: string; last: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { first: `${month}-01`, last };
}

/** Saturdays of the weekends that touch the month (a Sunday-the-1st weekend included). */
export function monthWeekends(month: string): string[] {
  const { first, last } = monthBounds(month);
  let sat = addDays(first, (6 - dow(first) + 7) % 7);
  if (dow(first) === 0) sat = addDays(first, -1);
  const out: string[] = [];
  for (; sat <= last; sat = addDays(sat, 7)) out.push(sat);
  return out;
}

function shortDay(date: string, month: string): string {
  const [, m, d] = date.split('-').map(Number);
  return date.slice(0, 7) === month ? `${DOW[dow(date)]} ${d}` : `${DOW[dow(date)]} ${MONTHS[m - 1]} ${d}`;
}

export function weekendLabel(sat: string): string {
  const sun = addDays(sat, 1);
  const [, m1, d1] = sat.split('-').map(Number);
  const [, m2, d2] = sun.split('-').map(Number);
  return m1 === m2 ? `${MONTHS[m1 - 1]} ${d1}–${d2}` : `${MONTHS[m1 - 1]} ${d1}–${MONTHS[m2 - 1]} ${d2}`;
}

export function weekendStrip(input: WeekendStripInput): WeekendStripItem[] {
  const worked = new Set(input.workedDates);
  const leave = new Map((input.leave ?? []).map(l => [l.date, l.code]));
  const { first, last } = monthBounds(input.month);
  const range = input.knownRange ?? { from: first, to: last };
  const known = (d: string) => d >= range.from && d <= range.to;
  const swings = input.employmentType !== 'per-diem';

  return monthWeekends(input.month).map(sat => {
    const sun = addDays(sat, 1);
    const p = plannedOn(sat, input.rule);
    const planned: WeekendStripItem['planned'] = p === null ? null : p ? 'on' : 'off';
    const wk = [sat, sun].filter(d => worked.has(d));
    const status: WeekendStripItem['status'] = !input.scheduled ? 'not-scheduled' : wk.length > 0 ? 'working' : 'off';
    const isOn = status === 'working' || (status === 'not-scheduled' && planned === 'on');
    const plannedSwing = isOn && swings ? plannedSwingDays(sat, input.rule, input.offPattern) : [];
    const window = [addDays(sat, -2), addDays(sat, -1), addDays(sat, 2), addDays(sat, 3)];
    const nearLeave = window.filter(d => leave.has(d)).map(d => ({ date: d, code: leave.get(d)! }));
    const swingOff = status === 'working' && swings
      ? window.filter(d => known(d) && !worked.has(d) && !leave.has(d))
      : [];

    let note = '';
    const leaveNote = nearLeave.length
      ? ` (${nearLeave.map(l => `${shortDay(l.date, input.month)} is ${l.code}`).join(', ')})`
      : '';
    if (status === 'working') {
      const before = swingOff.filter(d => d < sat).map(d => shortDay(d, input.month));
      const after = swingOff.filter(d => d > sun).map(d => shortDay(d, input.month));
      const parts = [before.join(', '), after.join(', ')].filter(Boolean);
      note = parts.length ? `Off ${parts.join(' + ')}${leaveNote}` : (swings ? `No swing day off${leaveNote}` : leaveNote.trim());
      if (wk.length === 1) note = `${wk[0] === sat ? 'Sat' : 'Sun'} only · ${note}`.replace(/ · $/, '');
    } else if (status === 'not-scheduled' && plannedSwing.length) {
      note = `Planned: off ${plannedSwing.map(d => shortDay(d, input.month)).join(' + ')}`;
    }
    return { sat, sun, label: weekendLabel(sat), planned, worked: wk, status, plannedSwing, swingOff, leave: nearLeave, note };
  });
}

/** One sentence describing the rule, e.g. "Every other weekend · group A". */
export function weekendRuleSentence(rule: WeekendRule): string {
  switch (rule.kind) {
    case 'none': return 'Never works weekends';
    case 'all': return 'Works every weekend';
    case 'once_a_month': return 'One weekend a month';
    case 'rotation': return `Supervisor rotation · every ${rule.size === 1 ? '' : `${ordinal(rule.size)} `}weekend (turn ${rule.index + 1} of ${rule.size})`;
    case 'alternating': return rule.group === 'auto' ? 'Every other weekend · group picked automatically' : `Every other weekend · group ${rule.group}`;
  }
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
