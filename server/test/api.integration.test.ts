/**
 * API integration tests: boots the real Express app (server/src/index.ts) on an
 * ephemeral port against a temp copy of the seed DB and exercises the routes the UI uses.
 * Tests marked { todo } document gaps; they run and print failures without failing the suite.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, dow, type Harness } from './harness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let h: Harness;
let server: Server;
let base = '';

const api = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
};
const one = <T = any>(sql: string, ...p: unknown[]) => h.db.prepare(sql).get(...p) as T;
const empId = (name: string) => one<{ id: number }>('SELECT id FROM employees WHERE name = ? AND is_active = 1', name).id;
const stnId = (abbr: string) => one<{ id: number }>('SELECT id FROM stations WHERE abbr = ?', abbr).id;
const amShift = () => one<{ id: number }>("SELECT id FROM shifts WHERE name = 'AM'").id;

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

describe('employees API', () => {
  it('rejects an employee with no name', async () => {
    const r = await api('POST', '/api/employees', { name: '', employment_type: 'full-time' });
    assert.equal(r.status, 400);
  });

  it('creates, updates and soft-deletes an employee', async () => {
    const c = await api('POST', '/api/employees', { name: 'Test Person', employment_type: 'part-time', target_hours_week: 24, default_shift: 'am', role: 'cls' });
    assert.equal(c.status, 201);
    const u = await api('PUT', `/api/employees/${c.json.id}`, { name: 'Test Person', employment_type: 'part-time', target_hours_week: 32, default_shift: 'am', role: 'cls' });
    assert.equal(u.json.target_hours_week, 32);
    assert.equal((await api('DELETE', `/api/employees/${c.json.id}`)).status, 204);
    const list = await api('GET', '/api/employees');
    assert.ok(!list.json.some((e: any) => e.id === c.json.id));
  });

  it('stores an email address per employee', async () => {
    const id = empId('Angie');
    const cur = (await api('GET', '/api/employees')).json.find((e: any) => e.id === id);
    const r = await api('PUT', `/api/employees/${id}`, { ...cur, email: 'angie@example.org' });
    assert.equal(r.json.email, 'angie@example.org');
  });

  it('validates email: rejects a malformed address, keeps it when omitted, clears it with ""', async () => {
    const id = empId('Angie');
    const cur = (await api('GET', '/api/employees')).json.find((e: any) => e.id === id);
    const base = { name: cur.name, employment_type: cur.employment_type, target_hours_week: cur.target_hours_week, default_shift: cur.default_shift, role: cur.role };
    assert.equal((await api('PUT', `/api/employees/${id}`, { ...base, email: 'not-an-email' })).status, 400);
    await api('PUT', `/api/employees/${id}`, { ...base, email: 'angie@example.org' });
    assert.equal((await api('PUT', `/api/employees/${id}`, base)).json.email, 'angie@example.org');
    assert.equal((await api('PUT', `/api/employees/${id}`, { ...base, email: '' })).json.email, null);
    const c = await api('POST', '/api/employees', { name: 'Mail Test', employment_type: 'per-diem', email: 'mail@example.org' });
    assert.equal(c.json.email, 'mail@example.org');
    await api('DELETE', `/api/employees/${c.json.id}`);
  });

  it('rejects a station weight outside 0–100', async () => {
    const r = await api('PUT', `/api/stations/employee/${empId('Angie')}`, [{ station_id: stnId('CH'), weight: 150 }]);
    assert.equal(r.status, 400);
  });
});

describe('schedule API: manual assignments', () => {
  const date = '2026-09-15'; // Tuesday

  it('refuses to schedule someone on full-day PTO', async () => {
    const id = empId('Julie');
    await api('POST', '/api/time-off', { employee_id: id, dates: [date], off_type: 'full' });
    const r = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date, station_id: stnId('MC') });
    assert.equal(r.status, 409);
  });

  it('refuses to double-book a person on one day', async () => {
    const id = empId('Gaby');
    const a = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date, station_id: stnId('HM') });
    assert.equal(a.status, 201);
    const b = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date, station_id: stnId('CH') });
    assert.equal(b.status, 409);
  });

  it('refuses back-to-back weekends unless forced', async () => {
    const id = empId('Angie');
    const s1 = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date: '2026-09-05' });
    assert.equal(s1.status, 201);
    const s2 = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date: '2026-09-12' });
    assert.equal(s2.status, 409);
    const forced = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date: '2026-09-12', force: true });
    assert.equal(forced.status, 201);
  });

  it('refuses to put an MLT on Blood Bank (CLS-only)', async () => {
    const r = await api('POST', '/api/schedule', { employee_id: empId('Nancy'), shift_id: amShift(), date: '2026-09-16', station_id: stnId('BB') });
    assert.equal(r.status, 400);
  });

  it('refuses a station the person is not qualified for', async () => {
    const r = await api('POST', '/api/schedule', { employee_id: empId('Julie'), shift_id: amShift(), date: '2026-09-17', station_id: stnId('BB') });
    assert.equal(r.status, 400);
  });

  it('PATCH (move to another station) enforces role and qualification', async () => {
    const c = await api('POST', '/api/schedule', { employee_id: empId('Heather'), shift_id: amShift(), date: '2026-09-18', station_id: stnId('CH') });
    const r = await api('PATCH', `/api/schedule/${c.json.id}`, { station_id: stnId('BB') });
    assert.equal(r.status, 400);
  });

  it('refuses a blocked weekday', async () => {
    const id = empId('Khin'); // weekend-only (Mon–Fri blocked)
    const d = '2026-09-22';
    assert.ok(dow(d) >= 1 && dow(d) <= 5);
    const r = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date: d, station_id: stnId('MC') });
    assert.equal(r.status, 409);
  });
});

describe('schedule API: swaps, per-person view, time-off conflicts', () => {
  it('swap enforces role and qualification for both people', async () => {
    const d = '2026-09-23';
    const mlt = await api('POST', '/api/schedule', { employee_id: empId('Heather'), shift_id: amShift(), date: d, station_id: stnId('CH') });
    const cls = await api('POST', '/api/schedule', { employee_id: empId('Randy'), shift_id: amShift(), date: d, station_id: stnId('BB') });
    assert.equal(mlt.status, 201);
    assert.equal(cls.status, 201);
    const r = await api('POST', '/api/schedule/swap', { assignment_a: mlt.json.id, assignment_b: cls.json.id });
    assert.equal(r.status, 400); // Heather (MLT) can't take Blood Bank
  });

  it('GET /api/schedule/employee/:id returns that person\'s month with shift, station and time off', async () => {
    const id = empId('Gaby');
    const r = await api('GET', `/api/schedule/employee/${id}?month=2026-09`);
    assert.equal(r.status, 200);
    assert.equal(r.json.employee.id, id);
    assert.ok('email' in r.json.employee);
    const a = r.json.assignments.find((x: any) => x.date === '2026-09-15');
    assert.ok(a, 'manual assignment on 2026-09-15 missing');
    assert.equal(a.shift_name, 'AM');
    assert.equal(a.station_abbr, 'HM');
    assert.ok(a.start_time && a.end_time);
    assert.ok(Array.isArray(r.json.time_off));
    assert.equal((await api('GET', `/api/schedule/employee/${id}`)).status, 400);
  });

  it('time-off POST keeps existing assignments and lists them as conflicts', async () => {
    const id = empId('Gaby');
    const r = await api('POST', '/api/time-off', { employee_id: id, dates: ['2026-09-15', '2026-09-16'], off_type: 'full' });
    assert.equal(r.status, 201);
    assert.equal(r.json.entries.length, 2);
    assert.deepEqual(r.json.conflicts.map((c: any) => c.date), ['2026-09-15']);
    assert.ok(one('SELECT id FROM schedule_assignments WHERE employee_id = ? AND date = ?', id, '2026-09-15'));
  });

  it('warnings flag an MLT with no CLS or supervisor at a weekday AM bench', async () => {
    const d = '2027-03-03'; // Wednesday, nothing else scheduled that month
    assert.equal((await api('POST', '/api/schedule', { employee_id: empId('Nancy'), shift_id: amShift(), date: d, station_id: stnId('MC') })).status, 201);
    const w = await api('GET', '/api/schedule/warnings?month=2027-03');
    assert.ok(w.json.warnings.some((x: string) => x.startsWith('CRITICAL') && x.includes('Nancy') && x.includes(d)));
  });
});

describe('schedule API: generate and warnings', () => {
  it('generate with clear replaces the month', async () => {
    const r = await api('POST', '/api/schedule/generate', { month: '2026-12', clear: true });
    assert.equal(r.status, 200);
    assert.ok(r.json.inserted > 300, `inserted ${r.json.inserted}`);
    const n = one<{ n: number }>("SELECT count(*) n FROM schedule_assignments WHERE date LIKE '2026-12%'").n;
    assert.equal(n, r.json.inserted);
  });

  it('PTO added after a schedule exists is flagged by warnings', async () => {
    const row = one<{ employee_id: number; date: string }>(
      "SELECT sa.employee_id, sa.date FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id WHERE sa.date = '2026-12-08' AND e.role = 'cls' LIMIT 1");
    await api('POST', '/api/time-off', { employee_id: row.employee_id, dates: [row.date], off_type: 'full' });
    const w = await api('GET', '/api/schedule/warnings?month=2026-12');
    const name = one<{ name: string }>('SELECT name FROM employees WHERE id = ?', row.employee_id).name;
    assert.ok(w.json.warnings.some((x: string) => x.includes(name) && x.includes(row.date)), `no warning for ${name} on ${row.date}`);
  });

  it('a person on full-day PTO does not count toward station coverage', async () => {
    // Blood Bank needs exactly 1 CLS on AM; take the only person there on a weekday and give them PTO.
    await api('POST', '/api/schedule/generate', { month: '2027-03', clear: true });
    const bb = stnId('BB');
    const rows = h.db.prepare(
      `SELECT sa.date, sa.employee_id, COUNT(*) OVER (PARTITION BY sa.date) AS n FROM schedule_assignments sa
       WHERE sa.date LIKE '2027-03%' AND sa.shift_id = ? AND sa.station_id = ?`).all(amShift(), bb) as { date: string; employee_id: number; n: number }[];
    const solo = rows.find(r => r.n === 1 && dow(r.date) >= 1 && dow(r.date) <= 5);
    assert.ok(solo, 'expected a weekday with exactly one person at Blood Bank');
    const before = await api('GET', '/api/schedule/warnings?month=2027-03');
    const short = `Blood Bank needs 1 staff but only 0 assigned on ${solo!.date} (AM)`;
    assert.ok(!before.json.warnings.some((x: string) => x.includes(short)), 'Blood Bank should be covered before the PTO');
    await api('POST', '/api/time-off', { employee_id: solo!.employee_id, dates: [solo!.date], off_type: 'full' });
    const after = await api('GET', '/api/schedule/warnings?month=2027-03');
    assert.ok(after.json.warnings.some((x: string) => x.includes(short)), `expected "${short}"`);
  });

  it('generate without clear keeps manual edits and plans around them', async () => {
    await api('POST', '/api/schedule/generate', { month: '2027-02', clear: true });
    const a = one<{ id: number; employee_id: number }>("SELECT id, employee_id FROM schedule_assignments WHERE date = '2027-02-09' LIMIT 1");
    const other = (await api('GET', '/api/stations')).json.find((s: any) => s.abbr === 'AD');
    await api('PATCH', `/api/schedule/${a.id}`, { station_id: other.id }); // a manual edit
    const r = await api('POST', '/api/schedule/generate', { month: '2027-02', clear: false });
    assert.equal(r.json.skipped, 0, `${r.json.skipped} generated rows collided with existing ones and were dropped`);
  });

  it('generate without clear refills a partly cleared month around a manual edit', async () => {
    await api('POST', '/api/schedule/generate', { month: '2027-04', clear: true });
    // A manual edit: move a two-station CLS to their other station on 2027-04-07
    const angie = empId('Angie');
    const row = one<{ id: number; station_id: number }>("SELECT id, station_id FROM schedule_assignments WHERE employee_id = ? AND date = '2027-04-07'", angie)
      ?? one<{ id: number; station_id: number }>("SELECT id, station_id FROM schedule_assignments WHERE employee_id = ? AND date LIKE '2027-04-0%' ORDER BY date LIMIT 1", angie);
    const target = row.station_id === stnId('CH') ? stnId('HM') : stnId('CH');
    assert.equal((await api('PATCH', `/api/schedule/${row.id}`, { station_id: target })).status, 200);
    // Throw away the second half of the month, then regenerate without clearing
    h.db.prepare("DELETE FROM schedule_assignments WHERE date >= '2027-04-16' AND date LIKE '2027-04%'").run();
    const kept = one<{ n: number }>("SELECT count(*) n FROM schedule_assignments WHERE date LIKE '2027-04%'").n;
    const r = await api('POST', '/api/schedule/generate', { month: '2027-04', clear: false });
    assert.equal(r.status, 200);
    assert.equal(r.json.kept, kept);
    assert.equal(r.json.skipped, 0);
    assert.ok(r.json.inserted > 100, `only ${r.json.inserted} rows refilled`);
    assert.equal(one<{ station_id: number }>('SELECT station_id FROM schedule_assignments WHERE id = ?', row.id).station_id, target);
    const am = amShift();
    for (let d = 1; d <= 30; d++) {
      const date = `2027-04-${String(d).padStart(2, '0')}`;
      assert.ok(one('SELECT id FROM schedule_assignments WHERE date = ? AND shift_id = ?', date, am), `no AM coverage on ${date}`);
    }
  });
});

describe('desktop safety', () => {
  it('server only listens on the loopback interface', async () => {
    const mod = await import('../src/index.js');
    const s = mod.startServer() as unknown as Server;
    await new Promise(r => s.once('listening', r));
    const addr = (s.address() as AddressInfo).address;
    s.close();
    assert.ok(['127.0.0.1', '::1'].includes(addr), `bound to ${addr}`);
  });

  it('other websites cannot call the API (CORS)', async () => {
    const r = await fetch(base + '/api/employees', { method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST' } });
    assert.notEqual(r.headers.get('access-control-allow-origin'), '*');
  });
});
