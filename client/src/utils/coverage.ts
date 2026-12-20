/**
 * The month view's coverage band (one row per bench station, one cell per day) and the
 * "who could fix it" suggestions behind the issue cards.
 *
 * Coverage uses the engine's own rules (server/src/services/scheduleGenerator.ts,
 * computeWarnings), so a blank cell here means the server reports nothing for it:
 *   - need = CLS seats (min_staff_<shift>) + MLT slots (stationNeeds.ts)
 *   - short = fewer people than need ("2/3"); Hematology/UA and Chemistry minimums are
 *     weekday-only (the engine's weekend exemption)
 *   - ⚠ = the station has people but only MLTs (no CLS or supervisor) — the engine flags
 *     this on every AM day, weekends included ("(MLT) … with no CLS" / "… has no CLS assigned")
 *   - any_role stations (e.g. Point of Care): the minimum counts either role, no MLT slot,
 *     and an MLT alone is fine
 *   - people on full-day leave (any leave type but partial PTO), and training /
 *     orientation shifts, don't count
 *
 * Pure: no React / DOM imports (tested from server/test/client-monthview.test.ts).
 */
import { stationNeeds as baseNeeds, type StationNeeds, type StationNeedsInput } from './stationNeeds';
import { employeeAvailability, stationEligibility, type AvailabilityEmployee, type StationInfo } from './availability';

const dow = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};
const weekend = (date: string) => { const d = dow(date); return d === 0 || d === 6; };

export interface CoverageStation extends StationNeedsInput {
  id: number;
  name: string;
  abbr?: string | null;
  is_active?: number;
  any_role?: number | null;
}

export interface CoverageAssignment {
  id?: number;
  employee_id: number;
  date: string;
  shift_id?: number;
  shift_name?: string | null;
  station_id?: number | null;
  activity?: string;
  locked?: number | boolean;
}

export interface CoveragePerson { id: number; role: string }
export interface CoverageTimeOff { employee_id: number; date: string; off_type: string; leave_type?: string | null }

/** Full-day absence: off_type 'full', or any leave type other than PTO (sick, LOA, jury are always full days). */
export const isFullDayLeave = (t: { off_type: string; leave_type?: string | null }) =>
  t.off_type === 'full' || (t.leave_type != null && t.leave_type !== 'pto');

/** Keys "employeeId-date" of assignments on a full day of leave (not coverage anywhere). */
export function leaveConflictKeys(assignments: { employee_id: number; date: string }[], timeOff: CoverageTimeOff[]): Set<string> {
  const full = new Set(timeOff.filter(isFullDayLeave).map(t => `${t.employee_id}-${t.date}`));
  return new Set(assignments.map(a => `${a.employee_id}-${a.date}`).filter(k => full.has(k)));
}

const isAnyRole = (s: { any_role?: number | null }) => s.any_role === 1;

/** stationNeeds with any_role stations: the minimum is people of either role, no MLT slot. */
export function stationNeeds(station: CoverageStation, shift: string): StationNeeds {
  const n = baseNeeds(station, shift);
  if (!isAnyRole(station)) return n;
  // stationNeeds.ts may already apply any_role (then cls is 0 and total is the head count)
  const total = n.anyRole ? n.total : n.cls;
  const breakdown = `${total} CLS or MLT`;
  return { cls: 0, mlt: 0, total, anyRole: true, breakdown, label: `${total} (${breakdown})` };
}

/** Supervisors' desk — not a bench station (the engine skips it by name). */
export const isAdminDesk = (s: { name: string }) => s.name === 'Admin';
/** Stations whose minimums only apply on weekdays (the engine's weekend exemption). */
export const weekdayOnly = (s: { name: string }) => s.name === 'Hematology/UA' || s.name === 'Chemistry';
export const isClsRole = (role: string | undefined) => role === 'cls' || role === 'admin';

export interface CoverageCell {
  date: string;
  station_id: number;
  /** People counted at the station (working, not on leave, not training). */
  have: number;
  need: number;
  cls: number;
  mlt: number;
  /** The weekend exemption applies (no minimum that day). */
  exempt: boolean;
  /** Below the minimum. */
  short: boolean;
  /** Only MLTs at the station (an MLT with no CLS). */
  mltAlone: boolean;
  /** Employee ids counted at the station. */
  people: number[];
}

export interface CoverageRow {
  station: CoverageStation;
  needs: StationNeeds;
  /** "weekdays" (Hematology/UA, Chemistry) or "daily". */
  rule: 'weekdays' | 'daily';
  cells: CoverageCell[];
  shortDays: number;
  mltAloneDays: number;
}

export interface CoverageInput {
  dates: string[];
  stations: CoverageStation[];
  assignments: CoverageAssignment[];
  people: CoveragePerson[];
  timeOff: CoverageTimeOff[];
  /** 'am' | 'pm' | 'night' */
  shift: string;
  /** Matches assignments by id when given, else by shift_name. */
  shiftId?: number;
  /**
   * Lab policy mlt_alone_weekend_hema_chem. When 'allowed' (the default, like the server),
   * an MLT alone at a weekday-only station (Hema/Chem) on a weekend is not flagged.
   */
  mltAloneWeekend?: 'allowed' | 'not_allowed';
}

/** Does this assignment count as coverage? (works the shift, not on full-day leave, not training) */
export function countsAsCoverage(a: CoverageAssignment, shift: string, fullLeave: Set<string>, shiftId?: number): boolean {
  const onShift = shiftId !== undefined && a.shift_id !== undefined ? a.shift_id === shiftId : (a.shift_name ?? '').toLowerCase() === shift;
  if (!onShift) return false;
  if (a.activity && a.activity !== 'work') return false;
  return !fullLeave.has(`${a.employee_id}-${a.date}`);
}

export function benchStations<S extends CoverageStation>(stations: S[]): S[] {
  return stations.filter(s => (s.is_active === undefined || s.is_active === 1) && !isAdminDesk(s));
}

/** The coverage band for one shift. */
export function coverageBand(inp: CoverageInput): CoverageRow[] {
  const role = new Map(inp.people.map(p => [p.id, p.role]));
  const fullLeave = new Set(inp.timeOff.filter(isFullDayLeave).map(t => `${t.employee_id}-${t.date}`));
  const counted = inp.assignments.filter(a => countsAsCoverage(a, inp.shift, fullLeave, inp.shiftId));
  const byKey = new Map<string, CoverageAssignment[]>();
  for (const a of counted) {
    if (a.station_id == null) continue;
    const k = `${a.date}|${a.station_id}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(a);
  }

  return benchStations(inp.stations).map(station => {
    const needs = stationNeeds(station, inp.shift);
    const wkOnly = weekdayOnly(station);
    const cells = inp.dates.map((date): CoverageCell => {
      const here = byKey.get(`${date}|${station.id}`) ?? [];
      const cls = here.filter(a => isClsRole(role.get(a.employee_id))).length;
      const mlt = here.filter(a => role.get(a.employee_id) === 'mlt').length;
      const exempt = wkOnly && weekend(date);
      return {
        date, station_id: station.id, have: here.length, need: needs.total, cls, mlt, exempt,
        short: !exempt && here.length < needs.total,
        mltAlone: here.length > 0 && cls === 0 && mlt > 0 && !isAnyRole(station)
          && !(exempt && (inp.mltAloneWeekend ?? 'allowed') === 'allowed'),
        people: here.map(a => a.employee_id),
      };
    });
    return {
      station, needs, rule: wkOnly ? 'weekdays' : 'daily', cells,
      shortDays: cells.filter(c => c.short).length,
      mltAloneDays: cells.filter(c => c.mltAlone).length,
    };
  });
}

/** "2/3" for a short cell, "⚠" for an MLT with no CLS, "" when the minimum is met. */
export function coverageText(c: CoverageCell): string {
  if (c.short) return `${c.have}/${c.need}`;
  if (c.mltAlone) return '⚠';
  return '';
}

// ─── Suggestions: who could fix a coverage problem ───

export interface FixPerson extends AvailabilityEmployee {
  role: string;
  employment_type?: string;
}

export interface FixMove {
  employee_id: number;
  name: string;
  /** Existing assignment being moved (undefined = call in: a new assignment). */
  assignment_id?: number;
  from_station_id: number | null;
  to_station_id: number;
}

export interface FixSuggestion {
  moves: FixMove[];
  kind: 'move' | 'call-in' | 'chain';
}

export interface FixContext {
  date: string;
  shift: string;
  shiftId?: number;
  stations: (CoverageStation & StationInfo)[];
  assignments: CoverageAssignment[];
  people: FixPerson[];
  timeOff: (CoverageTimeOff & { start_time?: string | null; end_time?: string | null })[];
}

export type FixProblem = { station_id: number; kind: 'short' | 'mlt-alone' };

interface DayState {
  at: Map<number, CoverageAssignment[]>;
  working: Set<number>;
}

function dayState(ctx: FixContext): DayState {
  const fullLeave = new Set(ctx.timeOff.filter(isFullDayLeave).map(t => `${t.employee_id}-${t.date}`));
  const at = new Map<number, CoverageAssignment[]>();
  const working = new Set<number>();
  for (const a of ctx.assignments) {
    if (a.date !== ctx.date) continue;
    working.add(a.employee_id);
    if (!countsAsCoverage(a, ctx.shift, fullLeave, ctx.shiftId) || a.station_id == null) continue;
    if (!at.has(a.station_id)) at.set(a.station_id, []);
    at.get(a.station_id)!.push(a);
  }
  return { at, working };
}

/** Is the station fine with these people? (meets need unless exempt; not MLT-only) */
function stationOk(station: CoverageStation, ids: number[], ctx: FixContext, role: Map<number, string>): boolean {
  if (isAdminDesk(station)) return ids.length >= Math.max(1, stationNeeds(station, ctx.shift).cls);
  const exempt = weekdayOnly(station) && weekend(ctx.date);
  if (!exempt && ids.length < stationNeeds(station, ctx.shift).total) return false;
  const cls = ids.filter(id => isClsRole(role.get(id))).length;
  return !(ids.length > 0 && cls === 0 && !isAnyRole(station));
}

/**
 * Is this person the right role for the problem? An MLT with no CLS needs a CLS or
 * supervisor; a short station missing CLS seats needs a CLS or supervisor; otherwise anyone.
 */
function rightRole(problem: FixProblem, station: CoverageStation, ids: number[], personRole: string, role: Map<number, string>, shift: string): boolean {
  if (isClsRole(personRole)) return true;
  if (problem.kind === 'mlt-alone') return false;
  const cls = ids.filter(id => isClsRole(role.get(id))).length;
  return cls >= stationNeeds(station, shift).cls;
}

function eligibleFor(p: FixPerson, stationId: number, ctx: FixContext): boolean {
  return stationEligibility(p, ctx.stations).some(e => e.station.id === stationId && e.eligible);
}

function fitsShift(p: FixPerson, shift: string): boolean {
  const restrict = (p.constraints ?? []).filter(c => c.rule_type === 'shift_restriction').map(c => c.rule_value.toLowerCase());
  if (restrict.length > 0) return restrict.includes(shift);
  return p.default_shift === shift || p.default_shift === 'floater';
}

/**
 * Ways to fix one station problem on one day, best first:
 *   1. move someone working elsewhere that day whose station stays fine without them;
 *   2. call in someone qualified who is off and free (no leave, block, or back-to-back weekend);
 *   3. a two-step chain: move someone in, and back-fill their station by (1) or (2).
 * Locked assignments are never moved. At most `limit` suggestions.
 */
export function suggestFixes(problem: FixProblem, ctx: FixContext, limit = 3): FixSuggestion[] {
  const role = new Map(ctx.people.map(p => [p.id, p.role]));
  const byId = new Map(ctx.people.map(p => [p.id, p]));
  const stationById = new Map(ctx.stations.map(s => [s.id, s]));
  const target = stationById.get(problem.station_id);
  if (!target) return [];
  const st = dayState(ctx);
  const idsAt = (sid: number) => (st.at.get(sid) ?? []).map(a => a.employee_id);
  const targetIds = idsAt(target.id);

  const movable = (a: CoverageAssignment) => !(a.locked === 1 || a.locked === true) && a.id !== undefined;
  const fromStations = [...st.at.keys()].filter(sid => sid !== target.id);

  /** People who can leave `sid` and still leave it fine. */
  const spareAt = (sid: number): CoverageAssignment[] => {
    const station = stationById.get(sid);
    if (!station) return [];
    const ids = idsAt(sid);
    return (st.at.get(sid) ?? []).filter(a => movable(a) && stationOk(station, ids.filter(i => i !== a.employee_id), ctx, role));
  };

  const callIns = (stationId: number, need: (p: FixPerson) => boolean): FixPerson[] => ctx.people
    .filter(p => !st.working.has(p.id) && need(p) && fitsShift(p, ctx.shift) && eligibleFor(p, stationId, ctx))
    .filter(p => employeeAvailability(p, ctx.date, ctx.timeOff, ctx.assignments.map(a => ({ ...a, station_id: a.station_id ?? null })), { stations: ctx.stations }).available)
    // Per diem first (they're called in by design), then by name
    .sort((a, b) => Number(b.employment_type === 'per-diem') - Number(a.employment_type === 'per-diem') || a.name.localeCompare(b.name));

  const move = (a: CoverageAssignment, to: number): FixMove => ({
    employee_id: a.employee_id, name: byId.get(a.employee_id)?.name ?? `#${a.employee_id}`,
    assignment_id: a.id, from_station_id: a.station_id ?? null, to_station_id: to,
  });
  const callIn = (p: FixPerson, to: number): FixMove => ({ employee_id: p.id, name: p.name, from_station_id: null, to_station_id: to });

  /** Adding this person alone makes the target station fine. */
  const fixesTarget = (personId: number) =>
    rightRole(problem, target, targetIds, role.get(personId) ?? '', role, ctx.shift)
    && stationOk(target, [...targetIds, personId], ctx, role);

  const out: FixSuggestion[] = [];
  const seen = new Set<string>();
  const push = (s: FixSuggestion) => {
    const k = s.moves.map(m => `${m.employee_id}:${m.to_station_id}`).join('|');
    if (seen.has(k)) return;
    seen.add(k);
    out.push(s);
  };

  // 1. Single moves
  for (const sid of fromStations) {
    for (const a of spareAt(sid)) {
      const p = byId.get(a.employee_id);
      if (p && eligibleFor(p, target.id, ctx) && fixesTarget(a.employee_id)) push({ kind: 'move', moves: [move(a, target.id)] });
    }
  }
  // 2. Call-ins
  for (const p of callIns(target.id, p => fixesTarget(p.id)).slice(0, 2)) push({ kind: 'call-in', moves: [callIn(p, target.id)] });

  // 3. Chains: someone moves in, their station is back-filled
  if (out.length === 0) {
    for (const sid of fromStations) {
      const from = stationById.get(sid);
      if (!from) continue;
      for (const a of st.at.get(sid) ?? []) {
        const p = byId.get(a.employee_id);
        if (!p || !movable(a) || !eligibleFor(p, target.id, ctx) || !fixesTarget(a.employee_id)) continue;
        const left = idsAt(sid).filter(i => i !== a.employee_id);
        // Back-fill from a third station's spare people
        for (const sid2 of fromStations) {
          if (sid2 === sid) continue;
          for (const b of spareAt(sid2)) {
            const q = byId.get(b.employee_id);
            if (q && eligibleFor(q, sid, ctx) && stationOk(from, [...left, b.employee_id], ctx, role)) {
              push({ kind: 'chain', moves: [move(a, target.id), move(b, sid)] });
            }
          }
        }
        // …or by calling someone in to the vacated station
        for (const q of callIns(sid, q => stationOk(from, [...left, q.id], ctx, role)).slice(0, 1)) {
          push({ kind: 'chain', moves: [move(a, target.id), callIn(q, sid)] });
        }
      }
    }
  }
  return out.slice(0, limit);
}
