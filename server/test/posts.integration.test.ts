/**
 * Post & send integration tests: boots the real app (like api.integration.test.ts) on a
 * temp copy of the seed DB, generates December 2026, posts versions, and checks the
 * previews, .ics and .eml artifacts and the drafts folder handling.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, addDays, monthDates, type Harness } from './harness.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONTH = '2026-12';
let h: Harness;
let server: Server;
let base = '';
let outRoot = '';

const api = async (method: string, url: string, body?: unknown) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json, text, headers: res.headers };
};
const all = <T = any>(sql: string, ...p: unknown[]) => h.db.prepare(sql).all(...p) as T[];
const one = <T = any>(sql: string, ...p: unknown[]) => h.db.prepare(sql).get(...p) as T;

// ─── .ics / MIME helpers ───
const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');
function events(ics: string): Record<string, string>[] {
  const blocks = unfold(ics).split('BEGIN:VEVENT\r\n').slice(1).map(b => b.split('END:VEVENT')[0]);
  return blocks.map(b => {
    const ev: Record<string, string> = {};
    for (const line of b.split('\r\n').filter(Boolean)) {
      const i = line.indexOf(':');
      ev[line.slice(0, i).split(';')[0]] = line.slice(i + 1);
    }
    return ev;
  });
}
const icsLocal = (date: string, time: string) => `${date.replace(/-/g, '')}T${time.replace(':', '')}00`;
function assertWellFormedIcs(ics: string) {
  assert.ok(ics.endsWith('\r\n'));
  assert.ok(!/[^\r]\n/.test(ics) && !/\r[^\n]/.test(ics), 'bare LF or CR in .ics');
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line > 75 octets: ${line}`);
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:/);
  assert.match(ics, /\r\nMETHOD:PUBLISH\r\n/);
}
function mimePart(eml: string, contentType: string): { headers: string; body: string } {
  const idx = eml.indexOf(`Content-Type: ${contentType}`);
  assert.ok(idx >= 0, `no ${contentType} part`);
  const rest = eml.slice(idx);
  const sep = rest.indexOf('\r\n\r\n');
  const headers = rest.slice(0, sep);
  const body = rest.slice(sep + 4, rest.indexOf('\r\n--', sep));
  return { headers, body: /base64/i.test(headers) ? Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8') : body };
}

// ─── Fixture ───
let person: { id: number; name: string; email: string };
let noEmail: { id: number; name: string };
let night: { employee_id: number; date: string };
let ptoDate = '';
let removed: { id: number; date: string; shift_name: string } = null as any;
let nightShift: { start_time: string; end_time: string };
let v1: any;
let v2: any;
let v1PreviewHtml = '';

before(async () => {
  h = await createHarness();
  process.env.ELECTRON = '1';
  process.env.PORT = '0';
  process.env.SCHEDULER_MIGRATIONS_PATH = path.join(__dirname, '..', 'src', 'db', 'migrations');
  process.env.SCHEDULER_CLIENT_PATH = path.join(__dirname, '..', '..', 'client', 'dist');
  const mod = await import('../src/index.js');
  server = mod.startServer() as unknown as Server;
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // employees.email arrives in migration 004 on another branch; add it here if absent.
  const cols = all<{ name: string }>('PRAGMA table_info(employees)').map(c => c.name);
  if (!cols.includes('email')) h.db.exec('ALTER TABLE employees ADD COLUMN email TEXT');

  const gen = await api('POST', '/api/schedule/generate', { month: MONTH, clear: true });
  assert.equal(gen.status, 200);

  nightShift = one("SELECT start_time, end_time FROM shifts WHERE name = 'Night'");
  // The AM person with the most stationed shifts this month
  const p = one<{ id: number; name: string }>(`
    SELECT e.id, e.name FROM schedule_assignments sa JOIN employees e ON e.id = sa.employee_id JOIN shifts s ON s.id = sa.shift_id
    WHERE sa.date LIKE '${MONTH}%' AND s.name = 'AM' AND sa.station_id IS NOT NULL AND e.is_active = 1
    GROUP BY e.id ORDER BY count(*) DESC, e.id LIMIT 1`);
  person = { ...p, email: `${p.name.toLowerCase().replace(/\W+/g, '')}@example.org` };
  for (const e of all<{ id: number; name: string }>('SELECT id, name FROM employees WHERE is_active = 1')) {
    h.db.prepare('UPDATE employees SET email = ? WHERE id = ?').run(`${e.name.toLowerCase().replace(/\W+/g, '')}@example.org`, e.id);
  }
  noEmail = one('SELECT id, name FROM employees WHERE is_active = 1 AND id != ? ORDER BY id DESC LIMIT 1', person.id);
  h.db.prepare('UPDATE employees SET email = NULL WHERE id = ?').run(noEmail.id);

  // A full-day PTO on a day the person is not working
  const worked = new Set(all<{ date: string }>('SELECT date FROM schedule_assignments WHERE employee_id = ?', person.id).map(r => r.date));
  ptoDate = monthDates(MONTH).find(d => !worked.has(d))!;
  h.db.prepare("INSERT INTO time_off (employee_id, date, off_type) VALUES (?, ?, 'full')").run(person.id, ptoDate);

  night = one(`SELECT sa.employee_id, sa.date FROM schedule_assignments sa JOIN shifts s ON s.id = sa.shift_id
               WHERE s.name = 'Night' AND sa.date LIKE '${MONTH}%' ORDER BY sa.date LIMIT 1`);
  assert.ok(night, 'expected at least one Night shift in the generated month');

  outRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-drafts-'));
});
after(() => {
  server?.close();
  try { fs.rmSync(outRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('posting versions', () => {
  it('rejects bad initials and months', async () => {
    assert.equal((await api('POST', '/api/posts', { month: MONTH, initials: 'ABCDE' })).status, 400);
    assert.equal((await api('POST', '/api/posts', { month: MONTH, initials: 'A1' })).status, 400);
    assert.equal((await api('POST', '/api/posts', { month: '2026-13', initials: 'AB' })).status, 400);
  });

  it('v1 marks every active employee as changed', async () => {
    const r = await api('POST', '/api/posts', { month: MONTH, initials: 'ja', notes: 'Holiday coverage posted.' });
    assert.equal(r.status, 201);
    v1 = r.json;
    assert.equal(v1.version, 1);
    assert.equal(v1.initials, 'JA');
    const active = all<{ id: number }>('SELECT id FROM employees WHERE is_active = 1').map(e => e.id).sort((a, b) => a - b);
    assert.deepEqual(v1.changedEmployeeIds, active);
    const list = await api('GET', `/api/posts?month=${MONTH}`);
    assert.equal(list.json.length, 1);
    assert.equal(list.json[0].snapshot, undefined, 'list must not include the snapshot');
    v1PreviewHtml = (await api('GET', `/api/posts/${v1.id}/preview/${person.id}`)).json.html;
  });

  it('after editing one assignment, status and v2 report only that person', async () => {
    removed = one(`SELECT sa.id, sa.date, s.name AS shift_name FROM schedule_assignments sa JOIN shifts s ON s.id = sa.shift_id
                   WHERE sa.employee_id = ? AND sa.date LIKE '${MONTH}%' ORDER BY sa.date LIMIT 1`, person.id);
    assert.equal((await api('DELETE', `/api/schedule/${removed.id}`)).status, 204);

    const st = await api('GET', `/api/posts/status?month=${MONTH}`);
    assert.equal(st.json.latest.version, 1);
    assert.equal(st.json.nextVersion, 2);
    assert.deepEqual(st.json.changedSinceLatest, [person.id]);

    const r = await api('POST', '/api/posts', { month: MONTH, initials: 'AB' });
    assert.equal(r.status, 201);
    v2 = r.json;
    assert.equal(v2.version, 2);
    assert.deepEqual(v2.changedEmployeeIds, [person.id]);
  });

  it('v1 is frozen: later edits do not change its preview', async () => {
    const again = await api('GET', `/api/posts/${v1.id}/preview/${person.id}`);
    assert.equal(again.json.html, v1PreviewHtml);
    const v2p = await api('GET', `/api/posts/${v2.id}/preview/${person.id}`);
    assert.notEqual(v2p.json.html, v1PreviewHtml);
  });

  it('preview has subject, html and text with the posted line and day rows', async () => {
    const r = await api('GET', `/api/posts/${v1.id}/preview/${person.id}?kind=full`);
    assert.equal(r.status, 200);
    const shifts = one<{ n: number }>("SELECT count(*) n FROM schedule_assignments WHERE employee_id = ? AND date LIKE ?", person.id, `${MONTH}%`).n + 1; // +1: removed after v1
    assert.match(r.json.subject, new RegExp(`^Your December 2026 schedule — ${shifts} shifts?, posted \\d\\d/\\d\\d$`));
    assert.match(r.json.html, /Posted \d\d\/\d\d\/2026 · JA · v1/);
    assert.match(r.json.text, /Tue Dec 1 /);
    assert.match(r.json.html, /Holiday coverage posted\./);
    assert.equal((await api('GET', `/api/posts/${v1.id}/preview/${person.id}?kind=bogus`)).status, 400);
  });

  it('changes preview shows only Was → Now for the edited day', async () => {
    const r = await api('GET', `/api/posts/${v2.id}/preview/${person.id}?kind=changes`);
    assert.equal(r.json.changes, 1);
    const [, m, d] = removed.date.split('-').map(Number);
    assert.match(r.json.subject, new RegExp(`^Schedule change: \\w{3} Dec ${d} — now off$`));
    assert.equal(m, 12);
    assert.match(r.json.html, /Was/);
    assert.match(r.json.text, /was .* → {2}now Off/);
  });

  it('recipients lists every active employee with email and changed flags', async () => {
    const r = await api('GET', `/api/posts/${v2.id}/recipients`);
    const active = one<{ n: number }>('SELECT count(*) n FROM employees WHERE is_active = 1').n;
    assert.equal(r.json.length, active);
    const me = r.json.find((x: any) => x.id === person.id);
    assert.equal(me.email, person.email);
    assert.equal(me.changed, true);
    const ne = r.json.find((x: any) => x.id === noEmail.id);
    assert.equal(ne.hasEmail, false);
    assert.equal(ne.email, null);
    assert.equal(r.json.filter((x: any) => x.changed).length, 1);
  });
});

describe('.ics', () => {
  it('one VEVENT per worked shift, none for PTO, with shift times and SEQUENCE = version', async () => {
    const r = await fetch(`${base}/api/posts/${v1.id}/ics/${person.id}`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /^text\/calendar/);
    assert.match(r.headers.get('content-disposition') ?? '', /^attachment; filename=".+\.ics"$/);
    const ics = await r.text();
    assertWellFormedIcs(ics);
    const ev = events(ics);
    const rows = all<{ date: string; shift_name: string; start_time: string; end_time: string }>(
      `SELECT sa.date, s.name AS shift_name, s.start_time, s.end_time FROM schedule_assignments sa JOIN shifts s ON s.id = sa.shift_id
       WHERE sa.employee_id = ? AND sa.date LIKE '${MONTH}%' ORDER BY sa.date`, person.id);
    assert.equal(ev.length, rows.length + 1); // + the assignment removed after v1
    const ptoStamp = ptoDate.replace(/-/g, '');
    assert.ok(!ev.some(e => e.DTSTART.includes(ptoStamp)), 'no event on PTO day');
    for (const e of ev) {
      assert.equal(e.SEQUENCE, '1');
      assert.equal(e.STATUS, 'CONFIRMED');
      assert.match(e.UID, new RegExp(`^[a-z]+-emp${person.id}-\\d{8}@lab-scheduler$`));
      assert.match(e.DTSTAMP, /^\d{8}T\d{6}Z$/);
      assert.match(e.SUMMARY, /^\S.*( – .+)?$/);
    }
    for (const row of rows) {
      const e = ev.find(x => x.UID === `${row.shift_name.toLowerCase()}-emp${person.id}-${row.date.replace(/-/g, '')}@lab-scheduler`);
      assert.ok(e, `no event for ${row.date}`);
      assert.equal(e.DTSTART, icsLocal(row.date, row.start_time));
      assert.equal(e.DTEND, icsLocal(row.date, row.end_time));
    }
    // TZID-qualified times come with a matching VTIMEZONE (or neither, for floating times)
    const tzid = unfold(ics).match(/DTSTART;TZID=([^:]+):/)?.[1];
    if (tzid) assert.ok(ics.includes(`BEGIN:VTIMEZONE\r\nTZID:${tzid}\r\n`));
  });

  it('UIDs are stable between v1 and v2 and SEQUENCE follows the version', async () => {
    const e1 = events(await (await fetch(`${base}/api/posts/${v1.id}/ics/${person.id}`)).text());
    const e2 = events(await (await fetch(`${base}/api/posts/${v2.id}/ics/${person.id}`)).text());
    const removedUid = `${removed.shift_name.toLowerCase()}-emp${person.id}-${removed.date.replace(/-/g, '')}@lab-scheduler`;
    assert.deepEqual(e2.map(e => e.UID).sort(), e1.map(e => e.UID).filter(u => u !== removedUid).sort());
    assert.ok(e2.every(e => e.SEQUENCE === '2'));
  });

  it('Night shift ends the next morning', async () => {
    const ics = await (await fetch(`${base}/api/posts/${v2.id}/ics/${night.employee_id}`)).text();
    assertWellFormedIcs(ics);
    const e = events(ics).find(x => x.UID === `night-emp${night.employee_id}-${night.date.replace(/-/g, '')}@lab-scheduler`);
    assert.ok(e);
    assert.equal(e.DTSTART, icsLocal(night.date, nightShift.start_time));
    assert.equal(e.DTEND, icsLocal(addDays(night.date, 1), nightShift.end_time));
  });

  it('changes .ics cancels the removed shift under the same UID', async () => {
    const ics = await (await fetch(`${base}/api/posts/${v2.id}/ics/${person.id}?kind=changes`)).text();
    assertWellFormedIcs(ics);
    const ev = events(ics);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].UID, `${removed.shift_name.toLowerCase()}-emp${person.id}-${removed.date.replace(/-/g, '')}@lab-scheduler`);
    assert.equal(ev[0].STATUS, 'CANCELLED');
    assert.equal(ev[0].SEQUENCE, '2');
  });
});

describe('Outlook drafts (.eml)', () => {
  it('writes one draft per person with e-mail inside outDir, skips the rest, logs to send_log', async () => {
    const outDir = path.join(outRoot, 'full');
    const r = await api('POST', `/api/posts/${v2.id}/drafts`, { kind: 'full', employeeIds: [person.id, noEmail.id], outDir });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.written.length, 1);
    assert.deepEqual(r.json.skippedNoEmail.map((x: any) => x.employeeId), [noEmail.id]);
    const w = r.json.written[0];
    assert.equal(w.employeeId, person.id);
    assert.equal(path.dirname(w.path), path.resolve(outDir));
    assert.deepEqual(fs.readdirSync(outDir), [path.basename(w.path)]);
    assert.match(w.path, /\.eml$/);

    const eml = fs.readFileSync(w.path, 'utf8');
    assert.ok(eml.startsWith('X-Unsent: 1\r\n'));
    assert.match(eml, new RegExp(`\\r\\nTo: "?[^\\r\\n]*"? <${person.email.replace('.', '\\.')}>\\r\\n`));
    assert.match(eml, /\r\nSubject: =\?UTF-8\?B\?/);
    assert.match(eml, /\r\nMIME-Version: 1\.0\r\n/);
    assert.match(eml, /Content-Type: multipart\/mixed; boundary="[^"]+"/);
    assert.match(eml, /Content-Type: multipart\/alternative; boundary="[^"]+"/);
    assert.ok(!/^From:/m.test(eml), 'no From on an unsent draft');

    const html = mimePart(eml, 'text/html').body;
    assert.match(html, new RegExp(`Hi ${person.name.split(' ')[0]}`));
    const others = all<{ name: string }>('SELECT name FROM employees WHERE id != ?', person.id).map(e => e.name).filter(n => !person.name.includes(n));
    for (const n of others) assert.ok(!new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(html), `other employee "${n}" appears in the e-mail`);
    assert.match(mimePart(eml, 'text/plain').body, /Shifts: \d+/);

    const att = mimePart(eml, 'text/calendar');
    assert.match(att.headers, /^Content-Type: text\/calendar; method=PUBLISH; charset=UTF-8; name="[^"]+\.ics"/);
    assert.match(att.headers, /Content-Disposition: attachment; filename="[^"]+\.ics"/);
    assert.match(att.headers, /Content-Transfer-Encoding: base64/);
    assertWellFormedIcs(att.body);

    const log = all('SELECT * FROM send_log WHERE post_id = ? AND employee_id = ?', v2.id, person.id);
    assert.equal(log.length, 1);
    assert.equal(log[0].channel, 'eml');
    assert.equal(log[0].kind, 'full');
    assert.equal(log[0].status, 'written');
    assert.equal(log[0].path, w.path);
    assert.equal(all('SELECT * FROM send_log WHERE employee_id = ?', noEmail.id).length, 0);

    const rec = (await api('GET', `/api/posts/${v2.id}/recipients`)).json.find((x: any) => x.id === person.id);
    assert.equal(rec.lastSent.version, 2);
    assert.equal(rec.lastSent.channel, 'eml');
  });

  it('changes drafts default to changed people only', async () => {
    const outDir = path.join(outRoot, 'changes');
    const r = await api('POST', `/api/posts/${v2.id}/drafts`, { kind: 'changes', outDir });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.written.map((x: any) => x.employeeId), [person.id]);
    const eml = fs.readFileSync(r.json.written[0].path, 'utf8');
    assert.match(mimePart(eml, 'text/calendar').body, /STATUS:CANCELLED/);
  });

  it('rejects outDir traversal or relative paths', async () => {
    for (const outDir of ['relative/dir', `${outRoot}${path.sep}..${path.sep}escape`, `${outRoot}/a/../../b`, `${outRoot}\0x`]) {
      const r = await api('POST', `/api/posts/${v2.id}/drafts`, { kind: 'full', employeeIds: [person.id], outDir });
      assert.equal(r.status, 400, `accepted outDir ${JSON.stringify(outDir)}`);
    }
    assert.ok(!fs.existsSync(path.join(path.dirname(outRoot), 'escape')));
  });

  it('sanitizes hostile employee names into a file inside outDir', async () => {
    const outDir = path.join(outRoot, 'names');
    const orig = person.name;
    h.db.prepare('UPDATE employees SET name = ? WHERE id = ?').run('..\\..\\evil/../CON:*?', person.id);
    try {
      const r = await api('POST', `/api/posts/${v2.id}/drafts`, { kind: 'full', employeeIds: [person.id], outDir });
      assert.equal(r.status, 200);
      const p = r.json.written[0].path as string;
      assert.equal(path.dirname(p), path.resolve(outDir));
      assert.ok(!/[\\/:*?"<>|]/.test(path.basename(p)), path.basename(p));
      assert.deepEqual(fs.readdirSync(outDir), [path.basename(p)]);
      assert.deepEqual(fs.readdirSync(outRoot).sort(), ['changes', 'full', 'names']);
    } finally {
      h.db.prepare('UPDATE employees SET name = ? WHERE id = ?').run(orig, person.id);
    }
  });

  it('print page renders one page per selected person and print-log records it', async () => {
    const r = await fetch(`${base}/api/posts/${v2.id}/print?employeeIds=${noEmail.id}`);
    const html = await r.text();
    assert.equal((html.match(/class="page"/g) ?? []).length, 1);
    assert.match(html, new RegExp(`Hi ${noEmail.name.split(' ')[0]}`));
    const l = await api('POST', `/api/posts/${v2.id}/print-log`, { employeeIds: [noEmail.id] });
    assert.equal(l.json.logged, 1);
    const rec = (await api('GET', `/api/posts/${v2.id}/recipients`)).json.find((x: any) => x.id === noEmail.id);
    assert.equal(rec.lastSent.channel, 'print');
  });
});

describe('day markers', () => {
  // v2.2: a month with no stored markers gets ATTEST/holiday markers synthesized from the
  // settings (covered in settings.integration). These tests are about stored markers only.
  before(async () => {
    assert.equal((await api('PUT', '/api/settings', { key: 'attest_pattern', value: 'none' })).status, 200);
    assert.equal((await api('PUT', '/api/settings', { key: 'holidays', value: [] })).status, 200);
  });

  it('round-trips a month of markers and replaces on PUT', async () => {
    const markers = [
      { date: '2026-12-05', kind: 'attest', label: 'ATTEST' },
      { date: '2026-12-11', kind: 'flag', label: 'Payday' },
      { date: '2026-12-25', kind: 'holiday', label: 'Christmas' },
    ];
    const put = await api('PUT', '/api/markers', { month: MONTH, markers });
    assert.equal(put.status, 200);
    const got = await api('GET', `/api/markers?month=${MONTH}`);
    assert.deepEqual(got.json.map(({ date, kind, label }: any) => ({ date, kind, label })), markers);

    await api('PUT', '/api/markers', { month: MONTH, markers: [markers[2]] });
    assert.equal((await api('GET', `/api/markers?month=${MONTH}`)).json.length, 1);
    assert.equal((await api('GET', '/api/markers?month=2026-11')).json.length, 0);
  });

  it('rejects markers outside the month, unknown kinds and duplicates', async () => {
    assert.equal((await api('PUT', '/api/markers', { month: MONTH, markers: [{ date: '2027-01-01', kind: 'flag' }] })).status, 400);
    assert.equal((await api('PUT', '/api/markers', { month: MONTH, markers: [{ date: '2026-12-02', kind: 'party' }] })).status, 400);
    assert.equal((await api('PUT', '/api/markers', { month: MONTH, markers: [{ date: '2026-12-02', kind: 'flag' }, { date: '2026-12-02', kind: 'flag' }] })).status, 400);
    assert.equal((await api('GET', `/api/markers?month=${MONTH}`)).json.length, 1, 'failed PUT must not clear markers');
  });

  it('markers are frozen into the next post and shown in the e-mail', async () => {
    const v3 = (await api('POST', '/api/posts', { month: MONTH, initials: 'AB' })).json;
    assert.equal(v3.version, 3);
    assert.deepEqual(v3.changedEmployeeIds, []);
    const p = await api('GET', `/api/posts/${v3.id}/preview/${person.id}`);
    assert.match(p.json.html, /✱ Christmas/);
  });
});
