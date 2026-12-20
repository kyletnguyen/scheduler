/**
 * Rule checks over a month of assignments. Shared by the rules registry (GET /api/rules,
 * which runs them against the SAVED schedule) and the integration tests (test/harness.ts
 * re-exports everything here and runs them against generated months).
 *
 * Everything is pure: build a Ctx once (loadCtx), then call the checks.
 */
import type { Database } from 'better-sqlite3';

// ─── Types ───

export interface Assignment {
  employee_id: number;
  shift_id: number;
  date: string;
  station_id: number | null;
  id?: number;
  locked?: number;
  source?: string;
  /** 'work' (default) | 'training' | 'orientation' */
  activity?: string;
}
export interface Emp { id: number; name: string; role: string; employment_type: string; default_shift: string; target_hours_week: number }
export interface Stn {
  id: number; name: string; abbr: string; require_cls: number; min_staff_am: number; min_staff_pm: number;
  min_staff_night: number; min_mlt: number; min_staff?: number; any_role?: number;
}
export interface Qual { employee_id: number; station_id: number; weight: number; priority: number }
export interface TimeOffRow { employee_id: number; date: string; off_type: string; leave_type?: string }
export interface Ctx {
  employees: Emp[];
  /** Active stations */
  stations: Stn[];
  shifts: { id: number; name: string; start_time: string; end_time: string }[];
  /** Qualifications at active stations, by priority */
  quals: Qual[];
  constraints: { employee_id: number; rule_type: string; rule_value: string }[];
  timeOff: TimeOffRow[];
  adminStationId: number | undefined;
}

export interface Violation { rule: string; detail: string; date?: string; employee?: string }

// ─── Date helpers (UTC-safe) ───

export function dow(date: string): number {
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
export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
export const isWeekend = (d: string) => dow(d) === 0 || dow(d) === 6;
const satOf = (d: string) => (dow(d) === 0 ? addDays(d, -1) : d);

// ─── Context ───

/** Everything the checks need, read from the database (active employees and stations). */
export function loadCtx(db: Database): Ctx {
  const stations = db.prepare('SELECT * FROM stations WHERE is_active = 1 ORDER BY id').all() as Stn[];
  const hasLeave = (db.prepare('PRAGMA table_info(time_off)').all() as { name: string }[]).some(c => c.name === 'leave_type');
  return {
    employees: db.prepare('SELECT * FROM employees WHERE is_active = 1').all() as Emp[],
    stations,
    shifts: db.prepare('SELECT * FROM shifts ORDER BY id').all() as Ctx['shifts'],
    quals: db.prepare(`SELECT es.employee_id, es.station_id, es.weight, es.priority FROM employee_stations es
                       JOIN stations s ON s.id = es.station_id WHERE s.is_active = 1
                       ORDER BY es.employee_id, es.priority`).all() as Qual[],
    constraints: db.prepare('SELECT employee_id, rule_type, rule_value FROM employee_constraints').all() as Ctx['constraints'],
    timeOff: db.prepare(`SELECT employee_id, date, off_type${hasLeave ? ', leave_type' : ''} FROM time_off`).all() as TimeOffRow[],
    adminStationId: stations.find(s => s.name === 'Admin')?.id,
  };
}

// ─── Shared definitions (same as the generator's) ───

/** Every leave type is a full-day absence; PTO can also be a partial day (off_type 'custom'). */
export const isFullDayOff = (t: TimeOffRow) => t.off_type === 'full' || (t.leave_type != null && t.leave_type !== 'pto');
/** Leave that counts toward the weekly hours target (everything but LOA). */
export const countsTowardHours = (t: TimeOffRow) => isFullDayOff(t) && t.leave_type !== 'loa';
/** Only 'work' rows count toward station coverage; training/orientation do not. */
export const isWork = (a: Assignment) => (a.activity ?? 'work') === 'work';
export const isHemaOrChem = (s: { name: string }) => s.name === 'Hematology/UA' || s.name === 'Chemistry';

export function clsNeeded(st: Stn, shift: string): number {
  if (shift === 'am') return st.min_staff_am ?? st.min_staff ?? 1;
  if (shift === 'pm') return st.min_staff_pm ?? st.min_staff ?? 1;
  if (shift === 'night') return st.min_staff_night ?? st.min_staff ?? 1;
  return st.min_staff ?? 1;
}
/** MLT slots: 0 for any-role stations, else min_mlt, or 1 when the station allows MLTs. */
export const mltSlots = (st: Stn) => (st.any_role ? 0 : (st.min_mlt || (st.require_cls === 1 ? 1 : 0)));
export const minStaff = (st: Stn, shift: string) => clsNeeded(st, shift) + mltSlots(st);

function qualifiedFor(ctx: Ctx, empId: number, stationId: number): boolean {
  const q = ctx.quals.filter(x => x.employee_id === empId);
  if (q.length) return q.some(x => x.station_id === stationId);
  // No qualifications: every bench station (supervisors: every station), like the engine
  const role = ctx.employees.find(e => e.id === empId)?.role;
  return role === 'admin' || stationId !== ctx.adminStationId;
}

function weekendAvailability(ctx: Ctx, empId: number): string {
  return ctx.constraints.find(c => c.employee_id === empId && c.rule_type === 'weekend_availability')?.rule_value ?? 'alternating';
}

// ─── Hard-rule checks (unchanged from the v2.1 test harness) ───

export function hardRuleViolations(ctx: Ctx, month: string, assignments: Assignment[]): Violation[] {
  const v: Violation[] = [];
  const name = (id: number) => ctx.employees.find(e => e.id === id)?.name ?? `#${id}`;
  const qualSet = new Set(ctx.quals.map(q => `${q.employee_id}-${q.station_id}`));

  // One assignment per employee per day
  const seen = new Set<string>();
  for (const a of assignments) {
    const k = `${a.employee_id}-${a.date}`;
    if (seen.has(k)) v.push({ rule: 'double-booked', detail: `${name(a.employee_id)} ${a.date}`, date: a.date, employee: name(a.employee_id) });
    seen.add(k);
  }
  for (const a of assignments) {
    const who = { date: a.date, employee: name(a.employee_id) };
    if (!a.date.startsWith(month)) v.push({ rule: 'outside-month', detail: `${name(a.employee_id)} ${a.date}`, ...who });
    // Full-day leave (any leave type)
    if (ctx.timeOff.some(t => t.employee_id === a.employee_id && t.date === a.date && isFullDayOff(t)))
      v.push({ rule: 'worked-on-PTO', detail: `${name(a.employee_id)} ${a.date}`, ...who });
    // Blocked weekday
    if (ctx.constraints.some(c => c.employee_id === a.employee_id && c.rule_type === 'blocked_day' && Number(c.rule_value) === dow(a.date)))
      v.push({ rule: 'worked-blocked-day', detail: `${name(a.employee_id)} ${a.date}`, ...who });
    // Station qualification (training/orientation is how people get qualified, so only work rows)
    if (a.station_id != null && isWork(a) && !qualSet.has(`${a.employee_id}-${a.station_id}`)) {
      const emp = ctx.employees.find(e => e.id === a.employee_id);
      const hasAnyQual = ctx.quals.some(q => q.employee_id === a.employee_id);
      if (hasAnyQual || emp?.role === 'admin')
        v.push({ rule: 'unqualified-station', detail: `${name(a.employee_id)} ${a.date} station ${a.station_id}`, ...who });
    }
    // 'none' weekend availability
    const wa = ctx.constraints.find(c => c.employee_id === a.employee_id && c.rule_type === 'weekend_availability')?.rule_value;
    if (wa === 'none' && (dow(a.date) === 0 || dow(a.date) === 6))
      v.push({ rule: 'weekend-none-violated', detail: `${name(a.employee_id)} ${a.date}`, ...who });
  }
  return v;
}

/** Back-to-back weekends for 'alternating' staff, including across a month boundary. */
export function backToBackWeekends(ctx: Ctx, assignments: Assignment[]): Violation[] {
  const v: Violation[] = [];
  const alternating = new Set(ctx.constraints
    .filter(c => c.rule_type === 'weekend_availability' && c.rule_value === 'alternating')
    .map(c => c.employee_id));
  // Employees with no weekend_availability row default to 'alternating' in the engine
  for (const e of ctx.employees) {
    if (!ctx.constraints.some(c => c.employee_id === e.id && c.rule_type === 'weekend_availability')) alternating.add(e.id);
  }
  const byEmp = new Map<number, Set<string>>();
  for (const a of assignments) {
    if (!byEmp.has(a.employee_id)) byEmp.set(a.employee_id, new Set());
    byEmp.get(a.employee_id)!.add(a.date);
  }
  for (const [empId, dates] of byEmp) {
    const emp = ctx.employees.find(e => e.id === empId);
    if (!alternating.has(empId) || emp?.employment_type === 'per-diem') continue;
    const sats = [...new Set([...dates].filter(d => dow(d) === 6 || dow(d) === 0).map(d => (dow(d) === 0 ? addDays(d, -1) : d)))].sort();
    for (let i = 1; i < sats.length; i++) {
      if (addDays(sats[i - 1], 7) === sats[i])
        v.push({ rule: 'back-to-back-weekend', detail: `${emp?.name} ${sats[i - 1]} & ${sats[i]}`, date: sats[i], employee: emp?.name });
    }
  }
  return v;
}

/** Every calendar day × shift should have at least one person. */
export function uncoveredShifts(ctx: Ctx, month: string, assignments: Assignment[]): string[] {
  const out: string[] = [];
  for (const date of monthDates(month)) {
    for (const s of ctx.shifts) {
      if (!assignments.some(a => a.date === date && a.shift_id === s.id)) out.push(`${date} ${s.name}`);
    }
  }
  return out;
}

// ─── Rule checks used by the registry ───

/** Input to a registry rule's check: the month's saved assignments plus the week either side. */
export interface RuleCheckCtx {
  month: string;
  ctx: Ctx;
  /** This month's assignments */
  assignments: Assignment[];
  /** Assignments in the 8 days before and after the month (cross-month weekend rules) */
  adjacent: Assignment[];
  settings: {
    mlt_alone_weekend_hema_chem: string;
    supervisor_weekend_rotation: string;
  };
}

export interface RuleViolation { date?: string; employee?: string; detail: string }

const helpers = (r: RuleCheckCtx) => {
  const empById = new Map(r.ctx.employees.map(e => [e.id, e]));
  const am = r.ctx.shifts.find(s => s.name.toLowerCase() === 'am');
  const fullOff = new Set(r.ctx.timeOff.filter(isFullDayOff).map(t => `${t.employee_id}|${t.date}`));
  const bench = r.ctx.stations.filter(s => s.id !== r.ctx.adminStationId);
  /** Work rows of one AM day that count toward coverage (not on full-day leave) */
  const amCover = (date: string) => r.assignments.filter(a => a.date === date && a.shift_id === am?.id && isWork(a)
    && !fullOff.has(`${a.employee_id}|${a.date}`));
  const role = (id: number) => empById.get(id)?.role;
  const name = (id: number) => empById.get(id)?.name ?? `#${id}`;
  const isCLSRole = (id: number) => role(id) === 'cls' || role(id) === 'admin';
  return { empById, am, fullOff, bench, amCover, role, name, isCLSRole };
};

const fromHard = (r: RuleCheckCtx, rule: string): RuleViolation[] =>
  hardRuleViolations(r.ctx, r.month, r.assignments).filter(v => v.rule === rule)
    .map(v => ({ date: v.date, employee: v.employee, detail: v.detail }));

export const checks = {
  oneAssignmentPerDay: (r: RuleCheckCtx) => fromHard(r, 'double-booked'),
  fullDayLeaveNeverScheduled: (r: RuleCheckCtx) => fromHard(r, 'worked-on-PTO')
    .map(v => ({ ...v, detail: `${v.employee} is scheduled on ${v.date} but is on full-day leave` })),
  qualificationRequired: (r: RuleCheckCtx) => fromHard(r, 'unqualified-station'),
  weekendNone: (r: RuleCheckCtx) => fromHard(r, 'weekend-none-violated'),

  /** Blocked weekdays and custom blocked date ranges. */
  blockedDays: (r: RuleCheckCtx): RuleViolation[] => {
    const { name } = helpers(r);
    const out: RuleViolation[] = [];
    for (const a of r.assignments) {
      const cs = r.ctx.constraints.filter(c => c.employee_id === a.employee_id);
      const manual = a.source === 'manual' ? ' (manual override)' : '';
      if (cs.some(c => c.rule_type === 'blocked_day' && Number(c.rule_value) === dow(a.date)))
        out.push({ date: a.date, employee: name(a.employee_id), detail: `${name(a.employee_id)} works ${a.date}, a blocked weekday${manual}` });
      for (const c of cs.filter(c => c.rule_type === 'custom_block')) {
        try {
          const { start, end } = JSON.parse(c.rule_value);
          if (a.date >= start && a.date <= end)
            out.push({ date: a.date, employee: name(a.employee_id), detail: `${name(a.employee_id)} works ${a.date}, inside a blocked period ${start}–${end}${manual}` });
        } catch { /* malformed rule */ }
      }
    }
    return out;
  },

  /** Every active AM bench station meets its minimum (Hema/Chem exempt on weekends: the MLT floats). */
  stationMinimums: (r: RuleCheckCtx): RuleViolation[] => {
    const { bench, amCover, am } = helpers(r);
    if (!am) return [];
    const out: RuleViolation[] = [];
    for (const date of monthDates(r.month)) {
      const day = amCover(date);
      if (!r.assignments.some(a => a.date === date && a.shift_id === am.id)) continue; // reported by every-day-am
      for (const st of bench) {
        if (isWeekend(date) && isHemaOrChem(st)) continue;
        const n = day.filter(a => a.station_id === st.id).length;
        const need = minStaff(st, 'am');
        if (n < need) out.push({ date, detail: `${st.name} has ${n} of ${need} on ${date} (AM)` });
      }
    }
    return out;
  },

  /** Every day has someone on AM. */
  everyDayAM: (r: RuleCheckCtx): RuleViolation[] => {
    const { am } = helpers(r);
    if (!am) return [];
    return monthDates(r.month).filter(d => !r.assignments.some(a => a.date === d && a.shift_id === am.id))
      .map(date => ({ date, detail: `No one is on AM on ${date}` }));
  },

  /** Microbiology has at least one person every AM. */
  microDaily: (r: RuleCheckCtx): RuleViolation[] => {
    const { amCover } = helpers(r);
    const mc = r.ctx.stations.find(s => s.name === 'Microbiology');
    if (!mc) return [];
    return monthDates(r.month).filter(d => !amCover(d).some(a => a.station_id === mc.id))
      .map(date => ({ date, detail: `No one at Microbiology on ${date} (AM)` }));
  },

  /** MLTs only at stations that allow MLTs (require_cls = 1). */
  mltAllowedStations: (r: RuleCheckCtx): RuleViolation[] => {
    const { role, name } = helpers(r);
    const out: RuleViolation[] = [];
    for (const a of r.assignments) {
      if (role(a.employee_id) !== 'mlt' || a.station_id == null || a.station_id === r.ctx.adminStationId) continue;
      const st = r.ctx.stations.find(s => s.id === a.station_id);
      if (st && st.require_cls !== 1)
        out.push({ date: a.date, employee: name(a.employee_id), detail: `${name(a.employee_id)} (MLT) is at ${st.name} on ${a.date}, which is CLS-only` });
    }
    return out;
  },

  /** At most one MLT per bench station per shift. */
  oneMLTPerStation: (r: RuleCheckCtx): RuleViolation[] => {
    const { role, bench } = helpers(r);
    const counts = new Map<string, number>();
    for (const a of r.assignments) {
      if (a.station_id == null || !isWork(a) || role(a.employee_id) !== 'mlt') continue;
      const st = bench.find(s => s.id === a.station_id);
      if (!st || st.any_role) continue;
      const k = `${a.date}|${a.shift_id}|${a.station_id}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const out: RuleViolation[] = [];
    for (const [k, c] of counts) {
      if (c <= 1) continue;
      const [date, , sid] = k.split('|');
      out.push({ date, detail: `${c} MLTs at ${r.ctx.stations.find(s => s.id === Number(sid))?.name} on ${date}` });
    }
    return out;
  },

  /**
   * An MLT at a bench station has a CLS or supervisor at the same station (AM).
   * `weekend`: false → weekdays only; true → weekends only, where Hema/Chem follow the
   * mlt_alone_weekend_hema_chem policy. Any-role stations (one person, CLS or MLT) are exempt.
   */
  mltPaired: (weekend: boolean) => (r: RuleCheckCtx): RuleViolation[] => {
    const { bench, amCover, role, name, isCLSRole } = helpers(r);
    const out: RuleViolation[] = [];
    const loneAllowedHC = r.settings.mlt_alone_weekend_hema_chem !== 'not_allowed';
    for (const date of monthDates(r.month).filter(d => isWeekend(d) === weekend)) {
      const day = amCover(date);
      for (const st of bench) {
        if (st.any_role) continue;
        if (weekend && loneAllowedHC && isHemaOrChem(st)) continue;
        const here = day.filter(a => a.station_id === st.id);
        const mlts = here.filter(a => role(a.employee_id) === 'mlt');
        if (mlts.length && !here.some(a => isCLSRole(a.employee_id))) {
          for (const m of mlts) out.push({ date, employee: name(m.employee_id), detail: `${name(m.employee_id)} (MLT) is alone at ${st.name} on ${date} (AM)` });
        }
      }
    }
    return out;
  },

  /** Alternating staff never work two weekends in a row (this month and across its edges). */
  alternateWeekends: (r: RuleCheckCtx): RuleViolation[] =>
    backToBackWeekends(r.ctx, [...r.assignments, ...r.adjacent])
      .filter(v => v.date && (v.date.startsWith(r.month) || addDays(v.date, -7).startsWith(r.month) || addDays(v.date, 1).startsWith(r.month)))
      .map(v => ({ date: v.date, employee: v.employee, detail: `${v.employee} works back-to-back weekends (${v.detail.replace(`${v.employee} `, '')})` })),

  /** Full- and part-time staff work Saturday and Sunday together (unless one day is leave). */
  weekendPair: (r: RuleCheckCtx): RuleViolation[] => {
    const { fullOff } = helpers(r);
    const out: RuleViolation[] = [];
    const days = monthDates(r.month);
    for (const e of r.ctx.employees.filter(e => e.employment_type !== 'per-diem')) {
      const mine = new Set(r.assignments.filter(a => a.employee_id === e.id).map(a => a.date));
      for (const sat of days.filter(d => dow(d) === 6)) {
        const sun = addDays(sat, 1);
        if (!sun.startsWith(r.month)) continue; // weekend split across months
        if (fullOff.has(`${e.id}|${sat}`) || fullOff.has(`${e.id}|${sun}`)) continue;
        if (mine.has(sat) !== mine.has(sun))
          out.push({ date: mine.has(sat) ? sat : sun, employee: e.name, detail: `${e.name} works only ${mine.has(sat) ? 'Saturday' : 'Sunday'} of the ${sat} weekend` });
      }
    }
    return out;
  },

  /**
   * Swing days: around a worked weekend a full-/part-timer is off one of Thu/Fri before and
   * one of Mon/Tue after (people with 2+ blocked weekdays, "every weekend" staff,
   * supervisors and per-diems don't follow the swing pattern).
   */
  swingDaysOff: (r: RuleCheckCtx): RuleViolation[] => {
    const out: RuleViolation[] = [];
    const all = [...r.assignments, ...r.adjacent];
    for (const e of r.ctx.employees) {
      if (e.employment_type === 'per-diem' || e.role === 'admin') continue;
      if (weekendAvailability(r.ctx, e.id) === 'all') continue;
      const blockedWk = r.ctx.constraints.filter(c => c.employee_id === e.id && c.rule_type === 'blocked_day' && +c.rule_value >= 1 && +c.rule_value <= 5).length;
      if (blockedWk >= 2) continue;
      const mine = new Set(all.filter(a => a.employee_id === e.id).map(a => a.date));
      for (const sat of monthDates(r.month).filter(d => dow(d) === 6)) {
        if (!mine.has(sat) || !mine.has(addDays(sat, 1))) continue;
        const pairs: [string, string, string][] = [[addDays(sat, -2), addDays(sat, -1), 'Thu/Fri before'], [addDays(sat, 2), addDays(sat, 3), 'Mon/Tue after']];
        for (const [a, b, label] of pairs) {
          if (!a.startsWith(r.month) || !b.startsWith(r.month)) continue;
          if (mine.has(a) && mine.has(b))
            out.push({ date: a, employee: e.name, detail: `${e.name} works both ${label} the ${sat} weekend (no swing day off)` });
        }
      }
    }
    return out;
  },

  /** Exactly one supervisor on each weekend day. */
  oneSupervisorPerWeekendDay: (r: RuleCheckCtx): RuleViolation[] => {
    const { role, name } = helpers(r);
    const out: RuleViolation[] = [];
    for (const date of monthDates(r.month).filter(isWeekend)) {
      const sups = [...new Set(r.assignments.filter(a => a.date === date && role(a.employee_id) === 'admin').map(a => a.employee_id))];
      if (sups.length !== 1)
        out.push({ date, detail: sups.length ? `${sups.length} supervisors on ${date}: ${sups.map(name).join(', ')}` : `No supervisor on ${date}` });
    }
    return out;
  },

  /**
   * Supervisor weekend rotation, per supervisor_weekend_rotation:
   *  every_nth: with N weekend-eligible supervisors, two of a supervisor's weekends are >= N weeks apart;
   *  once_per_month: a supervisor works at most one weekend in a calendar month.
   */
  supervisorRotation: (r: RuleCheckCtx): RuleViolation[] => {
    const out: RuleViolation[] = [];
    const sups = r.ctx.employees.filter(e => e.role === 'admin' && weekendAvailability(r.ctx, e.id) !== 'none');
    const n = sups.length;
    for (const e of sups) {
      if (r.settings.supervisor_weekend_rotation === 'once_per_month') {
        const sats = [...new Set(r.assignments.filter(a => a.employee_id === e.id && isWeekend(a.date)).map(a => satOf(a.date)))].sort();
        if (sats.length > 1) out.push({ date: sats[1], employee: e.name, detail: `${e.name} works ${sats.length} weekends in ${r.month} (${sats.join(', ')})` });
      } else {
        const sats = [...new Set([...r.assignments, ...r.adjacent].filter(a => a.employee_id === e.id && isWeekend(a.date)).map(a => satOf(a.date)))].sort();
        for (let i = 1; i < sats.length; i++) {
          const gap = Math.round((Date.parse(sats[i]) - Date.parse(sats[i - 1])) / (7 * 864e5));
          const touches = [sats[i - 1], addDays(sats[i - 1], 1), sats[i], addDays(sats[i], 1)].some(d => d.startsWith(r.month));
          if (gap < n && touches)
            out.push({ date: sats[i], employee: e.name, detail: `${e.name} works the ${sats[i - 1]} and ${sats[i]} weekends, ${gap} week(s) apart (rotation is every ${n})` });
        }
      }
    }
    return out;
  },

  /**
   * Supervisors sit at the Admin desk unless a bench station needs them: it would be below
   * its nominal minimum without them (on weekends Hema/Chem count too — staff is thin and the
   * supervisor helps at the bench), or they are the CLS-role person pairing an MLT.
   */
  supervisorsAtDesk: (r: RuleCheckCtx): RuleViolation[] => {
    const { role, name, bench, fullOff } = helpers(r);
    const out: RuleViolation[] = [];
    const groups = new Map<string, Assignment[]>();
    for (const a of r.assignments) {
      if (!isWork(a) || fullOff.has(`${a.employee_id}|${a.date}`)) continue;
      const k = `${a.date}|${a.shift_id}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(a);
    }
    for (const [k, g] of groups) {
      const shift = r.ctx.shifts.find(s => s.id === g[0].shift_id)?.name.toLowerCase() ?? '';
      if (shift !== 'am') continue;
      const date = k.split('|')[0];
      // A supervisor is "needed" unless every bench station would still meet its minimum without them
      const short = (without: number) => bench.some(st =>
        g.filter(a => a.station_id === st.id && a.employee_id !== without).length < minStaff(st, shift));
      for (const a of g) {
        if (role(a.employee_id) !== 'admin' || a.station_id == null || a.station_id === r.ctx.adminStationId) continue;
        const st = bench.find(s => s.id === a.station_id);
        if (!st) continue;
        const without = g.filter(x => x.station_id === st.id && x.employee_id !== a.employee_id);
        const stationShortWithout = without.length < minStaff(st, shift);
        // Also needed when they are the only CLS-role person pairing an MLT there
        const pairs = without.some(x => role(x.employee_id) === 'mlt') && !without.some(x => role(x.employee_id) !== 'mlt');
        if (!stationShortWithout && !pairs && !short(a.employee_id))
          out.push({ date, employee: name(a.employee_id), detail: `${name(a.employee_id)} (supervisor) is at ${st.name} on ${date} though every bench station is covered without them` });
      }
    }
    return out;
  },

  /** No run of consecutive working days longer than an employee's max_consecutive_days. */
  maxConsecutive: (r: RuleCheckCtx): RuleViolation[] => {
    const out: RuleViolation[] = [];
    for (const c of r.ctx.constraints.filter(c => c.rule_type === 'max_consecutive_days')) {
      const max = Number(c.rule_value);
      if (!Number.isFinite(max) || max < 1) continue;
      const e = r.ctx.employees.find(x => x.id === c.employee_id);
      if (!e) continue;
      const dates = new Set([...r.assignments, ...r.adjacent].filter(a => a.employee_id === e.id).map(a => a.date));
      let run = 0;
      for (const d of [...dates].sort()) {
        run = dates.has(addDays(d, -1)) ? run + 1 : 1;
        if (run === max + 1 && d.startsWith(r.month))
          out.push({ date: d, employee: e.name, detail: `${e.name} works more than ${max} days in a row (through ${d})` });
      }
    }
    return out;
  },

  /**
   * Weekly days: in every full Sun–Sat week of the month, worked days + leave days that count
   * toward hours (PTO/sick/jury) must not exceed the target (target hours / 8).
   * `exact`: full-time and part-time staff must hit the target exactly (LOA days excused).
   */
  weeklyDays: (exact: boolean) => (r: RuleCheckCtx): RuleViolation[] => {
    const out: RuleViolation[] = [];
    const days = monthDates(r.month);
    const sundays = days.filter(d => dow(d) === 0 && days.includes(addDays(d, 6)));
    for (const e of r.ctx.employees) {
      if (!(e.target_hours_week > 0)) continue;
      if (exact && e.employment_type === 'per-diem') continue;
      const target = Math.round(e.target_hours_week / 8);
      const worked = new Set(r.assignments.filter(a => a.employee_id === e.id).map(a => a.date));
      const leave = r.ctx.timeOff.filter(t => t.employee_id === e.id && isFullDayOff(t));
      for (const sun of sundays) {
        const week = Array.from({ length: 7 }, (_, i) => addDays(sun, i));
        const w = week.filter(d => worked.has(d)).length;
        const counted = week.filter(d => !worked.has(d) && leave.some(t => t.date === d && countsTowardHours(t))).length;
        const loa = week.filter(d => !worked.has(d) && leave.some(t => t.date === d && t.leave_type === 'loa')).length;
        if (w + counted > target)
          out.push({ date: sun, employee: e.name, detail: `${e.name} has ${w} worked + ${counted} leave day(s) in the week of ${sun} (target ${target})` });
        else if (exact && w + counted + loa < target)
          out.push({ date: sun, employee: e.name, detail: `${e.name} has ${w} worked + ${counted} leave day(s) in the week of ${sun} (target ${target})` });
      }
    }
    return out;
  },

  /** Per-diem staff work only on days they are available (blocked days and weekly cap). */
  perDiemDays: (r: RuleCheckCtx): RuleViolation[] => {
    const ids = new Set(r.ctx.employees.filter(e => e.employment_type === 'per-diem').map(e => e.id));
    const pick = (v: RuleViolation[]) => v.filter(x => r.ctx.employees.some(e => e.name === x.employee && ids.has(e.id)));
    return [...pick(checks.blockedDays(r)), ...pick(checks.weeklyDays(false)(r))];
  },
};

/** Station minimums in plain words, e.g. "Hema 1 CLS + 1 MLT, ..., Blood Bank 1 CLS". */
export function stationMinimumsText(stations: Stn[], adminStationId: number | undefined, shift = 'am'): string {
  const short: Record<string, string> = { 'Hematology/UA': 'Hema', Chemistry: 'Chem', Microbiology: 'Micro' };
  return stations.filter(s => s.id !== adminStationId && clsNeeded(s, shift) + mltSlots(s) > 0).map(s => {
    const n = short[s.name] ?? s.name;
    if (s.any_role) return `${n} ${clsNeeded(s, shift)} (CLS or MLT)`;
    const m = mltSlots(s);
    return `${n} ${clsNeeded(s, shift)} CLS${m ? ` + ${m} MLT` : ''}`;
  }).join(', ');
}
