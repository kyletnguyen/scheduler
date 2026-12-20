/**
 * Month view layout logic, shaped like the lab's printed sheet:
 *
 *   Supervisors (AM) · CLS (AM) · MLT (AM) · CLS (PM / Night) · MLT (PM / Night) · …
 *
 * plus the bits each row and cell needs (personal hours, cell state, the markers row,
 * keyboard station codes, the legend). Pure: no React / DOM / date-fns imports, so the
 * server test runner can import it (server/test/client-monthview.test.ts).
 */

export type ShiftKey = 'am' | 'pm' | 'night';
export type ShiftFilter = ShiftKey | 'all';

// ─── Dates (UTC-safe) ───

export function dayOfWeek(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function monthDates(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
export const isWeekend = (date: string) => { const d = dayOfWeek(date); return d === 0 || d === 6; };

// ─── Grouping (paper-sheet bands) ───

export interface RosterPerson {
  id: number;
  name: string;
  role: string; // 'admin' | 'cls' | 'mlt'
  default_shift: string; // 'am' | 'pm' | 'night' | 'floater'
  employment_type?: string;
  is_active?: number;
}

export interface RosterRow<E extends RosterPerson = RosterPerson> {
  employee: E;
  /** Works the visible shift on some days but normally works another one. */
  guest: boolean;
}

export interface RosterBand<E extends RosterPerson = RosterPerson> {
  /** e.g. "am-cls" or "pm+night-mlt" */
  key: string;
  role: string;
  /** Home shifts in this band, in order (PM before Night). */
  shifts: string[];
  /** "CLS (AM)", "MLT (PM / Night)", "Supervisors (AM)" */
  title: string;
  rows: RosterRow<E>[];
}

const ROLE_ORDER = ['admin', 'cls', 'mlt'];
export const ROLE_LABEL: Record<string, string> = { admin: 'Supervisors', cls: 'CLS', mlt: 'MLT' };
const SHIFT_LABEL: Record<string, string> = { am: 'AM', pm: 'PM', night: 'Night', floater: 'Floater' };
const EMPLOYMENT_ORDER: Record<string, number> = { 'full-time': 0, 'part-time': 1, 'per-diem': 2 };

/** Sub-bands (home-shift groups) shown for each filter. "All" pairs PM with Night, like the sheet. */
export function shiftGroups(filter: ShiftFilter): string[][] {
  if (filter === 'all') return [['am'], ['pm', 'night'], ['floater']];
  return [[filter]];
}

export interface GroupOptions {
  /** Custom order per `${default_shift}-${role}` (the drag-to-reorder list). */
  customOrder?: Record<string, number[]>;
  /**
   * People from other home shifts who work the visible shift this month — shown as guest
   * rows at the end of their role's band (single-shift filters only).
   */
  guestIds?: Iterable<number>;
}

function compareRows(customOrder: Record<string, number[]>) {
  return (a: RosterPerson, b: RosterPerson): number => {
    if (a.default_shift !== b.default_shift) {
      const order = ['am', 'pm', 'night', 'floater'];
      return order.indexOf(a.default_shift) - order.indexOf(b.default_shift);
    }
    const custom = customOrder[`${a.default_shift}-${a.role}`];
    if (custom) {
      const ai = custom.indexOf(a.id), bi = custom.indexOf(b.id);
      if (ai >= 0 && bi >= 0) return ai - bi;
      if (ai >= 0) return -1;
      if (bi >= 0) return 1;
    }
    const ea = EMPLOYMENT_ORDER[a.employment_type ?? ''] ?? 9;
    const eb = EMPLOYMENT_ORDER[b.employment_type ?? ''] ?? 9;
    return ea - eb || a.name.localeCompare(b.name);
  };
}

const roleRank = (r: string) => { const i = ROLE_ORDER.indexOf(r); return i < 0 ? ROLE_ORDER.length : i; };

/**
 * Bands for the month view, in paper-sheet order: home-shift group first (AM, then
 * PM / Night, then floaters), role inside it (Supervisors, CLS, MLT). Within a band:
 * custom order, then full-time → part-time → per diem, then name. Inactive people and
 * empty bands are left out.
 */
export function groupRoster<E extends RosterPerson>(employees: E[], filter: ShiftFilter, opts: GroupOptions = {}): RosterBand<E>[] {
  const active = employees.filter(e => e.is_active === undefined || e.is_active !== 0);
  const cmp = compareRows(opts.customOrder ?? {});
  const guestSet = new Set(opts.guestIds ?? []);
  const bands: RosterBand<E>[] = [];

  for (const group of shiftGroups(filter)) {
    const members = active.filter(e => group.includes(e.default_shift));
    const guests = filter === 'all' ? [] : active.filter(e => !group.includes(e.default_shift) && guestSet.has(e.id));
    const roles = [...new Set([...members, ...guests].map(e => e.role))].sort((a, b) => roleRank(a) - roleRank(b) || a.localeCompare(b));
    for (const role of roles) {
      const rows: RosterRow<E>[] = [
        ...members.filter(e => e.role === role).sort(cmp).map(employee => ({ employee, guest: false })),
        ...guests.filter(e => e.role === role).sort((a, b) => a.name.localeCompare(b.name)).map(employee => ({ employee, guest: true })),
      ];
      if (rows.length === 0) continue;
      const shiftLabel = group.map(s => SHIFT_LABEL[s] ?? s).join(' / ');
      bands.push({
        key: `${group.join('+')}-${role}`,
        role,
        shifts: group,
        title: `${ROLE_LABEL[role] ?? role.toUpperCase()} (${shiftLabel})`,
        rows,
      });
    }
  }
  return bands;
}

// ─── Personal hours ───

/** "06:30" + "15:00" → "0630–1500" (the sheet's hours column). "" when unknown. */
export function personalHours(shift: { start_time?: string | null; end_time?: string | null } | null | undefined): string {
  if (!shift?.start_time || !shift?.end_time) return '';
  const t = (s: string) => s.replace(':', '').slice(0, 4);
  return `${t(shift.start_time)}–${t(shift.end_time)}`;
}

// ─── Cell state ───

export type CellKind = 'work' | 'training' | 'orientation' | 'leave' | 'leave-conflict' | 'partial' | 'off' | 'blank';

export const LEAVE_CODE: Record<string, string> = { pto: 'PTO', sick: 'S', loa: 'LOA', jury: 'J' };
export const LEAVE_LABEL: Record<string, string> = { pto: 'Paid time off', sick: 'Sick', loa: 'Leave of absence', jury: 'Jury duty' };

export interface CellAssignment {
  id?: number;
  date: string;
  shift_name: string;
  station_name?: string | null;
  locked?: number | boolean;
  source?: string;
  activity?: string;
}

export interface CellTimeOff {
  off_type: string; // 'full' | 'custom'
  leave_type?: string | null;
}

/** Tooltip for a locked cell. */
export const LOCKED_NOTE = 'Locked: Auto-Generate never changes this cell';

export interface CellState {
  kind: CellKind;
  /** First line of text in the cell ("C", "PTO", "TRN", "OFF"; "" when blank). */
  code: string;
  /** Second line for training ("C" under "TRN"). */
  line2?: string;
  locked: boolean;
  manual: boolean;
  /** Leave code shown (PTO / S / LOA / J). */
  leaveCode?: string;
  /** Screen-reader / tooltip sentence, without the person and date. */
  label: string;
}

export interface CellInput {
  employmentType?: string;
  /** The visible station/shift code for an assignment ("C", "PM", "N"). */
  codeOf: (a: CellAssignment) => string;
  /** Long name for an assignment ("Chemistry", "PM shift"). */
  whereOf: (a: CellAssignment) => string;
  /** Any assignments in the month at all (OFF is only shown once the month is scheduled). */
  monthScheduled: boolean;
}

/**
 * What one person/day cell shows. Leave wins over work (an assignment on full-day leave
 * is a conflict); training and orientation read "TRN C" / "ORN"; full/part-time staff
 * read OFF on unscheduled weekdays; per diem and weekends stay blank.
 */
export function cellState(date: string, a: CellAssignment | undefined, t: CellTimeOff | undefined, inp: CellInput): CellState {
  const locked = !!a && (a.locked === 1 || a.locked === true);
  const manual = !!a && a.source === 'manual';
  const flags = { locked, manual };
  const extra = `${manual ? ' · edited by hand' : ''}${locked ? ` · ${LOCKED_NOTE}` : ''}`;
  // Every leave type but PTO is a full day; PTO can be partial (off_type 'custom').
  if (t && (t.off_type === 'full' || (t.leave_type != null && t.leave_type !== 'pto'))) {
    const lt = t.leave_type && LEAVE_CODE[t.leave_type] ? t.leave_type : 'pto';
    const leaveCode = LEAVE_CODE[lt];
    if (a) {
      return { kind: 'leave-conflict', code: leaveCode, leaveCode, ...flags,
        label: `${LEAVE_LABEL[lt]} but still scheduled at ${inp.whereOf(a)} — not counted as coverage${extra}` };
    }
    return { kind: 'leave', code: leaveCode, leaveCode, ...flags, label: LEAVE_LABEL[lt] };
  }
  if (a) {
    const where = inp.whereOf(a);
    if (a.activity === 'training') {
      return { kind: 'training', code: 'TRN', line2: inp.codeOf(a), ...flags, label: `Training at ${where}${extra}` };
    }
    if (a.activity === 'orientation') {
      return { kind: 'orientation', code: 'ORN', ...flags, label: `Orientation${a.station_name ? ` at ${where}` : ''}${extra}` };
    }
    if (t && t.off_type === 'custom') {
      return { kind: 'partial', code: `${inp.codeOf(a)}½`, ...flags, label: `${where}, partial day off${extra}` };
    }
    return { kind: 'work', code: inp.codeOf(a), ...flags, label: `${where}${extra}` };
  }
  if (t && t.off_type === 'custom') return { kind: 'partial', code: '½', ...flags, label: 'Partial day off' };
  if (inp.monthScheduled && !isWeekend(date) && inp.employmentType !== 'per-diem') {
    return { kind: 'off', code: 'OFF', ...flags, label: 'Day off' };
  }
  return { kind: 'blank', code: '', ...flags, label: 'Not scheduled' };
}

// ─── Markers row ───

export interface MarkerInput { date: string; kind: string; label?: string | null }

export interface MarkerSlot {
  /** First date of the slot. */
  date: string;
  /** Number of day columns the slot spans (2 for an ATTEST weekend). */
  span: number;
  attest: boolean;
  flag: boolean;
  holiday: boolean;
  /** Visible text: "ATTEST", "⚑", "✱", "⚑ ✱", "" */
  text: string;
  /** Labels from the markers, for the tooltip / screen readers. */
  labels: string[];
}

/**
 * One slot per day column, except an ATTEST weekend, which spans Saturday–Sunday as on
 * the printed sheet (an ATTEST marker on either day covers both days in the month).
 */
export function markerSlots(dates: string[], markers: MarkerInput[]): MarkerSlot[] {
  const inMonth = new Set(dates);
  const byDate = new Map<string, MarkerInput[]>();
  for (const m of markers) {
    if (!inMonth.has(m.date)) continue;
    if (!byDate.has(m.date)) byDate.set(m.date, []);
    byDate.get(m.date)!.push(m);
  }
  const attestDays = new Set<string>();
  for (const m of markers) {
    if (m.kind !== 'attest' || !inMonth.has(m.date)) continue;
    const dow = dayOfWeek(m.date);
    const sat = dow === 0 ? addDays(m.date, -1) : dow === 6 ? m.date : null;
    if (!sat) { attestDays.add(m.date); continue; }
    for (const d of [sat, addDays(sat, 1)]) if (inMonth.has(d)) attestDays.add(d);
  }

  const slots: MarkerSlot[] = [];
  for (let i = 0; i < dates.length; i++) {
    const date = dates[i];
    const ms = [...(byDate.get(date) ?? [])];
    const attest = attestDays.has(date);
    let span = 1;
    // Join an ATTEST Saturday with the Sunday after it
    if (attest && dayOfWeek(date) === 6 && attestDays.has(dates[i + 1] ?? '')) {
      span = 2;
      ms.push(...(byDate.get(dates[i + 1]) ?? []));
    }
    const flag = ms.some(m => m.kind === 'flag');
    const holiday = ms.some(m => m.kind === 'holiday');
    const text = [attest ? 'ATTEST' : '', flag ? '⚑' : '', holiday ? '✱' : ''].filter(Boolean).join(' ');
    const labels = [...new Set(ms.map(m => m.label || (m.kind === 'attest' ? 'Attest weekend' : m.kind === 'holiday' ? 'Holiday' : 'Flag')))];
    if (attest && labels.length === 0) labels.push('Attest weekend');
    slots.push({ date, span, attest, flag, holiday, text, labels });
    i += span - 1;
  }
  return slots;
}

// ─── Keyboard ───

export type GridKey =
  | { type: 'move'; dRow: number; dCol: number }
  | { type: 'home' } | { type: 'end' }
  | { type: 'open' } | { type: 'lock' } | { type: 'delete' } | { type: 'undo' } | { type: 'escape' }
  | { type: 'char'; char: string };

/**
 * Map a key press in the grid to an action. Letters are station-code input, except L
 * (lock) when no station code starts with L. Returns null for keys the grid ignores.
 */
export function gridKey(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }, codes: string[] = []): GridKey | null {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key === 'z' || e.key === 'Z')) return { type: 'undo' };
  if (mod || e.altKey) return null;
  switch (e.key) {
    case 'ArrowUp': return { type: 'move', dRow: -1, dCol: 0 };
    case 'ArrowDown': return { type: 'move', dRow: 1, dCol: 0 };
    case 'ArrowLeft': return { type: 'move', dRow: 0, dCol: -1 };
    case 'ArrowRight': return { type: 'move', dRow: 0, dCol: 1 };
    case 'Home': return { type: 'home' };
    case 'End': return { type: 'end' };
    case 'Enter': case ' ': return { type: 'open' };
    case 'Delete': case 'Backspace': return { type: 'delete' };
    case 'Escape': return { type: 'escape' };
  }
  if (/^[a-z]$/i.test(e.key)) {
    const ch = e.key.toUpperCase();
    if (ch === 'L' && !codes.some(c => c.toUpperCase().startsWith('L'))) return { type: 'lock' };
    return { type: 'char', char: ch };
  }
  return null;
}

export interface CodeMatch {
  /** A code equal to the typed letters (null if none). */
  exact: string | null;
  /** Some longer code starts with the typed letters — wait for more. */
  pending: boolean;
}

/** Match typed letters against station codes ("B" → pending for BB; "C" → exact). */
export function matchStationCode(typed: string, codes: string[]): CodeMatch {
  const t = typed.toUpperCase();
  const up = codes.map(c => c.toUpperCase());
  const exact = up.includes(t) ? t : null;
  const pending = up.some(c => c.length > t.length && c.startsWith(t));
  return { exact, pending };
}

/**
 * The station for a typed code: the grid code ("C", "H", "M", "BB", "AD") or the station's
 * configured abbreviation ("CH", "HM", "MC"). `codeOf` gives a station's grid code.
 */
export function stationForCode<S extends { id: number; name: string; abbr?: string | null; is_active?: number }>(
  code: string, stations: S[], codeOf: (s: S) => string,
): S | undefined {
  const c = code.toUpperCase();
  const active = stations.filter(s => s.is_active === undefined || s.is_active === 1);
  return active.find(s => codeOf(s).toUpperCase() === c) ?? active.find(s => (s.abbr ?? '').toUpperCase() === c);
}

/**
 * Codes the keyboard accepts: the grid codes of active stations (C, H, M, BB, AD). Not the
 * abbreviations — "CH" would make a plain "C" wait for a second letter.
 */
export function keyboardCodes<S extends { abbr?: string | null; is_active?: number }>(stations: S[], codeOf: (s: S) => string): string[] {
  const out = new Set<string>();
  for (const s of stations) {
    if (s.is_active !== undefined && s.is_active !== 1) continue;
    out.add(codeOf(s).toUpperCase());
  }
  return [...out].filter(c => /^[A-Z]+$/.test(c));
}
