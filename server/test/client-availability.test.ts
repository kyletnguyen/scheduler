/**
 * The Assign Shift dialog's availability / station rules and the Stations page's
 * "Total staff" numbers are pure client helpers (client/src/utils/availability.ts,
 * assignErrors.ts, stationNeeds.ts). These tests run them on the real seed data — in the
 * shapes the UI receives from the API — and check they agree with the server:
 *  - who is unavailable on a day, and why;
 *  - which stations a person may be placed at (mirrors the server's 400 rules exactly);
 *  - the default station (highest-share bench station they're eligible for);
 *  - the POST /api/schedule error messages the dialog turns into plain language;
 *  - stationNeeds = the N in the engine's own "<Station> needs N staff" warnings.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, dow, type Harness } from './harness.js';
import type * as AvailabilityModule from '../../client/src/utils/availability.js';
import type * as AssignErrorsModule from '../../client/src/utils/assignErrors.js';
import type * as StationNeedsModule from '../../client/src/utils/stationNeeds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let h: Harness;
let server: Server;
let base = '';
let av: typeof AvailabilityModule;
let ae: typeof AssignErrorsModule;
let sn: typeof StationNeedsModule;

// Shapes as the UI gets them from the API
let employees: any[] = [];
let stations: any[] = [];
let shifts: { id: number; name: string }[] = [];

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
const emp = (name: string) => {
  const e = employees.find(x => x.name === name);
  assert.ok(e, `seed employee ${name}`);
  return e;
};
const stn = (name: string) => {
  const s = stations.find(x => x.name === name);
  assert.ok(s, `seed station ${name}`);
  return s;
};
const shiftId = (name: string) => shifts.find(s => s.name === name)!.id;
const AM = () => shiftId('AM');

/** Create via the API, returning the created assignment id (asserting 201). */
const assign = async (body: Record<string, unknown>) => {
  const r = await api('POST', '/api/schedule', body);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.id as number;
};
const unassign = async (id: number) => assert.equal((await api('DELETE', `/api/schedule/${id}`)).status, 204);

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

  av = await import('../../client/src/utils/availability.js');
  ae = await import('../../client/src/utils/assignErrors.js');
  sn = await import('../../client/src/utils/stationNeeds.js');

  employees = (await api('GET', '/api/employees')).json;
  stations = (await api('GET', '/api/stations')).json;
  shifts = (await api('GET', '/api/shifts')).json;
  assert.ok(employees.length > 10 && stations.length >= 5 && shifts.length === 3);
});
after(() => server?.close());

// ─── Availability ───

describe('availability: who can work a day', () => {
  const THU = '2026-12-24';
  const SAT = '2026-12-26';

  it('formats the dialog date human-readably', () => {
    assert.equal(av.formatDayLabel(THU), 'Thu Dec 24');
    assert.equal(av.formatDayLabel('2027-01-01'), 'Fri Jan 1');
  });

  it('weekend-only per-diems (Mitzi, Khin, Dennis) are unavailable on a weekday, with the reason', () => {
    assert.equal(dow(THU), 4);
    for (const name of ['Mitzi', 'Khin', 'Dennis']) {
      const a = av.employeeAvailability(emp(name), THU, [], []);
      assert.equal(a.available, false, name);
      assert.deepEqual(a.reasons, ['blocked Thursdays'], name);
      assert.equal(a.overridable, true, `${name}: a blocked day can be assigned anyway`);
      assert.equal(a.blocks[0].sentence, `${name} doesn't work Thursdays.`);
      // ...and free on the weekend
      assert.equal(av.employeeAvailability(emp(name), SAT, [], []).available, true, `${name} on Saturday`);
    }
    // A Mon–Fri regular is available on the same Thursday
    assert.equal(av.employeeAvailability(emp('Angie'), THU, [], []).available, true);
  });

  it('someone on full-day PTO is unavailable ("on PTO", not overridable); partial PTO is only a note', async () => {
    const angie = emp('Angie');
    const created = await api('POST', '/api/time-off', { employee_id: angie.id, dates: [THU], off_type: 'full' });
    assert.equal(created.status, 201);
    try {
      const timeOff = (await api('GET', '/api/time-off?month=2026-12')).json;
      const a = av.employeeAvailability(angie, THU, timeOff, []);
      assert.equal(a.available, false);
      assert.deepEqual(a.reasons, ['on PTO']);
      assert.equal(a.overridable, false, 'the server refuses PTO days even with force');
      // Others are unaffected by Angie's PTO
      assert.equal(av.employeeAvailability(emp('Janelle'), THU, timeOff, []).available, true);
    } finally {
      for (const t of created.json.entries) await api('DELETE', `/api/time-off/${t.id}`);
    }

    // Seed: Randy has a partial day (09:00–13:00) on 2026-04-07 — still schedulable
    const seedTimeOff = (await api('GET', '/api/time-off?month=2026-04')).json;
    const r = av.employeeAvailability(emp('Randy'), '2026-04-07', seedTimeOff, []);
    assert.equal(r.available, true);
    assert.deepEqual(r.notes, ['partial PTO 09:00–13:00']);
  });

  it('someone already scheduled that day shows where ("already on C")', async () => {
    const id = await assign({ employee_id: emp('Angie').id, shift_id: AM(), date: THU, station_id: stn('Chemistry').id });
    try {
      const schedule = (await api('GET', '/api/schedule?month=2026-12')).json;
      const a = av.employeeAvailability(emp('Angie'), THU, [], schedule, { stations });
      assert.equal(a.available, false);
      assert.deepEqual(a.reasons, ['already on C']);
      assert.equal(a.overridable, false);
    } finally {
      await unassign(id);
    }
  });

  it('weekend_availability "none" (Shana) is unavailable on weekends only', () => {
    assert.deepEqual(av.employeeAvailability(emp('Shana'), SAT, [], []).reasons, ["doesn't work weekends"]);
    assert.equal(av.employeeAvailability(emp('Shana'), THU, [], []).available, true);
  });

  it('ranks the staff list: available AM staff first, other shifts next, overridable, then hard-blocked', () => {
    const ranked = av.rankCandidates(employees, { date: THU, shiftName: 'AM', timeOff: [], assignments: [], stations });
    const order = ['available', 'other_shift', 'override', 'blocked'];
    for (let i = 1; i < ranked.length; i++) {
      assert.ok(order.indexOf(ranked[i - 1].group) <= order.indexOf(ranked[i].group), 'groups are contiguous and ordered');
    }
    const group = (g: string) => ranked.filter(c => c.group === g).map(c => c.employee.name);
    for (const name of group('available')) {
      const e = emp(name);
      assert.ok(e.default_shift === 'am' || e.default_shift === 'floater', `${name} (${e.default_shift}) is not AM staff`);
    }
    for (const name of ['John', 'Niko', 'Michael', 'Denise', 'Jenissa', 'Leo']) assert.ok(group('other_shift').includes(name), name);
    assert.deepEqual(group('override').sort(), ['Dennis', 'Khin', 'Mitzi']);
    assert.equal(ranked.find(c => c.employee.name === 'Mitzi')!.label, 'blocked Thursdays');
    assert.equal(ranked.find(c => c.employee.name === 'John')!.label, 'PM staff');
  });
});

// ─── Stations ───

describe('availability: station eligibility and default station', () => {
  it('an MLT (Nancy) is not eligible for Blood Bank: "CLS only"', () => {
    const e = av.stationEligibilityFor(emp('Nancy'), stations, stn('Blood Bank').id)!;
    assert.equal(e.eligible, false);
    assert.equal(e.reasons[0], 'CLS only');
    assert.match(av.stationOptionLabel(e), /^Blood Bank — CLS only/);
    // Even an MLT qualified for every bench station (Niko) can't work Blood Bank
    const niko = av.stationEligibilityFor(emp('Niko'), stations, stn('Blood Bank').id)!;
    assert.deepEqual(niko.reasons, ['CLS only']);
    assert.equal(av.stationOptionLabel(niko), 'Blood Bank — CLS only');
  });

  it('flags stations a person is not qualified for', () => {
    const julie = av.stationEligibility(emp('Julie'), stations); // CLS, Microbiology only
    const by = (name: string) => julie.find(x => x.station.name === name)!;
    assert.equal(by('Microbiology').eligible, true);
    for (const name of ['Chemistry', 'Hematology/UA', 'Blood Bank', 'Admin']) {
      assert.deepEqual(by(name).reasons, ['not qualified'], name);
      assert.equal(av.stationOptionLabel(by(name)), `${name} — not qualified`);
    }
  });

  it('every employee × station eligibility matches what the server accepts (force: true, free day)', async () => {
    const date = '2027-02-10'; // no seed PTO, no assignments (harness clears them)
    const mismatches: string[] = [];
    for (const e of employees) {
      for (const el of av.stationEligibility(e, stations)) {
        const r = await api('POST', '/api/schedule', { employee_id: e.id, shift_id: AM(), date, station_id: el.station.id, force: true });
        if (r.status === 201) await unassign(r.json.id);
        const accepted = r.status === 201;
        if (accepted !== el.eligible) mismatches.push(`${e.name} @ ${el.station.name}: client ${el.eligible ? 'eligible' : el.reasons.join('/')}, server ${r.status} ${JSON.stringify(r.json?.error ?? '')}`);
        if (!accepted) assert.equal(r.status, 400, `${e.name} @ ${el.station.name}`);
      }
    }
    assert.deepEqual(mismatches, []);
  });

  it('defaults to the highest-share qualified bench station (Admin desk excluded)', () => {
    const name = (id: number | null) => stations.find(s => s.id === id)?.name ?? null;
    const def = (who: string) => name(av.defaultStationId(emp(who), stations));
    assert.equal(def('Mitzi'), 'Microbiology');
    assert.equal(def('Vannie'), 'Microbiology');   // MC 70 / HM 10 / BB 10 / CH 10
    assert.equal(def('Shana'), 'Hematology/UA');   // AD 70 is the desk; bench HM 20 > MC 10
    assert.equal(def('Jethro'), 'Hematology/UA');  // supervisor: AD + HM → bench HM
    assert.equal(def('Randy'), 'Blood Bank');      // BB 34 / CH 33 / MC 33
    assert.equal(def('Gaby'), 'Hematology/UA');    // HM 50 / CH 50 tie → priority 1
    assert.equal(def('Nancy'), 'Microbiology');

    // Independently for everyone: the default is an eligible bench station with the max weight
    const ctx = h.context();
    for (const e of employees) {
      const id = av.defaultStationId(e, stations);
      const bench = ctx.quals.filter(q => q.employee_id === e.id && q.station_id !== ctx.adminStationId)
        .filter(q => av.stationEligibilityFor(e, stations, q.station_id)!.eligible);
      if (bench.length === 0) continue;
      const max = Math.max(...bench.map(q => q.weight));
      const chosen = bench.find(q => q.station_id === id);
      assert.ok(chosen, `${e.name}: default ${name(id)} is not one of their bench stations`);
      assert.equal(chosen!.weight, max, `${e.name}: default ${name(id)} is not their highest-share station`);
    }
  });
});

// ─── POST /api/schedule errors → plain language ───

describe('assign errors: server messages the dialog explains', () => {
  const THU = '2026-12-24';

  it('409 blocked day: exact message format, plain "Mitzi doesn\'t work Thursdays." and Assign anyway works', async () => {
    const body = { employee_id: emp('Mitzi').id, shift_id: AM(), date: THU, station_id: stn('Microbiology').id };
    const r = await api('POST', '/api/schedule', body);
    assert.equal(r.status, 409);
    // The dialog parses this text — if the server wording changes, this must change with it
    assert.equal(r.json.error, 'Employee does not work Thursdays (blocked day) — pass force: true to override');
    const x = ae.explainAssignError(r.status, r.json.error, { employeeName: 'Mitzi' });
    assert.deepEqual(x, { kind: 'blocked_day', message: "Mitzi doesn't work Thursdays.", overridable: true });
    // The client predicted the same thing before sending
    assert.equal(av.employeeAvailability(emp('Mitzi'), THU, [], []).blocks[0].sentence, x.message);
    // "Assign anyway" resends with force: true
    await unassign(await assign({ ...body, force: true }));
  });

  it('409 adjacent weekend: recognised, overridable, and predicted by the client', async () => {
    const mitzi = emp('Mitzi');
    const first = await assign({ employee_id: mitzi.id, shift_id: AM(), date: '2026-12-19', station_id: stn('Microbiology').id });
    try {
      const body = { employee_id: mitzi.id, shift_id: AM(), date: '2026-12-26', station_id: stn('Microbiology').id };
      const r = await api('POST', '/api/schedule', body);
      assert.equal(r.status, 409);
      assert.match(r.json.error, /consecutive weekend/);
      const x = ae.explainAssignError(r.status, r.json.error, { employeeName: 'Mitzi' });
      assert.equal(x.kind, 'adjacent_weekend');
      assert.equal(x.overridable, true);
      const schedule = (await api('GET', '/api/schedule?month=2026-12')).json;
      const a = av.employeeAvailability(mitzi, '2026-12-26', [], schedule, { stations });
      assert.deepEqual(a.reasons, ['works the weekend before']);
      assert.equal(a.overridable, true);
      await unassign(await assign({ ...body, force: true }));
    } finally {
      await unassign(first);
    }
  });

  it('409 custom block: recognised and overridable', async () => {
    const julie = emp('Julie');
    const ins = h.db.prepare("INSERT INTO employee_constraints (employee_id, rule_type, rule_value) VALUES (?, 'custom_block', ?)")
      .run(julie.id, JSON.stringify({ start: '2026-12-21', end: '2026-12-31' }));
    try {
      const r = await api('POST', '/api/schedule', { employee_id: julie.id, shift_id: AM(), date: THU, station_id: stn('Microbiology').id });
      assert.equal(r.status, 409);
      assert.equal(r.json.error, 'Employee is blocked 2026-12-21 to 2026-12-31 — pass force: true to override');
      assert.deepEqual(ae.explainAssignError(r.status, r.json.error, { employeeName: 'Julie' }),
        { kind: 'custom_block', message: 'Julie is blocked off Dec 21–Dec 31.', overridable: true });
      const withRule = { ...julie, constraints: [...julie.constraints, { rule_type: 'custom_block', rule_value: JSON.stringify({ start: '2026-12-21', end: '2026-12-31' }) }] };
      assert.deepEqual(av.employeeAvailability(withRule, THU, [], []).reasons, ['blocked Dec 21–Dec 31']);
    } finally {
      h.db.prepare('DELETE FROM employee_constraints WHERE id = ?').run(ins.lastInsertRowid);
    }
  });

  it('PTO and double-booking are 409 but force does not help: not overridable', async () => {
    const angie = emp('Angie');
    const pto = await api('POST', '/api/time-off', { employee_id: angie.id, dates: [THU], off_type: 'full' });
    try {
      for (const force of [false, true]) {
        const r = await api('POST', '/api/schedule', { employee_id: angie.id, shift_id: AM(), date: THU, force });
        assert.equal(r.status, 409);
        assert.equal(r.json.error, 'Employee is on full-day PTO this date');
        const x = ae.explainAssignError(r.status, r.json.error, { employeeName: 'Angie' });
        assert.equal(x.kind, 'pto');
        assert.equal(x.overridable, false);
      }
    } finally {
      for (const t of pto.json.entries) await api('DELETE', `/api/time-off/${t.id}`);
    }
    const id = await assign({ employee_id: angie.id, shift_id: AM(), date: THU, station_id: stn('Chemistry').id });
    try {
      for (const force of [false, true]) {
        const r = await api('POST', '/api/schedule', { employee_id: angie.id, shift_id: AM(), date: THU, force });
        assert.equal(r.status, 409);
        assert.equal(r.json.error, 'Employee already assigned on this date');
        assert.equal(ae.explainAssignError(r.status, r.json.error, { employeeName: 'Angie' }).kind, 'duplicate');
      }
    } finally {
      await unassign(id);
    }
  });

  it('400 role / qualification rules are hard: plain reason, no override, force still refused', async () => {
    // Niko is an MLT qualified for every bench station, so the role rule is what refuses him
    const niko = emp('Niko');
    for (const force of [false, true]) {
      const r = await api('POST', '/api/schedule', { employee_id: niko.id, shift_id: AM(), date: THU, station_id: stn('Blood Bank').id, force });
      assert.equal(r.status, 400);
      assert.equal(r.json.error, "Blood Bank is CLS-only — an MLT can't be assigned there");
      assert.deepEqual(ae.explainAssignError(r.status, r.json.error, { employeeName: 'Niko' }),
        { kind: 'cls_only', message: "Blood Bank is CLS only — Niko is an MLT and can't work there.", overridable: false });
    }
    const r = await api('POST', '/api/schedule', { employee_id: emp('Julie').id, shift_id: AM(), date: THU, station_id: stn('Chemistry').id, force: true });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'Julie is not qualified for Chemistry');
    assert.deepEqual(ae.explainAssignError(r.status, r.json.error, { employeeName: 'Julie' }),
      { kind: 'not_qualified', message: "Julie isn't qualified for Chemistry.", overridable: false });
  });
});

// ─── Stations page: Total staff ───

describe('stationNeeds: the Stations page total matches the engine warnings', () => {
  const NEEDS = /^(CRITICAL|INFO): (.+) needs (\d+) staff but only \d+ assigned on (\d{4}-\d{2}-\d{2}) \((AM|PM|Night)\)$/;

  it('seed totals: Micro AM 3 (2 CLS + 1 MLT), Hema AM 2, Chem AM 2, Blood Bank AM 1', () => {
    assert.equal(sn.stationNeeds(stn('Microbiology'), 'am').label, '3 (2 CLS + 1 MLT)');
    assert.equal(sn.stationNeeds(stn('Hematology/UA'), 'am').total, 2);
    assert.equal(sn.stationNeeds(stn('Chemistry'), 'am').total, 2);
    assert.equal(sn.stationNeeds(stn('Blood Bank'), 'am').label, '1 (1 CLS)');
  });

  it('every seed station, every shift: total = N in "<Station> needs N staff" from the engine', async () => {
    // One person per shift on a weekday with no station: every bench station is then short on
    // every shift, so the engine writes a "needs N staff" line for each (station, shift).
    const date = '2027-03-10';
    const people = [['AM', 'Angie'], ['PM', 'John'], ['Night', 'Denise']] as const;
    const ins = h.db.prepare('INSERT INTO schedule_assignments (employee_id, shift_id, date, station_id) VALUES (?, ?, ?, NULL)');
    const ids = people.map(([s, who]) => Number(ins.run(emp(who).id, shiftId(s), date).lastInsertRowid));
    try {
      const { json } = await api('GET', '/api/schedule/warnings?month=2027-03');
      const seen = new Map<string, number>();
      for (const w of json.warnings as string[]) {
        const m = w.match(NEEDS);
        if (m && m[4] === date) seen.set(`${m[2]}|${m[5]}`, Number(m[3]));
      }
      const bench = stations.filter(s => s.name !== 'Admin');
      assert.ok(bench.length >= 4);
      for (const s of bench) {
        for (const shift of ['AM', 'PM', 'Night']) {
          assert.equal(seen.get(`${s.name}|${shift}`), sn.stationNeeds(s, shift).total, `${s.name} ${shift}`);
        }
      }
    } finally {
      for (const id of ids) h.db.prepare('DELETE FROM schedule_assignments WHERE id = ?').run(id);
    }
  });

  it('cross-checks a generated month: every "needs N staff" warning matches stationNeeds', () => {
    const byName = new Map(stations.map(s => [s.name, s]));
    let checked = 0;
    for (const month of ['2026-12', '2027-01', '2027-02']) {
      for (const w of h.generate(month).warnings) {
        const m = w.match(NEEDS);
        if (!m) continue;
        const s = byName.get(m[2]);
        assert.ok(s, `unknown station in warning: ${w}`);
        assert.equal(sn.stationNeeds(s, m[5]).total, Number(m[3]), w);
        checked++;
      }
      if (checked > 0) break;
    }
    assert.ok(checked > 0, 'expected at least one real "needs N staff" warning from the engine');
  });
});
