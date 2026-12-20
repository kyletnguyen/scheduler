/**
 * Station mix editor math for the employee profile.
 *
 * The mix is entered as whole percentages of *bench* days that must total exactly 100.
 * The Admin desk is not part of the bench mix (the engine's target excludes it, see
 * benchShares in stationStyles.ts), so a supervisor's desk weight is kept separately.
 *
 * Saved as GET/PUT /api/stations/employee/:id weights: the percentage IS the weight, so
 * weight / sum(bench weights) = the share the engine aims for.
 *
 * Pure: no React / DOM imports, so the server test suite can import it.
 */
import { isAdminStation } from './stationStyles';

export interface MixStation {
  id: number;
  name: string;
  abbr?: string | null;
}

export interface MixQualification extends MixStation {
  weight?: number | null;
}

export interface MixEntry {
  stationId: number;
  pct: number;
}

export interface MixState {
  /** Bench stations the person works, in display order, each a whole percent. */
  bench: MixEntry[];
  /** Admin desk (supervisors), kept outside the 100%. */
  desk: { stationId: number; weight: number } | null;
}

const clampPct = (n: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));

/** Largest-remainder rounding: whole numbers that add up to exactly 100. */
export function toWholePercents(weights: number[]): number[] {
  if (weights.length === 0) return [];
  const total = weights.reduce((a, b) => a + Math.max(0, b), 0);
  const exact = total > 0 ? weights.map(w => (Math.max(0, w) / total) * 100) : weights.map(() => 100 / weights.length);
  const floor = exact.map(Math.floor);
  let left = 100 - floor.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, frac: e - floor[i] })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floor[i]++;
    left--;
  }
  return floor;
}

/** Turn saved qualifications (with weights) into the editor's state. */
export function mixFromQualifications(quals: MixQualification[]): MixState {
  const bench = quals.filter(q => !isAdminStation(q));
  const deskQ = quals.find(q => isAdminStation(q));
  const pcts = toWholePercents(bench.map(q => q.weight ?? 50));
  return {
    bench: bench.map((q, i) => ({ stationId: q.id, pct: pcts[i] })),
    desk: deskQ ? { stationId: deskQ.id, weight: clampPct(deskQ.weight ?? 50) } : null,
  };
}

export function mixTotal(state: MixState): number {
  return state.bench.reduce((a, e) => a + e.pct, 0);
}

export interface MixCheck {
  total: number;
  ok: boolean;
  /** e.g. "Total 100% ✓", "Total 90% · add 10% to save". */
  message: string;
}

export function mixCheck(state: MixState): MixCheck {
  const total = mixTotal(state);
  if (state.bench.length === 0) {
    return { total, ok: true, message: 'No bench stations chosen · the generator may use any bench station' };
  }
  if (total === 100) return { total, ok: true, message: 'Total 100% ✓' };
  if (total < 100) return { total, ok: false, message: `Total ${total}% · add ${100 - total}% to save` };
  return { total, ok: false, message: `Total ${total}% · remove ${total - 100}% to save` };
}

/** Type a percentage into one station's box (no auto-balancing: the total is checked instead). */
export function setBenchPercent(state: MixState, stationId: number, pct: number): MixState {
  return { ...state, bench: state.bench.map(e => (e.stationId === stationId ? { ...e, pct: clampPct(pct) } : e)) };
}

/** Parse what was typed into a percent box ("", "60", "60%") → whole percent, or null if not a number. */
export function parsePercent(text: string): number | null {
  const t = text.trim().replace(/%$/, '').trim();
  if (t === '') return 0;
  if (!/^\d{1,3}$/.test(t)) return null;
  return clampPct(Number(t));
}

/**
 * Add or remove a bench station. A new station takes whatever is left of 100 (0 when the
 * others already total 100), so adding never silently changes the other numbers.
 */
export function toggleBenchStation(state: MixState, stationId: number, order: number[] = []): MixState {
  if (state.bench.some(e => e.stationId === stationId)) {
    return { ...state, bench: state.bench.filter(e => e.stationId !== stationId) };
  }
  const pct = Math.max(0, 100 - mixTotal(state));
  const bench = [...state.bench, { stationId, pct }];
  if (order.length) bench.sort((a, b) => order.indexOf(a.stationId) - order.indexOf(b.stationId));
  return { ...state, bench };
}

/** Split 100 evenly over the chosen bench stations (60/40 stays the manager's call). */
export function evenSplit(state: MixState): MixState {
  const pcts = toWholePercents(state.bench.map(() => 1));
  return { ...state, bench: state.bench.map((e, i) => ({ ...e, pct: pcts[i] })) };
}

export function setDesk(state: MixState, desk: MixState['desk']): MixState {
  return { ...state, desk: desk ? { stationId: desk.stationId, weight: clampPct(desk.weight) } : null };
}

/** PUT /api/stations/employee/:id body. */
export function mixPayload(state: MixState): { station_id: number; weight: number }[] {
  const out = state.bench.map(e => ({ station_id: e.stationId, weight: e.pct }));
  if (state.desk) out.push({ station_id: state.desk.stationId, weight: state.desk.weight });
  return out;
}

/** How many stations differ between two states (for "N unsaved changes"). */
export function mixChangeCount(a: MixState, b: MixState): number {
  const ids = new Set([...a.bench, ...b.bench].map(e => e.stationId));
  let n = 0;
  for (const id of ids) {
    if (a.bench.find(e => e.stationId === id)?.pct !== b.bench.find(e => e.stationId === id)?.pct) n++;
  }
  if ((a.desk?.stationId ?? null) !== (b.desk?.stationId ?? null) || (a.desk?.weight ?? null) !== (b.desk?.weight ?? null)) n++;
  return n;
}

// ─── What actually happened ───

export interface ActualMixEntry {
  stationId: number;
  name: string;
  days: number;
  /** Whole percent of bench days (Admin excluded). */
  pct: number;
}

export interface ActualMix {
  benchDays: number;
  deskDays: number;
  /** Bench stations worked, most days first. */
  entries: ActualMixEntry[];
}

/** The month's actual bench mix from assignments (Admin days counted separately). */
export function actualMix(
  assignments: { station_id?: number | null; station_name?: string | null; station_abbr?: string | null }[],
): ActualMix {
  const counts = new Map<number, { name: string; days: number }>();
  let deskDays = 0;
  for (const a of assignments) {
    if (a.station_id == null) continue;
    const name = a.station_name ?? `#${a.station_id}`;
    if (isAdminStation({ name, abbr: a.station_abbr })) { deskDays++; continue; }
    const c = counts.get(a.station_id) ?? { name, days: 0 };
    c.days++;
    counts.set(a.station_id, c);
  }
  const list = [...counts.entries()].map(([stationId, c]) => ({ stationId, ...c }));
  const pcts = toWholePercents(list.map(e => e.days));
  const benchDays = list.reduce((a, e) => a + e.days, 0);
  return {
    benchDays,
    deskDays,
    entries: list.map((e, i) => ({ ...e, pct: benchDays ? pcts[i] : 0 })).sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
  };
}

/** "Chemistry 32%, Hematology/UA 68%" */
export function formatMix(entries: { name: string; pct: number }[]): string {
  return entries.map(e => `${e.name} ${e.pct}%`).join(', ');
}

/** Biggest gap between target and actual, in percentage points (0 when nothing to compare). */
export function mixGapPoints(state: MixState, actual: ActualMix): number {
  if (actual.benchDays === 0) return 0;
  let gap = 0;
  for (const e of state.bench) {
    const a = actual.entries.find(x => x.stationId === e.stationId)?.pct ?? 0;
    gap = Math.max(gap, Math.abs(a - e.pct));
  }
  return gap;
}
