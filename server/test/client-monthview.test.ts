/**
 * Month view + Auto-Generate draft logic (client/src/utils) checked against the real engine:
 *  - monthView.ts: paper-sheet grouping, personal hours, cell states, markers row, keyboard codes
 *  - coverage.ts: the coverage band matches the server's station warnings; suggested fixes work
 *  - mix.ts: station mix vs target matches harness preferenceReport
 *  - draftDiff.ts: draft-vs-current counts (and the server's dryRun summary, when it has one)
 *
 * The client files have no React/DOM imports, so they are imported directly.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import type { AddressInfo, Server } from 'net';
import { createHarness, dow, monthDates, preferenceReport, type Harness, type Ctx, type Assignment } from './harness.js';

type MonthViewMod = typeof import('../../client/src/utils/monthView.js');
type CoverageMod = typeof import('../../client/src/utils/coverage.js');
type MixMod = typeof import('../../client/src/utils/mix.js');
type DiffMod = typeof import('../../client/src/utils/draftDiff.js');
type StylesMod = typeof import('../../client/src/utils/stationStyles.js');
type CardsMod = typeof import('../../client/src/utils/issueCards.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let MV: MonthViewMod;
let CV: CoverageMod;
let MX: MixMod;
let DF: DiffMod;
let ST: StylesMod;
let IC: CardsMod;
let h: Harness;
let ctx: Ctx;
let analyzeSchedule: (month: string) => { warnings: string[] };
let generateSchedule: (month: string, o?: { fixedAssignments?: Assignment[] }) => { assignments: Assignment[]; warnings: string[] };

const MONTH = '2026-12';
const codeOf = (s: { name: string }) => ST.getStationStyle(s.name, ctx.stations as never).code;
const amId = () => ctx.shifts.find(s => s.name === 'AM')!.id;

function saveMonth(rows: Assignment[]) {
  h.db.prepare("DELETE FROM schedule_assignments WHERE date LIKE ? || '%'").run(MONTH);
  const ins = h.db.prepare('INSERT INTO schedule_assignments (employee_id, shift_id, date, station_id) VALUES (?, ?, ?, ?)');
  h.db.transaction(() => { for (const a of rows) ins.run(a.employee_id, a.shift_id, a.date, a.station_id); })();
}
const shiftName = (id: number) => ctx.shifts.find(s => s.id === id)!.name;
const withNames = (rows: Assignment[]) => rows.map((a, i) => ({ ...a, id: i + 1, shift_name: shiftName(a.shift_id) }));

before(async () => {
  MV = await import('../../client/src/utils/monthView.js');
  CV = await import('../../client/src/utils/coverage.js');
  MX = await import('../../client/src/utils/mix.js');
  DF = await import('../../client/src/utils/draftDiff.js');
  ST = await import('../../client/src/utils/stationStyles.js');
  IC = await import('../../client/src/utils/issueCards.js');
  h = await createHarness();
  ctx = h.context();
  ({ analyzeSchedule, generateSchedule } = await import('../src/services/scheduleGenerator.js') as never);
});

// ─── Grouping ───

describe('month view grouping follows the paper sheet', () => {
  it('AM view: Supervisors (AM), CLS (AM), MLT (AM)', () => {
    const bands = MV.groupRoster(ctx.employees, 'am');
    assert.deepEqual(bands.map(b => b.title), ['Supervisors (AM)', 'CLS (AM)', 'MLT (AM)']);
    assert.ok(bands.every(b => b.rows.every(r => r.employee.default_shift === 'am' && !r.guest)));
  });

  it('All view: the AM bands, then PM / Night bands (PM people before Night people)', () => {
    const bands = MV.groupRoster(ctx.employees, 'all');
    assert.deepEqual(bands.map(b => b.title), ['Supervisors (AM)', 'CLS (AM)', 'MLT (AM)', 'CLS (PM / Night)', 'MLT (PM / Night)']);
    const clsPmNight = bands.find(b => b.title === 'CLS (PM / Night)')!.rows.map(r => r.employee.default_shift);
    assert.deepEqual(clsPmNight, [...clsPmNight].sort((a, b) => ['pm', 'night'].indexOf(a) - ['pm', 'night'].indexOf(b)));
    assert.ok(clsPmNight.includes('pm') && clsPmNight.includes('night'));
    // Everyone active appears exactly once
    const ids = bands.flatMap(b => b.rows.map(r => r.employee.id));
    assert.equal(ids.length, new Set(ids).size);
    assert.equal(ids.length, ctx.employees.length);
  });

  it('within a band: full-time, then part-time, then per diem, then by name; custom order wins', () => {
    const cls = MV.groupRoster(ctx.employees, 'am').find(b => b.role === 'cls')!.rows.map(r => r.employee);
    const rank = (t: string) => ['full-time', 'part-time', 'per-diem'].indexOf(t);
    for (let i = 1; i < cls.length; i++) {
      const a = cls[i - 1], b = cls[i];
      assert.ok(rank(a.employment_type) < rank(b.employment_type)
        || (rank(a.employment_type) === rank(b.employment_type) && a.name.localeCompare(b.name) <= 0), `${a.name} before ${b.name}`);
    }
    assert.equal(cls[cls.length - 1].employment_type, 'per-diem');
    const reversed = [...cls].reverse().map(e => e.id);
    const custom = MV.groupRoster(ctx.employees, 'am', { customOrder: { 'am-cls': reversed } }).find(b => b.role === 'cls')!;
    assert.deepEqual(custom.rows.map(r => r.employee.id), reversed);
  });

  it('PM view shows guests from other shifts at the end of their role band', () => {
    const am = ctx.employees.find(e => e.default_shift === 'am' && e.role === 'cls')!;
    const bands = MV.groupRoster(ctx.employees, 'pm', { guestIds: [am.id] });
    const cls = bands.find(b => b.role === 'cls')!;
    assert.equal(cls.title, 'CLS (PM)');
    const last = cls.rows[cls.rows.length - 1];
    assert.equal(last.employee.id, am.id);
    assert.equal(last.guest, true);
  });

  it('personal hours come from the shift start/end', () => {
    assert.equal(MV.personalHours(ctx.shifts.find(s => s.name === 'AM')), '0630–1500');
    assert.equal(MV.personalHours({ start_time: '22:00', end_time: '06:30' }), '2200–0630');
    assert.equal(MV.personalHours(undefined), '');
  });
});

// ─── Cells, markers, keyboard ───

describe('cell states', () => {
  const inp = { codeOf: () => 'C', whereOf: () => 'Chemistry', monthScheduled: true };
  const a = { date: '2026-12-08', shift_name: 'AM', station_name: 'Chemistry' };
  it('leave by type; leave while scheduled is a conflict', () => {
    assert.equal(MV.cellState('2026-12-08', undefined, { off_type: 'full', leave_type: 'sick' }, inp).code, 'S');
    assert.equal(MV.cellState('2026-12-08', undefined, { off_type: 'full', leave_type: 'loa' }, inp).code, 'LOA');
    assert.equal(MV.cellState('2026-12-08', undefined, { off_type: 'full', leave_type: 'jury' }, inp).code, 'J');
    assert.equal(MV.cellState('2026-12-08', undefined, { off_type: 'full' }, inp).code, 'PTO');
    const c = MV.cellState('2026-12-08', a, { off_type: 'full', leave_type: 'pto' }, inp);
    assert.equal(c.kind, 'leave-conflict');
  });
  it('training "TRN C", orientation "ORN", lock and manual flags', () => {
    const t = MV.cellState('2026-12-08', { ...a, activity: 'training', locked: 1, source: 'manual' }, undefined, inp);
    assert.deepEqual([t.kind, t.code, t.line2, t.locked, t.manual], ['training', 'TRN', 'C', true, true]);
    assert.equal(MV.cellState('2026-12-08', { ...a, activity: 'orientation' }, undefined, inp).code, 'ORN');
  });
  it('OFF on unscheduled weekdays for full/part-time; blank for per diem and weekends', () => {
    assert.equal(MV.cellState('2026-12-08', undefined, undefined, { ...inp, employmentType: 'full-time' }).code, 'OFF');
    assert.equal(MV.cellState('2026-12-08', undefined, undefined, { ...inp, employmentType: 'per-diem' }).kind, 'blank');
    assert.equal(MV.cellState('2026-12-05', undefined, undefined, { ...inp, employmentType: 'full-time' }).kind, 'blank');
    assert.equal(MV.cellState('2026-12-08', undefined, undefined, { ...inp, employmentType: 'full-time', monthScheduled: false }).kind, 'blank');
  });
});

describe('markers row', () => {
  const dates = monthDates(MONTH);
  it('ATTEST spans Saturday–Sunday; flag and holiday share a day', () => {
    const slots = MV.markerSlots(dates, [
      { date: '2026-12-05', kind: 'attest', label: null },
      { date: '2026-12-20', kind: 'attest', label: null }, // Sunday only: still covers Sat 12/19
      { date: '2026-12-25', kind: 'flag', label: 'Short day' },
      { date: '2026-12-25', kind: 'holiday', label: 'Christmas' },
    ]);
    assert.equal(slots.reduce((n, s) => n + s.span, 0), dates.length);
    const att = slots.filter(s => s.attest);
    assert.deepEqual(att.map(s => [s.date, s.span, s.text]), [['2026-12-05', 2, 'ATTEST'], ['2026-12-19', 2, 'ATTEST']]);
    const xmas = slots.find(s => s.date === '2026-12-25')!;
    assert.equal(xmas.text, '⚑ ✱');
    assert.deepEqual(xmas.labels.sort(), ['Christmas', 'Short day']);
  });
});

describe('keyboard: station codes', () => {
  it('maps typed codes to stations (C, H, M, BB, AD), waiting on a first B or A', () => {
    const codes = MV.keyboardCodes(ctx.stations, codeOf);
    assert.deepEqual([...codes].sort(), ['AD', 'BB', 'C', 'H', 'M']);
    assert.deepEqual(MV.matchStationCode('C', codes), { exact: 'C', pending: false });
    assert.deepEqual(MV.matchStationCode('b', codes), { exact: null, pending: true });
    assert.deepEqual(MV.matchStationCode('BB', codes), { exact: 'BB', pending: false });
    assert.deepEqual(MV.matchStationCode('A', codes), { exact: null, pending: true });
    assert.deepEqual(MV.matchStationCode('X', codes), { exact: null, pending: false });
    const name = (c: string) => MV.stationForCode(c, ctx.stations, codeOf)?.name;
    assert.equal(name('C'), 'Chemistry');
    assert.equal(name('H'), 'Hematology/UA');
    assert.equal(name('M'), 'Microbiology');
    assert.equal(name('BB'), 'Blood Bank');
    assert.equal(name('AD'), 'Admin');
    assert.equal(name('CH'), 'Chemistry'); // the configured abbreviation works too
    assert.equal(name('Q'), undefined);
  });
  it('maps keys to grid actions', () => {
    const codes = MV.keyboardCodes(ctx.stations, codeOf);
    assert.deepEqual(MV.gridKey({ key: 'ArrowDown' }, codes), { type: 'move', dRow: 1, dCol: 0 });
    assert.deepEqual(MV.gridKey({ key: 'l' }, codes), { type: 'lock' });
    assert.deepEqual(MV.gridKey({ key: 'z', ctrlKey: true }, codes), { type: 'undo' });
    assert.deepEqual(MV.gridKey({ key: 'b' }, codes), { type: 'char', char: 'B' });
    assert.deepEqual(MV.gridKey({ key: 'Delete' }, codes), { type: 'delete' });
    assert.deepEqual(MV.gridKey({ key: 'Enter' }, codes), { type: 'open' });
    assert.equal(MV.gridKey({ key: 'c', ctrlKey: true }, codes), null);
    // A station code starting with L turns L into code input
    assert.deepEqual(MV.gridKey({ key: 'l' }, [...codes, 'LAB']), { type: 'char', char: 'L' });
  });
});

// ─── Coverage band vs the server ───

/** Short and MLT-only (date|station) cells the server reports for AM. */
function serverCoverage(warnings: string[]) {
  const short = new Map<string, string>();
  const mltAlone = new Set<string>();
  for (const w of warnings) {
    let m = w.match(/^CRITICAL: (.+) needs (\d+) staff but only (\d+) assigned on (\d{4}-\d{2}-\d{2}) \(AM\)$/);
    if (m) { short.set(`${m[4]}|${m[1]}`, `${m[3]}/${m[2]}`); continue; }
    m = w.match(/\(MLT\) is at (.+) on (\d{4}-\d{2}-\d{2}) \(AM\) with no CLS/);
    if (m) { mltAlone.add(`${m[2]}|${m[1]}`); continue; }
    m = w.match(/^CRITICAL: (.+) has no CLS assigned on (\d{4}-\d{2}-\d{2}) \(AM\)$/);
    if (m) mltAlone.add(`${m[2]}|${m[1]}`);
  }
  return { short, mltAlone };
}

function clientCoverage(rows: Assignment[], timeOff: { employee_id: number; date: string; off_type: string }[]) {
  const band = CV.coverageBand({
    dates: monthDates(MONTH), stations: ctx.stations, assignments: withNames(rows), people: ctx.employees,
    timeOff, shift: 'am', shiftId: amId(),
  });
  const short = new Map<string, string>();
  const mltAlone = new Set<string>();
  for (const r of band) for (const c of r.cells) {
    if (c.short) short.set(`${c.date}|${r.station.name}`, CV.coverageText(c));
    if (c.mltAlone) mltAlone.add(`${c.date}|${r.station.name}`);
  }
  return { band, short, mltAlone };
}

describe('coverage band matches the server warnings for a generated month', () => {
  let generated: Assignment[] = [];
  before(() => {
    generated = h.generate(MONTH).assignments;
    saveMonth(generated);
  });

  const monthTimeOff = () => h.db.prepare("SELECT employee_id, date, off_type FROM time_off WHERE date LIKE ? || '%'").all(MONTH) as { employee_id: number; date: string; off_type: string }[];

  it('same short cells ("have/need") and the same MLT-without-CLS cells', () => {
    const server = serverCoverage(analyzeSchedule(MONTH).warnings);
    const client = clientCoverage(generated, monthTimeOff());
    assert.deepEqual([...client.short.entries()].sort(), [...server.short.entries()].sort());
    assert.deepEqual([...client.mltAlone].sort(), [...server.mltAlone].sort());
  });

  it('still matches after breaking stations (people removed, an MLT left alone, full-day PTO)', () => {
    const am = amId();
    const bench = ctx.stations.filter(s => s.name !== 'Admin');
    const role = new Map(ctx.employees.map(e => [e.id, e.role]));
    const weekdays = monthDates(MONTH).filter(d => dow(d) >= 1 && dow(d) <= 5);
    let rows = [...generated];
    // 1) Remove every CLS from Chemistry on the first weekday (leaves its MLT alone)
    const chem = bench.find(s => s.name === 'Chemistry')!;
    rows = rows.filter(a => !(a.date === weekdays[0] && a.shift_id === am && a.station_id === chem.id && role.get(a.employee_id) !== 'mlt'));
    // 2) Remove one person from Microbiology on the third weekday
    const micro = bench.find(s => s.name === 'Microbiology')!;
    const victim = rows.find(a => a.date === weekdays[2] && a.shift_id === am && a.station_id === micro.id)!;
    rows = rows.filter(a => a !== victim);
    // 3) Empty Blood Bank on a Saturday
    const bb = bench.find(s => s.name === 'Blood Bank')!;
    const sat = monthDates(MONTH).find(d => dow(d) === 6)!;
    rows = rows.filter(a => !(a.date === sat && a.station_id === bb.id));
    saveMonth(rows);
    // 4) Full-day PTO for someone on Hematology/UA on the fifth weekday (still assigned)
    const hema = bench.find(s => s.name === 'Hematology/UA')!;
    const onPto = rows.find(a => a.date === weekdays[4] && a.shift_id === am && a.station_id === hema.id)!;
    h.db.prepare("INSERT OR REPLACE INTO time_off (employee_id, date, off_type) VALUES (?, ?, 'full')").run(onPto.employee_id, onPto.date);
    try {
      const server = serverCoverage(analyzeSchedule(MONTH).warnings);
      const client = clientCoverage(rows, monthTimeOff());
      assert.ok(client.mltAlone.has(`${weekdays[0]}|Chemistry`), 'Chemistry MLT alone');
      assert.ok(client.short.has(`${weekdays[2]}|Microbiology`), 'Micro short');
      assert.ok(client.short.has(`${sat}|Blood Bank`), 'Blood Bank short on Saturday');
      assert.ok(client.short.has(`${weekdays[4]}|Hematology/UA`), 'PTO person does not count');
      assert.deepEqual([...client.short.entries()].sort(), [...server.short.entries()].sort());
      assert.deepEqual([...client.mltAlone].sort(), [...server.mltAlone].sort());
    } finally {
      h.db.prepare('DELETE FROM time_off WHERE employee_id = ? AND date = ?').run(onPto.employee_id, onPto.date);
      saveMonth(generated);
    }
  });

  it('Hematology/UA and Chemistry are "weekdays" rows; Micro and Blood Bank "daily"; Admin is not a row', () => {
    const { band } = clientCoverage(generated, []);
    const rule = Object.fromEntries(band.map(r => [r.station.name, IC.coverageRuleLabel(r)]));
    assert.deepEqual(rule, {
      'Hematology/UA': 'weekdays 1 CLS + 1 MLT',
      'Chemistry': 'weekdays 1 CLS + 1 MLT',
      'Microbiology': 'daily 2 CLS + 1 MLT',
      'Blood Bank': 'daily 1 CLS',
    });
    // Weekend Hema/Chem never short
    for (const r of band.filter(x => x.rule === 'weekdays')) {
      assert.ok(r.cells.filter(c => dow(c.date) === 0 || dow(c.date) === 6).every(c => !c.short));
    }
  });

  it('training / orientation shifts and full-day PTO do not count as coverage', () => {
    const date = monthDates(MONTH).find(d => dow(d) === 2)!;
    const micro = ctx.stations.find(s => s.name === 'Microbiology')!;
    const here = withNames(generated).filter(a => a.date === date && a.shift_id === amId() && a.station_id === micro.id);
    assert.ok(here.length >= 1);
    const base = CV.coverageBand({ dates: [date], stations: ctx.stations, assignments: withNames(generated), people: ctx.employees, timeOff: [], shift: 'am', shiftId: amId() });
    const trained = withNames(generated).map(a => (a.employee_id === here[0].employee_id && a.date === date ? { ...a, activity: 'training' } : a));
    const t = CV.coverageBand({ dates: [date], stations: ctx.stations, assignments: trained, people: ctx.employees, timeOff: [], shift: 'am', shiftId: amId() });
    const haveOf = (band: typeof base) => band.find(r => r.station.id === micro.id)!.cells[0].have;
    assert.equal(haveOf(t), haveOf(base) - 1);
  });
});

// ─── Suggested fixes ───

describe('suggested fixes resolve the problem without breaking another station', () => {
  let generated: Assignment[] = [];
  before(() => { generated = h.generate(MONTH).assignments; });

  const fixCtx = (rows: ReturnType<typeof withNames>, date: string) => ({
    date, shift: 'am', shiftId: amId(),
    stations: ctx.stations.map(s => ({ ...s, is_active: 1 })),
    assignments: rows,
    people: ctx.employees.map(e => ({
      ...e,
      constraints: ctx.constraints.filter(c => c.employee_id === e.id),
      stations: ctx.quals.filter(q => q.employee_id === e.id).map(q => ({ ...ctx.stations.find(s => s.id === q.station_id)!, weight: q.weight, priority: q.priority })),
    })),
    timeOff: ctx.timeOff,
  });

  const problemsOn = (rows: ReturnType<typeof withNames>, date: string) => {
    const band = CV.coverageBand({ dates: [date], stations: ctx.stations, assignments: rows, people: ctx.employees, timeOff: ctx.timeOff, shift: 'am', shiftId: amId() });
    return band.flatMap(r => r.cells.flatMap(c => [
      ...(c.short ? [`${r.station.name}:short`] : []),
      ...(c.mltAlone ? [`${r.station.name}:mlt`] : []),
    ])).sort();
  };

  const apply = (rows: ReturnType<typeof withNames>, fix: { moves: { employee_id: number; assignment_id?: number; to_station_id: number }[] }, date: string) => {
    let out = rows.map(a => ({ ...a }));
    for (const m of fix.moves) {
      if (m.assignment_id !== undefined) out = out.map(a => (a.id === m.assignment_id ? { ...a, station_id: m.to_station_id } : a));
      else out.push({ id: 10_000 + out.length, employee_id: m.employee_id, shift_id: amId(), shift_name: 'AM', date, station_id: m.to_station_id });
    }
    return out;
  };

  it('MLT left alone at Chemistry on a weekday: the first fix pairs a CLS with them', () => {
    const role = new Map(ctx.employees.map(e => [e.id, e.role]));
    const chem = ctx.stations.find(s => s.name === 'Chemistry')!;
    let tested = 0;
    for (const date of monthDates(MONTH).filter(d => dow(d) >= 1 && dow(d) <= 5)) {
      const rows = withNames(generated.filter(a => !(a.date === date && a.station_id === chem.id && role.get(a.employee_id) !== 'mlt')));
      const before = problemsOn(rows, date);
      if (!before.includes('Chemistry:mlt')) continue;
      const fixes = CV.suggestFixes({ station_id: chem.id, kind: 'mlt-alone' }, fixCtx(rows, date));
      if (fixes.length === 0) continue;
      const after = problemsOn(apply(rows, fixes[0], date), date);
      assert.ok(!after.includes('Chemistry:mlt'), `${date}: ${JSON.stringify(fixes[0])}`);
      assert.ok(after.every(p => before.includes(p)), `${date}: no new problems (${before} → ${after})`);
      // The sentence names the person and stations
      const text = IC.fixText(fixes[0], id => (id == null ? 'off' : codeOf(ctx.stations.find(s => s.id === id)!)));
      assert.match(text, /^(Move|Call in) /);
      tested++;
    }
    assert.ok(tested >= 3, `tested ${tested} days`);
  });

  it('short Microbiology: the first fix brings it back to its minimum', () => {
    const micro = ctx.stations.find(s => s.name === 'Microbiology')!;
    let tested = 0;
    for (const date of monthDates(MONTH)) {
      const at = generated.filter(a => a.date === date && a.station_id === micro.id);
      if (at.length === 0) continue;
      const rows = withNames(generated.filter(a => a !== at[0]));
      const before = problemsOn(rows, date);
      if (!before.includes('Microbiology:short')) continue;
      const fixes = CV.suggestFixes({ station_id: micro.id, kind: 'short' }, fixCtx(rows, date));
      if (fixes.length === 0) continue;
      const after = problemsOn(apply(rows, fixes[0], date), date);
      assert.ok(!after.includes('Microbiology:short'), `${date}: ${JSON.stringify(fixes[0])}`);
      assert.ok(after.every(p => before.includes(p)), `${date}: no new problems (${before} → ${after})`);
      tested++;
    }
    assert.ok(tested >= 3, `tested ${tested} days`);
  });

  it('never moves a locked assignment', () => {
    const role = new Map(ctx.employees.map(e => [e.id, e.role]));
    const chem = ctx.stations.find(s => s.name === 'Chemistry')!;
    const date = monthDates(MONTH).filter(d => dow(d) >= 1 && dow(d) <= 5)[1];
    const rows = withNames(generated.filter(a => !(a.date === date && a.station_id === chem.id && role.get(a.employee_id) !== 'mlt')))
      .map(a => ({ ...a, locked: 1 }));
    const fixes = CV.suggestFixes({ station_id: chem.id, kind: 'mlt-alone' }, fixCtx(rows, date));
    assert.ok(fixes.every(f => f.moves.every(m => m.assignment_id === undefined)), JSON.stringify(fixes));
  });
});

// ─── Mix vs target ───

describe('mix vs target matches harness preferenceReport', () => {
  it('same target and actual shares for every multi-station person', () => {
    const { assignments } = h.generate(MONTH);
    const report = preferenceReport(ctx, assignments);
    assert.ok(report.length >= 5);
    const abbrOf = new Map(ctx.stations.map(s => [s.id, s.abbr || s.name]));
    for (const row of report) {
      const emp = ctx.employees.find(e => e.name === row.employee)!;
      const person = {
        id: emp.id, role: emp.role,
        stations: ctx.quals.filter(q => q.employee_id === emp.id).map(q => ({ ...ctx.stations.find(s => s.id === q.station_id)!, weight: q.weight })),
      };
      const mix = MX.mixVsTarget(person, assignments, ctx.stations, codeOf);
      if (emp.role === 'admin') {
        assert.equal(mix.kind, 'supervisor');
        assert.equal(mix.benchDays, row.benchDays, row.employee);
        assert.equal(mix.text, `Bench ${row.benchDays} of ${assignments.filter(a => a.employee_id === emp.id).length} days`);
        continue;
      }
      assert.equal(mix.benchDays, row.benchDays, row.employee);
      for (const [abbr, s] of Object.entries(row.stations)) {
        if (abbr === '(unqualified)') continue;
        const e = mix.entries.find(x => abbrOf.get(x.station_id) === abbr)!;
        assert.ok(e, `${row.employee} ${abbr}`);
        assert.ok(Math.abs(e.target - s.target) < 1e-9, `${row.employee} ${abbr} target ${e.target} vs ${s.target}`);
        assert.ok(Math.abs(e.actual - s.actual) < 1e-9, `${row.employee} ${abbr} actual ${e.actual} vs ${s.actual}`);
        assert.equal(e.days, s.days);
      }
      const expectedMax = Math.max(0, ...Object.entries(row.stations).filter(([k]) => k !== '(unqualified)')
        .map(([, s]) => (row.benchDays ? Math.round(Math.abs(s.actual - s.target) * 100) : 0)));
      assert.ok(mix.maxOffPts >= expectedMax, row.employee);
      assert.equal(mix.off, mix.maxOffPts >= 10, row.employee);
      // Column text: "C 42 / 60" style, red rows list only the 10+ point stations
      if (mix.off) assert.match(mix.text, /^[A-Z]+ \d+ \/ \d+( · [A-Z]+ \d+ \/ \d+)?$/);
      else assert.match(mix.text, /✓$|No bench days/);
    }
  });

  it('supervisors read "Bench N of M days"; single-station people read "<code> only ✓"', () => {
    const { assignments } = h.generate(MONTH);
    const sup = ctx.employees.find(e => e.role === 'admin')!;
    const r = MX.mixVsTarget({ id: sup.id, role: 'admin', stations: [] }, assignments, ctx.stations, codeOf);
    assert.match(r.text, /^Bench \d+ of \d+ days$/);
    const micro = ctx.stations.find(s => s.name === 'Microbiology')!;
    const fake = [{ employee_id: 999, station_id: micro.id }, { employee_id: 999, station_id: micro.id }];
    const one = MX.mixVsTarget({ id: 999, role: 'mlt', stations: [{ ...micro, weight: 50 }] }, fake, ctx.stations, codeOf);
    assert.equal(one.text, 'M only ✓');
    assert.equal(one.off, false);
  });
});

// ─── Draft diff ───

describe('draft diff', () => {
  it('regenerating with nothing changed: 0 changes (generation is deterministic)', () => {
    const a = h.generate(MONTH).assignments;
    const b = h.generate(MONTH).assignments;
    const d = DF.diffDraft(a, b);
    assert.equal(d.summary.changes, 0);
    assert.equal(d.summary.unchanged, a.length);
    assert.equal(d.summary.total, b.length);
    assert.equal(d.changedEmployees.size, 0);
  });

  it('counts added, removed and changed days; per-shift counts add up', () => {
    const draft = h.generate(MONTH).assignments;
    const bench = ctx.stations.filter(s => s.name !== 'Admin').map(s => s.id);
    let current = draft.map(a => ({ ...a }));
    const dropped = current.splice(0, 3); // not scheduled now → added in the draft
    void dropped;
    let changed = 0;
    current = current.map((a, i) => {
      if (i % 40 !== 7 || a.station_id == null) return a;
      const other = bench.find(id => id !== a.station_id)!;
      changed++;
      return { ...a, station_id: other };
    });
    // Two days scheduled now that the draft doesn't have → removed
    const empty = ctx.employees.map(e => e.id).flatMap(id => monthDates(MONTH).map(date => ({ id, date })))
      .filter(x => !draft.some(a => a.employee_id === x.id && a.date === x.date)).slice(0, 2);
    current.push(...empty.map(x => ({ employee_id: x.id, shift_id: amId(), date: x.date, station_id: bench[0] })));

    const d = DF.diffDraft(current, draft);
    assert.equal(d.summary.added, 3);
    assert.equal(d.summary.changed, changed);
    assert.equal(d.summary.removed, 2);
    assert.equal(d.summary.total, draft.length);
    assert.equal(d.summary.unchanged, draft.length - 3 - changed);
    const perShift = ctx.shifts.map(s => DF.diffDraft(current, draft, { shiftId: s.id }).summary.changes);
    assert.equal(perShift.reduce((n, x) => n + x, 0), d.summary.changes);
  });

  it('kept rows (fixed assignments) are counted and never change', () => {
    const first = h.generate(MONTH).assignments;
    const fixed = first.filter((_, i) => i % 5 === 0);
    const r = generateSchedule(MONTH, { fixedAssignments: fixed.map(a => ({ ...a })) });
    const fixedKeys = new Set(fixed.map(a => `${a.employee_id}|${a.date}`));
    const draft = r.assignments.map(a => ({ ...a, kept: fixedKeys.has(`${a.employee_id}|${a.date}`) }));
    const d = DF.diffDraft(fixed, draft);
    assert.equal(d.summary.kept, fixed.length);
    assert.equal(d.summary.changed, 0);
    assert.equal(d.summary.removed, 0);
    assert.equal(d.summary.added, draft.length - fixed.length);
  });

  it('weeks split on the week start', () => {
    const w = DF.monthWeeks(monthDates(MONTH), 0);
    assert.deepEqual(w.map(x => x[0]), ['2026-12-01', '2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27']);
    assert.equal(w.flat().length, 31);
  });
});

// ─── The server's dryRun summary (when the server has it) ───

describe('draft diff vs the server dryRun summary', () => {
  let server: Server | undefined;
  let base = '';
  const api = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    try { return { status: res.status, json: text ? JSON.parse(text) : null }; } catch { return { status: res.status, json: text as unknown }; }
  };
  before(async () => {
    process.env.ELECTRON = '1';
    process.env.PORT = '0';
    process.env.SCHEDULER_MIGRATIONS_PATH = path.join(__dirname, '..', 'src', 'db', 'migrations');
    process.env.SCHEDULER_CLIENT_PATH = path.join(__dirname, '..', '..', 'client', 'dist');
    const mod = await import('../src/index.js');
    server = mod.startServer() as unknown as Server;
    await new Promise(r => server!.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => server?.close());

  it('added / changed / removed / kept / total agree with POST /generate { dryRun: true }', async t => {
    const month = '2027-01';
    h.db.prepare("DELETE FROM schedule_assignments WHERE date LIKE ? || '%'").run(month);
    // A month to compare against: generate it, then move a few people by hand
    const gen = await api('POST', '/api/schedule/generate', { month, clear: true });
    assert.equal(gen.status, 200);
    const cur0 = (await api('GET', `/api/schedule?month=${month}`)).json as { id: number; station_id: number | null; employee_id: number }[];
    const bench = ctx.stations.filter(s => s.name !== 'Admin').map(s => s.id);
    for (const a of cur0.filter((_, i) => i % 50 === 3)) {
      h.db.prepare('UPDATE schedule_assignments SET station_id = ? WHERE id = ?').run(bench.find(id => id !== a.station_id), a.id);
    }
    h.db.prepare('DELETE FROM schedule_assignments WHERE id = ?').run(cur0[10].id);
    const current = (await api('GET', `/api/schedule?month=${month}`)).json as Assignment[];

    const dry = await api('POST', '/api/schedule/generate', { month, clear: true, dryRun: true });
    if (dry.status !== 200 || (dry.json as { dryRun?: boolean })?.dryRun !== true) {
      t.skip('server has no dryRun support yet');
      return;
    }
    const body = dry.json as { assignments: (Assignment & { kept: boolean })[]; summary: { total: number; kept: number; added: number; changed: number; removed: number } };
    const after = (await api('GET', `/api/schedule?month=${month}`)).json as Assignment[];
    assert.equal(after.length, current.length, 'dryRun wrote nothing');
    const d = DF.diffDraft(current, body.assignments, { month });
    assert.equal(d.summary.total, body.summary.total);
    assert.equal(d.summary.added, body.summary.added);
    assert.equal(d.summary.changed, body.summary.changed);
    assert.equal(d.summary.removed, body.summary.removed);
    assert.equal(d.summary.kept, body.summary.kept);
  });
});

// ─── v2.2 station / leave rules ───

describe('coverage: any_role stations and leave types', () => {
  it('an any_role station needs N people of either role, and an MLT alone is fine', () => {
    const poc = { id: 99, name: 'Point of Care', require_cls: 1, any_role: 1, min_staff_am: 1, min_mlt: 0, is_active: 1 };
    const mlt = ctx.employees.find(e => e.role === 'mlt')!;
    const date = '2026-12-08';
    const band = CV.coverageBand({
      dates: [date], stations: [poc], people: ctx.employees, timeOff: [], shift: 'am',
      assignments: [{ employee_id: mlt.id, date, shift_name: 'AM', station_id: 99 }],
    });
    assert.equal(band[0].needs.total, 1);
    assert.equal(band[0].needs.breakdown, '1 CLS or MLT');
    assert.deepEqual([band[0].cells[0].short, band[0].cells[0].mltAlone], [false, false]);
    const empty = CV.coverageBand({ dates: [date], stations: [poc], people: ctx.employees, timeOff: [], shift: 'am', assignments: [] });
    assert.equal(CV.coverageText(empty[0].cells[0]), '0/1');
  });

  it('sick, LOA and jury leave are full days even when off_type says custom', () => {
    assert.equal(CV.isFullDayLeave({ off_type: 'custom', leave_type: 'sick' }), true);
    assert.equal(CV.isFullDayLeave({ off_type: 'custom', leave_type: 'pto' }), false);
    assert.equal(CV.isFullDayLeave({ off_type: 'full', leave_type: 'pto' }), true);
    const inp = { codeOf: () => 'C', whereOf: () => 'Chemistry', monthScheduled: true };
    assert.equal(MV.cellState('2026-12-08', undefined, { off_type: 'custom', leave_type: 'jury' }, inp).code, 'J');
    const keys = CV.leaveConflictKeys([{ employee_id: 1, date: '2026-12-08' }], [{ employee_id: 1, date: '2026-12-08', off_type: 'custom', leave_type: 'loa' }]);
    assert.ok(keys.has('1-2026-12-08'));
  });
});

describe('mix vs target while data is still loading', () => {
  it('does not throw when assignments arrive before the station list', () => {
    const r = MX.mixVsTarget({ id: 1, role: 'cls', stations: [] }, [{ employee_id: 1, station_id: 2 }, { employee_id: 1, station_id: 3 }], [], codeOf);
    assert.equal(r.benchDays, 0);
    assert.equal(r.text, '');
  });
});

describe('issue cards: grouped person-level warnings', () => {
  it('a group of hours warnings is titled by people, not by the first person', () => {
    const people = ctx.employees.filter(e => ['Randy', 'Angie'].includes(e.name));
    const cards = IC.buildIssueCards({
      warnings: [
        'Randy is 14.5h under target in week of 2026-12-27',
        'Angie is 12.0h under target in week of 2026-11-29',
        'Angie is 11.0h under target in week of 2026-12-27',
      ],
      filter: 'am' as any, stations: [], people: people as any, codeOf: () => 'C', coverage: [],
      fixContext: () => null, assignmentFor: () => null,
    });
    const hours = cards.find(c => c.id === 'warn:hours');
    assert.ok(hours, `no hours card in ${JSON.stringify(cards.map(c => c.id))}`);
    assert.equal(hours!.title, '2 people off their weekly hours target (3 weeks)');
    assert.ok(hours!.body.includes('Randy · week of') && hours!.body.includes('Angie · week of'), hours!.body);
    assert.ok(!/^3 × /.test(hours!.title));
  });
});
