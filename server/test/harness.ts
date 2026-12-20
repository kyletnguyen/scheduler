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

import { loadCtx, monthDates, dow, type Assignment, type Ctx } from '../src/rules/checks.js';
// Types, date helpers and the hard-rule checks live in src/rules/checks.ts (shared with the
// rules registry behind GET /api/rules); re-exported here for the tests.
export * from '../src/rules/checks.js';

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
    const { default: db, runMigrations } = await import('../src/db/connection.js');
    // Bring the seed copy up to the current schema (the app does this at startup)
    const log = console.log;
    console.log = () => {};
    try { runMigrations(); } finally { console.log = log; }
    const { generateSchedule } = await import('../src/services/scheduleGenerator.js');
    // Generated months are not written back, so each generate() sees the same inputs.
    db.prepare('DELETE FROM schedule_assignments').run();
    process.on('exit', () => {
      try { db.close(); } catch { /* ignore */ }
      for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        try { fs.unlinkSync(f); } catch { /* ignore */ }
      }
    });
    const context = (): Ctx => loadCtx(db);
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
