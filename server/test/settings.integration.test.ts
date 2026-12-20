/**
 * Lab policy settings (GET/PUT /api/settings) and their effect on the generated schedule
 * and on the day markers, against a temp copy of the seed DB.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, dow, isWeekend, monthDates, addDays, type Harness } from './harness.js';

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
const put = (key: string, value: unknown) => api('PUT', '/api/settings', { key, value });

const DEFAULTS = {
  mlt_alone_weekend_hema_chem: 'allowed',
  supervisor_weekend_rotation: 'every_nth',
  attest_pattern: 'every_other_first_full',
  holidays: ['01-01', '07-04', '12-25', 'memorial', 'labor', 'thanksgiving'],
  week_start: 'sun',
};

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

/** Saved AM assignments of a month with role and station name. */
const savedAM = (month: string) => h.db.prepare(`
  SELECT sa.employee_id, sa.date, sa.station_id, e.name, e.role, st.name AS station
  FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
  JOIN shifts s ON s.id = sa.shift_id LEFT JOIN stations st ON st.id = sa.station_id
  WHERE sa.date LIKE ? || '%' AND s.name = 'AM'`).all(month) as
  { employee_id: number; date: string; station_id: number | null; name: string; role: string; station: string | null }[];

describe('settings API', () => {
  it('GET returns every setting with its default', async () => {
    const r = await api('GET', '/api/settings');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, DEFAULTS);
  });

  it('PUT stores a value, returns the full map, and GET returns it', async () => {
    const r = await put('attest_pattern', 'none');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ...DEFAULTS, attest_pattern: 'none' });
    assert.equal((await api('GET', '/api/settings')).json.attest_pattern, 'none');
    const hol = await put('holidays', ['12-24', '12-25', 'thanksgiving', '12-25']);
    assert.deepEqual(hol.json.holidays, ['12-24', '12-25', 'thanksgiving'], 'duplicates dropped');
    // back to defaults
    await put('attest_pattern', DEFAULTS.attest_pattern);
    await put('holidays', DEFAULTS.holidays);
    assert.deepEqual((await api('GET', '/api/settings')).json, DEFAULTS);
  });

  it('rejects unknown keys and invalid values without storing anything', async () => {
    assert.equal((await put('favourite_colour', 'blue')).status, 400);
    assert.equal((await put('mlt_alone_weekend_hema_chem', 'sometimes')).status, 400);
    assert.equal((await put('supervisor_weekend_rotation', 3)).status, 400);
    assert.equal((await put('holidays', ['13-01'])).status, 400);
    assert.equal((await put('holidays', 'christmas')).status, 400);
    assert.equal((await put('week_start', 'mon')).status, 400);
    assert.equal((await api('PUT', '/api/settings', { value: 'allowed' })).status, 400);
    assert.equal((await api('PUT', '/api/settings', { key: 'attest_pattern' })).status, 400);
    assert.deepEqual((await api('GET', '/api/settings')).json, DEFAULTS);
  });
});

describe('policies change the generated schedule', () => {
  it('mlt_alone_weekend_hema_chem=not_allowed: no lone MLT at weekend Hema/Chem, or a CRITICAL warning', async () => {
    assert.equal((await put('mlt_alone_weekend_hema_chem', 'not_allowed')).status, 200);
    try {
      for (const month of ['2026-01', '2026-03', '2026-05', '2026-11']) {
        const g = await api('POST', '/api/schedule/generate', { month, clear: true });
        assert.equal(g.status, 200);
        const warnings: string[] = (await api('GET', `/api/schedule/warnings?month=${month}`)).json.warnings;
        const am = savedAM(month);
        for (const d of monthDates(month).filter(isWeekend)) {
          for (const station of ['Hematology/UA', 'Chemistry']) {
            const here = am.filter(a => a.date === d && a.station === station);
            const lone = here.filter(a => a.role === 'mlt');
            if (lone.length === 0 || here.some(a => a.role !== 'mlt')) continue;
            assert.ok(warnings.some(w => w.startsWith('CRITICAL') && w.includes(`${lone[0].name} (MLT) is at ${station} on ${d}`)),
              `${lone[0].name} is alone at ${station} on ${d} and no CRITICAL warning says so`);
          }
        }
        const rule = (await api('GET', `/api/rules?month=${month}`)).json.rules.find((r: any) => r.id === 'mlt-paired-weekend');
        assert.equal(rule.policyValue, 'not_allowed');
        assert.equal(rule.status, 'holds', JSON.stringify(rule.violations));
      }
    } finally {
      await put('mlt_alone_weekend_hema_chem', 'allowed');
    }
  });

  it('with the default ("allowed") a lone weekend MLT at Hema/Chem is not a pairing violation', async () => {
    const month = '2026-01';
    await api('POST', '/api/schedule/generate', { month, clear: true });
    const rule = (await api('GET', `/api/rules?month=${month}`)).json.rules.find((r: any) => r.id === 'mlt-paired-weekend');
    assert.equal(rule.policyValue, 'allowed');
    assert.equal(rule.status, 'holds');
  });

  it('warnings and the month view band follow the policy for a lone weekend MLT at Hema/Chem', async () => {
    const month = '2026-03';
    await api('POST', '/api/schedule/generate', { month, clear: true });
    // Find a weekend Hema/Chem station with an MLT and a CLS, then move the CLS to the Admin desk
    const am = savedAM(month);
    let target: { date: string; station: string; mlt: string } | undefined;
    for (const d of monthDates(month).filter(isWeekend)) {
      for (const station of ['Hematology/UA', 'Chemistry']) {
        const here = am.filter(a => a.date === d && a.station === station);
        const mlt = here.find(a => a.role === 'mlt');
        if (!mlt || !here.some(a => a.role !== 'mlt')) continue;
        const admin = h.db.prepare("SELECT id FROM stations WHERE name = 'Admin'").get() as { id: number };
        for (const c of here.filter(a => a.role !== 'mlt'))
          h.db.prepare('UPDATE schedule_assignments SET station_id = ? WHERE employee_id = ? AND date = ?').run(admin.id, c.employee_id, d);
        target = { date: d, station, mlt: mlt.name };
        break;
      }
      if (target) break;
    }
    if (!target) {
      // No weekend MLT at Hema/Chem this month: build one from a weekend CLS row
      const row = am.find(a => isWeekend(a.date) && a.station === 'Hematology/UA')!;
      assert.ok(row, 'expected a weekend Hematology/UA assignment to work with');
      const gaby = h.db.prepare("SELECT id FROM employees WHERE name = 'Gaby'").get() as { id: number };
      h.db.prepare('DELETE FROM schedule_assignments WHERE employee_id = ? AND date = ?').run(gaby.id, row.date);
      h.db.prepare('UPDATE schedule_assignments SET employee_id = ? WHERE employee_id = ? AND date = ?').run(gaby.id, row.employee_id, row.date);
      target = { date: row.date, station: 'Hematology/UA', mlt: 'Gaby' };
    }
    const mentions = (ws: string[]) => ws.filter(w => w.includes(target!.date) && w.includes(target!.station) && /no CLS/.test(w));

    // Default ("allowed"): no warning about it
    const allowed: string[] = (await api('GET', `/api/schedule/warnings?month=${month}`)).json.warnings;
    assert.deepEqual(mentions(allowed), [], `allowed policy should not warn: ${mentions(allowed).join(' | ')}`);

    // The month view band agrees
    const CV = await import('../../client/src/utils/coverage.js');
    const stations = h.db.prepare('SELECT * FROM stations').all() as any[];
    const people = h.db.prepare('SELECT * FROM employees WHERE is_active = 1').all() as any[];
    const rows = h.db.prepare(`SELECT sa.*, s.name AS shift_name FROM schedule_assignments sa JOIN shifts s ON s.id = sa.shift_id WHERE sa.date = ?`).all(target.date) as any[];
    const stId = stations.find(s => s.name === target!.station).id;
    const cell = (policy: 'allowed' | 'not_allowed') => CV.coverageBand({ dates: [target!.date], stations, assignments: rows, people, timeOff: [], shift: 'am', mltAloneWeekend: policy })
      .find((r: any) => r.station.id === stId)!.cells[0];
    assert.equal(cell('allowed').mltAlone, false);
    assert.equal(cell('not_allowed').mltAlone, true);

    // "not_allowed": CRITICAL warning naming the MLT
    assert.equal((await put('mlt_alone_weekend_hema_chem', 'not_allowed')).status, 200);
    try {
      const strict: string[] = (await api('GET', `/api/schedule/warnings?month=${month}`)).json.warnings;
      assert.ok(mentions(strict).some(w => w.startsWith('CRITICAL') && w.includes(`${target!.mlt} (MLT)`)),
        `expected a CRITICAL lone-MLT warning for ${target.mlt} at ${target.station} on ${target.date}`);
    } finally {
      await put('mlt_alone_weekend_hema_chem', 'allowed');
    }
  });

  it('supervisor_weekend_rotation=once_per_month: no supervisor works two weekends in a month', async () => {
    assert.equal((await put('supervisor_weekend_rotation', 'once_per_month')).status, 200);
    let uncovered = 0;
    try {
      // 5-weekend months, where every-N-th (N = 4) gives someone two weekends
      for (const month of ['2026-01', '2026-05', '2026-08', '2026-10']) {
        assert.equal((await api('POST', '/api/schedule/generate', { month, clear: true })).status, 200);
        const sups = h.db.prepare(`
          SELECT sa.employee_id, e.name, sa.date FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
          WHERE e.role = 'admin' AND sa.date LIKE ? || '%'`).all(month) as { employee_id: number; name: string; date: string }[];
        const weekends = new Map<string, Set<string>>();
        for (const s of sups.filter(s => isWeekend(s.date))) {
          const sat = dow(s.date) === 0 ? addDays(s.date, -1) : s.date;
          if (!weekends.has(s.name)) weekends.set(s.name, new Set());
          weekends.get(s.name)!.add(sat);
        }
        for (const [name, sats] of weekends) assert.ok(sats.size <= 1, `${name} works ${sats.size} weekends in ${month}: ${[...sats].join(', ')}`);
        // A weekend day left without a supervisor is flagged
        const warnings: string[] = (await api('GET', `/api/schedule/warnings?month=${month}`)).json.warnings;
        for (const d of monthDates(month).filter(isWeekend)) {
          if (sups.some(s => s.date === d)) continue;
          uncovered++;
          assert.ok(warnings.some(w => w.includes(`No supervisor is scheduled on ${d}`)), `no warning for ${d}`);
        }
        const rule = (await api('GET', `/api/rules?month=${month}`)).json.rules.find((r: any) => r.id === 'supervisor-rotation');
        assert.equal(rule.policyValue, 'once_per_month');
        assert.equal(rule.status, 'holds', JSON.stringify(rule.violations));
      }
      // With 4 supervisors and 5 weekends, the policy has to leave some weekend days uncovered
      assert.ok(uncovered > 0, 'expected a weekend day without a supervisor');
    } finally {
      await put('supervisor_weekend_rotation', 'every_nth');
    }
  });
});

describe('day markers from settings', () => {
  const markers = async (month: string) => (await api('GET', `/api/markers?month=${month}`)).json as any[];

  it('a month with no stored markers gets ATTEST on every other full weekend, and the holidays', async () => {
    // Nov 2026 starts on a Sunday: full weekends start Nov 7, 14, 21, 28 → ATTEST on the 7th and 21st
    const nov = await markers('2026-11');
    assert.deepEqual(nov.map(m => [m.date, m.kind, m.label]), [
      ['2026-11-07', 'attest', 'ATTEST'],
      ['2026-11-21', 'attest', 'ATTEST'],
      ['2026-11-26', 'holiday', 'Thanksgiving'],
    ]);
    assert.ok(nov.every(m => m.synthesized === true && m.id === null));
    const holiday = async (month: string) => (await markers(month)).filter(m => m.kind === 'holiday').map(m => [m.date, m.label]);
    assert.deepEqual(await holiday('2026-05'), [['2026-05-25', 'Memorial Day']]);
    assert.deepEqual(await holiday('2026-09'), [['2026-09-07', 'Labor Day']]);
    assert.deepEqual(await holiday('2026-07'), [['2026-07-04', 'Independence Day']]);
    assert.deepEqual(await holiday('2027-01'), [['2027-01-01', "New Year's Day"]]);
    assert.deepEqual(await holiday('2026-12'), [['2026-12-25', 'Christmas']]);
  });

  it('attest_pattern and holidays settings change what is synthesized', async () => {
    await put('attest_pattern', 'none');
    await put('holidays', ['11-11']);
    try {
      assert.deepEqual((await markers('2026-11')).map(m => [m.date, m.kind]), [['2026-11-11', 'holiday']]);
    } finally {
      await put('attest_pattern', DEFAULTS.attest_pattern);
      await put('holidays', DEFAULTS.holidays);
    }
  });

  it('stored markers override the synthesized ones', async () => {
    const stored = [{ date: '2026-11-14', kind: 'flag', label: 'Payday' }];
    assert.equal((await api('PUT', '/api/markers', { month: '2026-11', markers: stored })).status, 200);
    const got = await markers('2026-11');
    assert.deepEqual(got.map(({ date, kind, label }) => ({ date, kind, label })), stored);
    assert.ok(got.every(m => m.synthesized === false && typeof m.id === 'number'));
    // Clearing the stored markers brings the synthesized ones back
    await api('PUT', '/api/markers', { month: '2026-11', markers: [] });
    assert.equal((await markers('2026-11')).length, 3);
  });
});
