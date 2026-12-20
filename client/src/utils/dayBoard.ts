/**
 * The day board: who is at each station on one day + shift, whether each station meets its
 * minimum, and who is off / not available (with the reason) / on leave.
 *
 * Coverage follows the engine's numbers (utils/stationNeeds.ts): CLS seats are filled by a
 * CLS or a supervisor, MLT seats by an MLT (or an extra CLS). People on training or
 * orientation (activity TRN / ORN) are shown but not counted. On weekends Hematology/UA
 * and Chemistry follow the lab policy "MLT may work alone at Hema/Chem on weekends".
 *
 * Pure: no React / DOM imports, so the server test suite can run it against a generated day.
 */
import {
  employeeAvailability, dayOfWeek,
  type AvailabilityAssignment, type AvailabilityEmployee, type AvailabilityTimeOff, type StationInfo,
} from './availability';
import { stationNeeds, type StationNeedsInput } from './stationNeeds';
import { getStationStyle, isAdminStation, type StationDisplay } from './stationStyles';
import { activityCode, leaveInfo, type ActivityCode, type LeaveInfo } from './leave';
import type { Station } from '../types';

// ─── Inputs ───

export interface BoardEmployee extends AvailabilityEmployee {
  employment_type?: string;
  is_active?: number;
}

export interface BoardAssignment extends AvailabilityAssignment {
  id: number;
  shift_id: number;
  shift_name?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  activity?: string | null;
  locked?: number | boolean | null;
}

export interface BoardTimeOff extends AvailabilityTimeOff {
  leave_type?: string | null;
}

export type BoardStation = StationInfo & StationNeedsInput & { priority?: number | null };

export interface DayBoardInput {
  date: string;
  /** Shift name as in /api/shifts: 'AM' | 'PM' | 'Night'. */
  shift: string;
  employees: BoardEmployee[];
  stations: BoardStation[];
  /** Assignments around the date (the whole month is fine; ±7 days are needed for weekend checks). */
  assignments: BoardAssignment[];
  timeOff: BoardTimeOff[];
  /** Lab policy: an MLT may work alone at Hema/Chem on weekends (default: allowed, the engine's behaviour). */
  mltAloneWeekend?: boolean;
}

// ─── Output ───

export type RoleKey = 'cls' | 'mlt' | 'admin';

export interface BoardPerson {
  employee: BoardEmployee;
  assignment: BoardAssignment;
  role: RoleKey;
  /** CLS / MLT / Supervisor */
  roleLabel: string;
  activity: ActivityCode | null;
  /** For an MLT: the CLS / supervisor(s) at the same station. */
  pairedWith: string[];
  /** Small second line, e.g. "0630–1500 · paired with Angie". */
  sub: string;
  /** Counts toward the station's minimum (not training / orientation). */
  counts: boolean;
}

export interface BoardColumn {
  station: BoardStation;
  style: StationDisplay;
  isAdmin: boolean;
  people: BoardPerson[];
  need: { cls: number; mlt: number; total: number; anyone?: boolean };
  have: { cls: number; mlt: number };
  met: boolean;
  /** "Needs 1 CLS + 1 MLT", "Needs 1 CLS · MLTs not allowed", "Supervisors · not counted in coverage" */
  requirement: string;
  /** "met" / "short 1 MLT" ('' for the Admin desk) */
  status: string;
  /** Plain-language problems, e.g. "Nancy (MLT) has no CLS at Chemistry". */
  issues: string[];
}

export interface LanePerson {
  employee: BoardEmployee;
  note: string;
}

export interface UnavailablePerson extends LanePerson {
  reasons: string[];
  /** "Assign anyway" can get past every reason. */
  overridable: boolean;
}

export interface LeavePerson extends LanePerson {
  leave: LeaveInfo;
}

export interface DayBoard {
  date: string;
  shift: string;
  weekend: boolean;
  columns: BoardColumn[];
  /** Scheduled on this shift with no station (or an inactive one). */
  unplaced: BoardPerson[];
  /** Usually on this shift, but working another shift today. */
  otherShift: (LanePerson & { shiftName: string; assignment: BoardAssignment })[];
  off: LanePerson[];
  unavailable: UnavailablePerson[];
  leave: LeavePerson[];
  /** People whose usual shift is a different one and who aren't on this shift today. */
  hiddenOtherShiftStaff: number;
  scheduled: boolean;
  allMet: boolean;
  short: string[];
  /** "Jethro (desk), Tan (Blood Bank)" */
  supervisorsIn: string[];
}

const ROLE_LABEL: Record<RoleKey, string> = { cls: 'CLS', mlt: 'MLT', admin: 'Supervisor' };
export const roleLabel = (role: string) => ROLE_LABEL[(role as RoleKey)] ?? role.toUpperCase();

const STATION_ORDER = ['HM', 'CH', 'MC', 'BB'];

function stationSort(stations: BoardStation[]): BoardStation[] {
  const style = (s: BoardStation) => getStationStyle(s as unknown as Station);
  return [...stations].sort((a, b) => {
    const aa = isAdminStation(a), ba = isAdminStation(b);
    if (aa !== ba) return aa ? 1 : -1;
    const ia = STATION_ORDER.indexOf(style(a).abbr), ib = STATION_ORDER.indexOf(style(b).abbr);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.name.localeCompare(b.name);
  });
}

const hm = (t?: string | null) => (t ?? '').replace(':', '').slice(0, 4);

export function shiftFits(emp: { default_shift?: string }, shift: string): boolean {
  const s = shift.toLowerCase();
  return emp.default_shift === s || emp.default_shift === 'floater' || (!emp.default_shift && s === 'am');
}

const isHemaOrChem = (s: { name: string; abbr?: string | null }) =>
  ['HM', 'CH'].includes((s.abbr ?? '').toUpperCase()) || s.name === 'Hematology/UA' || s.name === 'Hematology' || s.name === 'Chemistry';

export function buildDayBoard(input: DayBoardInput): DayBoard {
  const { date, shift } = input;
  const shiftKey = shift.toLowerCase();
  const weekend = [0, 6].includes(dayOfWeek(date));
  const mltAlone = input.mltAloneWeekend ?? true;
  const active = input.employees.filter(e => e.is_active === undefined || e.is_active === 1);
  const empById = new Map(active.map(e => [e.id, e]));
  const stations = stationSort(input.stations.filter(s => s.is_active === undefined || s.is_active === 1));
  const stationIds = new Set(stations.map(s => s.id));
  const today = input.assignments.filter(a => a.date === date);
  const onShift = today.filter(a => (a.shift_name ?? '').toLowerCase() === shiftKey);

  const person = (a: BoardAssignment): BoardPerson | null => {
    const employee = empById.get(a.employee_id);
    if (!employee) return null;
    const role = (['cls', 'mlt', 'admin'].includes(employee.role) ? employee.role : 'cls') as RoleKey;
    const activity = activityCode(a.activity);
    return { employee, assignment: a, role, roleLabel: roleLabel(role), activity, pairedWith: [], sub: '', counts: activity === null };
  };

  const columns: BoardColumn[] = stations.map(station => {
    const style = getStationStyle(station as unknown as Station);
    const isAdmin = isAdminStation(station);
    const people = onShift.filter(a => a.station_id === station.id).map(person).filter((p): p is BoardPerson => !!p)
      .sort((a, b) => (a.role === 'mlt' ? 1 : 0) - (b.role === 'mlt' ? 1 : 0) || a.employee.name.localeCompare(b.employee.name));
    const counting = people.filter(p => p.counts);
    const have = {
      cls: counting.filter(p => p.role !== 'mlt').length,
      mlt: counting.filter(p => p.role === 'mlt').length,
    };
    const leads = counting.filter(p => p.role !== 'mlt').map(p => p.employee.name);
    for (const p of people) {
      const bits: string[] = [];
      const time = p.assignment.start_time && p.assignment.end_time ? `${hm(p.assignment.start_time)}–${hm(p.assignment.end_time)}` : '';
      if (p.activity === 'TRN') bits.push('training · not counted');
      if (p.activity === 'ORN') bits.push('orientation · not counted');
      if (p.role === 'mlt' && !isAdmin && station.any_role !== 1) {
        p.pairedWith = leads;
        bits.push(leads.length ? `paired with ${leads.join(' & ')}` : 'no CLS at this station');
      }
      if (p.role === 'admin' && !isAdmin) bits.push('supervisor covering the bench');
      if (isAdmin) bits.push('desk');
      if (time) bits.unshift(time);
      p.sub = bits.join(' · ');
    }

    if (isAdmin) {
      return {
        station, style, isAdmin, people, have, need: { cls: 0, mlt: 0, total: 0 }, met: true,
        requirement: 'Supervisors · not counted in coverage', status: '', issues: [],
      };
    }

    const n = stationNeeds(station, shiftKey);
    const issues: string[] = [];
    let need: BoardColumn['need'] = { cls: n.cls, mlt: n.mlt, total: n.total };
    let requirement: string;
    let met: boolean;
    let status: string;
    const mltNoLead = have.mlt > 0 && have.cls === 0;

    if (weekend && isHemaOrChem(station)) {
      if (mltAlone) {
        need = { cls: 0, mlt: 0, total: 1, anyone: true };
        requirement = 'Weekend · Hema and Chem share 1 person (an MLT may work alone)';
        met = counting.length >= 1;
        status = met ? 'met' : 'short 1 person';
      } else {
        need = { cls: Math.max(1, n.cls), mlt: 0, total: Math.max(1, n.cls) };
        requirement = 'Weekend · needs 1 CLS (MLTs pair with a CLS)';
        met = have.cls >= need.cls;
        status = met ? 'met' : `short ${need.cls - have.cls} CLS`;
        if (mltNoLead) issues.push(`${people.filter(p => p.role === 'mlt').map(p => p.employee.name).join(', ')} (MLT) has no CLS at ${station.name}`);
      }
    } else if (n.anyRole) {
      // any_role station (e.g. Point of Care): one person of either role; an MLT alone is fine
      requirement = n.total === 0 ? 'No minimum this shift' : `Needs ${n.breakdown}`;
      met = counting.length >= n.total;
      status = met ? 'met' : `short ${n.total - counting.length} ${n.total - counting.length === 1 ? 'person' : 'people'}`;
    } else {
      requirement = n.total === 0
        ? 'No minimum this shift'
        : n.mlt > 0 ? `Needs ${n.breakdown}` : station.require_cls === 0 ? `Needs ${n.cls} CLS · MLTs not allowed` : `Needs ${n.cls} CLS`;
      const clsShort = Math.max(0, n.cls - have.cls);
      const totalShort = Math.max(0, n.total - have.cls - have.mlt);
      met = clsShort === 0 && totalShort === 0;
      status = met ? 'met' : clsShort > 0 ? `short ${clsShort} CLS${totalShort > clsShort ? ` + ${totalShort - clsShort} MLT` : ''}` : `short ${totalShort} MLT`;
      if (mltNoLead) issues.push(`${people.filter(p => p.role === 'mlt').map(p => p.employee.name).join(', ')} (MLT) has no CLS at ${station.name}`);
    }
    if (station.require_cls === 0) {
      for (const p of people.filter(p => p.role === 'mlt')) issues.push(`${station.name} is CLS only — ${p.employee.name} is an MLT`);
    }
    return { station, style, isAdmin, people, have, need, met, requirement, status, issues };
  });

  // Weekends (MLT alone allowed): Hematology/UA and Chemistry share one person between them.
  if (weekend && mltAlone) {
    const hc = columns.filter(c => !c.isAdmin && isHemaOrChem(c.station));
    const covered = hc.filter(c => c.people.some(p => p.counts));
    for (const c of hc) {
      c.met = covered.length > 0;
      c.status = !c.met ? 'short 1 person' : covered.includes(c) ? 'met' : `met by ${covered.map(x => x.station.name).join(', ')}`;
    }
  }

  const unplaced = onShift
    .filter(a => a.station_id == null || !stationIds.has(a.station_id))
    .map(person).filter((p): p is BoardPerson => !!p);
  for (const p of unplaced) p.sub = 'no station yet';

  const placedIds = new Set(onShift.map(a => a.employee_id));
  const otherShift: DayBoard['otherShift'] = [];
  const off: LanePerson[] = [];
  const unavailable: UnavailablePerson[] = [];
  const leave: LeavePerson[] = [];
  let hidden = 0;

  for (const emp of [...active].sort((a, b) => a.name.localeCompare(b.name))) {
    if (placedIds.has(emp.id)) continue;
    const fits = shiftFits(emp, shiftKey);
    const elsewhere = today.find(a => a.employee_id === emp.id);
    if (elsewhere) {
      if (fits) otherShift.push({ employee: emp, assignment: elsewhere, shiftName: elsewhere.shift_name ?? 'another shift', note: `on ${elsewhere.shift_name ?? 'another shift'}${elsewhere.station_name ? ` · ${elsewhere.station_name}` : ''}` });
      else hidden++;
      continue;
    }
    if (!fits) { hidden++; continue; }
    const fullOff = input.timeOff.find(t => t.employee_id === emp.id && t.date === date && t.off_type === 'full');
    if (fullOff) {
      const info = leaveInfo(fullOff.leave_type);
      leave.push({ employee: emp, leave: info, note: info.label });
      continue;
    }
    const av = employeeAvailability(emp, date, input.timeOff, input.assignments, { stations: input.stations });
    const blocks = av.blocks.filter(b => b.kind !== 'pto' && b.kind !== 'scheduled');
    if (blocks.length > 0) {
      unavailable.push({
        employee: emp,
        reasons: blocks.map(b => b.reason),
        overridable: blocks.every(b => b.overridable),
        note: blocks.map(b => b.reason).join(', '),
      });
      continue;
    }
    const notes = [...av.notes];
    if (emp.employment_type === 'per-diem') notes.unshift('per diem');
    off.push({ employee: emp, note: notes.join(' · ') || (weekend ? 'weekend off' : 'scheduled day off') });
  }

  const bench = columns.filter(c => !c.isAdmin);
  const short = bench.filter(c => !c.met).map(c => `${c.station.name} ${c.status}`);
  const supervisorsIn = columns.flatMap(c => c.people.filter(p => p.role === 'admin').map(p => `${p.employee.name} (${c.isAdmin ? 'desk' : c.station.name})`));

  return {
    date, shift, weekend, columns, unplaced, otherShift, off, unavailable, leave,
    hiddenOtherShiftStaff: hidden,
    scheduled: onShift.length > 0,
    allMet: short.length === 0,
    short,
    supervisorsIn,
  };
}

// ─── Week strip ───

/** Sun–Sat dates of the week containing `date`. */
export function weekOf(date: string): string[] {
  const [y, m, d] = date.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d) - dayOfWeek(date) * 864e5;
  return Array.from({ length: 7 }, (_, i) => new Date(start + i * 864e5).toISOString().slice(0, 10));
}

export interface DayStatus {
  /** "OK", "2 short", "Not scheduled" */
  label: string;
  tone: 'ok' | 'short' | 'empty';
}

export function dayStatus(board: DayBoard): DayStatus {
  if (!board.scheduled) return { label: 'Not scheduled', tone: 'empty' };
  if (board.allMet && board.unplaced.length === 0) return { label: 'OK', tone: 'ok' };
  const n = board.short.length + (board.unplaced.length ? 1 : 0);
  return { label: board.short.length ? `${board.short.length} short` : `${n} to place`, tone: 'short' };
}
