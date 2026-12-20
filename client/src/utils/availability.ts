/**
 * Who can work a given day, and at which stations — for the Assign Shift dialog.
 *
 * Mirrors the server's manual-assignment rules (POST /api/schedule in
 * server/src/routes/schedules.ts) so the dialog can say *why* someone is unavailable
 * before the manager presses Assign:
 *
 *   hard (server refuses even with force: true)
 *     - full-day PTO                      → 409 "Employee is on full-day PTO this date"
 *     - already scheduled that day        → 409 "Employee already assigned on this date"
 *     - station not qualified / CLS-only  → 400 (see stationEligibility)
 *   overridable (server accepts with force: true — the "Assign anyway" path)
 *     - blocked weekday / custom block    → 409 "... pass force: true to override"
 *     - worked an adjacent weekend        → 409 "Would violate consecutive weekend rule ..."
 *   client-side only (server allows it, the engine never does it)
 *     - weekend_availability = 'none' on a Saturday/Sunday
 *
 * Pure: no React / DOM imports, so the server test suite can run it against the seed data.
 */
import type { Station } from '../types';
import { benchShares, getStationStyle } from './stationStyles';

// ─── Inputs (structural, so both the client types and raw DB rows fit) ───

export interface AvailabilityConstraint { rule_type: string; rule_value: string }

export interface QualifiedStation {
  id: number;
  name: string;
  abbr?: string | null;
  weight?: number | null;
  priority?: number | null;
}

export interface AvailabilityEmployee {
  id: number;
  name: string;
  role: string; // 'cls' | 'mlt' | 'admin'
  default_shift?: string;
  employment_type?: string;
  constraints?: AvailabilityConstraint[];
  /** Station qualifications (GET /api/employees → stations, with weight + priority). */
  stations?: QualifiedStation[];
}

export interface AvailabilityTimeOff {
  employee_id: number;
  date: string;
  off_type: string; // 'full' | 'custom'
  start_time?: string | null;
  end_time?: string | null;
}

export interface AvailabilityAssignment {
  employee_id: number;
  date: string;
  shift_id?: number;
  shift_name?: string | null;
  station_id?: number | null;
  station_name?: string | null;
}

export interface StationInfo {
  id: number;
  name: string;
  abbr?: string | null;
  require_cls: number;
  color?: string;
  is_active?: number;
}

// ─── Dates (UTC-safe) ───

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
}
export function dayOfWeek(date: string): number {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function addDays(date: string, n: number): string {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
/** "2026-12-24" → "Thu Dec 24" */
export function formatDayLabel(date: string): string {
  const [, m, d] = parts(date);
  return `${DAY_SHORT[dayOfWeek(date)]} ${MONTH_SHORT[m - 1]} ${d}`;
}
/** "2026-12-24" → "Dec 24" */
function formatMonthDay(date: string): string {
  const [, m, d] = parts(date);
  return `${MONTH_SHORT[m - 1]} ${d}`;
}
export function dayName(dow: number): string {
  return DAY_LONG[dow] ?? '';
}

// ─── Availability ───

export type BlockKind = 'pto' | 'scheduled' | 'blocked_day' | 'custom_block' | 'weekend_none' | 'adjacent_weekend';

export interface Block {
  kind: BlockKind;
  /** Short label for the staff list, e.g. "blocked Thursdays", "on PTO", "already on C". */
  reason: string;
  /** Full sentence for the dialog, e.g. "Mitzi doesn't work Thursdays." */
  sentence: string;
  /** true when "Assign anyway" (force: true) gets past it. */
  overridable: boolean;
}

export interface Availability {
  available: boolean;
  /** Short labels of every block (empty when available). */
  reasons: string[];
  /** Unavailable, but every block can be overridden with "Assign anyway". */
  overridable: boolean;
  blocks: Block[];
  /** Non-blocking information, e.g. "partial PTO 10:00–14:00". */
  notes: string[];
}

export interface AvailabilityOptions {
  /** Stations, used to turn an existing assignment's station into its grid code ("C"). */
  stations?: StationInfo[];
}

function constraintsOf(emp: AvailabilityEmployee, type: string): AvailabilityConstraint[] {
  return (emp.constraints ?? []).filter(c => c.rule_type === type);
}

/** The short code used on the grid for a station ("C", "H", "M", "BB", "AD"). */
function stationCode(name: string, stations: StationInfo[] = []): string {
  return getStationStyle(name, stations as Station[]).code;
}

export function employeeAvailability(
  emp: AvailabilityEmployee,
  date: string,
  timeOff: AvailabilityTimeOff[],
  assignments: AvailabilityAssignment[],
  opts: AvailabilityOptions = {},
): Availability {
  const blocks: Block[] = [];
  const notes: string[] = [];
  const name = emp.name;
  const dow = dayOfWeek(date);
  const weekend = dow === 0 || dow === 6;

  // Time off (only full-day PTO blocks; partial PTO still works)
  for (const t of timeOff) {
    if (t.employee_id !== emp.id || t.date !== date) continue;
    if (t.off_type === 'full') {
      blocks.push({ kind: 'pto', reason: 'on PTO', sentence: `${name} is on PTO that day. Remove the time off first.`, overridable: false });
    } else {
      const span = t.start_time && t.end_time ? ` ${t.start_time}–${t.end_time}` : '';
      notes.push(`partial PTO${span}`);
    }
  }

  // Already scheduled that day (one assignment per person per day)
  const existing = assignments.find(a => a.employee_id === emp.id && a.date === date);
  if (existing) {
    const where = existing.station_name
      ? stationCode(existing.station_name, opts.stations)
      : (existing.shift_name ?? 'another shift');
    const shiftPrefix = existing.station_name && existing.shift_name && existing.shift_name.toLowerCase() !== 'am'
      ? `${existing.shift_name} ` : '';
    blocks.push({
      kind: 'scheduled',
      reason: `already on ${shiftPrefix}${where}`,
      sentence: `${name} is already scheduled that day (${shiftPrefix}${existing.station_name ?? where}). Remove that shift first.`,
      overridable: false,
    });
  }

  // Blocked weekday
  if (constraintsOf(emp, 'blocked_day').some(c => Number(c.rule_value) === dow)) {
    blocks.push({
      kind: 'blocked_day',
      reason: `blocked ${dayName(dow)}s`,
      sentence: `${name} doesn't work ${dayName(dow)}s.`,
      overridable: true,
    });
  }

  // Custom date block
  for (const c of constraintsOf(emp, 'custom_block')) {
    try {
      const { start, end } = JSON.parse(c.rule_value) as { start: string; end: string };
      if (date >= start && date <= end) {
        const span = start === end ? formatMonthDay(start) : `${formatMonthDay(start)}–${formatMonthDay(end)}`;
        blocks.push({ kind: 'custom_block', reason: `blocked ${span}`, sentence: `${name} is blocked off ${span}.`, overridable: true });
        break;
      }
    } catch { /* malformed rule: the server ignores it too */ }
  }

  if (weekend) {
    // Never works weekends (the engine treats this as a hard rule; the server doesn't check it)
    if (constraintsOf(emp, 'weekend_availability').some(c => c.rule_value === 'none')) {
      blocks.push({ kind: 'weekend_none', reason: "doesn't work weekends", sentence: `${name} doesn't work weekends.`, overridable: true });
    }
    // Adjacent weekend (server: any assignment on the Sat/Sun one week before or after)
    const sat = dow === 6 ? date : addDays(date, -1);
    const sun = addDays(sat, 1);
    const mine = new Set(assignments.filter(a => a.employee_id === emp.id).map(a => a.date));
    const before = mine.has(addDays(sat, -7)) || mine.has(addDays(sun, -7));
    const after = mine.has(addDays(sat, 7)) || mine.has(addDays(sun, 7));
    if (before || after) {
      const which = before && after ? 'the weekends before and after' : before ? 'the weekend before' : 'the weekend after';
      blocks.push({
        kind: 'adjacent_weekend',
        reason: `works ${which}`,
        sentence: `${name} already works ${which} — this would be back-to-back weekends.`,
        overridable: true,
      });
    }
  }

  return {
    available: blocks.length === 0,
    reasons: blocks.map(b => b.reason),
    overridable: blocks.length > 0 && blocks.every(b => b.overridable),
    blocks,
    notes,
  };
}

// ─── Stations ───

export interface StationEligibility {
  station: StationInfo;
  eligible: boolean;
  /** Why not, e.g. ["CLS only"] or ["not qualified"]; empty when eligible. */
  reasons: string[];
  /** Bench share of the person's preference weights (0..1); 0 for Admin and unqualified stations. */
  share: number;
  isAdmin: boolean;
}

/** The server identifies the supervisor desk by name (stationPlacementError). */
function isAdminDesk(s: { name: string }): boolean {
  return s.name === 'Admin';
}

/**
 * Can this person be placed at each station? Same rules as the server's stationPlacementError:
 *  - qualified = listed in their station qualifications; someone with none at all counts as
 *    qualified for every bench station (supervisors: every station, Admin included);
 *  - an MLT may not work a CLS-only bench station (require_cls = 0, e.g. Blood Bank).
 * Both are hard rules (400) — "Assign anyway" does not get past them.
 */
export function stationEligibility(emp: AvailabilityEmployee, stations: StationInfo[]): StationEligibility[] {
  const active = stations.filter(s => s.is_active === undefined || s.is_active === 1);
  const activeIds = new Set(active.map(s => s.id));
  const quals = (emp.stations ?? []).filter(q => activeIds.has(q.id));
  const qualIds = new Set(quals.map(q => q.id));
  const { shares } = benchShares(quals.map(q => ({
    stationId: q.id, name: q.name, abbr: q.abbr ?? undefined, weight: q.weight ?? 50,
  })));

  return active.map(station => {
    const isAdmin = isAdminDesk(station);
    const qualified = quals.length > 0 ? qualIds.has(station.id) : (emp.role === 'admin' || !isAdmin);
    const clsOnly = emp.role === 'mlt' && !isAdmin && station.require_cls === 0;
    const reasons: string[] = [];
    if (clsOnly) reasons.push('CLS only');
    if (!qualified) reasons.push('not qualified');
    return {
      station,
      eligible: reasons.length === 0,
      reasons,
      share: !isAdmin && qualified ? (shares.get(station.id) ?? 0) : 0,
      isAdmin,
    };
  });
}

/** Eligibility for one station (undefined when the station isn't active). */
export function stationEligibilityFor(emp: AvailabilityEmployee, stations: StationInfo[], stationId: number): StationEligibility | undefined {
  return stationEligibility(emp, stations).find(e => e.station.id === stationId);
}

/**
 * Default station for a manual assignment: the person's highest-share bench station they
 * can actually work (ties → their lower priority number, then their list order). Falls back
 * to the Admin desk if that's all they're eligible for, else null.
 */
export function defaultStationId(emp: AvailabilityEmployee, stations: StationInfo[]): number | null {
  const elig = stationEligibility(emp, stations).filter(e => e.eligible);
  const order = new Map((emp.stations ?? []).map((q, i) => [q.id, { i, priority: q.priority ?? 0 }]));
  const bench = elig.filter(e => !e.isAdmin).sort((a, b) => {
    if (b.share !== a.share) return b.share - a.share;
    const oa = order.get(a.station.id), ob = order.get(b.station.id);
    if (oa && ob) return oa.priority - ob.priority || oa.i - ob.i;
    return 0; // nobody listed: keep the station list order
  });
  if (bench.length > 0) return bench[0].station.id;
  return elig.find(e => e.isAdmin)?.station.id ?? null;
}

/** "Blood Bank — CLS only" */
export function stationOptionLabel(e: StationEligibility): string {
  return e.eligible ? e.station.name : `${e.station.name} — ${e.reasons.join(', ')}`;
}

// ─── Ranking the staff list ───

export type CandidateGroup = 'available' | 'other_shift' | 'override' | 'blocked';

export interface Candidate<E extends AvailabilityEmployee = AvailabilityEmployee> {
  employee: E;
  availability: Availability;
  group: CandidateGroup;
  /** Works this shift by default (or is a floater) and isn't restricted from it. */
  shiftFit: boolean;
  /** Has at least one station they're eligible for. */
  hasStation: boolean;
  /** Short label for the list, e.g. "blocked Thursdays", "PM staff". */
  label: string;
}

const GROUP_ORDER: CandidateGroup[] = ['available', 'other_shift', 'override', 'blocked'];

const SHIFT_LABEL: Record<string, string> = { am: 'AM', pm: 'PM', night: 'Night', floater: 'Floater' };

function shiftFits(emp: AvailabilityEmployee, shiftName: string): boolean {
  const s = shiftName.toLowerCase();
  const restrictions = constraintsOf(emp, 'shift_restriction').map(c => c.rule_value.toLowerCase());
  if (restrictions.length > 0 && !restrictions.includes(s)) return false;
  return emp.default_shift === s || emp.default_shift === 'floater' || restrictions.includes(s);
}

/**
 * Order the staff choices for one day + shift: available people who work this shift and
 * have an eligible station first, then available people from other shifts, then people
 * who are unavailable but can be assigned anyway, then people the server will refuse.
 * Alphabetical within each group.
 */
export function rankCandidates<E extends AvailabilityEmployee>(
  employees: E[],
  ctx: {
    date: string;
    shiftName: string;
    timeOff: AvailabilityTimeOff[];
    assignments: AvailabilityAssignment[];
    stations: StationInfo[];
  },
): Candidate<E>[] {
  const out = employees.map(employee => {
    const availability = employeeAvailability(employee, ctx.date, ctx.timeOff, ctx.assignments, { stations: ctx.stations });
    const shiftFit = shiftFits(employee, ctx.shiftName);
    const hasStation = stationEligibility(employee, ctx.stations).some(e => e.eligible);
    let group: CandidateGroup;
    let label: string;
    if (!availability.available) {
      group = availability.overridable ? 'override' : 'blocked';
      label = availability.reasons.join(', ');
    } else if (!shiftFit || !hasStation) {
      group = 'other_shift';
      label = !hasStation ? 'no eligible station' : `${SHIFT_LABEL[employee.default_shift ?? ''] ?? employee.default_shift} staff`;
    } else {
      group = 'available';
      label = availability.notes.join(', ');
    }
    return { employee, availability, group, shiftFit, hasStation, label };
  });
  return out.sort((a, b) =>
    GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.employee.name.localeCompare(b.employee.name));
}
