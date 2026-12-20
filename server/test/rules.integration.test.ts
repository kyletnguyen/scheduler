/**
 * Rules registry (server/src/rules/registry.ts) and GET /api/rules, against a temp copy of
 * the seed DB: every rule is described and cites tests that exist, the core rules hold on a
 * generated month, and introduced violations are reported with the right date and person.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, dow, monthDates, type Harness } from './harness.js';
import { RULES } from '../src/rules/registry.js';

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
const stnId = (abbr: string) => one<{ id: number }>('SELECT id FROM stations WHERE abbr = ?', abbr).id;
const amShift = () => one<{ id: number }>("SELECT id FROM shifts WHERE name = 'AM'").id;
const rulesFor = async (month: string) => {
  const r = await api('GET', `/api/rules?month=${month}`);
  assert.equal(r.status, 200);
  return new Map<string, any>(r.json.rules.map((x: any) => [x.id, x]));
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

// ─── Test titles in server/test, to check the registry's citations ───

/** it('...') titles in every test file; template titles become patterns. */
function testTitles(): { literal: Set<string>; templates: { re: RegExp; file: string }[] } {
  const literal = new Set<string>();
  const templates: { re: RegExp; file: string }[] = [];
  const dir = __dirname;
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.test.ts'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const re = /\bit\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
    for (let m; (m = re.exec(src));) {
      const raw = m[2].replace(/\\(['"`\\])/g, '$1');
      if (m[1] === '`' && raw.includes('${')) {
        const pattern = raw.split(/\$\{[^}]*\}/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.+)');
        templates.push({ re: new RegExp(`^${pattern}$`), file: src });
      } else literal.add(raw);
    }
  }
  return { literal, templates };
}

describe('rules registry', () => {
  it('every rule has an id, a plain-language title, a category and who enforces it', () => {
    const ids = new Set<string>();
    const categories = ['Coverage', 'Pairing', 'Weekends', 'Supervisors', 'Time off', 'Hours', 'Preferences', 'Manual edits', 'Security'];
    const ctx = h.context();
    for (const r of RULES) {
      assert.ok(r.id && !ids.has(r.id), `duplicate or empty id ${r.id}`);
      ids.add(r.id);
      const title = typeof r.title === 'function' ? r.title({ ctx }) : r.title;
      assert.ok(title.trim().length > 10, `${r.id}: title`);
      assert.ok(r.description.trim().length > 0, `${r.id}: description`);
      assert.ok(categories.includes(r.category), `${r.id}: category ${r.category}`);
      assert.ok(r.enforcedBy.length > 0, `${r.id}: enforcedBy`);
      for (const e of r.enforcedBy) assert.ok(['generator', 'manual-edit check', 'warning'].includes(e), `${r.id}: ${e}`);
      assert.ok(r.tests.length > 0, `${r.id}: tests`);
    }
    assert.ok(RULES.length >= 20, `only ${RULES.length} rules`);
  });

  it('every test a rule cites exists in server/test', () => {
    const { literal, templates } = testTitles();
    const missing: string[] = [];
    for (const r of RULES) for (const t of r.tests) {
      if (literal.has(t)) continue;
      // A template title like `never: ${rule}` counts when the filled-in part is a literal in that file
      const hit = templates.some(({ re, file }) => {
        const m = re.exec(t);
        return !!m && m.slice(1).every(part => file.includes(`'${part}'`) || file.includes(`"${part}"`));
      });
      if (!hit) missing.push(`${r.id}: "${t}"`);
    }
    assert.deepEqual(missing, []);
  });

  it('the station-minimum rule is written from the stations table', () => {
    const r = RULES.find(x => x.id === 'station-minimums')!;
    const title = typeof r.title === 'function' ? r.title({ ctx: h.context() }) : r.title;
    assert.equal(title, 'Every AM station has its minimum: Hema 1 CLS + 1 MLT, Chem 1 CLS + 1 MLT, Micro 2 CLS + 1 MLT, Blood Bank 1 CLS');
  });
});

describe('GET /api/rules on a generated month', () => {
  const MONTH = '2026-02';
  before(async () => {
    const g = await api('POST', '/api/schedule/generate', { month: MONTH, clear: true });
    assert.equal(g.status, 200);
  });

  it('returns every rule with status, violations and the policy value where one applies', async () => {
    const r = await api('GET', `/api/rules?month=${MONTH}`);
    assert.equal(r.json.month, MONTH);
    assert.equal(r.json.rules.length, RULES.length);
    for (const x of r.json.rules) {
      assert.ok(['holds', 'violated', 'not-checked'].includes(x.status), x.id);
      assert.ok(Array.isArray(x.violations) && Array.isArray(x.tests) && Array.isArray(x.enforcedBy), x.id);
      assert.equal(typeof x.title, 'string');
      if (x.policyKey) assert.ok(x.policyValue !== undefined, `${x.id}: policyValue`);
    }
    const byId = new Map<string, any>(r.json.rules.map((x: any) => [x.id, x]));
    assert.equal(byId.get('mlt-paired-weekend').policyKey, 'mlt_alone_weekend_hema_chem');
    assert.equal(byId.get('mlt-paired-weekend').policyValue, 'allowed');
    assert.equal(byId.get('supervisor-rotation').policyValue, 'every_nth');
    assert.equal(byId.get('station-preferences').status, 'not-checked');
  });

  it('every checked rule holds on a generated month', async () => {
    const rules = await rulesFor(MONTH);
    const broken = [...rules.values()].filter(x => x.status === 'violated')
      .map(x => `${x.id}: ${x.violations.slice(0, 3).map((v: any) => v.detail).join('; ')}`);
    assert.deepEqual(broken, []);
    assert.ok([...rules.values()].filter(x => x.status === 'holds').length >= 18);
  });

  it('rule check: nobody marked "no weekends" works one in a generated month', async () => {
    assert.equal((await rulesFor(MONTH)).get('weekend-none').status, 'holds');
  });

  it('rule check: supervisors are at the desk unless a bench needs them', async () => {
    assert.equal((await rulesFor(MONTH)).get('supervisor-at-desk').status, 'holds');
  });

  it('full-day PTO on a scheduled day flips leave-never-scheduled to violated, with the date and person', async () => {
    const row = one<{ employee_id: number; date: string; name: string }>(
      `SELECT sa.employee_id, sa.date, e.name FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date = '${MONTH}-10' AND e.role = 'cls' ORDER BY e.id LIMIT 1`);
    const ins = h.db.prepare("INSERT INTO time_off (employee_id, date, off_type) VALUES (?, ?, 'full')").run(row.employee_id, row.date);
    try {
      const rule = (await rulesFor(MONTH)).get('leave-never-scheduled');
      assert.equal(rule.status, 'violated');
      assert.deepEqual(rule.violations.map((v: any) => [v.date, v.employee]), [[row.date, row.name]]);
    } finally {
      h.db.prepare('DELETE FROM time_off WHERE id = ?').run(ins.lastInsertRowid);
    }
    assert.equal((await rulesFor(MONTH)).get('leave-never-scheduled').status, 'holds');
  });

  it('an MLT moved alone to Hema on a weekday flips mlt-paired-weekday to violated, with the date and person', async () => {
    const d = monthDates(MONTH).find(x => dow(x) === 3)!; // a Wednesday
    const am = amShift();
    const hm = stnId('HM');
    const mlt = one<{ id: number; employee_id: number; station_id: number; name: string }>(
      `SELECT sa.id, sa.employee_id, sa.station_id, e.name FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id
       WHERE sa.date = ? AND sa.shift_id = ? AND e.role = 'mlt' AND sa.station_id IS NOT NULL ORDER BY e.id LIMIT 1`, d, am);
    // Everyone else at Hema that morning moves to the Admin desk (a direct DB edit)
    const others = h.db.prepare(
      'SELECT id, station_id FROM schedule_assignments WHERE date = ? AND shift_id = ? AND station_id = ? AND id != ?'
    ).all(d, am, hm, mlt.id) as { id: number; station_id: number }[];
    const ad = stnId('AD');
    const move = h.db.prepare('UPDATE schedule_assignments SET station_id = ? WHERE id = ?');
    try {
      for (const o of others) move.run(ad, o.id);
      move.run(hm, mlt.id);
      const rule = (await rulesFor(MONTH)).get('mlt-paired-weekday');
      assert.equal(rule.status, 'violated');
      assert.ok(rule.violations.some((v: any) => v.date === d && v.employee === mlt.name), JSON.stringify(rule.violations));
    } finally {
      for (const o of others) move.run(o.station_id, o.id);
      move.run(mlt.station_id, mlt.id);
    }
    assert.equal((await rulesFor(MONTH)).get('mlt-paired-weekday').status, 'holds');
  });

  it('a month with nothing scheduled is not-checked; month is required', async () => {
    const rules = await rulesFor('2031-07');
    assert.ok([...rules.values()].every(x => x.status === 'not-checked'));
    assert.equal((await api('GET', '/api/rules')).status, 400);
    assert.equal((await api('GET', '/api/rules?month=2026-13')).status, 400);
  });
});
