/**
 * Station mix vs target — the month view's issue card (the column's tiles are in mixTiles.ts).
 *
 * Same definitions as the engine and server/test/harness.ts preferenceReport:
 *   target(station) = weight / sum of weights over the person's bench stations (Admin excluded)
 *   actual(station) = days at the station / bench days (days at any non-Admin station)
 * Training and orientation shifts are not part of the mix. Supervisors are shown as
 * "Bench N of M days" (days away from the desk) instead.
 *
 * Pure: no React / DOM imports.
 */

export interface MixPref { id: number; name: string; abbr?: string | null; weight?: number | null }
export interface MixPerson { id: number; role: string; stations?: MixPref[] }
export interface MixAssignment { employee_id: number; station_id?: number | null; station_name?: string | null; activity?: string; date?: string }
export interface MixStation { id: number; name: string; abbr?: string | null }

export interface MixEntry {
  station_id: number;
  name: string;
  code: string;
  /** 0..1 */
  target: number;
  /** 0..1 (0 with no bench days) */
  actual: number;
  days: number;
  /** |actual - target| in percentage points, rounded. */
  offPts: number;
  qualified: boolean;
}

export interface MixResult {
  kind: 'bench' | 'supervisor' | 'none';
  benchDays: number;
  deskDays: number;
  workedDays: number;
  entries: MixEntry[];
  /** Largest offPts among entries (0 with no bench days). */
  maxOffPts: number;
  /** Any entry at or beyond the flag threshold. */
  off: boolean;
  /** Column text: "C 42 / 60 · H 58 / 40", "M only ✓", "H 52 / 50 ✓", "Bench 3 of 19 days". */
  text: string;
  /** Longer sentence for tooltips / screen readers. */
  sentence: string;
}

export const MIX_FLAG_POINTS = 10;

const isAdmin = (s: { name: string }) => s.name === 'Admin';
const pct = (x: number) => Math.round(x * 100);

export function mixVsTarget(
  person: MixPerson,
  assignments: MixAssignment[],
  stations: MixStation[],
  codeOf: (s: MixStation) => string,
  flagPoints = MIX_FLAG_POINTS,
): MixResult {
  const stationById = new Map(stations.map(s => [s.id, s]));
  const mine = assignments.filter(a => a.employee_id === person.id && (!a.activity || a.activity === 'work'));
  // Only stations we know about (the station list may still be loading, or a station is gone)
  const atStation = mine.filter(a => a.station_id != null && stationById.has(a.station_id));
  const isDesk = (a: MixAssignment) => isAdmin(stationById.get(a.station_id!)!);
  const bench = atStation.filter(a => !isDesk(a));
  const deskDays = atStation.length - bench.length;
  const workedDays = mine.length;

  if (person.role === 'admin') {
    const text = workedDays > 0 ? `Bench ${bench.length} of ${workedDays} days` : '';
    return {
      kind: 'supervisor', benchDays: bench.length, deskDays, workedDays, entries: [], maxOffPts: 0, off: false, text,
      sentence: workedDays > 0 ? `Works a bench station on ${bench.length} of ${workedDays} days; desk on ${deskDays}.` : 'Not scheduled this month.',
    };
  }

  const prefs = (person.stations ?? []).filter(p => !isAdmin(p) && stationById.has(p.id));
  const sumW = prefs.reduce((n, p) => n + (p.weight ?? 50), 0);
  const counts = new Map<number, number>();
  for (const a of bench) counts.set(a.station_id!, (counts.get(a.station_id!) ?? 0) + 1);
  const n = bench.length;

  const entry = (id: number, target: number, qualified: boolean): MixEntry => {
    const s = stationById.get(id)!;
    const days = counts.get(id) ?? 0;
    const actual = n > 0 ? days / n : 0;
    return { station_id: id, name: s.name, code: codeOf(s), target, actual, days, offPts: n > 0 ? Math.round(Math.abs(actual - target) * 100) : 0, qualified };
  };
  const entries: MixEntry[] = [
    ...prefs.map(p => entry(p.id, sumW > 0 ? (p.weight ?? 50) / sumW : 1 / prefs.length, true)),
    ...[...counts.keys()].filter(id => !prefs.some(p => p.id === id)).map(id => entry(id, 0, false)),
  ].sort((a, b) => b.target - a.target || b.actual - a.actual);

  if (entries.length === 0) {
    return { kind: 'none', benchDays: 0, deskDays, workedDays, entries, maxOffPts: 0, off: false, text: '', sentence: 'No bench stations.' };
  }
  const maxOffPts = Math.max(0, ...entries.map(e => e.offPts));
  // A person qualified for one bench station has nothing to balance — unless they worked elsewhere.
  const single = prefs.length === 1 && entries.length === 1;
  const off = !single && n > 0 && maxOffPts >= flagPoints;
  const fmt = (e: MixEntry) => `${e.code} ${pct(e.actual)} / ${pct(e.target)}`;

  let text: string;
  if (n === 0) text = 'No bench days';
  else if (single) text = `${entries[0].code} only ✓`;
  else if (off) text = entries.filter(e => e.offPts >= flagPoints).sort((a, b) => b.offPts - a.offPts).slice(0, 2).map(fmt).join(' · ');
  else text = `${fmt(entries[0])} ✓`;

  const sentence = n === 0
    ? 'No bench days this month.'
    : entries.map(e => `${e.name} ${pct(e.actual)}% (${e.days} of ${n} days) vs target ${pct(e.target)}%`).join('; ')
      + (off ? ` — ${flagPoints} or more points off.` : '.');

  return { kind: 'bench', benchDays: n, deskDays, workedDays, entries, maxOffPts, off, text, sentence };
}
