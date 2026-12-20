/**
 * Tests for pure client utilities (client/src/utils) that must agree with the server:
 *  - warnings.ts: bucketing of schedule warnings for the month view's issues banner
 *  - weekends.ts: "weekend days worked" shared by the summary table and the personal PDF
 *
 * The client files have no React/DOM imports, so they are imported directly here.
 * Real warnings come from the engine (generate → save → analyzeSchedule) on a temp copy
 * of the seed DB, via the shared harness.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, dow, type Harness, type Ctx } from './harness.js';

type WarningsMod = typeof import('../../client/src/utils/warnings.js');
type WeekendsMod = typeof import('../../client/src/utils/weekends.js');

let W: WarningsMod;
let WK: WeekendsMod;
let h: Harness;
let ctx: Ctx;
let analyzeSchedule: (month: string) => { warnings: string[] };

const STATIONS = ['Admin', 'Blood Bank', 'Chemistry', 'Hematology/UA', 'Microbiology'];
const PEOPLE = [
  { name: 'Janelle', default_shift: 'am' },
  { name: 'Nancy', default_shift: 'am' },
  { name: 'Gaby', default_shift: 'am' },
  { name: 'Angie', default_shift: 'am' },
  { name: 'Pat', default_shift: 'pm' },
  { name: 'Randy', default_shift: 'am' },
  { name: 'Randy Y', default_shift: 'am' },
];

const SAMPLE = [
  '── AM: 3 day(s) with issues (2 critical) ──',
  'CRITICAL: Janelle is scheduled on 2026-12-17 (AM) but has full-day PTO — remove the assignment or deny the PTO',
  'CRITICAL: Nancy (MLT) is at Chemistry on 2026-12-08 (AM) with no CLS or supervisor at the station',
  // The engine does not emit a blocked-day warning yet; this is the shape the parser accepts.
  'CRITICAL: Gaby is scheduled on 2026-12-09 (AM) on a blocked day (does not work Wednesdays)',
  'Angie has 52.0h in week of 2026-W50 (target: 40h)',
  'CRITICAL: Microbiology needs 3 staff but only 2 assigned on 2026-12-01 (AM)',
  'PIVOTAL: Randy Y is sole Blood Bank coverage on 2026-12-03 (AM)',
  '── PM: 1 day(s) with issues ──',
  'INFO: Chemistry needs 1 staff but only 0 assigned on 2026-12-01 (PM)',
  'Pat is 16.0h under target in week of 2026-W50',
  '── Night: 1 day(s) with issues (1 critical) ──',
  'CRITICAL: No coverage for Night shift on 2026-12-02',
  '── General: 1 warning(s) ──',
  'SCHEDULE ERROR: Janelle works back-to-back weekends (2026-12-05 and 2026-12-12)',
];

const isCriticalLine = (w: string) => w.startsWith('CRITICAL:') || w.startsWith('SCHEDULE ERROR:');
const isHeader = (w: string) => w.startsWith('──') || w.startsWith('⚠') || w === 'No assignments found for this month';

before(async () => {
  W = await import('../../client/src/utils/warnings.js');
  WK = await import('../../client/src/utils/weekends.js');
  h = await createHarness();
  ctx = h.context();
  ({ analyzeSchedule } = await import('../src/services/scheduleGenerator.js'));
});

describe('warnings: bucketing for the issues banner', () => {
  it('puts person-level warnings (PTO conflict, MLT without CLS, blocked day, hours) in the People bucket', () => {
    const b = W.bucketWarnings(SAMPLE, STATIONS, 'am', PEOPLE);
    const kinds = b.people.issues.map(i => i.kind).sort();
    assert.deepEqual(kinds, ['blocked-day', 'hours', 'mlt-without-cls', 'pto-conflict', 'weekends']);
    const pto = b.people.issues.find(i => i.kind === 'pto-conflict')!;
    assert.equal(pto.employee, 'Janelle');
    assert.equal(pto.date, '2026-12-17');
    assert.equal(pto.shift, 'am');
    assert.equal(pto.severity, 'critical');
    // PTO, MLT-without-CLS, blocked day and back-to-back weekends are critical; hours is a warning
    assert.equal(b.people.critical, 4);
    assert.equal(b.people.warn, 1);
    assert.equal(b.people.key, W.PEOPLE_BUCKET);
  });

  it('counts People criticals in the banner total', () => {
    const b = W.bucketWarnings(SAMPLE, STATIONS, 'am', PEOPLE);
    const stationCrit = b.stations.reduce((n, s) => n + s.critical, 0);
    assert.equal(stationCrit, 1); // Microbiology
    assert.equal(b.counts.critical, stationCrit + b.people.critical + b.noCoverage.length);
    assert.equal(b.counts.critical, 5);
  });

  it('still buckets station warnings by station, without the station name in the message', () => {
    const b = W.bucketWarnings(SAMPLE, STATIONS, 'am', PEOPLE);
    assert.deepEqual(b.stations.map(s => s.key), ['Microbiology', 'Blood Bank']); // criticals first
    const micro = b.stations[0];
    assert.equal(micro.critical, 1);
    assert.equal(micro.issues[0].message, 'needs 3 staff but only 2 assigned');
    // "Randy Y" (longest matching name) — not "Randy"
    assert.equal(b.stations[1].issues[0].employee, 'Randy Y');
    assert.equal(b.stations[1].issues[0].severity, 'warn');
  });

  it('shift filter: the AM view excludes PM and Night warnings; each shift view gets its own', () => {
    const am = W.bucketWarnings(SAMPLE, STATIONS, 'am', PEOPLE);
    const all = [...am.stations.flatMap(s => s.issues), ...am.people.issues, ...am.noCoverage];
    assert.ok(all.every(i => i.shift === 'am' || i.shift === null), all.map(i => i.raw).join('\n'));
    assert.equal(am.noCoverage.length, 0);
    assert.ok(!am.stations.some(s => s.key === 'Chemistry'));

    const pm = W.bucketWarnings(SAMPLE, STATIONS, 'pm', PEOPLE);
    assert.deepEqual(pm.stations.map(s => s.key), ['Chemistry']);
    assert.equal(pm.stations[0].note, 1);
    // "Pat is 16h under target" has no shift label: placed by Pat's home shift (PM)
    assert.deepEqual(pm.people.issues.map(i => i.employee), ['Pat']);
    // Janelle's back-to-back weekends has no shift label either: it follows her home shift (AM)
    assert.equal(pm.counts.critical, 0);
  });

  it('night view shows the no-coverage day as critical', () => {
    const night = W.bucketWarnings(SAMPLE, STATIONS, 'night', PEOPLE);
    assert.equal(night.noCoverage.length, 1);
    assert.equal(night.noCoverage[0].date, '2026-12-02');
    assert.equal(night.counts.critical, 1);
  });

  it('"all" drops nothing: every non-header line is counted once', () => {
    const b = W.bucketWarnings(SAMPLE, STATIONS, 'all', PEOPLE);
    assert.equal(b.counts.total, SAMPLE.filter(w => !isHeader(w)).length);
    assert.equal(b.counts.critical, SAMPLE.filter(isCriticalLine).length);
  });
});

describe('warnings: against a real schedule from the engine', () => {
  const MONTH = '2026-12';
  let warnBefore: string[] = [];
  let warnAfter: string[] = [];
  let victim: { id: number; name: string; date: string };

  before(() => {
    h.db.prepare("DELETE FROM schedule_assignments WHERE date LIKE ? || '%'").run(MONTH);
    const { assignments } = h.generate(MONTH);
    const ins = h.db.prepare('INSERT INTO schedule_assignments (employee_id, shift_id, date, station_id) VALUES (?, ?, ?, ?)');
    h.db.transaction(() => { for (const a of assignments) ins.run(a.employee_id, a.shift_id, a.date, a.station_id); })();
    warnBefore = analyzeSchedule(MONTH).warnings;

    // Full-day PTO for an AM full-timer on a weekday they are already scheduled at a bench
    const amShift = ctx.shifts.find(s => s.name === 'AM')!.id;
    const hasPto = new Set(ctx.timeOff.map(t => `${t.employee_id}-${t.date}`));
    const pick = assignments.find(a => {
      const e = ctx.employees.find(x => x.id === a.employee_id)!;
      return a.shift_id === amShift && e.role === 'cls' && e.employment_type === 'full-time'
        && a.station_id !== null && a.station_id !== ctx.adminStationId
        && dow(a.date) >= 1 && dow(a.date) <= 5 && !hasPto.has(`${a.employee_id}-${a.date}`);
    })!;
    assert.ok(pick, 'found an AM CLS weekday assignment');
    const emp = ctx.employees.find(e => e.id === pick.employee_id)!;
    victim = { id: emp.id, name: emp.name, date: pick.date };
    h.db.prepare("INSERT INTO time_off (employee_id, date, off_type) VALUES (?, ?, 'full')").run(emp.id, pick.date);
    warnAfter = analyzeSchedule(MONTH).warnings;
  });

  it('the engine reports the PTO conflict and the banner puts it in People as critical', () => {
    const line = warnAfter.find(w => w.startsWith(`CRITICAL: ${victim.name} is scheduled on ${victim.date}`) && w.includes('full-day PTO'));
    assert.ok(line, 'engine emits the PTO-conflict warning');
    const b = W.bucketWarnings(warnAfter, ctx.stations, 'am', ctx.employees);
    const hit = b.people.issues.find(i => i.kind === 'pto-conflict' && i.employee === victim.name && i.date === victim.date);
    assert.ok(hit, 'PTO conflict is in the People bucket');
    assert.equal(hit!.severity, 'critical');
    assert.ok(!b.stations.some(s => s.issues.some(i => i.kind === 'pto-conflict')));
  });

  it('the banner critical count matches the engine and goes up when the PTO is added', () => {
    const count = (ws: string[]) => W.bucketWarnings(ws, ctx.stations, 'all', ctx.employees).counts;
    assert.equal(count(warnBefore).critical, warnBefore.filter(isCriticalLine).length);
    assert.equal(count(warnAfter).critical, warnAfter.filter(isCriticalLine).length);
    assert.equal(count(warnAfter).total, warnAfter.filter(w => !isHeader(w)).length, 'no warning dropped');
    assert.ok(count(warnAfter).critical > count(warnBefore).critical, `${count(warnBefore).critical} -> ${count(warnAfter).critical}`);
    // The AM view alone also goes up (the conflict is an AM issue)
    const am = (ws: string[]) => W.bucketWarnings(ws, ctx.stations, 'am', ctx.employees).counts.critical;
    assert.ok(am(warnAfter) > am(warnBefore));
  });

  it('every real station warning lands on a known station; MLT-without-CLS goes to People', () => {
    const names = new Set(ctx.stations.map(s => s.name));
    for (const w of warnAfter) {
      const p = W.parseWarning(w, [...names], ctx.employees);
      if (!p) { assert.ok(isHeader(w), `unparsed: ${w}`); continue; }
      if (p.kind === 'station') assert.ok(p.station && names.has(p.station), w);
      if (/\(MLT\) is at .* with no CLS/.test(w)) assert.equal(p.kind, 'mlt-without-cls', w);
      if (/\((AM|PM|Night)\)/.test(w)) assert.ok(p.shift !== null, `shift parsed: ${w}`);
    }
  });

  it('a PTO-conflicted assignment is not coverage', () => {
    const rows = h.db.prepare("SELECT employee_id, date FROM schedule_assignments WHERE date LIKE ? || '%'").all(MONTH) as { employee_id: number; date: string }[];
    const timeOff = h.db.prepare("SELECT employee_id, date, off_type FROM time_off WHERE date LIKE ? || '%'").all(MONTH) as { employee_id: number; date: string; off_type: string }[];
    const keys = W.ptoConflictKeys(rows, timeOff);
    assert.ok(keys.has(`${victim.id}-${victim.date}`));
    const covering = W.coveringAssignments(rows, timeOff);
    assert.ok(!covering.some(a => a.employee_id === victim.id && a.date === victim.date));
    assert.equal(covering.length, rows.length - keys.size);
  });
});

describe('weekend days worked (summary "Wknd days" = PDF "Weekend days worked")', () => {
  it('counts days, not weekends, and labels them by weekend', () => {
    const r = WK.weekendDaysWorked(['2026-12-05', '2026-12-06', '2026-12-08', '2026-12-19', '2026-12-20', '2026-12-05']);
    assert.equal(r.count, 4);
    assert.deepEqual(r.dates, ['2026-12-05', '2026-12-06', '2026-12-19', '2026-12-20']);
    assert.equal(r.label, 'Dec 5–6, 19–20');
  });

  it('labels a single weekend day and a weekend that spans two months', () => {
    assert.equal(WK.weekendDaysWorked(['2026-12-13']).label, 'Dec 13');
    assert.equal(WK.weekendDaysWorked(['2026-12-12', '2026-12-27']).label, 'Dec 12, 27');
    assert.equal(WK.weekendDaysWorked(['2026-10-31', '2026-11-01']).label, 'Oct 31–Nov 1');
    assert.deepEqual(WK.weekendDaysWorked([]), { count: 0, dates: [], label: '' });
  });

  it('matches the Sat/Sun assignments of a generated month for every employee', () => {
    const { assignments } = h.generate('2026-11');
    for (const e of ctx.employees) {
      const dates = assignments.filter(a => a.employee_id === e.id).map(a => a.date);
      const expected = new Set(dates.filter(d => dow(d) === 0 || dow(d) === 6)).size;
      assert.equal(WK.weekendDaysWorked(dates).count, expected, e.name);
    }
  });
});
