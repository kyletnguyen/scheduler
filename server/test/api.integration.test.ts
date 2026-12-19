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

  it('stores an email address per employee', { todo: 'planned: no email column yet' }, async () => {
    const id = empId('Angie');
    const cur = (await api('GET', '/api/employees')).json.find((e: any) => e.id === id);
    const r = await api('PUT', `/api/employees/${id}`, { ...cur, email: 'angie@example.org' });
    assert.equal(r.json.email, 'angie@example.org');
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

  it('refuses to put an MLT on Blood Bank (CLS-only)', { todo: 'POST/PATCH never check role vs station' }, async () => {
    const r = await api('POST', '/api/schedule', { employee_id: empId('Nancy'), shift_id: amShift(), date: '2026-09-16', station_id: stnId('BB') });
    assert.equal(r.status, 400);
  });

  it('refuses a station the person is not qualified for', { todo: 'no qualification check on manual edits' }, async () => {
    const r = await api('POST', '/api/schedule', { employee_id: empId('Julie'), shift_id: amShift(), date: '2026-09-17', station_id: stnId('BB') });
    assert.equal(r.status, 400);
  });

  it('PATCH (move to another station) enforces role and qualification', { todo: 'PATCH accepts any station id' }, async () => {
    const c = await api('POST', '/api/schedule', { employee_id: empId('Heather'), shift_id: amShift(), date: '2026-09-18', station_id: stnId('CH') });
    const r = await api('PATCH', `/api/schedule/${c.json.id}`, { station_id: stnId('BB') });
    assert.equal(r.status, 400);
  });

  it('refuses a blocked weekday', { todo: 'manual POST ignores blocked_day rules' }, async () => {
    const id = empId('Khin'); // weekend-only (Mon–Fri blocked)
    const d = '2026-09-22';
    assert.ok(dow(d) >= 1 && dow(d) <= 5);
    const r = await api('POST', '/api/schedule', { employee_id: id, shift_id: amShift(), date: d, station_id: stnId('MC') });
    assert.equal(r.status, 409);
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

  it('PTO added after a schedule exists is flagged by warnings', { todo: 'time-off POST leaves the assignment in place and analyzeSchedule never checks it' }, async () => {
    const row = one<{ employee_id: number; date: string }>(
      "SELECT sa.employee_id, sa.date FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id WHERE sa.date = '2026-12-08' AND e.role = 'cls' LIMIT 1");
    await api('POST', '/api/time-off', { employee_id: row.employee_id, dates: [row.date], off_type: 'full' });
    const w = await api('GET', '/api/schedule/warnings?month=2026-12');
    const name = one<{ name: string }>('SELECT name FROM employees WHERE id = ?', row.employee_id).name;
    assert.ok(w.json.warnings.some((x: string) => x.includes(name) && x.includes(row.date)), `no warning for ${name} on ${row.date}`);
  });

  it('generate without clear keeps manual edits and plans around them', { todo: 'generator never reads existing assignments; collisions are silently skipped' }, async () => {
    await api('POST', '/api/schedule/generate', { month: '2027-02', clear: true });
    const a = one<{ id: number; employee_id: number }>("SELECT id, employee_id FROM schedule_assignments WHERE date = '2027-02-09' LIMIT 1");
    const other = (await api('GET', '/api/stations')).json.find((s: any) => s.abbr === 'AD');
    await api('PATCH', `/api/schedule/${a.id}`, { station_id: other.id }); // a manual edit
    const r = await api('POST', '/api/schedule/generate', { month: '2027-02', clear: false });
    assert.equal(r.json.skipped, 0, `${r.json.skipped} generated rows collided with existing ones and were dropped`);
  });
});

describe('desktop safety', () => {
  it('server only listens on the loopback interface', { todo: 'app.listen(PORT) binds every interface; reachable from the network' }, async () => {
    const mod = await import('../src/index.js');
    const s = mod.startServer() as unknown as Server;
    await new Promise(r => s.once('listening', r));
    const addr = (s.address() as AddressInfo).address;
    s.close();
    assert.ok(['127.0.0.1', '::1'].includes(addr), `bound to ${addr}`);
  });

  it('other websites cannot call the API (CORS)', { todo: 'cors() allows every origin, so any page in the browser can call /api/reset-seed' }, async () => {
    const r = await fetch(base + '/api/employees', { method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST' } });
    assert.notEqual(r.headers.get('access-control-allow-origin'), '*');
  });
});
