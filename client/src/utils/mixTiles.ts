/**
 * The month view's "Station mix (actual · goal)" column: one coloured tile per station a
 * person works, with the share of their bench days there and their goal under it.
 *
 *   Angie    [C 45%] [H 55%]            goal 50% · goal 50%
 *   Janelle  [BB 43%] [H 30%] [C 27%]   goal 33% ▲ +10 · …
 *   Julie    [M 100%]                    goal 100%
 *   Jethro   [AD 61%] [H 39%]            supervisors: share of worked days, no goals
 *
 * Same definitions as mix.ts (and the engine): goal = the person's weight for the station
 * over their bench weights (Admin excluded), as the whole percentages the profile shows;
 * actual = days there / bench days. A tile 10+ points from its goal is flagged (red outline
 * and "▲ +12" / "▼ −24" for readers who can't rely on colour). Someone with one bench
 * station has nothing to balance, so is never flagged. Training / orientation don't count.
 *
 * Pure: no React / DOM imports, so the server test suite can import it.
 */
import { MIX_FLAG_POINTS, type MixAssignment, type MixPerson, type MixStation } from './mix';
import { toWholePercents } from './stationMix';

export interface MixTile {
  station_id: number;
  name: string;
  /** Grid code ("C", "BB", "AD"). */
  code: string;
  /** Days at the station this month. */
  days: number;
  /** Whole percent of the basis days (bench days; worked days for supervisors). */
  pct: number;
  /** Whole percent goal; null for supervisors (no goal). */
  goal: number | null;
  /** pct − goal (null without a goal). */
  delta: number | null;
  /** 10+ points from the goal. */
  off: boolean;
  /** "▲ +10" / "▼ −24" on flagged tiles, else "". */
  cue: string;
  /** Tile text: "C 45%". */
  label: string;
  /** Under the tile: "goal 33%" ("" for supervisors). */
  goalText: string;
  /** Second line under the tile: the goal, or for supervisors the day count ("11 days"). */
  sub: string;
  /** Tooltip: "Janelle · Blood Bank: 43% of 23 bench days (10 days) · goal 33%". */
  title: string;
}

export interface MixTiles {
  kind: 'bench' | 'supervisor' | 'none';
  tiles: MixTile[];
  /** Bench days (supervisors: days at a station). */
  basisDays: number;
  /** Any tile flagged. */
  off: boolean;
  /** Shown instead of tiles: "" | "No bench days". */
  note: string;
  /** Whole column as one sentence, for screen readers. */
  sentence: string;
}

const isAdmin = (s: { name: string }) => s.name === 'Admin';
const MINUS = '\u2212';
const THIN = '\u2009';

/** "▲ +10" / "▼ −24" / "" (thin spaces, so three flagged tiles fit on one line) */
export function mixCue(delta: number | null, off: boolean): string {
  if (!off || delta == null || delta === 0) return '';
  return delta > 0 ? `▲${THIN}+${delta}` : `▼${THIN}${MINUS}${-delta}`;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function mixTiles(
  person: MixPerson & { name: string },
  assignments: MixAssignment[],
  stations: MixStation[],
  codeOf: (s: MixStation) => string,
  flagPoints = MIX_FLAG_POINTS,
): MixTiles {
  const stationById = new Map(stations.map(s => [s.id, s]));
  const mine = assignments.filter(a => a.employee_id === person.id && (!a.activity || a.activity === 'work'));
  const atStation = mine.filter(a => a.station_id != null && stationById.has(a.station_id));
  const empty: MixTiles = { kind: 'none', tiles: [], basisDays: 0, off: false, note: '', sentence: 'Not scheduled this month.' };

  const count = (rows: MixAssignment[]) => {
    const m = new Map<number, number>();
    for (const a of rows) m.set(a.station_id!, (m.get(a.station_id!) ?? 0) + 1);
    return m;
  };

  // ── Supervisors: desk and bench by share of worked days, no goals ──
  if (person.role === 'admin') {
    if (atStation.length === 0) return { ...empty, kind: 'supervisor' };
    const n = atStation.length;
    const tiles = [...count(atStation).entries()].map(([id, days]): MixTile => {
      const s = stationById.get(id)!;
      const pct = Math.round((days / n) * 100);
      const code = codeOf(s);
      return {
        station_id: id, name: s.name, code, days, pct, goal: null, delta: null, off: false, cue: '',
        label: `${code} ${pct}%`, goalText: '', sub: plural(days, 'day'),
        title: `${person.name} · ${s.name}: ${pct}% of ${plural(n, 'worked day')} (${plural(days, 'day')})`,
      };
    }).sort((a, b) => b.days - a.days || Number(isAdmin(b)) - Number(isAdmin(a)) || a.name.localeCompare(b.name));
    return {
      kind: 'supervisor', tiles, basisDays: n, off: false, note: '',
      sentence: `${tiles.map(t => `${t.name} ${t.pct}%`).join(', ')} of ${plural(n, 'worked day')}.`,
    };
  }

  // ── Bench staff: share of bench days vs goal ──
  const bench = atStation.filter(a => !isAdmin(stationById.get(a.station_id!)!));
  const prefs = (person.stations ?? []).filter(p => !isAdmin(p) && stationById.has(p.id));
  const goals = toWholePercents(prefs.map(p => p.weight ?? 50));
  const goalBy = new Map(prefs.map((p, i) => [p.id, goals[i]]));
  const counts = count(bench);
  const n = bench.length;
  if (mine.length === 0 && prefs.length === 0) return empty;
  if (n === 0) {
    return { ...empty, kind: mine.length ? 'bench' : 'none', note: mine.length ? 'No bench days' : '', sentence: mine.length ? 'No bench days this month.' : empty.sentence };
  }
  const ids = [...prefs.map(p => p.id), ...[...counts.keys()].filter(id => !goalBy.has(id))];
  const single = prefs.length === 1 && ids.length === 1;
  const tiles = ids.map((id): MixTile => {
    const s = stationById.get(id)!;
    const days = counts.get(id) ?? 0;
    const pct = Math.round((days / n) * 100);
    const goal = goalBy.get(id) ?? 0;
    const delta = pct - goal;
    const off = !single && Math.abs(delta) >= flagPoints;
    const code = codeOf(s);
    return {
      station_id: id, name: s.name, code, days, pct, goal, delta, off, cue: mixCue(delta, off),
      label: `${code} ${pct}%`, goalText: `goal ${goal}%`, sub: `goal ${goal}%`,
      title: `${person.name} · ${s.name}: ${pct}% of ${plural(n, 'bench day')} (${plural(days, 'day')}) · goal ${goal}%${goalBy.has(id) ? '' : ' (not on their list)'}`,
    };
  }).sort((a, b) => (b.goal ?? 0) - (a.goal ?? 0) || b.pct - a.pct || a.name.localeCompare(b.name));
  const off = tiles.some(t => t.off);
  return {
    kind: 'bench', tiles, basisDays: n, off, note: '',
    sentence: tiles.map(t => `${t.name} ${t.pct}%, goal ${t.goal}%${t.off ? ` (${t.delta! > 0 ? 'over' : 'under'} by ${Math.abs(t.delta!)})` : ''}`).join('; ')
      + ` · of ${plural(n, 'bench day')}.`,
  };
}
