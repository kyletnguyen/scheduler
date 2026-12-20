/**
 * v2.2 data model and draft preview, through the API against a temp copy of the seed DB:
 * locked / source / activity on assignments, leave types, POST /api/schedule/generate with
 * dryRun and from, and the (inactive) Point of Care station.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, dow, monthDates, addDays, type Harness } from './harness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let h: Harness;
let server: Server;
let base = '';

const api = async (method: string, url: string, body?: unknown) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
};
const one = <T = any>(sql: string, ...p: unknown[]) => h.db.prepare(sql).get(...p) as T;
const all = <T = any>(sql: string, ...p: unknown[]) => h.db.prepare(sql).all(...p) as T[];
const empId = (name: string) => one<{ id: number }>('SELECT id FROM employees WHERE name = ? AND is_active = 1', name).id;
const stnId = (abbr: string) => one<{ id: number }>('SELECT id FROM stations WHERE abbr = ?', abbr).id;
const amShift = () => one<{ id: number }>("SELECT id FROM shifts WHERE name = 'AM'").id;
const generate = async (body: Record<string, unknown>) => {
  const r = await api('POST', '/api/schedule/generate', body);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const warningsFor = async (month: string): Promise<string[]> => (await api('GET', `/api/schedule/warnings?month=${month}`)).json.warnings;
/** The month's saved rows, comparable across runs. */
const saved = (month: string) => all<{ employee_id: number; shift_id: number; date: string; station_id: number | null }>(
  "SELECT employee_id, shift_id, date, station_id FROM schedule_assignments WHERE date LIKE ? || '%' ORDER BY date, employee_id", month);
const key = (a: { employee_id: number; shift_id: number; date: string; station_id: number | null }) =>
  `${a.date}|${a.employee_id}|${a.shift_id}|${a.station_id}`;

before(async () => {
  h = await createHarness();
  process.env.ELECTRON = '1'; // don't auto-listen on import
  process.env.PORT = '0';
  process.env.SCHEDULER_MIGRATIONS_PATH = path.join(__dirname, '..', 'src', 'db', 'migrations');
  process.env.SCHEDULER_CLIENT_PATH = path.join(__dirname, '..', '..', 'client', 'dist');
  const mod = await import('../src/index.js');
  server = mod.startServer() as unknown as Server;
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server?.close());

describe('assignments: locked, source, activity', () => {
  const MONTH = '2027-01';
  before(async () => { await generate({ month: MONTH, clear: true }); });

  it('GET /api/schedule returns locked, source and activity; generated rows are source generated', async () => {
    const rows = (await api('GET', `/api/schedule?month=${MONTH}`)).json as any[];
    assert.ok(rows.length > 300);
    for (const r of rows) {
      assert.equal(r.locked, 0);
      assert.equal(r.source, 'generated');
      assert.equal(r.activity, 'work');
    }
  });

  it('manual POST is source manual and may set activity and locked', async () => {
    const d = '2027-02-17'; // nothing scheduled in Feb 2027 yet
    const r = await api('POST', '/api/schedule', { employee_id: empId('Julie'), shift_id: amShift(), date: d, station_id: stnId('MC'), activity: 'orientation', locked: true });
    assert.equal(r.status, 201);
    assert.equal(r.json.source, 'manual');
    assert.equal(r.json.activity, 'orientation');
    assert.equal(r.json.locked, 1);
    assert.equal((await api('POST', '/api/schedule', { employee_id: empId('Gaby'), shift_id: amShift(), date: d, activity: 'nap' })).status, 400);
    await api('DELETE', `/api/schedule/${r.json.id}`);
  });

  it('PATCH accepts station_id, locked and activity; a move or activity change makes it manual', async () => {
    const row = one<{ id: number; employee_id: number; station_id: number }>(
      `SELECT sa.id, sa.employee_id, sa.station_id FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date = '${MONTH}-12' AND e.name = 'Angie'`);
    const lock = await api('PATCH', `/api/schedule/${row.id}`, { locked: true });
    assert.equal(lock.status, 200);
    assert.equal(lock.json.locked, 1);
    assert.equal(lock.json.source, 'generated', 'locking alone is not a manual edit');
    const act = await api('PATCH', `/api/schedule/${row.id}`, { activity: 'training', locked: false });
    assert.equal(act.json.activity, 'training');
    assert.equal(act.json.locked, 0);
    assert.equal(act.json.source, 'manual');
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { activity: 'work' })).json.activity, 'work');
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, {})).status, 400);
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { activity: 'nap' })).status, 400);
    // station_id keeps its validation: Angie is not qualified for Blood Bank
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { station_id: stnId('BB') })).status, 400);
    // ...except for training, which is how people get qualified
    const tr = await api('PATCH', `/api/schedule/${row.id}`, { station_id: stnId('BB'), activity: 'training' });
    assert.equal(tr.status, 200);
    assert.equal(tr.json.station_id, stnId('BB'));
    // and back to work there is refused again
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { activity: 'work' })).status, 400);
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { station_id: row.station_id, activity: 'work' })).status, 200);
  });

  it('locked assignments survive generate with clear', async () => {
    // A manual move, locked
    const row = one<{ id: number; station_id: number }>(
      `SELECT sa.id, sa.station_id FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date = '${MONTH}-14' AND e.name = 'Angie'`);
    const target = row.station_id === stnId('CH') ? stnId('HM') : stnId('CH');
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { station_id: target, locked: true })).status, 200);
    const before = saved(MONTH).length;

    const r = await generate({ month: MONTH, clear: true });
    assert.equal(r.kept, 1);
    const after = one<{ id: number; station_id: number; locked: number; source: string }>('SELECT id, station_id, locked, source FROM schedule_assignments WHERE id = ?', row.id);
    assert.ok(after, 'locked row was deleted');
    assert.equal(after.station_id, target);
    assert.equal(after.locked, 1);
    assert.equal(after.source, 'manual');
    assert.ok(Math.abs(saved(MONTH).length - before) < 10);

    // ...and with `from` before it
    await generate({ month: MONTH, from: `${MONTH}-02` });
    assert.equal(one<{ station_id: number }>('SELECT station_id FROM schedule_assignments WHERE id = ?', row.id).station_id, target);
    await api('PATCH', `/api/schedule/${row.id}`, { locked: false });
  });

  it('training does not count toward station coverage but does count toward hours', async () => {
    // The only person at Blood Bank on a weekday goes to training there
    const bb = stnId('BB');
    const solo = all<{ id: number; date: string; employee_id: number; name: string; n: number }>(
      `SELECT sa.id, sa.date, sa.employee_id, e.name, COUNT(*) OVER (PARTITION BY sa.date) AS n
       FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date LIKE ? || '%' AND sa.shift_id = ? AND sa.station_id = ?`, MONTH, amShift(), bb)
      .find(r => r.n === 1 && dow(r.date) >= 1 && dow(r.date) <= 5);
    assert.ok(solo, 'expected a weekday with exactly one person at Blood Bank');
    const short = `Blood Bank needs 1 staff but only 0 assigned on ${solo!.date} (AM)`;
    const wk = addDays(solo!.date, -dow(solo!.date));
    const underTarget = (w: string[]) => w.some(x => x.startsWith(`${solo!.name} is `) && x.includes(`under target in week of ${wk}`));
    const before = await warningsFor(MONTH);
    assert.ok(!before.some(w => w.includes(short)));

    assert.equal((await api('PATCH', `/api/schedule/${solo!.id}`, { activity: 'training' })).status, 200);
    const after = await warningsFor(MONTH);
    assert.ok(after.some(w => w.includes(short)), `expected "${short}"`);
    assert.equal(underTarget(after), underTarget(before), 'training hours still count toward the week');
    const rules = (await api('GET', `/api/rules?month=${MONTH}`)).json.rules;
    const minimums = rules.find((r: any) => r.id === 'station-minimums');
    assert.ok(minimums.violations.some((v: any) => v.date === solo!.date && v.detail.startsWith('Blood Bank')));
  });

  it('generate keeps training rows and staffs around them', async () => {
    const tr = one<{ id: number; date: string; station_id: number }>(
      `SELECT id, date, station_id FROM schedule_assignments WHERE date LIKE ? || '%' AND activity = 'training'`, MONTH);
    assert.ok(tr);
    const r = await generate({ month: MONTH, clear: true });
    assert.ok(r.kept >= 1);
    const still = one<{ activity: string; station_id: number }>('SELECT activity, station_id FROM schedule_assignments WHERE id = ?', tr.id);
    assert.equal(still?.activity, 'training');
    assert.equal(still.station_id, tr.station_id);
    // Blood Bank that day: someone else is working it, or the shortage is flagged
    const working = all('SELECT id FROM schedule_assignments WHERE date = ? AND station_id = ? AND activity = ? AND id != ?', tr.date, tr.station_id, 'work', tr.id);
    const w = await warningsFor(MONTH);
    assert.ok(working.length > 0 || w.some(x => x.includes(`Blood Bank needs 1 staff but only 0 assigned on ${tr.date}`)));
    await api('DELETE', `/api/schedule/${tr.id}`);
  });
});

describe('leave types', () => {
  it('leave types: sick, LOA and jury duty are full-day absences', async () => {
    const id = empId('Janelle');
    const d = '2027-03-09'; // Tuesday
    for (const [i, lt] of (['sick', 'loa', 'jury'] as const).entries()) {
      const date = addDays(d, i);
      const r = await api('POST', '/api/time-off', { employee_id: id, dates: [date], leave_type: lt });
      assert.equal(r.status, 201);
      assert.equal(r.json.entries[0].leave_type, lt);
      assert.equal(r.json.entries[0].off_type, 'full');
      assert.equal((await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date, station_id: stnId('HM') })).status, 409);
    }
    const listed = (await api('GET', `/api/time-off?employee_id=${id}&month=2027-03`)).json as any[];
    assert.deepEqual(listed.map(t => t.leave_type), ['sick', 'loa', 'jury']);
    const pto = await api('POST', '/api/time-off', { employee_id: id, dates: ['2027-03-16'] });
    assert.equal(pto.json.entries[0].leave_type, 'pto', 'PTO is the default');
    assert.equal((await api('POST', '/api/time-off', { employee_id: id, dates: ['2027-03-17'], leave_type: 'vacation' })).status, 400);
    assert.equal((await api('POST', '/api/time-off', { employee_id: id, dates: ['2027-03-17'], leave_type: 'sick', off_type: 'custom', start_time: '10:00', end_time: '12:00' })).status, 400);
    // The generator never schedules any of them, and the per-employee view shows the type
    await generate({ month: '2027-03', clear: true });
    for (const date of ['2027-03-09', '2027-03-10', '2027-03-11', '2027-03-16'])
      assert.equal(one('SELECT id FROM schedule_assignments WHERE employee_id = ? AND date = ?', id, date), undefined, date);
    const view = (await api('GET', `/api/schedule/employee/${id}?month=2027-03`)).json;
    assert.deepEqual(view.time_off.map((t: any) => t.leave_type), ['sick', 'loa', 'jury', 'pto']);
    assert.ok(view.assignments.every((a: any) => 'locked' in a && 'source' in a && 'activity' in a));
  });

  it('LOA does not count toward weekly hours; PTO does', async () => {
    // Same week, same two days: Angie on PTO, Julie on LOA
    const month = '2027-06';
    const days = ['2027-06-15', '2027-06-16']; // Tue, Wed
    const wk = '2027-06-13';
    await api('POST', '/api/time-off', { employee_id: empId('Angie'), dates: days, leave_type: 'pto' });
    await api('POST', '/api/time-off', { employee_id: empId('Julie'), dates: days, leave_type: 'loa' });
    await generate({ month, clear: true });
    const w = await warningsFor(month);
    const under = (name: string) => w.some(x => x.startsWith(`${name} is `) && x.includes(`under target in week of ${wk}`));
    assert.equal(under('Angie'), false, 'PTO hours count toward the week');
    assert.equal(under('Julie'), true, 'LOA hours do not');
    const rule = (await api('GET', `/api/rules?month=${month}`)).json.rules.find((r: any) => r.id === 'leave-counts-toward-week');
    assert.equal(rule.status, 'holds', JSON.stringify(rule.violations));
  });
});

describe('generate: draft preview (dryRun) and from', () => {
  const MONTH = '2027-08';

  it('dryRun writes nothing and equals the real run that follows', async () => {
    await generate({ month: MONTH, clear: true });
    // A manual edit and a locked row, so kept/changed/removed are all exercised
    const rows = all<{ id: number; station_id: number; employee_id: number; date: string }>(
      `SELECT sa.id, sa.station_id, sa.employee_id, sa.date FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date LIKE ? || '%' AND e.name = 'Angie' ORDER BY sa.date`, MONTH);
    const ch = stnId('CH'), hm = stnId('HM');
    await api('PATCH', `/api/schedule/${rows[0].id}`, { station_id: rows[0].station_id === ch ? hm : ch, locked: true });
    await api('DELETE', `/api/schedule/${rows[1].id}`);
    const before = saved(MONTH);
    const count = one<{ n: number }>('SELECT count(*) n FROM schedule_assignments').n;

    for (const body of [{ clear: true }, {}, { from: `${MONTH}-15` }] as Record<string, unknown>[]) {
      const dry = (await api('POST', '/api/schedule/generate', { month: MONTH, ...body, dryRun: true })).json;
      assert.equal(dry.dryRun, true);
      assert.ok(Array.isArray(dry.warnings) && dry.warnings.length > 0);
      assert.deepEqual(saved(MONTH), before, `dryRun ${JSON.stringify(body)} changed the month`);
      assert.equal(one<{ n: number }>('SELECT count(*) n FROM schedule_assignments').n, count);
      const s = dry.summary;
      assert.equal(s.total, dry.assignments.length);
      assert.equal(s.kept, dry.assignments.filter((a: any) => a.kept).length);
      assert.ok(s.added >= 0 && s.changed >= 0 && s.removed >= 0);
      for (const a of dry.assignments) assert.deepEqual(Object.keys(a).sort(), ['date', 'employee_id', 'kept', 'shift_id', 'station_id']);
    }

    const dry = (await api('POST', '/api/schedule/generate', { month: MONTH, clear: true, dryRun: true })).json;
    assert.equal(dry.summary.kept, 1, 'only the locked row is kept with clear');
    assert.ok(dry.summary.added >= 1, 'the deleted row comes back as added');
    const real = await generate({ month: MONTH, clear: true });
    assert.deepEqual(real.summary, dry.summary);
    assert.deepEqual(real.warnings, dry.warnings);
    const sorted = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b));
    assert.deepEqual(sorted(saved(MONTH).map(key)), sorted(dry.assignments.map(key)), 'saved month differs from the preview');
    await api('PATCH', `/api/schedule/${rows[0].id}`, { locked: false });
  });

  it('from keeps earlier days and regenerates the rest', async () => {
    await generate({ month: MONTH, clear: true });
    const from = `${MONTH}-15`;
    const early = all<{ id: number }>("SELECT id FROM schedule_assignments WHERE date LIKE ? || '%' AND date < ? ORDER BY id", MONTH, from);
    // Manual edits are kept on both sides of `from`; generated rows from `from` on are rebuilt
    const ch = stnId('CH'), hm = stnId('HM');
    const angie = all<{ id: number; date: string; station_id: number }>(
      `SELECT sa.id, sa.date, sa.station_id FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date LIKE ? || '%' AND e.name = 'Angie' ORDER BY sa.date`, MONTH);
    const before = angie.find(a => a.date < from)!, afterRow = angie.find(a => a.date >= from)!;
    await api('PATCH', `/api/schedule/${before.id}`, { station_id: before.station_id === ch ? hm : ch });
    await api('PATCH', `/api/schedule/${afterRow.id}`, { station_id: afterRow.station_id === ch ? hm : ch });

    const lateGenerated = all<{ id: number }>("SELECT id FROM schedule_assignments WHERE date LIKE ? || '%' AND date >= ? AND source = 'generated' AND locked = 0 AND activity = 'work'", MONTH, from);
    const r = await generate({ month: MONTH, from });
    assert.equal(r.kept, early.length + 1, 'earlier days plus the manual edit after `from`');
    assert.deepEqual(all<{ id: number }>("SELECT id FROM schedule_assignments WHERE date LIKE ? || '%' AND date < ? ORDER BY id", MONTH, from), early);
    assert.equal(one<{ source: string }>('SELECT source FROM schedule_assignments WHERE id = ?', before.id).source, 'manual');
    const keptAfter = one<{ station_id: number; source: string }>('SELECT station_id, source FROM schedule_assignments WHERE id = ?', afterRow.id);
    assert.ok(keptAfter, 'a manual edit after `from` is kept');
    assert.equal(keptAfter.source, 'manual');
    assert.equal(keptAfter.station_id, afterRow.station_id === ch ? hm : ch, 'and keeps its edited station');
    for (const g of lateGenerated)
      assert.equal(one('SELECT id FROM schedule_assignments WHERE id = ?', g.id), undefined, `generated row ${g.id} from \`from\` on is regenerated`);
    for (const d of monthDates(MONTH).filter(d => d >= from))
      assert.ok(one('SELECT id FROM schedule_assignments WHERE date = ? AND shift_id = ?', d, amShift()), `no AM on ${d}`);

    assert.equal((await api('POST', '/api/schedule/generate', { month: MONTH, from: '2027-09-01' })).status, 400);
    assert.equal((await api('POST', '/api/schedule/generate', { month: MONTH, from: 'soon' })).status, 400);
    assert.equal((await api('POST', '/api/schedule/generate', { month: '2027-8' })).status, 400);
  });
});

describe('Point of Care station', () => {
  it('ships inactive and changes nothing until turned on', async () => {
    const active = (await api('GET', '/api/stations')).json as any[];
    assert.ok(!active.some(s => s.abbr === 'POC'));
    const poc = ((await api('GET', '/api/stations?all=1')).json as any[]).find(s => s.abbr === 'POC');
    assert.ok(poc);
    assert.equal(poc.name, 'Point of Care');
    assert.equal(poc.is_active, 0);
    assert.equal(poc.require_cls, 1, 'MLTs allowed');
    assert.equal(poc.any_role, 1, 'one person, CLS or MLT');
    assert.equal(poc.min_staff_am, 1);
    assert.equal(poc.min_staff_pm, 0);
    assert.equal(poc.min_staff_night, 0);
    assert.equal(poc.color, '#ffffff');
  });

  it('when turned on it is staffed by a CLS or an MLT, or the gap is warned', async () => {
    const month = '2027-10';
    const poc = ((await api('GET', '/api/stations?all=1')).json as any[]).find(s => s.abbr === 'POC');
    const on = await api('PUT', `/api/stations/${poc.id}`, { name: poc.name, is_active: 1 });
    assert.equal(on.status, 200);
    assert.equal(on.json.is_active, 1);
    const quals = new Map<number, any[]>();
    try {
      // Nobody is qualified yet: every AM is short, and warnings say so
      await generate({ month, clear: true });
      let w = await warningsFor(month);
      assert.ok(w.some(x => x.includes('No one is qualified for Point of Care')));
      assert.ok(w.some(x => x.includes(`Point of Care needs 1 staff but only 0 assigned on ${month}-04 (AM)`)));

      // Qualify an MLT and two CLS for it
      for (const name of ['Nancy', 'Julie', 'Janelle']) {
        const id = empId(name);
        const cur = (await api('GET', `/api/stations/employee/${id}`)).json as any[];
        quals.set(id, cur);
        const next = [...cur.map(s => ({ station_id: s.id, weight: s.weight })), { station_id: poc.id, weight: 50 }];
        assert.equal((await api('PUT', `/api/stations/employee/${id}`, next)).status, 200);
      }
      await generate({ month, clear: true });
      w = await warningsFor(month);
      const am = amShift();
      const staffed = monthDates(month).filter(d => one('SELECT id FROM schedule_assignments WHERE date = ? AND shift_id = ? AND station_id = ?', d, am, poc.id));
      for (const d of monthDates(month)) {
        if (staffed.includes(d)) continue;
        assert.ok(w.some(x => x.includes(`Point of Care needs 1 staff but only 0 assigned on ${d} (AM)`)), `POC empty on ${d} without a warning`);
      }
      assert.ok(staffed.length >= 15, `POC staffed on only ${staffed.length} days`);
      // At most one person there; an MLT there alone is fine (no "MLT with no CLS" warning)
      for (const d of staffed) assert.equal(all('SELECT id FROM schedule_assignments WHERE date = ? AND shift_id = ? AND station_id = ?', d, am, poc.id).length, 1, d);
      assert.ok(!w.some(x => x.includes('Point of Care') && (x.includes('with no CLS') || x.includes('has no CLS') || x.includes('has no MLT'))));
    } finally {
      for (const [id, cur] of quals) await api('PUT', `/api/stations/employee/${id}`, cur.map(s => ({ station_id: s.id, weight: s.weight })));
      assert.equal((await api('PUT', `/api/stations/${poc.id}`, { name: poc.name, is_active: 0 })).status, 200);
    }
    assert.ok(!((await api('GET', '/api/stations')).json as any[]).some(s => s.abbr === 'POC'));
  });
});
