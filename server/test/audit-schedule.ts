/**
 * Schedule audit: runs the real generator against a copy of the seed DB and measures
 * how well output matches preferences, hard rules, coverage and run-to-run consistency.
 *
 *   npx tsx test/audit-schedule.ts [startMonth=2026-01] [months=12] [runs=3] [--json out.json]
 */
import fs from 'fs';
import {
  createHarness, preferenceReport, hardRuleViolations, backToBackWeekends,
  stationAgreement, amCoverage, uncoveredShifts, nextMonth, type Assignment,
} from './harness.js';

const args = process.argv.slice(2);
const jsonIdx = args.indexOf('--json');
const jsonOut = jsonIdx >= 0 ? args.splice(jsonIdx, 2)[1] : null;
const [start = '2026-01', monthsArg = '12', runsArg = '3'] = args;
const MONTHS = Number(monthsArg);
const RUNS = Number(runsArg);

const h = await createHarness();
const ctx = h.context();
const months: string[] = [];
for (let m = start, i = 0; i < MONTHS; i++, m = nextMonth(m)) months.push(m);

const perMonth: any[] = [];
const run0All: Assignment[] = [];
const prefPerRun: Record<string, number[]> = {}; // employee -> maxDev across runs (year aggregated)
const runAll: Assignment[][] = Array.from({ length: RUNS }, () => []);

for (const month of months) {
  const runs: { assignments: Assignment[]; warnings: string[]; ms: number }[] = [];
  for (let r = 0; r < RUNS; r++) {
    const t = performance.now();
    const out = h.generate(month);
    runs.push({ ...out, ms: performance.now() - t });
    runAll[r].push(...out.assignments);
  }
  const a = runs[0].assignments;
  run0All.push(...a);
  const agreements = runs.slice(1).map(r => stationAgreement(a, r.assignments));
  const cov = amCoverage(ctx, month, a);
  const crit = runs.map(r => r.warnings.filter(w => w.startsWith('CRITICAL')).length);
  perMonth.push({
    month,
    assignments: a.length,
    msPerRun: Math.round(runs.reduce((s, r) => s + r.ms, 0) / RUNS),
    criticalWarningsPerRun: crit,
    hardViolations: hardRuleViolations(ctx, month, a),
    uncovered: uncoveredShifts(ctx, month, a),
    amCoverage: { ...cov, pctMet: Math.round((cov.met / cov.slots) * 1000) / 10 },
    runAgreement: agreements.map(g => ({
      sameDaysPct: Math.round((g.sameDays / g.total) * 1000) / 10,
      sameStationPct: Math.round((g.sameStation / g.total) * 1000) / 10,
    })),
  });
  process.stderr.write(`${month} done (${perMonth.at(-1).msPerRun} ms/run)\n`);
}

// Year-level preference adherence, per run (to see how much it moves between runs)
for (let r = 0; r < RUNS; r++) {
  for (const row of preferenceReport(ctx, runAll[r])) {
    (prefPerRun[row.employee] ??= []).push(row.maxDevPts);
  }
}
const yearPref = preferenceReport(ctx, run0All);
const monthlyPref = months.map(m => ({
  month: m,
  rows: preferenceReport(ctx, run0All.filter(a => a.date.startsWith(m))).map(r => ({ employee: r.employee, maxDevPts: r.maxDevPts })),
}));
const crossMonthB2B = backToBackWeekends(ctx, run0All);

const report = { generatedAt: new Date().toISOString(), months, runs: RUNS, perMonth, yearPref, prefPerRun, monthlyPref, crossMonthB2B };

// ── Console summary ──
console.log('\n=== Per month (run 0) ===');
console.table(perMonth.map(p => ({
  month: p.month, n: p.assignments, ms: p.msPerRun,
  crit: p.criticalWarningsPerRun.join('/'),
  hardViol: p.hardViolations.length,
  uncovered: p.uncovered.length,
  amMetPct: p.amCoverage.pctMet,
  noMLT: p.amCoverage.noMLT,
  sameStation: p.runAgreement.map((g: any) => g.sameStationPct).join('/'),
})));
console.log('\n=== Uncovered shifts ===');
for (const p of perMonth) if (p.uncovered.length) console.log(p.month, p.uncovered.join(', '));
console.log('\n=== Hard-rule violations ===');
for (const p of perMonth) for (const v of p.hardViolations) console.log(p.month, v.rule, v.detail);
console.log('\n=== Back-to-back weekends (whole year, incl. month boundaries) ===');
for (const v of crossMonthB2B) console.log(v.detail);
console.log('\n=== Station mix vs. slider targets, AM staff (whole period, run 0) ===');
for (const r of yearPref.filter(r => r.shift === 'am').sort((x, y) => y.maxDevPts - x.maxDevPts)) {
  const mix = Object.entries(r.stations)
    .map(([k, s]) => `${k} ${Math.round(s.actual * 100)}% (want ${Math.round(s.target * 100)}%, UI ${Math.round(s.uiShare * 100)}%)`)
    .join(' | ');
  console.log(`${r.employee.padEnd(10)} ${r.role.padEnd(5)} ${r.type.padEnd(9)} ${r.shift.padEnd(5)} bench=${String(r.benchDays).padStart(3)} admin=${String(r.adminDays).padStart(3)} maxDev=${String(r.maxDevPts).padStart(5)}pt runs=[${prefPerRun[r.employee].join(', ')}]  ${mix}`);
}

if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
process.exit(0);
