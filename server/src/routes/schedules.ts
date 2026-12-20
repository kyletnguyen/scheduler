import { Router, type IRouter } from 'express';
import { z } from 'zod';
import db from '../db/connection.js';
import { generateSchedule, analyzeSchedule } from '../services/scheduleGenerator.js';

const router: IRouter = Router();

const assignmentSchema = z.object({
  employee_id: z.number().int().positive(),
  shift_id: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  station_id: z.number().int().positive().nullable().optional(),
  force: z.boolean().optional(),
  activity: z.enum(['work', 'training', 'orientation']).optional(),
  locked: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
});

const ASSIGNMENT_COLS = 'sa.id, sa.employee_id, sa.shift_id, sa.date, sa.station_id, sa.locked, sa.source, sa.activity';

// ─── Manual-edit validation ───

interface StationRow { id: number; name: string; require_cls: number; is_active: number }

/**
 * Can this employee be placed at this station? Mirrors the generator's rules:
 * - the employee must be qualified (employee_stations); someone with no qualifications
 *   at all is treated as qualified for every bench station (supervisors: every station);
 * - an MLT may not work a CLS-only bench station (require_cls = 0, e.g. Blood Bank).
 * Training/orientation is how people become qualified, so it skips the qualification check
 * (the MLT/CLS-only rule still applies).
 * Returns { status, error } when the placement is not allowed, otherwise null.
 */
function stationPlacementError(employeeId: number, stationId: number | null | undefined, activity = 'work'): { status: number; error: string } | null {
  if (stationId == null) return null;
  const emp = db.prepare('SELECT id, name, role FROM employees WHERE id = ?').get(employeeId) as
    { id: number; name: string; role: string } | undefined;
  if (!emp) return { status: 404, error: 'Employee not found' };
  const station = db.prepare('SELECT id, name, require_cls, is_active FROM stations WHERE id = ?').get(stationId) as StationRow | undefined;
  if (!station || !station.is_active) return { status: 400, error: 'Station not found' };

  const quals = (db.prepare(`
    SELECT es.station_id FROM employee_stations es JOIN stations s ON s.id = es.station_id
    WHERE es.employee_id = ? AND s.is_active = 1
  `).all(employeeId) as { station_id: number }[]).map(r => r.station_id);
  const isAdminStation = station.name === 'Admin';
  const qualified = quals.length > 0
    ? quals.includes(station.id)
    : (emp.role === 'admin' || !isAdminStation);
  if (!qualified && activity === 'work') return { status: 400, error: `${emp.name} is not qualified for ${station.name}` };

  if (emp.role === 'mlt' && !isAdminStation && station.require_cls === 0) {
    return { status: 400, error: `${station.name} is CLS-only — an MLT can't be assigned there` };
  }
  return null;
}

/** Blocked weekday or custom-blocked date for this employee, as a message (null if free). */
function blockedDayReason(employeeId: number, date: string): string | null {
  const [y, m, d] = date.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const rules = db.prepare(
    "SELECT rule_type, rule_value FROM employee_constraints WHERE employee_id = ? AND rule_type IN ('blocked_day', 'custom_block')"
  ).all(employeeId) as { rule_type: string; rule_value: string }[];
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (const r of rules) {
    if (r.rule_type === 'blocked_day' && Number(r.rule_value) === dow) {
      return `Employee does not work ${dayNames[dow]}s (blocked day) — pass force: true to override`;
    }
    if (r.rule_type === 'custom_block') {
      try {
        const { start, end } = JSON.parse(r.rule_value);
        if (date >= start && date <= end) return `Employee is blocked ${start} to ${end} — pass force: true to override`;
      } catch { /* ignore malformed rule */ }
    }
  }
  return null;
}

// Get all assignments for a month
router.get('/', (req, res) => {
  const month = req.query.month as string; // YYYY-MM
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: 'month query param required (YYYY-MM)' });
  }

  const assignments = db.prepare(`
    SELECT ${ASSIGNMENT_COLS},
           e.name as employee_name, e.employment_type,
           s.name as shift_name, s.start_time, s.end_time,
           st.name as station_name
    FROM schedule_assignments sa
    JOIN employees e ON sa.employee_id = e.id
    JOIN shifts s ON sa.shift_id = s.id
    LEFT JOIN stations st ON sa.station_id = st.id
    WHERE sa.date LIKE ? || '%'
    ORDER BY sa.date, sa.shift_id
  `).all(month);

  res.json(assignments);
});

// Create assignment
router.post('/', (req, res) => {
  const parsed = assignmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const { employee_id, shift_id, date, station_id, force } = parsed.data;
  const activity = parsed.data.activity ?? 'work';
  const locked = parsed.data.locked ? 1 : 0;

  const stationError = stationPlacementError(employee_id, station_id, activity);
  if (stationError) {
    return res.status(stationError.status).json({ error: stationError.error });
  }

  // Check time-off conflict (any full-day leave blocks assignment; partial PTO still works)
  const timeOff = db.prepare(
    "SELECT id, off_type, leave_type FROM time_off WHERE employee_id = ? AND date = ?"
  ).get(employee_id, date) as any;

  if (timeOff && (timeOff.off_type === 'full' || timeOff.leave_type !== 'pto')) {
    const what: Record<string, string> = { pto: 'full-day PTO', sick: 'sick leave', loa: 'leave of absence', jury: 'jury duty' };
    return res.status(409).json({ error: `Employee is on ${what[timeOff.leave_type] ?? 'full-day PTO'} this date` });
  }

  // Check duplicate assignment
  const existing = db.prepare(
    'SELECT id FROM schedule_assignments WHERE employee_id = ? AND date = ?'
  ).get(employee_id, date);

  if (existing) {
    return res.status(409).json({ error: 'Employee already assigned on this date' });
  }

  // Blocked weekday / custom block (skip if forced)
  if (!force) {
    const blocked = blockedDayReason(employee_id, date);
    if (blocked) return res.status(409).json({ error: blocked });
  }

  // Check weekend rotation (skip if forced)
  const dayOfWeek = new Date(date + 'T00:00:00').getDay(); // 0=Sun, 6=Sat
  if (!force && (dayOfWeek === 0 || dayOfWeek === 6)) {
    // Find the Sat/Sun of this weekend
    const d = new Date(date + 'T00:00:00');
    const sat = new Date(d);
    const sun = new Date(d);
    if (dayOfWeek === 0) { // Sunday
      sat.setDate(d.getDate() - 1);
      sun.setDate(d.getDate());
    } else { // Saturday
      sat.setDate(d.getDate());
      sun.setDate(d.getDate() + 1);
    }

    // Previous weekend
    const prevSat = new Date(sat); prevSat.setDate(sat.getDate() - 7);
    const prevSun = new Date(sun); prevSun.setDate(sun.getDate() - 7);
    // Next weekend
    const nextSat = new Date(sat); nextSat.setDate(sat.getDate() + 7);
    const nextSun = new Date(sun); nextSun.setDate(sun.getDate() + 7);

    const fmt = (d: Date) => d.toISOString().split('T')[0];

    const adjacentWeekendDates = [fmt(prevSat), fmt(prevSun), fmt(nextSat), fmt(nextSun)];
    const placeholders = adjacentWeekendDates.map(() => '?').join(',');

    const conflict = db.prepare(
      `SELECT id FROM schedule_assignments WHERE employee_id = ? AND date IN (${placeholders})`
    ).get(employee_id, ...adjacentWeekendDates);

    if (conflict) {
      return res.status(409).json({ error: 'Would violate consecutive weekend rule — employee worked an adjacent weekend' });
    }
  }

  try {
    const result = db.prepare(
      "INSERT INTO schedule_assignments (employee_id, shift_id, date, station_id, source, activity, locked) VALUES (?, ?, ?, ?, 'manual', ?, ?)"
    ).run(employee_id, shift_id, date, station_id ?? null, activity, locked);

    const assignment = db.prepare(`
      SELECT ${ASSIGNMENT_COLS},
             e.name as employee_name, e.employment_type,
             s.name as shift_name, st.name as station_name
      FROM schedule_assignments sa
      JOIN employees e ON sa.employee_id = e.id
      JOIN shifts s ON sa.shift_id = s.id
      LEFT JOIN stations st ON sa.station_id = st.id
      WHERE sa.id = ?
    `).get(result.lastInsertRowid);

    res.status(201).json(assignment);
  } catch (err: any) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'Employee already assigned on this date' });
    }
    throw err;
  }
});

// One employee's schedule for a month (for per-person schedules / emails)
router.get('/employee/:id', (req, res) => {
  const month = req.query.month as string;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: 'month query param required (YYYY-MM)' });
  }
  const employee = db.prepare(
    'SELECT id, name, email, role, employment_type, default_shift, target_hours_week, is_active FROM employees WHERE id = ?'
  ).get(req.params.id);
  if (!employee) {
    return res.status(404).json({ error: 'Employee not found' });
  }
  const assignments = db.prepare(`
    SELECT sa.id, sa.date, sa.shift_id, s.name AS shift_name, s.start_time, s.end_time,
           sa.station_id, st.name AS station_name, st.abbr AS station_abbr,
           sa.locked, sa.source, sa.activity
    FROM schedule_assignments sa
    JOIN shifts s ON sa.shift_id = s.id
    LEFT JOIN stations st ON sa.station_id = st.id
    WHERE sa.employee_id = ? AND sa.date LIKE ? || '%'
    ORDER BY sa.date, sa.shift_id
  `).all(req.params.id, month);
  const timeOff = db.prepare(`
    SELECT id, date, off_type, leave_type, start_time, end_time, reason FROM time_off
    WHERE employee_id = ? AND date LIKE ? || '%' ORDER BY date
  `).all(req.params.id, month);
  res.json({ employee, month, assignments, time_off: timeOff });
});

// Get warnings for current assignments
router.get('/warnings', (req, res) => {
  const month = req.query.month as string;
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ error: 'month query param required (YYYY-MM)' });
  }
  const { warnings } = analyzeSchedule(month);
  res.json({ warnings });
});

// Auto-generate schedule for a month
//
//   { month, clear?, from?, dryRun?, pins?, exclusions? }
//
// What is kept (never touched) and what is regenerated:
//   - locked rows and training/orientation rows are always kept;
//   - from: 'YYYY-MM-DD' — generated rows dated >= from are discarded and regenerated; earlier
//     rows and manual edits (source='manual') are kept;
//   - clear: true (no from) — every other row of the month is discarded;
//   - neither — everything already scheduled (incl. manual edits) is kept and the rest of
//     the month is planned around it.
// Draft edits (from the month view's draft mode):
//   - pins: [{ employee_id, date, station_id, shift_id? }] — this person works this station that
//     day (on shift_id, else the shift saved for that day, else their home shift). Validated like
//     a manual edit (qualification, CLS-only, leave) → 400 with the reason. A pin replaces any
//     unlocked row of that person-day and is saved with source='manual'.
//   - exclusions: [{ employee_id, date }] — this person is off that day: any unlocked row of that
//     person-day is dropped and the generator won't schedule them (like a one-day block).
//   - holds: same shape as pins — cells of the current draft held as they are so an edit only
//     re-plans the day it touches. Validated and fixed like pins, but saved as generated rows
//     (not hand edits) and not flagged as pinned.
//   A locked row can't be pinned elsewhere or excluded (400): unlock it first.
// The generator is deterministic (seeded by month), so a dryRun returns exactly what the
// same request without dryRun will save. dryRun writes nothing.
const pinSchema = z.object({
  employee_id: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  station_id: z.number().int().positive(),
  shift_id: z.number().int().positive().optional(),
});
const exclusionSchema = z.object({
  employee_id: z.number().int().positive(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const generateSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month required (YYYY-MM)'),
  clear: z.boolean().optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD').optional(),
  dryRun: z.boolean().optional(),
  pins: z.array(pinSchema).max(2000).optional(),
  holds: z.array(pinSchema).max(5000).optional(),
  exclusions: z.array(exclusionSchema).max(5000).optional(),
});

type Row = { id: number; employee_id: number; shift_id: number; date: string; station_id: number | null; locked: number; source: string; activity: string };
type Pin = z.infer<typeof pinSchema>;
type Exclusion = z.infer<typeof exclusionSchema>;
const SHIFT_KEYS: Record<string, string> = { am: 'AM', pm: 'PM', night: 'Night', floater: 'AM' };

/**
 * Check draft pins and exclusions against the month and the saved rows. Returns the pins with
 * their shift resolved, or an error message (400).
 */
function resolveDraftEdits(month: string, pins: Pin[], exclusions: Exclusion[], existing: Row[]):
  { pins: (Pin & { shift_id: number })[] } | { error: string } {
  const byKey = new Map(existing.map(r => [`${r.employee_id}|${r.date}`, r]));
  const seen = new Set<string>();
  const nameOf = (id: number) => (db.prepare('SELECT name FROM employees WHERE id = ?').get(id) as { name: string } | undefined)?.name;
  const shiftIds = new Set((db.prepare('SELECT id FROM shifts').all() as { id: number }[]).map(s => s.id));
  const shiftByName = new Map((db.prepare('SELECT id, name FROM shifts').all() as { id: number; name: string }[]).map(s => [s.name, s.id]));
  const out: (Pin & { shift_id: number })[] = [];

  const common = (x: { employee_id: number; date: string }, what: string): string | null => {
    if (!x.date.startsWith(month)) return `${what} date ${x.date} is not in ${month}`;
    const k = `${x.employee_id}|${x.date}`;
    if (seen.has(k)) return `${nameOf(x.employee_id) ?? `Employee ${x.employee_id}`} has more than one draft edit on ${x.date}`;
    seen.add(k);
    const emp = db.prepare('SELECT id, name, is_active FROM employees WHERE id = ?').get(x.employee_id) as { id: number; name: string; is_active: number } | undefined;
    if (!emp || !emp.is_active) return `Employee ${x.employee_id} not found`;
    return null;
  };

  for (const p of pins) {
    const err = common(p, 'Pin');
    if (err) return { error: err };
    const name = nameOf(p.employee_id)!;
    const placement = stationPlacementError(p.employee_id, p.station_id);
    if (placement) return { error: placement.error };
    const leave = db.prepare('SELECT off_type, leave_type FROM time_off WHERE employee_id = ? AND date = ?').get(p.employee_id, p.date) as
      { off_type: string; leave_type: string | null } | undefined;
    if (leave && (leave.off_type === 'full' || (leave.leave_type != null && leave.leave_type !== 'pto'))) {
      return { error: `${name} is on leave on ${p.date}` };
    }
    const row = byKey.get(`${p.employee_id}|${p.date}`);
    let shiftId = p.shift_id;
    if (shiftId !== undefined && !shiftIds.has(shiftId)) return { error: `Shift ${shiftId} not found` };
    if (shiftId === undefined) shiftId = row?.shift_id;
    if (shiftId === undefined) {
      const home = (db.prepare('SELECT default_shift FROM employees WHERE id = ?').get(p.employee_id) as { default_shift: string }).default_shift;
      shiftId = shiftByName.get(SHIFT_KEYS[home] ?? 'AM') ?? [...shiftIds][0];
    }
    if (row?.locked === 1 && (row.station_id !== p.station_id || row.shift_id !== shiftId)) {
      return { error: `${name}'s ${p.date} is locked — unlock it first` };
    }
    out.push({ ...p, shift_id: shiftId! });
  }
  for (const x of exclusions) {
    const err = common(x, 'Day off');
    if (err) return { error: err };
    if (byKey.get(`${x.employee_id}|${x.date}`)?.locked === 1) return { error: `${nameOf(x.employee_id)}'s ${x.date} is locked — unlock it first` };
  }
  return { pins: out };
}

router.post('/generate', (req, res) => {
  const parsed = generateSchema.safeParse(req.body);
  if (!parsed.success) {
    const monthBad = parsed.error.issues.some(i => i.path[0] === 'month');
    return res.status(400).json({ error: monthBad ? 'month required (YYYY-MM)' : parsed.error.flatten() });
  }
  const { month, clear, from, dryRun } = parsed.data;
  if (from && !from.startsWith(month)) {
    return res.status(400).json({ error: `from (${from}) must be a date in ${month}` });
  }

  const existing = db.prepare(
    `SELECT id, employee_id, shift_id, date, station_id, locked, source, activity
     FROM schedule_assignments WHERE date LIKE ? || '%' ORDER BY date, employee_id`
  ).all(month) as Row[];

  const userPins = parsed.data.pins ?? [];
  const edits = resolveDraftEdits(month, [...userPins, ...(parsed.data.holds ?? [])], parsed.data.exclusions ?? [], existing);
  if ('error' in edits) return res.status(400).json({ error: edits.error });
  const pins = edits.pins; // the manager's pins first, then held cells
  const userPinKeys = new Set(pins.slice(0, userPins.length).map(p => `${p.employee_id}|${p.date}`));
  const exclusions = parsed.data.exclusions ?? [];
  // Person-days the draft edits decide: their unlocked saved rows are replaced
  const editedKeys = new Set([...pins, ...exclusions].map(x => `${x.employee_id}|${x.date}`));

  const alwaysKept = (r: Row) => r.locked === 1 || r.activity !== 'work';
  // "Replace from a date" regenerates only generated rows on/after that date: manual edits stay.
  // "Replace all" (clear) discards everything except locked and training/orientation rows.
  const keep = existing.filter(r => r.locked === 1
    || (!editedKeys.has(`${r.employee_id}|${r.date}`) && (alwaysKept(r) || (from ? (r.date < from || r.source === 'manual') : !clear))));
  const keepIds = new Set(keep.map(r => r.id));
  const discard = existing.filter(r => !keepIds.has(r.id));
  const keptKeys = new Set(keep.map(a => `${a.employee_id}|${a.date}`));
  // A pin identical to a locked row is just that row
  const newPins = pins.filter(p => !keptKeys.has(`${p.employee_id}|${p.date}`));
  // Only the manager's own pins are flagged as pinned and saved as hand edits
  const pinKeys = new Set(newPins.map(p => `${p.employee_id}|${p.date}`).filter(k => userPinKeys.has(k)));

  const { assignments, warnings } = generateSchedule(month, {
    fixedAssignments: [
      ...keep.map(r => ({ employee_id: r.employee_id, shift_id: r.shift_id, date: r.date, station_id: r.station_id, activity: r.activity, locked: r.locked })),
      ...newPins.map(p => ({ employee_id: p.employee_id, shift_id: p.shift_id, date: p.date, station_id: p.station_id, activity: 'work' })),
    ],
    exclusions: exclusions.length ? exclusions : undefined,
  });
  const toInsert = assignments.filter(a => !keptKeys.has(`${a.employee_id}|${a.date}`));

  // Compare with what is saved now: a new row with no discarded row for that person+day is
  // "added", one that differs in shift or station is "changed"; a discarded row with no new
  // row is "removed". Rows regenerated identically count only toward total.
  const discardedBy = new Map(discard.map(r => [`${r.employee_id}|${r.date}`, r]));
  const newKeys = new Set(toInsert.map(a => `${a.employee_id}|${a.date}`));
  let added = 0, changed = 0;
  for (const a of toInsert) {
    const old = discardedBy.get(`${a.employee_id}|${a.date}`);
    if (!old) added++;
    else if (old.shift_id !== a.shift_id || (old.station_id ?? null) !== (a.station_id ?? null)) changed++;
  }
  const removed = discard.filter(r => !newKeys.has(`${r.employee_id}|${r.date}`)).length;
  const summary = { total: keep.length + toInsert.length, kept: keep.length, added, changed, removed };

  if (dryRun) {
    const rows = [
      ...keep.map(r => ({ employee_id: r.employee_id, shift_id: r.shift_id, date: r.date, station_id: r.station_id, kept: true })),
      ...toInsert.map(a => ({
        employee_id: a.employee_id, shift_id: a.shift_id, date: a.date, station_id: a.station_id ?? null, kept: false,
        ...(pinKeys.has(`${a.employee_id}|${a.date}`) ? { pinned: true } : {}),
      })),
    ].sort((x, y) => x.date.localeCompare(y.date) || x.employee_id - y.employee_id);
    return res.json({ dryRun: true, assignments: rows, warnings, summary });
  }

  const del = db.prepare('DELETE FROM schedule_assignments WHERE id = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO schedule_assignments (employee_id, shift_id, date, station_id, source) VALUES (?, ?, ?, ?, ?)');
  const inserted = db.transaction(() => {
    for (const r of discard) del.run(r.id);
    let count = 0;
    for (const a of toInsert) {
      const source = pinKeys.has(`${a.employee_id}|${a.date}`) ? 'manual' : 'generated';
      if (insert.run(a.employee_id, a.shift_id, a.date, a.station_id ?? null, source).changes > 0) count++;
    }
    return count;
  })();

  res.json({
    generated: toInsert.length,
    inserted,
    skipped: toInsert.length - inserted,
    kept: keep.length,
    removed: discard.length,
    summary,
    warnings,
  });
});

// Check PTO impact — would this employee taking PTO cause critical coverage gaps?
// Two-pronged check:
//   1. Existing schedule: if they're assigned, what breaks when they're removed?
//   2. Availability pool: even without a schedule, is the remaining staff pool too small?
router.post('/pto-impact', (req, res) => {
  const { employee_id, dates } = req.body;
  if (!employee_id || !Array.isArray(dates) || dates.length === 0) {
    return res.status(400).json({ error: 'employee_id and dates[] required' });
  }

  const employee = db.prepare('SELECT * FROM employees WHERE id = ?').get(employee_id) as any;
  if (!employee) return res.status(404).json({ error: 'Employee not found' });

  const shifts = db.prepare('SELECT * FROM shifts ORDER BY id').all() as any[];
  const stations = db.prepare("SELECT * FROM stations WHERE is_active = 1 AND name != 'Admin' ORDER BY id").all() as any[];

  const allEmps = db.prepare('SELECT id, name, role, default_shift, employment_type FROM employees WHERE is_active = 1').all() as any[];
  const empRoles = new Map<number, string>();
  const empShifts = new Map<number, string>();
  for (const e of allEmps) {
    empRoles.set(e.id, e.role);
    empShifts.set(e.id, e.default_shift);
  }

  // Load all time-off for the relevant month(s) so we know who else is already off
  const months = [...new Set(dates.map(d => d.substring(0, 7)))];
  const allTimeOff: any[] = [];
  for (const m of months) {
    const rows = db.prepare("SELECT employee_id, date, off_type FROM time_off WHERE date LIKE ? || '%'").all(m);
    allTimeOff.push(...rows);
  }
  const timeOffByDate = new Map<string, Set<number>>();
  for (const t of allTimeOff) {
    if (t.off_type !== 'full') continue;
    if (!timeOffByDate.has(t.date)) timeOffByDate.set(t.date, new Set());
    timeOffByDate.get(t.date)!.add(t.employee_id);
  }

  // Load constraints for blocked days
  const allConstraints = db.prepare(
    "SELECT employee_id, rule_type, rule_value FROM employee_constraints WHERE rule_type = 'blocked_day'"
  ).all() as any[];
  const blockedDays = new Map<number, Set<number>>(); // emp -> set of blocked day-of-week
  for (const c of allConstraints) {
    if (!blockedDays.has(c.employee_id)) blockedDays.set(c.employee_id, new Set());
    blockedDays.get(c.employee_id)!.add(Number(c.rule_value));
  }

  const getCLSNeeded = (station: any, shiftName: string): number => {
    if (shiftName === 'am') return station.min_staff_am ?? station.min_staff ?? 1;
    if (shiftName === 'pm') return station.min_staff_pm ?? station.min_staff ?? 1;
    if (shiftName === 'night') return station.min_staff_night ?? station.min_staff ?? 1;
    return station.min_staff ?? 1;
  };
  const getMLTSlots = (station: any, shiftName: string): number => {
    if (shiftName !== 'am') return 0;
    return station.min_mlt ?? (station.require_cls === 1 ? 1 : 0);
  };

  const getDow = (dateStr: string): number => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).getDay();
  };

  const issues: { date: string; severity: 'critical' | 'warning'; message: string }[] = [];

  for (const date of dates) {
    const dow = getDow(date);

    // ── Check 1: Existing schedule impact ──
    const empAssignment = db.prepare(
      'SELECT sa.*, s.name as shift_name FROM schedule_assignments sa JOIN shifts s ON sa.shift_id = s.id WHERE sa.employee_id = ? AND sa.date = ?'
    ).get(employee_id, date) as any;

    if (empAssignment) {
      const shiftName = empAssignment.shift_name?.toLowerCase() ?? '';

      const allAssignments = db.prepare(`
        SELECT sa.employee_id, sa.station_id, s.name as shift_name
        FROM schedule_assignments sa JOIN shifts s ON sa.shift_id = s.id
        WHERE sa.date = ? AND sa.shift_id = ?
      `).all(date, empAssignment.shift_id) as any[];

      const remainingCount = allAssignments.filter(a => a.employee_id !== employee_id).length;
      const totalNeeded = stations.reduce((sum, st) => sum + getCLSNeeded(st, shiftName) + getMLTSlots(st, shiftName), 0);

      if (remainingCount < totalNeeded) {
        issues.push({
          date, severity: 'critical',
          message: `${empAssignment.shift_name} shift would only have ${remainingCount} of ${totalNeeded} needed staff`,
        });
      }

      if (empAssignment.station_id) {
        const station = stations.find(s => s.id === empAssignment.station_id);
        if (station) {
          const stationRemaining = allAssignments.filter(a => a.station_id === station.id && a.employee_id !== employee_id);
          const minNeeded = getCLSNeeded(station, shiftName) + getMLTSlots(station, shiftName);
          if (stationRemaining.length < minNeeded) {
            issues.push({
              date, severity: 'critical',
              message: `${station.name} would only have ${stationRemaining.length} of ${minNeeded} needed staff on ${empAssignment.shift_name}`,
            });
          }
        }
      }

      if (remainingCount === 0) {
        issues.push({ date, severity: 'critical', message: `No one left to cover ${empAssignment.shift_name} shift` });
      }

      continue; // Already checked via schedule — skip pool check for this date
    }

    // ── Check 2: Available staff pool (no schedule or employee not on it) ──
    const offOnDate = timeOffByDate.get(date) ?? new Set();

    const empShift = employee.default_shift;
    const shiftLabel = empShift === 'am' ? 'AM' : empShift === 'pm' ? 'PM' : empShift === 'night' ? 'Night' : 'AM';

    // Count available staff for this employee's shift on this date
    const availableForShift = allEmps.filter(e => {
      if (e.id === employee_id) return false;
      if (e.default_shift !== empShift && e.default_shift !== 'floater') return false;
      if (offOnDate.has(e.id)) return false;
      if (blockedDays.get(e.id)?.has(dow)) return false;
      if (e.employment_type === 'per-diem') return false;
      return true;
    });

    // Who else from this shift is off on this date?
    const othersOff = allEmps.filter(e => {
      if (e.id === employee_id) return false;
      if (e.default_shift !== empShift) return false;
      if (e.employment_type === 'per-diem') return false;
      return offOnDate.has(e.id);
    });

    const availableCLS = availableForShift.filter(e => e.role === 'cls' || e.role === 'admin');
    const availableMLT = availableForShift.filter(e => e.role === 'mlt');

    const totalCLSNeeded = stations.reduce((sum, st) => sum + getCLSNeeded(st, empShift), 0);
    const totalMLTNeeded = stations.reduce((sum, st) => sum + getMLTSlots(st, empShift), 0);
    const totalNeeded = totalCLSNeeded + totalMLTNeeded;

    // Staff can't work every day — they have weekly hour targets.
    // With a 5-day/40h week, each person covers ~71% of days.
    // So we need roughly: totalNeeded / 0.71 ≈ totalNeeded * 1.4 pool to sustain coverage.
    // Use totalNeeded + 3 as a practical "tight" threshold (allows days off rotation).
    const tightThreshold = totalNeeded + 3;
    const othersOffStr = othersOff.length > 0
      ? ` (also off: ${othersOff.map(e => e.name).join(', ')})`
      : '';

    const spare = availableForShift.length - totalNeeded;

    if (availableForShift.length < totalNeeded) {
      issues.push({
        date, severity: 'critical',
        message: `Not enough staff for ${shiftLabel} — only ${availableForShift.length} available, need ${totalNeeded}${othersOffStr}`,
      });
    } else if (availableCLS.length < totalCLSNeeded) {
      issues.push({
        date, severity: 'critical',
        message: `Not enough CLS for ${shiftLabel} — only ${availableCLS.length} available, need ${totalCLSNeeded}${othersOffStr}`,
      });
    } else if (availableForShift.length < tightThreshold) {
      issues.push({
        date, severity: 'warning',
        message: `${shiftLabel} is thin — only ${spare} extra staff beyond the ${totalNeeded} needed${othersOffStr}`,
      });
    }
  }

  // Deduplicate
  const seen = new Set<string>();
  const uniqueIssues = issues.filter(i => {
    const key = `${i.date}-${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  res.json({
    employee_name: employee.name,
    dates_checked: dates.length,
    issues: uniqueIssues,
    has_critical: uniqueIssues.some(i => i.severity === 'critical'),
  });
});

// Update an assignment: any of { station_id, locked, activity }.
// A station or activity change is a manual edit (source becomes 'manual'); locking is not.
const patchSchema = z.object({
  station_id: z.number().int().positive().nullable().optional(),
  locked: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
  activity: z.enum(['work', 'training', 'orientation']).optional(),
}).refine(p => p.station_id !== undefined || p.locked !== undefined || p.activity !== undefined, {
  message: 'Nothing to update: send station_id, locked and/or activity',
});
router.patch('/:id', (req, res) => {
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const current = db.prepare('SELECT id, employee_id, station_id, activity FROM schedule_assignments WHERE id = ?').get(req.params.id) as
    { id: number; employee_id: number; station_id: number | null; activity: string } | undefined;
  if (!current) {
    return res.status(404).json({ error: 'Assignment not found' });
  }
  const { station_id, locked, activity } = parsed.data;
  // Validate the resulting placement whenever the station or the activity changes
  if (station_id !== undefined || activity !== undefined) {
    const stationError = stationPlacementError(current.employee_id,
      station_id !== undefined ? station_id : current.station_id, activity ?? current.activity);
    if (stationError) {
      return res.status(stationError.status).json({ error: stationError.error });
    }
  }
  db.transaction(() => {
    if (station_id !== undefined) db.prepare("UPDATE schedule_assignments SET station_id = ?, source = 'manual' WHERE id = ?").run(station_id, current.id);
    if (activity !== undefined) db.prepare("UPDATE schedule_assignments SET activity = ?, source = 'manual' WHERE id = ?").run(activity, current.id);
    if (locked !== undefined) db.prepare('UPDATE schedule_assignments SET locked = ? WHERE id = ?').run(locked ? 1 : 0, current.id);
  })();
  const updated = db.prepare(`
    SELECT ${ASSIGNMENT_COLS},
           e.name as employee_name, e.employment_type,
           s.name as shift_name, s.start_time, s.end_time,
           st.name as station_name
    FROM schedule_assignments sa
    JOIN employees e ON sa.employee_id = e.id
    JOIN shifts s ON sa.shift_id = s.id
    LEFT JOIN stations st ON sa.station_id = st.id
    WHERE sa.id = ?
  `).get(req.params.id);
  res.json(updated);
});

// Swap stations between two assignments (atomic)
const swapSchema = z.object({
  assignment_a: z.number().int().positive(),
  assignment_b: z.number().int().positive(),
});
router.post('/swap', (req, res) => {
  const parsed = swapSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }
  const { assignment_a, assignment_b } = parsed.data;

  const a = db.prepare('SELECT id, employee_id, station_id FROM schedule_assignments WHERE id = ?').get(assignment_a) as any;
  const b = db.prepare('SELECT id, employee_id, station_id FROM schedule_assignments WHERE id = ?').get(assignment_b) as any;
  if (!a || !b) {
    return res.status(404).json({ error: 'Assignment not found' });
  }
  // Each person takes the other's station — both moves must be allowed
  const swapError = stationPlacementError(a.employee_id, b.station_id) ?? stationPlacementError(b.employee_id, a.station_id);
  if (swapError) {
    return res.status(swapError.status).json({ error: swapError.error });
  }

  db.transaction(() => {
    db.prepare("UPDATE schedule_assignments SET station_id = ?, source = 'manual' WHERE id = ?").run(b.station_id, a.id);
    db.prepare("UPDATE schedule_assignments SET station_id = ?, source = 'manual' WHERE id = ?").run(a.station_id, b.id);
  })();

  res.json({ ok: true });
});

// Delete assignment
router.delete('/:id', (req, res) => {
  const result = db.prepare('DELETE FROM schedule_assignments WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    return res.status(404).json({ error: 'Assignment not found' });
  }
  res.status(204).end();
});

export default router;
