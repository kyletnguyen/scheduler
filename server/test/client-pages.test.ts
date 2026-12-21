/**
 * Pure helpers behind the v2.2 pages (client/src/utils), run here against the seed data and
 * a generated month (via the shared harness):
 *  - stationMix.ts     — the profile's station-mix editor (whole %, total 100, Admin separate)
 *  - weekendStrip.ts   — on/off weekends + swing days, matched to what the engine generated
 *  - rulesChecklist.ts — grouping, status words, confirmed ticks, the "Copy checklist" text
 *  - dayBoard.ts       — who is at each station / off / not available (why) / on leave
 *  - printSheet.ts     — the PDF data: Posted box, Notes, markers, leave + TRN/ORN codes,
 *                        weekly hours flagged only in full, leave-free weeks
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fsMod from 'node:fs';
import pathMod from 'node:path';
import { fileURLToPath as toPath } from 'node:url';
import { createHarness, dow, monthDates, type Assignment, type Ctx, type Harness } from './harness.js';
import type * as MixMod from '../../client/src/utils/stationMix.js';
import type * as StripMod from '../../client/src/utils/weekendStrip.js';
import type * as RulesMod from '../../client/src/utils/rulesChecklist.js';
import type * as BoardMod from '../../client/src/utils/dayBoard.js';
import type * as AvMod from '../../client/src/utils/availability.js';
import type * as PrintMod from '../../client/src/utils/printSheet.js';
import type * as StylesMod from '../../client/src/utils/stationStyles.js';

let mix: typeof MixMod;
let ws: typeof StripMod;
let rc: typeof RulesMod;
let db: typeof BoardMod;
let av: typeof AvMod;
let ps: typeof PrintMod;
let st: typeof StylesMod;
let h: Harness;
let ctx: Ctx;
let dec: Assignment[];

const MONTH = '2026-12';
// Leave inserted before generating, so the engine and the board both see it.
const LEAVE = [
  { name: 'Angie', date: '2026-12-22' },
  { name: 'Angie', date: '2026-12-23' },
  { name: 'Heather', date: '2026-12-15' },
];

/** Employees in the shape GET /api/employees returns (constraints + stations with weight/priority). */
function apiEmployees() {
  return ctx.employees.map(e => ({
    ...e,
    is_active: 1,
    constraints: ctx.constraints.filter(c => c.employee_id === e.id),
    stations: ctx.quals.filter(q => q.employee_id === e.id).map(q => {
      const s = ctx.stations.find(x => x.id === q.station_id)!;
      return { id: s.id, name: s.name, abbr: s.abbr, weight: q.weight, priority: q.priority };
    }),
  }));
}

/** Generated assignments in the shape GET /api/schedule returns. */
function apiAssignments() {
  return dec.map((a, i) => ({
    ...a,
    id: i + 1,
    shift_name: ctx.shifts.find(s => s.id === a.shift_id)!.name,
    station_name: a.station_id == null ? null : ctx.stations.find(s => s.id === a.station_id)?.name ?? null,
  }));
}

const empNamed = (name: string) => {
  const e = ctx.employees.find(x => x.name === name);
  assert.ok(e, `seed employee ${name}`);
  return e!;
};

before(async () => {
  mix = await import('../../client/src/utils/stationMix.js');
  ws = await import('../../client/src/utils/weekendStrip.js');
  rc = await import('../../client/src/utils/rulesChecklist.js');
  db = await import('../../client/src/utils/dayBoard.js');
  av = await import('../../client/src/utils/availability.js');
  ps = await import('../../client/src/utils/printSheet.js');
  st = await import('../../client/src/utils/stationStyles.js');
  h = await createHarness();
  const ins = h.db.prepare("INSERT INTO time_off (employee_id, date, off_type) VALUES (?, ?, 'full')");
  for (const l of LEAVE) ins.run(h.context().employees.find(e => e.name === l.name)!.id, l.date);
  ctx = h.context();
  dec = h.generate(MONTH).assignments;
});

// ─── Station mix ───

describe('station mix editor', () => {
  const CH = { id: 2, name: 'Chemistry', abbr: 'CH' };
  const HM = { id: 1, name: 'Hematology/UA', abbr: 'HM' };
  const MC = { id: 3, name: 'Microbiology', abbr: 'MC' };
  const AD = { id: 6, name: 'Admin', abbr: 'AD' };

  it('turns weights into whole percents that total 100, with the Admin desk kept apart', () => {
    const s = mix.mixFromQualifications([{ ...CH, weight: 60 }, { ...HM, weight: 40 }, { ...AD, weight: 30 }]);
    assert.deepEqual(s.bench, [{ stationId: 2, pct: 60 }, { stationId: 1, pct: 40 }]);
    assert.deepEqual(s.desk, { stationId: 6, weight: 30 });
    assert.equal(mix.mixTotal(s), 100);
    const thirds = mix.mixFromQualifications([{ ...CH, weight: 50 }, { ...HM, weight: 50 }, { ...MC, weight: 50 }]);
    assert.deepEqual(thirds.bench.map(e => e.pct), [34, 33, 33]);
    assert.equal(mix.mixTotal(thirds), 100);
    // Old 0–100 slider weights that don't sum to 100 are scaled (here 70:35 → 67/33)
    assert.deepEqual(mix.mixFromQualifications([{ ...CH, weight: 70 }, { ...HM, weight: 35 }]).bench.map(e => e.pct), [67, 33]);
  });

  it('checks the total instead of silently rebalancing', () => {
    let s = mix.mixFromQualifications([{ ...CH, weight: 50 }, { ...HM, weight: 50 }]);
    s = mix.setBenchPercent(s, 2, 60);
    assert.deepEqual(s.bench.map(e => e.pct), [60, 50]);
    assert.deepEqual(mix.mixCheck(s), { total: 110, ok: false, message: 'Total 110% · remove 10% to save' });
    s = mix.setBenchPercent(s, 1, 30);
    assert.equal(mix.mixCheck(s).message, 'Total 90% · add 10% to save');
    s = mix.setBenchPercent(s, 1, 40);
    assert.deepEqual(mix.mixCheck(s), { total: 100, ok: true, message: 'Total 100% ✓' });
    assert.equal(mix.setBenchPercent(s, 1, 250).bench[1].pct, 100, 'clamped to 0..100');
    assert.equal(mix.parsePercent('45%'), 45);
    assert.equal(mix.parsePercent(''), 0);
    assert.equal(mix.parsePercent('4.5'), null);
  });

  it('a new station takes what is left of 100; removing one leaves the others alone', () => {
    let s = mix.mixFromQualifications([{ ...CH, weight: 60 }, { ...HM, weight: 40 }]);
    s = mix.toggleBenchStation(s, 3);
    assert.deepEqual(s.bench.find(e => e.stationId === 3), { stationId: 3, pct: 0 });
    s = mix.setBenchPercent(s, 2, 40);
    s = mix.toggleBenchStation(s, 3); // remove
    s = mix.toggleBenchStation(s, 3); // add back: takes the 20 left over
    assert.equal(s.bench.find(e => e.stationId === 3)!.pct, 20);
    assert.ok(mix.mixCheck(s).ok);
    assert.deepEqual(mix.evenSplit(s).bench.map(e => e.pct), [34, 33, 33]);
  });

  it('saves bench percents as weights plus the desk weight, and counts changes', () => {
    const before = mix.mixFromQualifications([{ ...CH, weight: 50 }, { ...HM, weight: 50 }, { ...AD, weight: 20 }]);
    let s = mix.setBenchPercent(mix.setBenchPercent(before, 2, 60), 1, 40);
    s = mix.setDesk(s, { stationId: 6, weight: 25 });
    assert.deepEqual(mix.mixPayload(s), [{ station_id: 2, weight: 60 }, { station_id: 1, weight: 40 }, { station_id: 6, weight: 25 }]);
    assert.equal(mix.mixChangeCount(before, s), 3);
    assert.equal(mix.mixChangeCount(before, before), 0);
    // The engine's target (benchShares) reads the saved weights back as the same percents
    const shares = st.benchShares([{ stationId: 2, name: 'Chemistry', weight: 60 }, { stationId: 1, name: 'Hematology/UA', weight: 40 }, { stationId: 6, name: 'Admin', weight: 25 }]).shares;
    assert.equal(shares.get(2), 0.6);
    assert.equal(shares.get(6), undefined);
  });

  it('actual mix from a generated month excludes Admin days', () => {
    const jethro = empNamed('Jethro');
    const rows = apiAssignments().filter(a => a.employee_id === jethro.id);
    const actual = mix.actualMix(rows);
    const adminId = ctx.adminStationId!;
    assert.equal(actual.deskDays, rows.filter(a => a.station_id === adminId).length);
    assert.equal(actual.benchDays, rows.filter(a => a.station_id != null && a.station_id !== adminId).length);
    if (actual.benchDays) assert.equal(actual.entries.reduce((a, e) => a + e.pct, 0), 100);
    assert.ok(actual.entries.every(e => e.name !== 'Admin'));
    assert.equal(mix.formatMix([{ name: 'Chemistry', pct: 32 }, { name: 'Hematology/UA', pct: 68 }]), 'Chemistry 32%, Hematology/UA 68%');
  });
});

// ─── Weekend strip ───

describe('weekend strip against a generated month', () => {
  const stripFor = (name: string) => {
    const e = empNamed(name);
    const cons = ctx.constraints.filter(c => c.employee_id === e.id);
    const rot = e.role === 'admin' ? ws.supervisorRotation(apiEmployees(), e.id) : undefined;
    const rule = ws.weekendRuleOf(cons, { supervisorRotation: rot });
    const worked = dec.filter(a => a.employee_id === e.id).map(a => a.date);
    const leave = ctx.timeOff.filter(t => t.employee_id === e.id && t.off_type === 'full').map(t => ({ date: t.date, code: 'PTO' }));
    return { e, rule, worked, strip: ws.weekendStrip({ month: MONTH, rule, offPattern: ws.offPatternOf(cons), workedDates: worked, leave, scheduled: true, employmentType: e.employment_type }) };
  };

  it('Angie (every other weekend, group A): works Dec 5–6 and 19–20 with her swing days off', () => {
    const { rule, worked, strip } = stripFor('Angie');
    assert.deepEqual(rule, { kind: 'alternating', group: 'A' });
    assert.deepEqual(strip.map(s => s.label), ['Dec 5–6', 'Dec 12–13', 'Dec 19–20', 'Dec 26–27']);
    assert.deepEqual(strip.map(s => s.planned), ['on', 'off', 'on', 'off']);
    assert.deepEqual(strip.map(s => s.status), ['working', 'off', 'working', 'off']);
    // Worked days in the strip are exactly her generated Sat/Sun assignments
    const wk = worked.filter(d => dow(d) === 0 || dow(d) === 6).sort();
    assert.deepEqual(strip.flatMap(s => s.worked).sort(), wk);
    // Pattern A then B: off Thu 3 + Mon 7, then Fri 18 + Tue 22 — but Dec 22 is PTO
    assert.deepEqual(strip[0].plannedSwing, ['2026-12-03', '2026-12-07']);
    assert.deepEqual(strip[0].swingOff, ['2026-12-03', '2026-12-07']);
    assert.equal(strip[0].note, 'Off Thu 3 + Mon 7');
    assert.deepEqual(strip[2].plannedSwing, ['2026-12-18', '2026-12-22']);
    assert.ok(strip[2].swingOff.includes('2026-12-18'));
    assert.ok(!strip[2].swingOff.includes('2026-12-22'), 'a PTO day is leave, not a swing day');
    assert.match(strip[2].note, /^Off Fri 18.*\(Tue 22 is PTO, Wed 23 is PTO\)|^Off Fri 18.*\(Tue 22 is PTO\)/);
  });

  it('every planned swing day of every alternating full-timer is a day off in the generated month', () => {
    for (const e of ctx.employees.filter(x => x.employment_type !== 'per-diem' && x.role !== 'admin')) {
      const { rule, strip } = stripFor(e.name);
      if (rule.kind !== 'alternating' || rule.group === 'auto') continue;
      const mine = new Set(dec.filter(a => a.employee_id === e.id).map(a => a.date));
      for (const s of strip) {
        assert.equal(s.status === 'working', s.planned === 'on', `${e.name} ${s.label}: worked weekends follow group ${rule.group}`);
        for (const d of s.plannedSwing.filter(x => x.startsWith(MONTH))) assert.ok(!mine.has(d), `${e.name} works ${d}, a swing day`);
      }
    }
  });

  it('shows the plan before the month is scheduled, and per diem staff get no swing days', () => {
    const angie = stripFor('Angie');
    const plan = ws.weekendStrip({ month: '2027-01', rule: angie.rule, workedDates: [], scheduled: false, employmentType: 'full-time' });
    // Group A carries across months: weekend index 0 (Jan 2–3) is ON
    assert.equal(plan[0].label, 'Jan 2–3');
    assert.equal(plan[0].planned, 'on');
    assert.equal(plan[0].status, 'not-scheduled');
    assert.match(plan[0].note, /^Planned: off /);
    const mitzi = stripFor('Mitzi');
    assert.ok(mitzi.strip.every(s => s.swingOff.length === 0 && s.plannedSwing.length === 0));
    const tan = stripFor('Tan');
    assert.equal(tan.rule.kind, 'rotation');
    assert.equal(tan.strip.filter(s => s.status === 'working').length, tan.strip.filter(s => s.planned === 'on').length);
  });
});

// ─── Rules checklist ───

describe('rules checklist', () => {
  const data = {
    month: MONTH,
    rules: [
      { id: 'alt-weekends', category: 'Weekends', title: 'Every other weekend for full-time staff', description: '', enforcedBy: ['generator', 'warning'] as const, tests: ['a', 'b'], status: 'holds' as const, violations: [] },
      { id: 'no-b2b', category: 'Weekends', title: 'No back-to-back weekends', description: '', enforcedBy: ['generator', 'manual-edit check'] as const, tests: ['c'], status: 'violated' as const, violations: [{ date: '2026-12-12', employee: 'Janelle', detail: 'works back-to-back weekends' }, { detail: 'month-level issue' }] },
      { id: 'bb-cls', category: 'Stations', title: 'Blood Bank is CLS only', description: '', enforcedBy: ['manual-edit check'] as const, policyKey: 'mlt_alone_weekend_hema_chem', policyValue: 'allowed', tests: [], status: 'not-checked' as const, violations: [] },
    ].map(r => ({ ...r, enforcedBy: [...r.enforcedBy] })),
  };

  it('groups by category in server order and words each status', () => {
    assert.deepEqual(rc.groupRules(data.rules).map(g => [g.category, g.rules.length]), [['Weekends', 2], ['Stations', 1]]);
    assert.deepEqual(data.rules.map(rc.statusText), ['✓ Holds', '✕ 2 violations', '– Not checked']);
    assert.equal(rc.violationHref(MONTH, data.rules[1].violations[0]), '/day/2026-12-12');
    assert.equal(rc.violationHref(MONTH, data.rules[1].violations[1]), '/?month=2026-12');
    assert.equal(rc.violationLine(data.rules[1].violations[0]), 'Sat Dec 12 · Janelle · works back-to-back weekends');
  });

  it('keeps confirmed ticks by rule id and survives bad storage', () => {
    const set = rc.toggleConfirmed(rc.parseConfirmed(null), 'no-b2b');
    const raw = rc.serializeConfirmed(rc.toggleConfirmed(set, 'alt-weekends'));
    assert.equal(raw, '["alt-weekends","no-b2b"]');
    assert.deepEqual([...rc.toggleConfirmed(rc.parseConfirmed(raw), 'no-b2b')], ['alt-weekends']);
    assert.equal(rc.parseConfirmed('{not json').size, 0);
    assert.equal(rc.parseConfirmed('{"a":1}').size, 0);
  });

  it('exports the checklist as plain text', () => {
    const text = rc.checklistText(data, new Set(['alt-weekends']), { generatedOn: '2026-12-19' });
    assert.equal(text, [
      'Scheduling rules checklist — December 2026',
      'Generated 2026-12-19',
      '3 rules · 1 hold · 1 violated (2 violations) · 1 not checked · 1 of 3 confirmed',
      '',
      'WEEKENDS',
      '[x] Every other weekend for full-time staff — ✓ Holds',
      '    Enforced by: Generator, Warning · Verified by 2 tests',
      '[ ] No back-to-back weekends — ✕ 2 violations',
      '    Enforced by: Generator, Manual-edit check · Verified by 1 test',
      '    - Sat Dec 12 · Janelle · works back-to-back weekends',
      '    - month-level issue',
      '',
      'STATIONS',
      '[ ] Blood Bank is CLS only — – Not checked',
      '    Enforced by: Manual-edit check · Policy: mlt_alone_weekend_hema_chem = allowed · Verified by 0 tests',
      '',
    ].join('\n'));
  });
});

// ─── Day board ───

describe('day board grouping matches a generated day', () => {
  const boardFor = (date: string, shift = 'AM', mltAloneWeekend = true) => db.buildDayBoard({
    date, shift,
    employees: apiEmployees(),
    stations: ctx.stations.map(s => ({ ...s, is_active: 1 })),
    assignments: apiAssignments(),
    timeOff: ctx.timeOff,
    mltAloneWeekend,
  });

  it('puts every AM assignment in its station column exactly once', () => {
    for (const date of ['2026-12-15', '2026-12-05', '2026-12-24']) {
      const board = boardFor(date);
      const am = apiAssignments().filter(a => a.date === date && a.shift_name === 'AM');
      assert.ok(am.length > 0, `${date} has AM staff`);
      const seen = board.columns.flatMap(c => c.people.map(p => [p.employee.id, c.station.id]));
      assert.deepEqual(
        [...seen, ...board.unplaced.map(p => [p.employee.id, null])].sort((a, b) => Number(a[0]) - Number(b[0])),
        am.map(a => [a.employee_id, a.station_id]).sort((a, b) => Number(a[0]) - Number(b[0])),
      );
      for (const c of board.columns) {
        assert.equal(c.have.cls, c.people.filter(p => p.counts && p.role !== 'mlt').length);
        assert.equal(c.have.mlt, c.people.filter(p => p.counts && p.role === 'mlt').length);
      }
    }
  });

  it('sorts everyone else into off / not available (with the reason) / leave / another shift', () => {
    const date = '2026-12-15'; // Tuesday; Heather is on PTO
    const board = boardFor(date);
    const all = apiEmployees();
    const am = new Set(apiAssignments().filter(a => a.date === date && a.shift_name === 'AM').map(a => a.employee_id));
    const lanes = [...board.off, ...board.unavailable, ...board.leave, ...board.otherShift].map(p => p.employee.id);
    assert.equal(new Set(lanes).size, lanes.length, 'nobody in two lanes');
    for (const id of lanes) assert.ok(!am.has(id), 'lanes hold only people not on the AM board');
    // AM people not working AM today are all accounted for
    for (const e of all.filter(x => db.shiftFits(x, 'am') && !am.has(x.id))) assert.ok(lanes.includes(e.id), `${e.name} is in a lane`);
    assert.equal(lanes.length + am.size + board.hiddenOtherShiftStaff, all.length);

    assert.deepEqual(board.leave.map(l => [l.employee.name, l.leave.code]), [['Heather', 'PTO']]);
    // Per diem weekday-blocked staff are "not available" with the availability helper's reason
    const mitzi = board.unavailable.find(u => u.employee.name === 'Mitzi');
    assert.ok(mitzi, 'Mitzi is not available on a Tuesday');
    assert.deepEqual(mitzi!.reasons, ['blocked Tuesdays']);
    assert.equal(mitzi!.overridable, true);
    for (const u of board.unavailable) {
      const a = av.employeeAvailability(u.employee, date, ctx.timeOff, apiAssignments(), {});
      assert.deepEqual(u.reasons, a.blocks.filter(b => b.kind !== 'pto' && b.kind !== 'scheduled').map(b => b.reason));
    }
    for (const o of board.off) assert.ok(av.employeeAvailability(o.employee, date, ctx.timeOff, apiAssignments(), {}).available);
  });

  it('states each requirement, pairs MLTs with the CLS at their station, and reports shortfalls', () => {
    const board = boardFor('2026-12-15');
    const micro = board.columns.find(c => c.station.name === 'Microbiology')!;
    assert.equal(micro.requirement, 'Needs 2 CLS + 1 MLT');
    assert.equal(micro.status, micro.met ? 'met' : micro.status);
    const bb = board.columns.find(c => c.station.name === 'Blood Bank')!;
    assert.equal(bb.requirement, 'Needs 1 CLS · MLTs not allowed');
    const admin = board.columns[board.columns.length - 1];
    assert.ok(admin.isAdmin, 'Admin desk is the last column');
    assert.equal(admin.requirement, 'Supervisors · not counted in coverage');
    for (const c of board.columns.filter(x => !x.isAdmin)) {
      for (const p of c.people.filter(x => x.role === 'mlt')) {
        assert.deepEqual(p.pairedWith, c.people.filter(x => x.counts && x.role !== 'mlt').map(x => x.employee.name));
      }
      assert.equal(c.met, c.have.cls >= c.need.cls && c.have.cls + c.have.mlt >= c.need.total);
    }
    assert.equal(board.allMet, board.columns.every(c => c.met));
    assert.deepEqual(board.short, board.columns.filter(c => !c.met).map(c => `${c.station.name} ${c.status}`));
    assert.equal(db.dayStatus(board).label, board.allMet && !board.unplaced.length ? 'OK' : db.dayStatus(board).label);
  });

  it('on a weekend Hema and Chem share one person when an MLT may work alone', () => {
    const sat = monthDates(MONTH).find(d => dow(d) === 6)!;
    const board = boardFor(sat);
    const hc = board.columns.filter(c => ['Hematology/UA', 'Chemistry'].includes(c.station.name));
    assert.ok(hc.every(c => c.requirement.startsWith('Weekend · Hema and Chem share 1 person')));
    const covered = hc.some(c => c.people.some(p => p.counts));
    assert.ok(hc.every(c => c.met === covered));
    const strict = boardFor(sat, 'AM', false).columns.filter(c => ['Hematology/UA', 'Chemistry'].includes(c.station.name));
    assert.ok(strict.every(c => c.requirement === 'Weekend · needs 1 CLS (MLTs pair with a CLS)'));
  });

  it('counts training / orientation people but not toward coverage; week strip is Sun–Sat', () => {
    const date = '2026-12-15';
    const rows = apiAssignments();
    const target = rows.find(a => a.date === date && a.shift_name === 'AM' && a.station_name === 'Microbiology')!;
    const withTrn = rows.map(a => (a === target ? { ...a, activity: 'TRN' } : a));
    const board = db.buildDayBoard({ date, shift: 'AM', employees: apiEmployees(), stations: ctx.stations.map(s => ({ ...s, is_active: 1 })), assignments: withTrn, timeOff: ctx.timeOff });
    const p = board.columns.find(c => c.station.name === 'Microbiology')!.people.find(x => x.employee.id === target.employee_id)!;
    assert.equal(p.activity, 'TRN');
    assert.equal(p.counts, false);
    assert.match(p.sub, /training · not counted/);
    assert.deepEqual(db.weekOf('2026-12-15'), ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
    assert.equal(db.dayStatus(boardFor('2027-01-05')).label, 'Not scheduled');
  });
});

// ─── PDF data ───

describe('PDF data builder', () => {
  const getStationDisplay = (name: string) => st.getStationStyle(name, ctx.stations as any);
  const post = { posted_at: '2026-11-23 12:00:00', initials: 'ja', version: 4, notes: 'Holiday coverage: 12/24 and 12/25 confirmed.\n\n  Call-ins go to Darwin.  ' };
  const markers = [
    { date: '2026-12-05', kind: 'attest' as const, label: null },
    { date: '2026-12-11', kind: 'flag' as const, label: 'Payday' },
    { date: '2026-12-25', kind: 'holiday' as const, label: 'Christmas' },
  ];
  const sheetInput = (extras: PrintMod.PrintExtras | null) => {
    const employees = apiEmployees().map(e => ({ ...e, created_at: '', email: null })) as any[];
    const rows = apiAssignments();
    const nancy = empNamed('Nancy'), heather = empNamed('Heather'), gaby = empNamed('Gaby');
    // Training at Micro, orientation, and three leave types
    const trn = rows.find(a => a.employee_id === nancy.id && a.station_name === 'Microbiology')!;
    const orn = rows.find(a => a.employee_id === gaby.id && a.shift_name === 'AM')!;
    const assignments = rows.map(a => (a === trn ? { ...a, activity: 'TRN' } : a === orn ? { ...a, activity: 'orientation' } : a));
    const timeOff = [
      ...ctx.timeOff.map((t, i) => ({ ...t, id: i + 1, start_time: null, end_time: null, reason: null, employee_name: '' })),
      { id: 90, employee_id: nancy.id, date: '2026-12-29', off_type: 'full' as const, leave_type: 'sick', start_time: null, end_time: null, reason: null, employee_name: 'Nancy' },
      { id: 91, employee_id: gaby.id, date: '2026-12-30', off_type: 'full' as const, leave_type: 'jury', start_time: null, end_time: null, reason: null, employee_name: 'Gaby' },
      { id: 92, employee_id: heather.id, date: '2026-12-31', off_type: 'full' as const, leave_type: 'loa', start_time: null, end_time: null, reason: null, employee_name: 'Heather' },
    ];
    return { trn, orn, nancy, gaby, heather, input: { month: MONTH, employees, shifts: ctx.shifts as any, assignments: assignments as any, timeOff: timeOff as any, getStationDisplay, extras, fallbackHolidays: ['2026-12-25'] } };
  };

  it('fills the Posted box and Notes from the newest post', () => {
    const newest = ps.latestPost([{ ...post, version: 3, posted_at: '2026-11-20 12:00:00' }, post, { ...post, version: 2 }]);
    assert.equal(newest?.version, 4);
    const sheet = ps.buildPostedSheet(sheetInput({ post, markers }).input);
    assert.deepEqual(sheet.posted, { date: '11/23/2026', initials: 'JA', text: '11/23/2026 JA', version: 'Version 4' });
    assert.deepEqual(sheet.notes, ['Holiday coverage: 12/24 and 12/25 confirmed.', 'Call-ins go to Darwin.']);
    const none = ps.buildPostedSheet(sheetInput({ post: null, markers }).input);
    assert.equal(none.posted, null);
    assert.deepEqual(none.notes, []);
  });

  it('draws the month’s markers: ATTEST over the Sat–Sun pair, flag days, holidays', () => {
    const sheet = ps.buildPostedSheet(sheetInput({ post, markers }).input);
    assert.equal(sheet.days[0], '2026-12-01');
    assert.equal(sheet.days[sheet.days.length - 1], '2027-01-01', 'runs to the Friday after the month');
    const m = (d: string) => sheet.markers.find(x => x.date === d)!;
    assert.deepEqual([m('2026-12-05').attest, m('2026-12-05').attestSpan, m('2026-12-06').attest], ['start', 2, 'cont']);
    assert.equal(m('2026-12-19').attest, null, 'only the markers given — no extra defaults');
    assert.equal(m('2026-12-11').flag, 'Payday');
    assert.equal(m('2026-12-25').holiday, true);
    assert.equal(m('2026-12-25').holidayLabel, 'Christmas');
    assert.ok(sheet.attestShown && sheet.flagsShown && sheet.holidaysShown);
    // Markers that couldn't be loaded → defaults (every other full weekend + fallback holidays)
    const fb = ps.buildPostedSheet(sheetInput({ post, markers: null }).input);
    assert.deepEqual(fb.markers.filter(x => x.attest === 'start').map(x => x.date), ['2026-12-05', '2026-12-19']);
    assert.deepEqual(fb.markers.filter(x => x.holiday).map(x => x.date), ['2026-12-25']);
    assert.ok(!fb.flagsShown);
  });

  it('prints leave types (PTO / S / LOA / J) and TRN / ORN activity codes', () => {
    const { input, trn, orn, nancy, gaby, heather } = sheetInput({ post, markers });
    const sheet = ps.buildPostedSheet(input);
    const rowOf = (id: number) => sheet.groups.flatMap(g => g.items).find(i => i.kind === 'row' && i.emp.id === id) as Extract<PrintMod.SheetItem, { kind: 'row' }>;
    const cell = (id: number, date: string) => rowOf(id).cells[sheet.days.indexOf(date)];
    assert.equal(cell(nancy.id, trn.date)?.text, 'TRN M');
    assert.equal(cell(nancy.id, trn.date)?.kind, 'activity');
    assert.equal(cell(gaby.id, orn.date)?.text, 'ORN');
    assert.equal(cell(nancy.id, '2026-12-29')?.text, 'S');
    assert.equal(cell(gaby.id, '2026-12-30')?.text, 'J');
    assert.equal(cell(heather.id, '2026-12-31')?.text, 'LOA');
    assert.equal(cell(heather.id, '2026-12-15')?.text, 'PTO');
    const mlt = sheet.groups.find(g => g.role === 'mlt')!;
    const codes = mlt.legend.map(l => l.code);
    for (const c of ['TRN', 'ORN', 'PTO', 'S', 'J', 'LOA']) assert.ok(codes.includes(c), `legend has ${c}`);
    assert.ok(codes.indexOf('TRN') < codes.indexOf('PTO') && codes.indexOf('PTO') < codes.indexOf('OFF'));
  });

  it('flags weekly hours only in full weeks without leave', () => {
    const angie = { ...empNamed('Angie'), target_hours_week: 40 };
    const rows = apiAssignments();
    const timeOff = ctx.timeOff;
    const weeks = ps.personalWeeks(angie, MONTH, rows, timeOff);
    assert.deepEqual(weeks.map(w => w.label), ['Nov 29 – Dec 5', 'Dec 6 – 12', 'Dec 13 – 19', 'Dec 20 – 26', 'Dec 27 – Jan 2']);
    assert.equal(weeks[0].partialWeek, true);
    assert.equal(weeks[4].partialWeek, true);
    assert.equal(weeks[3].leaveDays, 2);
    assert.equal(weeks[3].leaveText, '2 PTO');
    for (const w of [weeks[0], weeks[3], weeks[4]]) assert.equal(w.flag, null, `${w.label} not flagged`);
    // A full, leave-free week is flagged when it misses the target
    const short = rows.filter(a => !(a.employee_id === angie.id && a.date === '2026-12-09'));
    const w2 = ps.personalWeeks(angie, MONTH, short, timeOff)[1];
    assert.equal(weeks[1].hours, 40, 'the generator meets her 40 h in a full week');
    assert.equal(weeks[1].flag, null);
    assert.equal(w2.flag, 'under');
    assert.equal(w2.flagText, '8 h under 40 h');
    const s = ps.personalSummary(angie, MONTH, rows, timeOff);
    assert.equal(s.leaveText, '2 PTO');
    assert.equal(s.shifts, rows.filter(a => a.employee_id === angie.id).length);
  });
});

// ─── v2.2 station roles, policy values, coverage ───

describe('any-role stations (Point of Care) and policy helpers', () => {
  let sn: typeof import('../../client/src/utils/stationNeeds.js');
  let pol: typeof import('../../client/src/utils/policy.js');
  let cov: typeof import('../../client/src/utils/stationCoverage.js');
  before(async () => {
    sn = await import('../../client/src/utils/stationNeeds.js');
    pol = await import('../../client/src/utils/policy.js');
    cov = await import('../../client/src/utils/stationCoverage.js');
  });
  const poc = () => {
    const row = h.db.prepare("SELECT * FROM stations WHERE abbr = 'POC'").get() as any;
    assert.ok(row, 'migration 006 adds Point of Care');
    return row;
  };

  it('stationNeeds shows Point of Care as "1 person (CLS or MLT)" with no MLT slot', () => {
    const p = poc();
    assert.equal(p.is_active, 0);
    assert.equal(p.any_role, 1);
    const n = sn.stationNeeds(p, 'am');
    assert.deepEqual(n, { cls: 0, mlt: 0, total: 1, anyRole: true, breakdown: '1 person (CLS or MLT)', label: '1 person (CLS or MLT)' });
    assert.equal(sn.mltSlots(p), 0);
    assert.equal(sn.stationNeeds({ ...p, min_staff_am: 2 }, 'am').label, '2 people (CLS or MLT)');
    // Other stations are unchanged
    const micro = ctx.stations.find(s => s.name === 'Microbiology')!;
    assert.equal(sn.stationNeeds(micro, 'am').label, '3 (2 CLS + 1 MLT)');
    assert.equal(sn.stationNeeds(micro, 'am').anyRole, false);
  });

  it('the day board counts an MLT alone at an any-role station as covered', () => {
    const p = { ...poc(), is_active: 1 };
    const nancy = empNamed('Nancy');
    const date = apiAssignments().find(a => a.employee_id === nancy.id && a.shift_name === 'AM' && dow(a.date) >= 1 && dow(a.date) <= 5)!.date;
    const rows = apiAssignments().map(a => (a.employee_id === nancy.id && a.date === date ? { ...a, station_id: p.id, station_name: p.name } : a));
    const emps = apiEmployees().map(e => (e.id === nancy.id ? { ...e, stations: [...e.stations, { id: p.id, name: p.name, abbr: 'POC', weight: 50, priority: 9 }] } : e));
    const board = db.buildDayBoard({ date, shift: 'AM', employees: emps, stations: [...ctx.stations.map(s => ({ ...s, is_active: 1 })), p], assignments: rows, timeOff: ctx.timeOff });
    const col = board.columns.find(c => c.station.id === p.id)!;
    assert.equal(col.people.length, 1);
    assert.equal(col.people[0].role, 'mlt');
    assert.equal(col.requirement, 'Needs 1 person (CLS or MLT)');
    assert.equal(col.met, true);
    assert.deepEqual(col.issues, []);
    assert.doesNotMatch(col.people[0].sub, /no CLS/);
  });

  it('holidays use the server format: MM-DD or a floating-holiday token', () => {
    assert.equal(pol.toHolidayValue('2026-12-25'), '12-25');
    assert.equal(pol.toHolidayValue('Labor'), 'labor');
    assert.equal(pol.toHolidayValue('13-01'), null);
    assert.deepEqual(pol.normaliseHolidays(['thanksgiving', '12-25', '2027-01-01', '12-25', 'memorial', 'bogus']), ['01-01', '12-25', 'memorial', 'thanksgiving']);
    assert.equal(pol.holidayLabel('07-04'), 'Jul 4 (every year)');
    assert.equal(pol.holidayLabel('memorial'), 'Memorial Day (last Monday in May)');
    assert.equal(rc.policyValueText(['01-01', 'labor']), '01-01, labor');
    assert.equal(rc.policyValueText('not_allowed'), 'not allowed');
  });

  it('who can cover each station on AM follows the placement rules', () => {
    const rows = cov.stationCoverage(ctx.stations as any, apiEmployees() as any, 'am');
    const bb = rows.find(r => r.stationId === ctx.stations.find(s => s.name === 'Blood Bank')!.id)!;
    assert.deepEqual(bb.mlt, [], 'Blood Bank is CLS only');
    assert.ok(bb.cls.length + bb.supervisors.length > 0);
    const all = new Set(rows.flatMap(r => [...r.cls, ...r.supervisors, ...r.mlt]));
    for (const n of all) assert.ok(['am', 'floater'].includes(ctx.employees.find(e => e.name === n)!.default_shift), `${n} works AM`);
  });
});

describe('app shell: shared cache and crash safety', () => {
  // Two pages once cached GET /api/settings under the same key in different shapes; going back
  // to the schedule after Rules, a profile, the day board or Stations crashed it to a white screen.
  it('the settings cache is filled by exactly one function, in one place', () => {
    const fs = fsMod, path = pathMod;
    const here = path.dirname(toPath(import.meta.url));
    const root = path.join(here, '..', '..', 'client', 'src');
    const files: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) files.push(p); } };
    walk(root);
    const owners = files.filter(f => /queryKey:\s*\['settings'\]\s*,\s*queryFn/.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(owners.map(f => path.relative(root, f).replace(/\\/g, '/')), ['hooks/usePolicy.ts']);
    const fetchers = files.filter(f => /export (async )?(function|const) fetchSettings\b/.test(fs.readFileSync(f, 'utf8')));
    assert.deepEqual(fetchers.map(f => path.relative(root, f).replace(/\\/g, '/')), ['api/settings.ts']);
  });

  it('every page is wrapped in an error boundary that resets on navigation', () => {
    const fs = fsMod, path = pathMod;
    const here = path.dirname(toPath(import.meta.url));
    const shell = fs.readFileSync(path.join(here, '..', '..', 'client', 'src', 'components', 'layout', 'AppShell.tsx'), 'utf8');
    assert.match(shell, /<ErrorBoundary resetKey=\{pathname\}>\s*<Outlet \/>\s*<\/ErrorBoundary>/);
  });
});

describe('Stations & codes: lab policies and holidays (replaces the Rules page)', () => {
  let P: typeof import('../../client/src/utils/policy.js');
  before(async () => { P = await import('../../client/src/utils/policy.js'); });

  it('holiday names read as on the card', () => {
    assert.deepEqual(P.holidayName('12-24'), { name: 'Dec 24' });
    assert.deepEqual(P.holidayName('labor'), { name: 'Labor Day', sub: '1st Mon in Sep' });
    assert.deepEqual(P.holidayName('thanksgiving'), { name: 'Thanksgiving', sub: '4th Thu in Nov' });
  });

  it('month + day become an every-year date, clamped to the month (Feb allows 29)', () => {
    assert.equal(P.holidayValue(12, 24), '12-24');
    assert.equal(P.holidayValue(2, 31), '02-29');
    assert.equal(P.holidayValue(4, 31), '04-30');
    assert.equal(P.daysInHolidayMonth(2), 29);
  });

  it('supervisor rotation helper uses the real supervisor count', () => {
    assert.equal(P.rotationHelper(4), 'With 4 supervisors, each works every 4th weekend.');
    assert.equal(P.rotationHelper(2), 'With 2 supervisors, each works every 2nd weekend.');
    assert.equal(P.rotationHelper(3), 'With 3 supervisors, each works every 3rd weekend.');
    assert.equal(P.rotationHelper(1), 'Each one works every few weekends, in order.');
    assert.equal(P.ordinal(11), '11th');
    assert.equal(P.ordinal(22), '22nd');
  });

  it('Help states each lab choice as its current setting', () => {
    assert.match(P.policySentence('mlt_alone_weekend_hema_chem', 'allowed')!, /may work .* alone/);
    assert.match(P.policySentence('mlt_alone_weekend_hema_chem', 'not_allowed')!, /always works with a CLS/);
    assert.match(P.policySentence('supervisor_weekend_rotation', 'once_per_month')!, /at most one weekend a month/);
    assert.equal(P.policySentence('holidays', []), null);
  });

  it('the Rules page is gone: no sidebar entry, /rules redirects to Stations & codes', () => {
    const here = pathMod.dirname(toPath(import.meta.url));
    const src = (...p: string[]) => fsMod.readFileSync(pathMod.join(here, '..', '..', 'client', 'src', ...p), 'utf8');
    assert.doesNotMatch(src('components', 'layout', 'Sidebar.tsx'), /'\/rules'/);
    assert.match(src('App.tsx'), /path="\/rules" element=\{<Navigate to="\/stations" replace \/>\}/);
    assert.equal(fsMod.existsSync(pathMod.join(here, '..', '..', 'client', 'src', 'components', 'rules', 'RulesPage.tsx')), false);
  });
});
