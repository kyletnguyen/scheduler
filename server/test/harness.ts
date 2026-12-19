/**
 * Integration-test harness for the schedule generator.
 *
 * Copies the bundled seed database (server/seed/scheduler.db) to a temp file and
 * points SCHEDULER_DB_PATH at it BEFORE the generator (and its DB connection) is
 * imported. Nothing here touches the developer's real scheduler.db.
 *
 * Usage:
 *   const h = await createHarness();
 *   const { assignments, warnings } = h.generate('2026-03');
 *   const ctx = h.context();
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SEED_DB = path.join(__dirname, '..', 'seed', 'scheduler.db');

export interface Assignment { employee_id: number; shift_id: number; date: string; station_id: number | null }
export interface Emp { id: number; name: string; role: string; employment_type: string; default_shift: string; target_hours_week: number }
export interface Stn { id: number; name: string; abbr: string; require_cls: number; min_staff_am: number; min_staff_pm: number; min_staff_night: number; min_mlt: number }
export interface Qual { employee_id: number; station_id: number; weight: number; priority: number }
export interface Ctx {
  employees: Emp[];
  stations: Stn[];
  shifts: { id: number; name: string; start_time: string; end_time: string }[];
  quals: Qual[];
  constraints: { employee_id: number; rule_type: string; rule_value: string }[];
  timeOff: { employee_id: number; date: string; off_type: string }[];
  adminStationId: number | undefined;
}

let loaded: Promise<Harness> | null = null;

export interface Harness {
  dbPath: string;
  db: import('better-sqlite3').Database;
  generate: (month: string) => { assignments: Assignment[]; warnings: string[] };
  context: () => Ctx;
}

/** One harness per process: the app's DB connection is a module singleton. */
export function createHarness(): Promise<Harness> {
  if (loaded) return loaded;
  loaded = (async () => {
    const dbPath = path.join(os.tmpdir(), `scheduler-test-${process.pid}-${Date.now()}.db`);
    fs.copyFileSync(SEED_DB, dbPath);
    process.env.SCHEDULER_DB_PATH = dbPath;
    const { default: db } = await import('../src/db/connection.js');
    const { generateSchedule } = await import('../src/services/scheduleGenerator.js');
    // Generated months are not written back, so each generate() sees the same inputs.
    db.prepare('DELETE FROM schedule_assignments').run();
    process.on('exit', () => {
      try { db.close(); } catch { /* ignore */ }
      for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        try { fs.unlinkSync(f); } catch { /* ignore */ }
      }
    });
    const context = (): Ctx => {
      const stations = db.prepare('SELECT * FROM stations WHERE is_active = 1 ORDER BY id').all() as Stn[];
      return {
        employees: db.prepare('SELECT * FROM employees WHERE is_active = 1').all() as Emp[],
        stations,
        shifts: db.prepare('SELECT * FROM shifts ORDER BY id').all() as Ctx['shifts'],
        quals: db.prepare(`SELECT es.employee_id, es.station_id, es.weight, es.priority FROM employee_stations es
                           JOIN stations s ON s.id = es.station_id WHERE s.is_active = 1
                           ORDER BY es.employee_id, es.priority`).all() as Qual[],
        constraints: db.prepare('SELECT employee_id, rule_type, rule_value FROM employee_constraints').all() as Ctx['constraints'],
        timeOff: db.prepare('SELECT employee_id, date, off_type FROM time_off').all() as Ctx['timeOff'],
        adminStationId: stations.find(s => s.name === 'Admin')?.id,
      };
    };
    return {
      dbPath,
      db,
      // Deep-copy so callers can't mutate each other's results
      generate: (month: string) => {
        const r = generateSchedule(month);
        return { assignments: r.assignments.map(a => ({ ...a })), warnings: [...r.warnings] };
      },
      context,
    };
  })();
  return loaded;
}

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

// ─── Preference analysis ───

export interface PrefRow {
  employee: string;
  role: string;
  type: string;
  shift: string;
  benchDays: number;
  adminDays: number;
  unassignedDays: number;
  /** stationAbbr -> { target share (engine definition), UI share, actual share } */
  stations: Record<string, { target: number; uiShare: number; actual: number; days: number }>;
  /** max |actual - target| across this employee's bench stations, in percentage points */
  maxDevPts: number;
}

/**
 * Compare each employee's actual station mix to the mix implied by their slider weights.
 * "target" uses the engine's own definition (weight / sum of weights over bench stations,
 * Admin excluded). "uiShare" is what the Station Preferences panel displays (Admin included).
 */
export function preferenceReport(ctx: Ctx, assignments: Assignment[]): PrefRow[] {
  const abbr = new Map(ctx.stations.map(s => [s.id, s.abbr || s.name]));
  const rows: PrefRow[] = [];
  for (const emp of ctx.employees) {
    const q = ctx.quals.filter(x => x.employee_id === emp.id);
    const bench = q.filter(x => x.station_id !== ctx.adminStationId);
    if (bench.length < 2) continue; // single-station people have nothing to balance
    const mine = assignments.filter(a => a.employee_id === emp.id);
    const benchAssigned = mine.filter(a => a.station_id != null && a.station_id !== ctx.adminStationId);
    const benchW = bench.reduce((s, x) => s + x.weight, 0) || 1;
    const allW = q.reduce((s, x) => s + x.weight, 0) || 1;
    const stations: PrefRow['stations'] = {};
    let maxDev = 0;
    for (const x of bench) {
      const days = benchAssigned.filter(a => a.station_id === x.station_id).length;
      const target = x.weight / benchW;
      const actual = benchAssigned.length ? days / benchAssigned.length : 0;
      stations[abbr.get(x.station_id)!] = { target, uiShare: x.weight / allW, actual, days };
      if (benchAssigned.length) maxDev = Math.max(maxDev, Math.abs(actual - target));
    }
    // Days at stations the employee is NOT qualified for (should be zero)
    const offQual = benchAssigned.filter(a => !bench.some(b => b.station_id === a.station_id)).length;
    if (offQual) stations['(unqualified)'] = { target: 0, uiShare: 0, actual: offQual / benchAssigned.length, days: offQual };
    rows.push({
      employee: emp.name, role: emp.role, type: emp.employment_type, shift: emp.default_shift,
      benchDays: benchAssigned.length,
      adminDays: mine.filter(a => a.station_id === ctx.adminStationId).length,
      unassignedDays: mine.filter(a => a.station_id == null).length,
      stations, maxDevPts: Math.round(maxDev * 1000) / 10,
    });
  }
  return rows;
}

// ─── Hard-rule checks ───

export interface Violation { rule: string; detail: string }

export function hardRuleViolations(ctx: Ctx, month: string, assignments: Assignment[]): Violation[] {
  const v: Violation[] = [];
  const name = (id: number) => ctx.employees.find(e => e.id === id)?.name ?? `#${id}`;
  const qualSet = new Set(ctx.quals.map(q => `${q.employee_id}-${q.station_id}`));

  // One assignment per employee per day
  const seen = new Set<string>();
  for (const a of assignments) {
    const k = `${a.employee_id}-${a.date}`;
    if (seen.has(k)) v.push({ rule: 'double-booked', detail: `${name(a.employee_id)} ${a.date}` });
    seen.add(k);
  }
  for (const a of assignments) {
    if (!a.date.startsWith(month)) v.push({ rule: 'outside-month', detail: `${name(a.employee_id)} ${a.date}` });
    // Full-day PTO
    if (ctx.timeOff.some(t => t.employee_id === a.employee_id && t.date === a.date && t.off_type === 'full'))
      v.push({ rule: 'worked-on-PTO', detail: `${name(a.employee_id)} ${a.date}` });
    // Blocked weekday
    if (ctx.constraints.some(c => c.employee_id === a.employee_id && c.rule_type === 'blocked_day' && Number(c.rule_value) === dow(a.date)))
      v.push({ rule: 'worked-blocked-day', detail: `${name(a.employee_id)} ${a.date}` });
    // Station qualification
    if (a.station_id != null && !qualSet.has(`${a.employee_id}-${a.station_id}`)) {
      const emp = ctx.employees.find(e => e.id === a.employee_id);
      const hasAnyQual = ctx.quals.some(q => q.employee_id === a.employee_id);
      if (hasAnyQual || emp?.role === 'admin')
        v.push({ rule: 'unqualified-station', detail: `${name(a.employee_id)} ${a.date} station ${a.station_id}` });
    }
    // 'none' weekend availability
    const wa = ctx.constraints.find(c => c.employee_id === a.employee_id && c.rule_type === 'weekend_availability')?.rule_value;
    if (wa === 'none' && (dow(a.date) === 0 || dow(a.date) === 6))
      v.push({ rule: 'weekend-none-violated', detail: `${name(a.employee_id)} ${a.date}` });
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
        v.push({ rule: 'back-to-back-weekend', detail: `${emp?.name} ${sats[i - 1]} & ${sats[i]}` });
    }
  }
  return v;
}

/** Fraction of (employee, date, shift) station placements that are identical between two runs. */
export function stationAgreement(a: Assignment[], b: Assignment[]): { sameDays: number; sameStation: number; total: number } {
  const key = (x: Assignment) => `${x.employee_id}|${x.date}`;
  const mb = new Map(b.map(x => [key(x), x]));
  let sameDays = 0, sameStation = 0;
  for (const x of a) {
    const y = mb.get(key(x));
    if (!y) continue;
    sameDays++;
    if (y.station_id === x.station_id && y.shift_id === x.shift_id) sameStation++;
  }
  return { sameDays, sameStation, total: Math.max(a.length, b.length) };
}

/** AM coverage: for each weekday AM, does every bench station meet its minimum (CLS + MLT slot)? */
export function amCoverage(ctx: Ctx, month: string, assignments: Assignment[]) {
  const am = ctx.shifts.find(s => s.name.toLowerCase() === 'am')!;
  const bench = ctx.stations.filter(s => s.id !== ctx.adminStationId);
  const role = new Map(ctx.employees.map(e => [e.id, e.role]));
  let slots = 0, met = 0, noCLS = 0, noMLT = 0;
  const empty: string[] = [];
  for (const date of monthDates(month)) {
    const day = assignments.filter(a => a.date === date && a.shift_id === am.id);
    const weekend = dow(date) === 0 || dow(date) === 6;
    if (day.length === 0) empty.push(date);
    for (const st of bench) {
      if (weekend && (st.name === 'Hematology/UA' || st.name === 'Chemistry')) continue; // engine's own weekend exemption
      slots++;
      const here = day.filter(a => a.station_id === st.id);
      const need = (st.min_staff_am ?? 1) + (st.min_mlt || (st.require_cls === 1 ? 1 : 0));
      if (here.length >= need) met++;
      if (!here.some(a => role.get(a.employee_id) !== 'mlt')) noCLS++;
      if (st.require_cls === 1 && !here.some(a => role.get(a.employee_id) === 'mlt')) noMLT++;
    }
  }
  return { slots, met, noCLS, noMLT, emptyAMDays: empty };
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
