/**
 * Draft mode on the month view (client/src/utils/draftMode.ts) and the station mix tiles
 * (client/src/utils/mixTiles.ts). Pure client logic, imported directly (no React / DOM).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

type DraftMod = typeof import('../../client/src/utils/draftMode.js');
type TilesMod = typeof import('../../client/src/utils/mixTiles.js');
let DM: DraftMod;
let MT: TilesMod;

before(async () => {
  DM = await import('../../client/src/utils/draftMode.js');
  MT = await import('../../client/src/utils/mixTiles.js');
});

// Stations: 1 Hematology/UA (H), 2 Chemistry (C), 3 Micro (M), 4 Blood Bank (BB), 6 Admin (AD)
const STATIONS = [
  { id: 1, name: 'Hematology/UA', abbr: 'HM' },
  { id: 2, name: 'Chemistry', abbr: 'CH' },
  { id: 3, name: 'Microbiology', abbr: 'MC' },
  { id: 4, name: 'Blood Bank', abbr: 'BB' },
  { id: 6, name: 'Admin', abbr: 'AD' },
];
const CODE: Record<number, string> = { 1: 'H', 2: 'C', 3: 'M', 4: 'BB', 6: 'AD' };
const SHIFT: Record<number, string> = { 1: 'AM', 2: 'PM', 3: 'Night' };
const codeOfStation = (s: { id: number }) => CODE[s.id];
const codeOfRow = (r: { shift_id: number; station_id?: number | null }) => (r.station_id != null ? CODE[r.station_id] : SHIFT[r.shift_id]);

describe('draft mode: draft vs saved', () => {
  const saved = [
    { id: 11, employee_id: 1, shift_id: 1, date: '2027-01-04', station_id: 2, locked: 0, source: 'generated', activity: 'work' },
    { id: 12, employee_id: 1, shift_id: 1, date: '2027-01-05', station_id: 2, locked: 1, source: 'manual', activity: 'work' },
    { id: 13, employee_id: 2, shift_id: 1, date: '2027-01-04', station_id: 1, locked: 0, source: 'manual', activity: 'work' },
    { id: 14, employee_id: 3, shift_id: 1, date: '2027-01-04', station_id: 3, locked: 0, source: 'generated', activity: 'work' },
  ];
  const draft = [
    { employee_id: 1, shift_id: 1, date: '2027-01-04', station_id: 1, kept: false }, // C → H
    { employee_id: 1, shift_id: 1, date: '2027-01-05', station_id: 2, kept: true }, // locked, kept
    { employee_id: 2, shift_id: 1, date: '2027-01-04', station_id: 1, kept: true }, // unchanged manual
    { employee_id: 2, shift_id: 1, date: '2027-01-06', station_id: 2, kept: false }, // added
    { employee_id: 4, shift_id: 1, date: '2027-01-06', station_id: 4, kept: false, pinned: true }, // added, pinned
    // employee 3 on the 4th is removed
  ];

  it('changed cells: added / removed / changed, people and count', () => {
    const m = DM.draftMarks(saved, draft, codeOfRow, '2027-01');
    assert.equal(m.changes, 4);
    assert.deepEqual([...m.people].sort(), [1, 2, 3, 4]);
    assert.equal(m.marks.get('1|2027-01-04')!.change, 'changed');
    assert.equal(m.marks.get('1|2027-01-04')!.text, 'H←C');
    assert.equal(m.marks.get('1|2027-01-04')!.main, 'H');
    assert.equal(m.marks.get('1|2027-01-04')!.was, 'C');
    assert.equal(m.marks.get('2|2027-01-06')!.text, '+C');
    assert.equal(m.marks.get('2|2027-01-06')!.was, null);
    assert.equal(m.marks.get('3|2027-01-04')!.text, 'OFF←M');
    assert.equal(m.marks.get('3|2027-01-04')!.main, 'OFF');
    assert.equal(m.marks.has('1|2027-01-05'), false, 'kept cells are not marked');
    assert.equal(m.marks.has('2|2027-01-04'), false, 'unchanged cells are not marked');
    assert.equal(DM.draftSummaryText(m), '4 changes (4 people)');
    assert.equal(DM.draftSummaryText({ changes: 1, people: 1 }), '1 change (1 person)');
    assert.equal(DM.draftSummaryText({ changes: 0, people: 0 }), 'No changes');
    // A shift change with the same station is a change too
    const pm = DM.draftMarks([{ employee_id: 5, shift_id: 1, date: '2027-01-04', station_id: null }], [{ employee_id: 5, shift_id: 2, date: '2027-01-04', station_id: null }], codeOfRow);
    assert.equal(pm.marks.get('5|2027-01-04')!.text, 'PM←AM');
    // Other months are ignored
    assert.equal(DM.draftMarks(saved, draft, codeOfRow, '2027-02').changes, 0);
  });

  it('labels: "+C", "OFF←C", "H←C" with sentences', () => {
    assert.deepEqual(DM.draftCellLabel('added', null, 'C'), { change: 'added', main: '+C', was: null, text: '+C', sentence: 'Draft adds C (off now)' });
    assert.equal(DM.draftCellLabel('removed', 'C', null).text, 'OFF←C');
    assert.equal(DM.draftCellLabel('removed', 'C', null).sentence, 'Draft makes this a day off (now C)');
    assert.equal(DM.draftCellLabel('changed', 'C', 'H').sentence, 'Draft changes C to H');
  });

  it('merges the draft into month-view rows: kept rows keep lock / source / id, new rows are generated or manual (pins)', () => {
    const rows = DM.draftRowsAsAssignments(draft, saved, {
      shiftName: id => SHIFT[id], stationName: id => STATIONS.find(s => s.id === id)?.name ?? null,
      employeeName: id => `E${id}`, employmentType: () => 'full-time',
    });
    assert.equal(rows.length, draft.length);
    const at = (e: number, d: string) => rows.find(r => r.employee_id === e && r.date === d)!;
    assert.equal(at(1, '2027-01-05').id, 12);
    assert.equal(at(1, '2027-01-05').locked, 1);
    assert.equal(at(1, '2027-01-05').source, 'manual');
    assert.equal(at(2, '2027-01-04').id, 13);
    assert.ok(at(1, '2027-01-04').id < 0, 'a changed row is not saved yet');
    assert.equal(at(1, '2027-01-04').station_name, 'Hematology/UA');
    assert.equal(at(1, '2027-01-04').source, 'generated');
    assert.equal(at(1, '2027-01-04').locked, 0);
    assert.equal(at(4, '2027-01-06').source, 'manual', 'pinned rows are saved as manual');
    assert.equal(at(4, '2027-01-06').shift_name, 'AM');
    assert.equal(new Set(rows.map(r => r.id)).size, rows.length, 'ids are unique');
  });

  it('"Show only changed rows" keeps changed and edited people, drops empty bands', () => {
    const bands = [
      { key: 'a', rows: [{ employee: { id: 1 } }, { employee: { id: 2 } }] },
      { key: 'b', rows: [{ employee: { id: 7 } }] },
      { key: 'c', rows: [{ employee: { id: 8 } }, { employee: { id: 3 } }] },
    ];
    const out = DM.filterChangedRows(bands, new Set([1, 3]), new Set([8]));
    assert.deepEqual(out.map(b => b.key), ['a', 'c']);
    assert.deepEqual(out[0].rows.map(r => r.employee.id), [1]);
    assert.deepEqual(out[1].rows.map(r => r.employee.id), [8, 3]);
    assert.equal(bands[0].rows.length, 2, 'input not changed');
  });

  it('after Accept: the saved month must equal the preview', () => {
    const preview = draft.map(({ employee_id, shift_id, date, station_id }) => ({ employee_id, shift_id, date, station_id }));
    assert.deepEqual(DM.compareDraftToSaved(preview, [...preview].reverse(), '2027-01'), { ok: true, missing: 0, extra: 0, differ: 0 });
    const savedNow = [...preview.slice(1), { employee_id: 9, shift_id: 1, date: '2027-01-09', station_id: 1 }];
    savedNow[0] = { ...savedNow[0], station_id: 3 };
    assert.deepEqual(DM.compareDraftToSaved(preview, savedNow), { ok: false, missing: 1, extra: 1, differ: 1 });
  });
});

describe('draft mode: edits become pins and exclusions', () => {
  it('one edit per cell; a later choice replaces the earlier one; remove drops it', () => {
    let list: import('../../client/src/utils/draftMode.js').DraftOverride[] = [];
    list = DM.setOverride(list, { kind: 'pin', employee_id: 2, date: '2027-01-06', station_id: 2, shift_id: 1 });
    list = DM.setOverride(list, { kind: 'off', employee_id: 1, date: '2027-01-04' });
    list = DM.setOverride(list, { kind: 'pin', employee_id: 1, date: '2027-01-03', station_id: 1, shift_id: 1 });
    list = DM.setOverride(list, { kind: 'pin', employee_id: 2, date: '2027-01-06', station_id: 4, shift_id: 1 });
    assert.equal(list.length, 3);
    assert.equal(DM.overrideAt(list, 2, '2027-01-06')!.kind, 'pin');
    assert.deepEqual(DM.overridesToRequest(list), {
      pins: [
        { employee_id: 1, date: '2027-01-03', station_id: 1, shift_id: 1 },
        { employee_id: 2, date: '2027-01-06', station_id: 4, shift_id: 1 },
      ],
      exclusions: [{ employee_id: 1, date: '2027-01-04' }],
    });
    // Same edits in any order → the same request (so the same draft)
    assert.deepEqual(DM.overridesToRequest([...list].reverse()), DM.overridesToRequest(list));
    list = DM.setOverride(list, { kind: 'pin', employee_id: 1, date: '2027-01-04', station_id: 2, shift_id: 1 });
    assert.deepEqual(DM.overridesToRequest(list).exclusions, [], 'a pin replaces the day off');
    list = DM.removeOverride(list, 1, '2027-01-04');
    assert.equal(DM.overrideAt(list, 1, '2027-01-04'), undefined);
    assert.equal(DM.overridesToRequest([]).pins.length, 0);
    assert.equal(DM.overrideText({ kind: 'pin', employee_id: 1, date: 'x', station_id: 4, shift_id: 1 }, id => CODE[id]), 'Kept by you at BB');
    assert.equal(DM.overrideText({ kind: 'off', employee_id: 1, date: 'x' }, id => CODE[id]), 'Kept off by you');
  });

  it('the cell menu: keep current for changed cells, move / day off when working, assign when off', () => {
    const changed = DM.draftCellOptions({ saved: { shift_id: 1, station_id: 2 }, draft: { shift_id: 1, station_id: 1 }, savedCode: 'C' });
    assert.deepEqual(changed.keepCurrent, { label: 'Keep current (C)', override: 'pin' });
    assert.ok(changed.move && changed.dayOff && !changed.assign && !changed.removePin && changed.blocked === null);

    const added = DM.draftCellOptions({ draft: { shift_id: 1, station_id: 1 } });
    assert.deepEqual(added.keepCurrent, { label: 'Keep current (off)', override: 'off' });

    const removed = DM.draftCellOptions({ saved: { shift_id: 1, station_id: 3 }, savedCode: 'M' });
    assert.deepEqual(removed.keepCurrent, { label: 'Keep current (M)', override: 'pin' });
    assert.ok(removed.assign && !removed.move && !removed.dayOff);

    const same = DM.draftCellOptions({ saved: { shift_id: 1, station_id: 1 }, draft: { shift_id: 1, station_id: 1 } });
    assert.equal(same.keepCurrent, null);
    assert.ok(same.move && same.dayOff);

    const offBoth = DM.draftCellOptions({});
    assert.ok(offBoth.assign && offBoth.keepCurrent === null);

    const pinned = DM.draftCellOptions({ draft: { shift_id: 1, station_id: 1 }, override: { kind: 'pin', employee_id: 1, date: 'd', station_id: 1, shift_id: 1 } });
    assert.equal(pinned.removePin, true);

    const locked = DM.draftCellOptions({ saved: { shift_id: 1, station_id: 1, locked: 1 }, draft: { shift_id: 1, station_id: 1 } });
    assert.equal(locked.blocked, 'locked');
    assert.ok(!locked.move && !locked.dayOff && !locked.assign && !locked.keepCurrent);

    const leave = DM.draftCellOptions({ onLeave: true });
    assert.equal(leave.blocked, 'leave');
    assert.ok(!leave.assign);
  });
});

describe('station mix tiles', () => {
  const day = (i: number) => `2027-01-${String(i + 1).padStart(2, '0')}`;
  const rows = (emp: number, spec: Record<number, number>) => {
    const out: { employee_id: number; station_id: number; date: string; activity?: string }[] = [];
    let i = 0;
    for (const [st, n] of Object.entries(spec)) for (let k = 0; k < n; k++) out.push({ employee_id: emp, station_id: Number(st), date: day(i++) });
    return out;
  };
  const pref = (id: number, weight: number) => ({ ...STATIONS.find(s => s.id === id)!, weight });

  it('bench staff: one tile per station, % of bench days, goal, ordered by goal', () => {
    // Angie: C 50 / H 50, worked C 9, H 11
    const angie = { id: 9, name: 'Angie', role: 'cls', stations: [pref(2, 50), pref(1, 50)] };
    const t = MT.mixTiles(angie, rows(9, { 2: 9, 1: 11 }), STATIONS, codeOfStation);
    assert.equal(t.kind, 'bench');
    assert.equal(t.basisDays, 20);
    assert.deepEqual(t.tiles.map(x => x.label), ['H 55%', 'C 45%'], 'equal goals → most worked first');
    assert.deepEqual(t.tiles.map(x => x.goalText), ['goal 50%', 'goal 50%']);
    assert.deepEqual(t.tiles.map(x => x.sub), ['goal 50%', 'goal 50%']);
    assert.equal(t.off, false);
    assert.deepEqual(t.tiles.map(x => x.cue), ['', '']);
    assert.equal(t.note, '');
  });

  it('flags tiles 10+ points from the goal with a text cue; title spells it out', () => {
    // Janelle: H / C / BB 50 each (33/33/34 → whole percents add to 100), worked H 7, C 6, BB 10
    const janelle = { id: 14, name: 'Janelle', role: 'cls', stations: [pref(1, 50), pref(2, 50), pref(4, 50)] };
    const t = MT.mixTiles(janelle, rows(14, { 1: 7, 2: 6, 4: 10 }), STATIONS, codeOfStation);
    const by = new Map(t.tiles.map(x => [x.code, x]));
    assert.equal(by.get('BB')!.pct, 43);
    assert.equal(by.get('H')!.pct, 30);
    assert.equal(by.get('C')!.pct, 26);
    assert.equal(t.tiles.reduce((n, x) => n + (x.goal ?? 0), 0), 100);
    assert.equal(by.get('H')!.goal, 34, 'largest remainder goes to the first station on their list');
    assert.equal(by.get('BB')!.goal, 33);
    assert.equal(by.get('BB')!.delta, 10);
    assert.equal(by.get('BB')!.off, true, '10 points is flagged');
    assert.equal(by.get('BB')!.cue, '▲\u2009+10');
    assert.equal(by.get('H')!.off, false, '4 points is not');
    assert.equal(by.get('C')!.off, false, '7 points is not');
    assert.equal(by.get('C')!.cue, '');
    // Worked more at BB: flagged both ways
    const t2 = MT.mixTiles(janelle, rows(14, { 1: 4, 2: 3, 4: 16 }), STATIONS, codeOfStation);
    const b2 = new Map(t2.tiles.map(x => [x.code, x]));
    assert.equal(b2.get('BB')!.pct, 70);
    assert.equal(b2.get('BB')!.off, true);
    assert.equal(b2.get('BB')!.cue, '▲\u2009+37');
    assert.equal(b2.get('C')!.cue, '▼\u2009\u221220');
    assert.equal(t2.off, true);
    assert.equal(b2.get('BB')!.title, 'Janelle · Blood Bank: 70% of 23 bench days (16 days) · goal 33%');
    assert.equal(t2.tiles[0].code, 'H', 'highest goal first');
    assert.match(t2.sentence, /Blood Bank 70%, goal 33% \(over by 37\)/);
  });

  it('a station worked but not on their list shows with goal 0%', () => {
    const p = { id: 3, name: 'Vannie', role: 'cls', stations: [pref(3, 100)] };
    const t = MT.mixTiles(p, rows(3, { 3: 8, 2: 2 }), STATIONS, codeOfStation);
    assert.deepEqual(t.tiles.map(x => x.label), ['M 80%', 'C 20%']);
    assert.equal(t.tiles[1].goal, 0);
    assert.equal(t.tiles[1].off, true);
    assert.equal(t.tiles[1].cue, '▲\u2009+20');
    assert.match(t.tiles[1].title, /not on their list/);
  });

  it('single-station people: [M 100%], never flagged', () => {
    const julie = { id: 12, name: 'Julie', role: 'cls', stations: [pref(3, 50)] };
    const t = MT.mixTiles(julie, rows(12, { 3: 18 }), STATIONS, codeOfStation);
    assert.deepEqual(t.tiles.map(x => [x.label, x.goalText, x.off]), [['M 100%', 'goal 100%', false]]);
  });

  it('supervisors: desk and bench by share of worked days, no goals, most days first', () => {
    const jethro = { id: 4, name: 'Jethro', role: 'admin', stations: [pref(1, 50), pref(6, 50)] };
    const t = MT.mixTiles(jethro, rows(4, { 6: 11, 1: 7 }), STATIONS, codeOfStation);
    assert.equal(t.kind, 'supervisor');
    assert.deepEqual(t.tiles.map(x => x.label), ['AD 61%', 'H 39%']);
    assert.ok(t.tiles.every(x => x.goal === null && x.goalText === '' && !x.off && x.cue === ''));
    assert.equal(t.tiles[0].title, 'Jethro · Admin: 61% of 18 worked days (11 days)');
    assert.deepEqual(t.tiles.map(x => x.sub), ['11 days', '7 days']);
  });

  it('no bench days / not scheduled / training does not count', () => {
    const p = { id: 1, name: 'A', role: 'cls', stations: [pref(1, 50), pref(2, 50)] };
    assert.equal(MT.mixTiles(p, [], STATIONS, codeOfStation).tiles.length, 0);
    assert.equal(MT.mixTiles(p, [], STATIONS, codeOfStation).note, '');
    const noStation = [{ employee_id: 1, station_id: null, date: day(0) }];
    assert.equal(MT.mixTiles(p, noStation, STATIONS, codeOfStation).note, 'No bench days');
    const trn = rows(1, { 1: 5, 2: 5 }).map((r, i) => (i < 5 ? { ...r, activity: 'training' } : r));
    assert.deepEqual(MT.mixTiles(p, trn, STATIONS, codeOfStation).tiles.map(x => x.label), ['C 100%', 'H 0%']);
    assert.equal(MT.mixCue(0, true), '');
    assert.equal(MT.mixCue(12, false), '');
  });
});

describe('training / orientation hidden on the Rules page', () => {
  it('drops the training rule and the sentences about it unless the month has such rows', async () => {
    const RC = await import('../../client/src/utils/rulesChecklist.js');
    const rule = (id: string, title: string, description: string, tests: string[] = []) =>
      ({ id, category: 'Coverage', title, description, enforcedBy: [], tests, status: 'holds', violations: [] }) as never;
    const rules = [
      rule('coverage', 'Every station meets its minimum', 'Minimums come from the Stations page (AM staff + MLT slot). On weekends one MLT floats between Hema and Chem, so those two have no per-station minimum then. People on full-day leave and training/orientation shifts do not count toward a station.',
        ['a station short of staff is warned', 'training does not count toward station coverage but does count toward hours']),
      rule('qualified', 'People work only their stations', 'A person works only the stations on their Station Preferences list (someone with no list counts as qualified for every bench station; supervisors also for the Admin desk). Training and orientation shifts are exempt — that is how people get qualified.'),
      rule(RC.TRAINING_RULE_ID, 'Training and orientation shifts count toward hours but not toward station coverage', 'An assignment marked training or orientation is kept by Generate.'),
    ];
    const shown = RC.visibleRules(rules, false) as unknown as { id: string; description: string; tests: string[] }[];
    assert.deepEqual(shown.map(r => r.id), ['coverage', 'qualified']);
    assert.ok(shown.every(r => !/training|orientation/i.test(r.description)));
    assert.match(shown[0].description, /People on full-day leave do not count toward a station\.$/);
    assert.match(shown[1].description, /supervisors also for the Admin desk\)\.$/);
    assert.deepEqual(shown[0].tests, ['a station short of staff is warned']);
    assert.equal(RC.visibleRules(rules, true), rules, 'shown as-is when the month has training rows');
  });
});
