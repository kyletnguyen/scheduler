/**
 * Integration tests for the schedule generator, run against a temp copy of the seed DB.
 * Scope: AM shift (PM/Night are not being tuned yet).
 *
 *   npm test            (from server/)
 *
 * Tests marked { todo } encode requirements the current engine does NOT meet (see the
 * audit write-up). They still run and print their failures, but don't fail the suite.
 * When a gap is fixed, delete its `todo` so it becomes a regression guard.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHarness, hardRuleViolations, backToBackWeekends, preferenceReport,
  stationAgreement, uncoveredShifts, monthDates, dow, nextMonth, addDays, checks,
  type Harness, type Ctx, type Assignment,
} from './harness.js';

// Covers: 5-weekend months (Jan, May, Aug, Oct), months starting Sunday (Feb, Mar, Nov),
// months ending Saturday (Jan, Feb, Oct).
const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-05', '2026-10', '2026-11'];

let h: Harness;
let ctx: Ctx;
const gen = new Map<string, Assignment[]>();
const empId = (name: string) => ctx.employees.find(e => e.name === name)!.id;
const stnId = (abbr: string) => ctx.stations.find(s => s.abbr === abbr)!.id;

before(async () => {
  h = await createHarness();
  // Seed some full-day PTO so the PTO rule is actually exercised
  const ins = h.db.prepare("INSERT OR IGNORE INTO time_off (employee_id, date, off_type) SELECT id, ?, 'full' FROM employees WHERE name = ?");
  for (const [d, n] of [['2026-03-10', 'Vannie'], ['2026-03-11', 'Gaby'], ['2026-05-14', 'Tan'], ['2026-10-06', 'Heather'], ['2026-11-17', 'Angie']]) ins.run(d, n);
  ctx = h.context();
  for (const m of MONTHS) gen.set(m, h.generate(m).assignments);
});

const fmt = (v: { rule: string; detail: string }[]) => v.slice(0, 10).map(x => `${x.rule}: ${x.detail}`).join('\n');

describe('hard rules that hold today', () => {
  for (const rule of ['double-booked', 'worked-on-PTO', 'unqualified-station', 'weekend-none-violated', 'outside-month']) {
    it(`never: ${rule}`, () => {
      const v = MONTHS.flatMap(m => hardRuleViolations(ctx, m, gen.get(m)!)).filter(x => x.rule === rule);
      assert.equal(v.length, 0, fmt(v));
    });
  }

  it('at most one MLT per bench station per shift', () => {
    const role = new Map(ctx.employees.map(e => [e.id, e.role]));
    const bad: string[] = [];
    for (const m of MONTHS) {
      const counts = new Map<string, number>();
      for (const a of gen.get(m)!) {
        if (a.station_id == null || a.station_id === ctx.adminStationId || role.get(a.employee_id) !== 'mlt') continue;
        const k = `${a.date}|${a.shift_id}|${a.station_id}`;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      for (const [k, c] of counts) if (c > 1) bad.push(`${k} x${c}`);
    }
    assert.equal(bad.length, 0, bad.slice(0, 10).join('\n'));
  });

  it('admins are only placed at Admin or at a bench station they are qualified for', () => {
    const admins = new Set(ctx.employees.filter(e => e.role === 'admin').map(e => e.id));
    const qual = new Set(ctx.quals.map(q => `${q.employee_id}-${q.station_id}`));
    const bad = MONTHS.flatMap(m => gen.get(m)!)
      .filter(a => admins.has(a.employee_id) && a.station_id !== ctx.adminStationId && !qual.has(`${a.employee_id}-${a.station_id}`));
    assert.equal(bad.length, 0);
  });

  it('every non-per-diem employee keeps a station (none dropped as unplaceable)', () => {
    const pd = new Set(ctx.employees.filter(e => e.employment_type === 'per-diem').map(e => e.id));
    const unplaced = MONTHS.flatMap(m => gen.get(m)!).filter(a => a.station_id == null && !pd.has(a.employee_id));
    assert.equal(unplaced.length, 0);
  });
});

// ─── Lab rules (AM shift) ───
// Helpers over the generated months
const amId = () => ctx.shifts.find(s => s.name === 'AM')!.id;
const roleOf = (id: number) => ctx.employees.find(e => e.id === id)?.role;
const isWeekend = (d: string) => dow(d) === 0 || dow(d) === 6;
const amDay = (m: string, d: string) => gen.get(m)!.filter(a => a.date === d && a.shift_id === amId());

describe('lab rules (AM)', () => {
  it('MLTs only work stations that allow MLTs (never Blood Bank)', () => {
    const allow = new Set(ctx.stations.filter(s => s.require_cls === 1 && s.id !== ctx.adminStationId).map(s => s.id));
    const bad = MONTHS.flatMap(m => gen.get(m)!)
      .filter(a => roleOf(a.employee_id) === 'mlt' && a.station_id != null && a.station_id !== ctx.adminStationId && !allow.has(a.station_id))
      .map(a => `${a.date} #${a.employee_id} @${a.station_id}`);
    assert.equal(bad.length, 0, bad.slice(0, 10).join('\n'));
  });

  it('weekdays: an MLT is never alone at a bench; a CLS or supervisor is at the same station', () => {
    const bad: string[] = [];
    for (const m of MONTHS) for (const d of monthDates(m).filter(d => !isWeekend(d))) {
      const day = amDay(m, d);
      for (const st of ctx.stations.filter(s => s.id !== ctx.adminStationId)) {
        const here = day.filter(a => a.station_id === st.id);
        if (here.some(a => roleOf(a.employee_id) === 'mlt') && !here.some(a => roleOf(a.employee_id) !== 'mlt'))
          bad.push(`${d} ${st.abbr}`);
      }
    }
    assert.equal(bad.length, 0, bad.join(', '));
  });

  // Lone weekend MLTs at a bench, over generated months
  const loneWeekendMLTs = (g: (m: string) => Assignment[]) => {
    const bad: string[] = [];
    for (const m of MONTHS) for (const d of monthDates(m).filter(isWeekend)) {
      const day = g(m).filter(a => a.date === d && a.shift_id === amId());
      for (const st of ctx.stations.filter(s => s.id !== ctx.adminStationId)) {
        const here = day.filter(a => a.station_id === st.id);
        if (here.some(a => roleOf(a.employee_id) === 'mlt') && !here.some(a => roleOf(a.employee_id) !== 'mlt'))
          bad.push(`${d} ${st.abbr}`);
      }
    }
    return bad;
  };

  it('weekends: an MLT is never alone at a bench', { todo: 'lab policy mlt_alone_weekend_hema_chem = "allowed" (the default): Hema/Chem are exempt on weekends ("MLT floats"), so an MLT can be alone there' }, () => {
    const bad = loneWeekendMLTs(m => gen.get(m)!);
    assert.equal(bad.length, 0, bad.join(', '));
  });

  it('weekends: an MLT is never alone at a bench (policy: not allowed)', () => {
    h.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('mlt_alone_weekend_hema_chem', '\"not_allowed\"')").run();
    try {
      const strict = new Map(MONTHS.map(m => [m, h.generate(m).assignments]));
      const bad = loneWeekendMLTs(m => strict.get(m)!);
      assert.equal(bad.length, 0, bad.join(', '));
    } finally {
      h.db.prepare("DELETE FROM settings WHERE key = 'mlt_alone_weekend_hema_chem'").run();
    }
  });

  it('Micro has at least one person every weekday AM', () => {
    const mc = stnId('MC');
    const empty = MONTHS.flatMap(m => monthDates(m).filter(d => !isWeekend(d)).filter(d => !amDay(m, d).some(a => a.station_id === mc)));
    assert.equal(empty.length, 0, empty.join(', '));
  });

  it('Micro has at least one person every weekend AM', () => {
    const mc = stnId('MC');
    const empty = MONTHS.flatMap(m => monthDates(m).filter(isWeekend).filter(d => !amDay(m, d).some(a => a.station_id === mc)));
    assert.equal(empty.length, 0, empty.join(', '));
  });

  it('exactly one supervisor works each weekend day', () => {
    const bad: string[] = [];
    for (const m of MONTHS) for (const d of monthDates(m).filter(isWeekend)) {
      const n = new Set(gen.get(m)!.filter(a => a.date === d && roleOf(a.employee_id) === 'admin').map(a => a.employee_id)).size;
      if (n !== 1) bad.push(`${d}: ${n}`);
    }
    assert.equal(bad.length, 0, bad.join(', '));
  });

  // Policy (v2.1): supervisors rotate round-robin over absolute weekends, so with N
  // weekend-eligible supervisors each one works every N-th weekend, across month boundaries.
  it('supervisors rotate weekends evenly: never two weekends less than N weeks apart', () => {
    const admins = ctx.employees.filter(e => e.role === 'admin' && !ctx.constraints.some(c =>
      c.employee_id === e.id && c.rule_type === 'weekend_availability' && c.rule_value === 'none'));
    const n = admins.length;
    assert.ok(n > 0);
    // Six consecutive months so month boundaries are crossed
    const all: Assignment[] = [];
    for (let m = '2026-01'; m <= '2026-06'; m = nextMonth(m)) all.push(...(gen.get(m) ?? h.generate(m).assignments));
    const bad: string[] = [];
    for (const e of admins) {
      const sats = [...new Set(all.filter(a => a.employee_id === e.id && isWeekend(a.date))
        .map(a => (dow(a.date) === 0 ? addDays(a.date, -1) : a.date)))].sort();
      for (let i = 1; i < sats.length; i++) {
        const gapWeeks = Math.round((Date.parse(sats[i]) - Date.parse(sats[i - 1])) / (7 * 864e5));
        if (gapWeeks < n) bad.push(`${e.name}: ${sats[i - 1]} & ${sats[i]} (${gapWeeks} wk apart, want >= ${n})`);
      }
    }
    assert.equal(bad.length, 0, bad.join(', '));
  });

  it('alternating staff work every other weekend within a month', () => {
    const v = MONTHS.flatMap(m => backToBackWeekends(ctx, gen.get(m)!));
    assert.equal(v.length, 0, fmt(v));
  });

  it('full- and part-time staff work Saturday and Sunday as a pair', () => {
    const bad: string[] = [];
    for (const m of MONTHS) {
      const days = monthDates(m);
      for (const e of ctx.employees.filter(e => e.employment_type !== 'per-diem')) {
        const mine = new Set(gen.get(m)!.filter(a => a.employee_id === e.id).map(a => a.date));
        for (const sat of days.filter(d => dow(d) === 6)) {
          const sun = days.find(d => d > sat && dow(d) === 0);
          if (!sun) continue; // weekend split across months
          if (mine.has(sat) !== mine.has(sun)) bad.push(`${e.name} ${sat}`);
        }
      }
    }
    assert.equal(bad.length, 0, bad.slice(0, 10).join(', '));
  });

  it('full- and part-time staff take a swing day off before and after each worked weekend', () => {
    const settings = { mlt_alone_weekend_hema_chem: 'allowed', supervisor_weekend_rotation: 'every_nth' };
    const v = MONTHS.flatMap(m => checks.swingDaysOff({ month: m, ctx, assignments: gen.get(m)!, adjacent: [], settings }));
    assert.equal(v.length, 0, v.slice(0, 10).map(x => x.detail).join('\n'));
  });

  it('full-time staff work 5 days in every full Sun–Sat week, counting PTO as a day', () => {
    const bad: string[] = [];
    for (const m of MONTHS) {
      const days = monthDates(m);
      const sundays = days.filter(d => dow(d) === 0 && days.includes(days[days.indexOf(d) + 6]));
      for (const e of ctx.employees.filter(e => e.employment_type === 'full-time' && e.target_hours_week === 40)) {
        const mine = new Set(gen.get(m)!.filter(a => a.employee_id === e.id).map(a => a.date));
        const pto = new Set(ctx.timeOff.filter(t => t.employee_id === e.id).map(t => t.date));
        for (const sun of sundays) {
          const week = days.slice(days.indexOf(sun), days.indexOf(sun) + 7);
          const worked = week.filter(d => mine.has(d)).length;
          if (worked + week.filter(d => pto.has(d)).length !== 5) bad.push(`${e.name} wk ${sun}: ${worked}`);
        }
      }
    }
    assert.equal(bad.length, 0, bad.slice(0, 15).join(', '));
  });
});

describe('known gaps (todo until fixed)', () => {
  it('blocked weekdays are respected (per-diem re-placement ignores them)', () => {
    const v = MONTHS.flatMap(m => hardRuleViolations(ctx, m, gen.get(m)!)).filter(x => x.rule === 'worked-blocked-day');
    assert.equal(v.length, 0, fmt(v));
  });

  it('every day has AM coverage', () => {
    const gaps = MONTHS.flatMap(m => uncoveredShifts(ctx, m, gen.get(m)!)).filter(g => g.endsWith(' AM'));
    assert.equal(gaps.length, 0, gaps.join(', '));
  });

  it('a month that starts on Sunday has staff on the 1st', () => {
    for (const m of MONTHS.filter(m => dow(`${m}-01`) === 0)) {
      assert.ok(gen.get(m)!.some(a => a.date === `${m}-01`), `${m}-01 has nobody scheduled`);
    }
  });

  it('no back-to-back weekends across a month boundary', () => {
    const all: Assignment[] = [];
    for (let m = '2026-01'; m <= '2026-06'; m = nextMonth(m)) all.push(...(gen.get(m) ?? h.generate(m).assignments));
    const v = backToBackWeekends(ctx, all);
    assert.equal(v.length, 0, fmt(v));
  });

  it('same inputs produce the same schedule', () => {
    // May: AM placements typically differ 10-15% between runs. (Jan/Oct happen to be stable.)
    const am = ctx.shifts.find(s => s.name === 'AM')!.id;
    const runs = [0, 1, 2, 3].map(() => h.generate('2026-05').assignments.filter(a => a.shift_id === am));
    for (const r of runs.slice(1)) {
      const g = stationAgreement(runs[0], r);
      assert.equal(g.sameStation, g.total, `${g.total - g.sameStation} of ${g.total} AM placements differ between runs`);
    }
  });

  it('max_consecutive_days is enforced', () => {
    const id = empId('Angie');
    const ins = h.db.prepare("INSERT INTO employee_constraints (employee_id, rule_type, rule_value) VALUES (?, 'max_consecutive_days', '3')").run(id);
    try {
      const dates = h.generate('2026-03').assignments.filter(a => a.employee_id === id).map(a => a.date).sort();
      let run = 1, maxRun = 1;
      for (let i = 1; i < dates.length; i++) {
        const prev = new Date(dates[i - 1] + 'T00:00:00Z').getTime();
        run = new Date(dates[i] + 'T00:00:00Z').getTime() - prev === 864e5 ? run + 1 : 1;
        maxRun = Math.max(maxRun, run);
      }
      assert.ok(maxRun <= 3, `Angie worked ${maxRun} days in a row`);
    } finally {
      h.db.prepare('DELETE FROM employee_constraints WHERE id = ?').run(ins.lastInsertRowid);
    }
  });

  it('the % shown in Station Preferences equals what the engine targets', async () => {
    // Runs the client's own share function (used by both preference editors) on every
    // employee's real station weights and compares it with the engine's target:
    // weight / sum of weights over bench stations, Admin excluded.
    const { benchShares } = await import('../../client/src/utils/stationStyles.js');
    const bad: string[] = [];
    for (const e of ctx.employees) {
      const q = ctx.quals.filter(x => x.employee_id === e.id);
      if (q.length === 0) continue;
      const entries = q.map(x => { const s = ctx.stations.find(st => st.id === x.station_id)!; return { stationId: s.id, name: s.name, abbr: s.abbr, weight: x.weight }; });
      const { shares } = benchShares(entries);
      const bench = q.filter(x => x.station_id !== ctx.adminStationId);
      const sum = bench.reduce((a, x) => a + x.weight, 0);
      for (const x of bench) {
        const target = sum > 0 ? x.weight / sum : 1 / bench.length;
        if (Math.abs((shares.get(x.station_id) ?? -1) - target) > 1e-9) bad.push(`${e.name}/${x.station_id}`);
      }
      if (ctx.adminStationId && shares.has(ctx.adminStationId)) bad.push(`${e.name}: Admin counted in mix`);
    }
    assert.equal(bad.length, 0, bad.join(', '));
  });

  it('60/40 and 70/30 splits land within 10 points over three months (AM full-timers)', () => {
    const setW = (n: string, w: Record<string, number>) => {
      h.db.prepare('DELETE FROM employee_stations WHERE employee_id = ?').run(empId(n));
      let p = 1;
      for (const [k, v] of Object.entries(w)) {
        h.db.prepare('INSERT INTO employee_stations (employee_id, station_id, priority, weight) VALUES (?, ?, ?, ?)').run(empId(n), stnId(k), p++, v);
      }
    };
    const saved = h.db.prepare('SELECT * FROM employee_stations').all() as any[];
    try {
      setW('Angie', { CH: 60, HM: 40 });
      setW('Janelle', { HM: 60, CH: 40 });
      setW('Randy', { BB: 60, MC: 40 });
      setW('Vannie', { MC: 70, HM: 30 });
      const c = h.context();
      const all = ['2026-03', '2026-04', '2026-05'].flatMap(m => h.generate(m).assignments);
      const rows = preferenceReport(c, all).filter(r => ['Angie', 'Janelle', 'Randy', 'Vannie'].includes(r.employee));
      const off = rows.filter(r => r.maxDevPts > 10)
        .map(r => `${r.employee}: ${Object.entries(r.stations).map(([k, s]) => `${k} ${Math.round(s.actual * 100)}% (want ${Math.round(s.target * 100)}%)`).join(', ')}`);
      assert.equal(off.length, 0, off.join('\n'));
    } finally {
      h.db.prepare('DELETE FROM employee_stations').run();
      const ins = h.db.prepare('INSERT INTO employee_stations (id, employee_id, station_id, priority, weight) VALUES (?, ?, ?, ?, ?)');
      for (const r of saved) ins.run(r.id, r.employee_id, r.station_id, r.priority, r.weight);
    }
  });
});

describe('weekly hours warnings at month edges', () => {
  it('"under target" is only raised when the prorated target is really missed by 10+ hours', () => {
    const shiftHours = (id: number) => {
      const s = ctx.shifts.find(x => x.id === id)!;
      const [sh, sm] = s.start_time.split(':').map(Number), [eh, em] = s.end_time.split(':').map(Number);
      let hrs = (eh * 60 + em - sh * 60 - sm) / 60; if (hrs <= 0) hrs += 24; return hrs;
    };
    const weekOf = (d: string) => addDays(d, -dow(d));
    let checked = 0;
    for (const m of ['2026-01', '2026-10', '2026-12']) {
      const { assignments, warnings } = h.generate(m);
      const days = monthDates(m);
      for (const w of warnings) {
        const mt = w.match(/^(.+) is ([\d.]+)h under target in week of (\d{4}-\d{2}-\d{2})/);
        if (!mt) continue;
        const emp = ctx.employees.find(e => e.name === mt[1])!;
        const wk = mt[3];
        const hours = assignments.filter(a => a.employee_id === emp.id && weekOf(a.date) === wk).reduce((s, a) => s + shiftHours(a.shift_id), 0)
          + ctx.timeOff.filter(t => t.employee_id === emp.id && t.off_type === 'full' && weekOf(t.date) === wk && t.date.startsWith(m)).length * 8.5;
        const weekdays = days.filter(d => weekOf(d) === wk && dow(d) >= 1 && dow(d) <= 5).length;
        const target = emp.target_hours_week * Math.min(1, weekdays / 5);
        assert.ok(target - hours >= 10 - 1e-9, `${w}: prorated target ${target}h vs ${hours}h worked is not 10h short`);
        checked++;
      }
    }
    // the old false alarm: a full-timer with 4 shifts in Dec 27–31 (4 weekdays) is not flagged
    const dec = h.generate('2026-12');
    for (const e of ctx.employees.filter(e => e.employment_type === 'full-time')) {
      const n = dec.assignments.filter(a => a.employee_id === e.id && a.date >= '2026-12-27').length;
      if (n >= 4) assert.ok(!dec.warnings.some(w => w.startsWith(`${e.name} is`) && w.includes('under target in week of 2026-12-27')), `${e.name} works ${n} days in a 4-weekday week but is flagged`);
    }
    assert.ok(checked >= 0);
  });
});
