/**
 * Parse and bucket the schedule warnings the server returns (GET /api/schedule/warnings
 * and POST /api/schedule/generate) for the month view's issues banner.
 *
 * Pure functions only — no React, DOM or date-fns — so the server test runner can import
 * this file directly and check it against warnings produced by the real engine.
 *
 * Every warning lands somewhere: "No coverage" lines, a station card, or the People card
 * (person-level warnings such as a full-day PTO conflict, an MLT working without a CLS,
 * a blocked day, hours or back-to-back weekends). Nothing is dropped, so the critical
 * count in the banner matches the server's.
 */

export type Severity = 'critical' | 'warn' | 'info' | 'suggestion';
export type ShiftKey = 'am' | 'pm' | 'night';
export type ShiftFilter = ShiftKey | 'all';

export type WarningKind =
  | 'no-coverage'
  | 'station'
  | 'pto-conflict'
  | 'mlt-without-cls'
  | 'blocked-day'
  | 'hours'
  | 'weekends'
  | 'partial-pto'
  | 'unplaced'
  | 'no-bench'
  | 'other';

export interface ParsedWarning {
  raw: string;
  severity: Severity;
  kind: WarningKind;
  /** Shift the warning is about; null = not tied to one shift (shown in every shift view). */
  shift: ShiftKey | null;
  /** First yyyy-MM-dd date in the warning, if any. */
  date: string | null;
  /** Station named by a station-level warning (null for people / no-coverage). */
  station: string | null;
  /** Employee the warning is about, when the name matches someone in `people`. */
  employee: string | null;
  /** Warning text without the severity tag, date, shift label (and station, for station cards). */
  message: string;
}

/** Minimal employee shape used to resolve names and home shifts. */
export interface WarningPerson {
  name: string;
  default_shift: string;
}

export interface IssueBucket {
  /** Station name, or PEOPLE_BUCKET. */
  key: string;
  issues: ParsedWarning[];
  critical: number;
  warn: number;
  /** info + suggestion */
  note: number;
}

export interface WarningBuckets {
  /** "No coverage for X shift on D" (critical). */
  noCoverage: ParsedWarning[];
  /** Station cards, most critical first. */
  stations: IssueBucket[];
  /** Person-level warnings. */
  people: IssueBucket;
  counts: { critical: number; warn: number; note: number; total: number };
}

export const PEOPLE_BUCKET = 'People';

const SHIFT_BY_LABEL: Record<string, ShiftKey> = { am: 'am', pm: 'pm', night: 'night' };
const DATE_RE = /\d{4}-\d{2}-\d{2}/;
const TAG_RE = /^(CRITICAL|SCHEDULE ERROR|PIVOTAL|SUGGESTION|INFO|WARNING):\s*/;

export function severityOf(w: string): Severity {
  if (w.startsWith('CRITICAL:') || w.startsWith('SCHEDULE ERROR:')) return 'critical';
  if (w.startsWith('INFO:')) return 'info';
  if (w.startsWith('SUGGESTION:')) return 'suggestion';
  return 'warn';
}

/** Group headers and summaries the server adds around the warning list — not warnings. */
function isHeaderLine(w: string): boolean {
  return w.startsWith('──') || w.startsWith('⚠') || w === 'No assignments found for this month';
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function containsWord(text: string, word: string): number {
  if (!word) return -1;
  const m = new RegExp(`(^|[^A-Za-z0-9])${escapeRe(word)}(?=$|[^A-Za-z0-9])`).exec(text);
  return m ? m.index + m[1].length : -1;
}

/** Longest name in `names` that appears in `text` (earliest position wins ties of length). */
function findName(text: string, names: string[]): string | null {
  let best: string | null = null;
  let bestPos = Infinity;
  for (const n of names) {
    const pos = containsWord(text, n);
    if (pos < 0) continue;
    if (best === null || n.length > best.length || (n.length === best.length && pos < bestPos)) {
      best = n;
      bestPos = pos;
    }
  }
  return best;
}

function shiftFromText(w: string): ShiftKey | null {
  const m = w.match(/\((AM|PM|Night)\)/)
    ?? w.match(/\b(AM|PM|Night)\s+shift\b/i)
    ?? w.match(/\bon \d+ (AM|PM|Night) days\b/i);
  return m ? SHIFT_BY_LABEL[m[1].toLowerCase()] ?? null : null;
}

function kindOf(body: string): WarningKind | null {
  if (/^No coverage for \w+ shift on /.test(body)) return 'no-coverage';
  if (/but has full-day PTO/.test(body)) return 'pto-conflict';
  if (/\(MLT\) is at .+ with no CLS or supervisor/.test(body)) return 'mlt-without-cls';
  if (/\bblocked\b/i.test(body)) return 'blocked-day';
  if (/h in week of |under target in week of /.test(body)) return 'hours';
  if (/back-to-back weekends/.test(body)) return 'weekends';
  if (/has partial PTO but no station assigned/.test(body)) return 'partial-pto';
  if (/has no station on .+ was removed/.test(body)) return 'unplaced';
  if (/has no bench station on /.test(body)) return 'no-bench';
  return null;
}

/**
 * Parse one warning line. Returns null for the server's group headers / summary lines.
 * `stationNames` decides which warnings are station-level; `people` (optional) lets
 * warnings without a shift label be placed under the employee's home shift.
 */
export function parseWarning(w: string, stationNames: string[], people: WarningPerson[] = []): ParsedWarning | null {
  const raw = w.trim();
  if (!raw || isHeaderLine(raw)) return null;
  const severity = severityOf(raw);
  const body = raw.replace(TAG_RE, '');
  const employee = findName(body, people.map(p => p.name));
  let kind = kindOf(body);
  // Hours warnings name a week ("week of 2026-12-27"), not a day with an issue.
  const date = kind === 'hours' ? null : body.match(DATE_RE)?.[0] ?? null;
  let station: string | null = null;
  if (kind === null) {
    station = findName(body, stationNames);
    kind = station ? 'station' : 'other';
  }

  let shift = shiftFromText(body);
  if (shift === null && employee) {
    const home = people.find(p => p.name === employee)?.default_shift.toLowerCase();
    shift = home ? SHIFT_BY_LABEL[home] ?? null : null; // floaters stay null
  }

  let message = body
    .replace(/week of (\d{4})-(\d{2})-(\d{2})/, (_m, _y, mo, d) => `week of ${Number(mo)}/${Number(d)}`)
    .replace(/\s*\((AM|PM|Night)\)/g, '')
    .replace(/\bon\s+\d{4}-\d{2}-\d{2}/, '')
    .replace(/^\d{4}-\d{2}-\d{2}\s+/, '');
  if (station) message = message.replace(station, '');
  message = message
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.)])/g, '$1')
    .trim()
    .replace(/^[—\-–\s]+/, '');

  return { raw, severity, kind, shift, date, station, employee, message };
}

/** Does a parsed warning belong in this shift view? Warnings with no shift show everywhere. */
export function matchesShift(p: ParsedWarning, filter: ShiftFilter): boolean {
  return filter === 'all' || p.shift === null || p.shift === filter;
}

export const isPeopleWarning = (p: ParsedWarning) => p.kind !== 'station' && p.kind !== 'no-coverage';

function makeBucket(key: string, issues: ParsedWarning[]): IssueBucket {
  const critical = issues.filter(i => i.severity === 'critical').length;
  const warn = issues.filter(i => i.severity === 'warn').length;
  return { key, issues, critical, warn, note: issues.length - critical - warn };
}

const bySeverity = (a: ParsedWarning, b: ParsedWarning) => {
  const rank: Record<Severity, number> = { critical: 0, warn: 1, info: 2, suggestion: 2 };
  return rank[a.severity] - rank[b.severity] || (a.date ?? '').localeCompare(b.date ?? '');
};

/** Most criticals first, then most warnings, then most issues. */
export function compareBuckets(a: IssueBucket, b: IssueBucket): number {
  return b.critical - a.critical || b.warn - a.warn || b.issues.length - a.issues.length || a.key.localeCompare(b.key);
}

/**
 * Bucket a month's warnings for one shift view.
 * @param stations station names (or objects with a name) — used to recognise station warnings
 * @param people   employees (name + default_shift) — used to place shift-less person warnings
 */
export function bucketWarnings(
  warnings: string[],
  stations: (string | { name: string })[],
  filter: ShiftFilter,
  people: WarningPerson[] = [],
): WarningBuckets {
  const stationNames = stations.map(s => (typeof s === 'string' ? s : s.name));
  const noCoverage: ParsedWarning[] = [];
  const byStation = new Map<string, ParsedWarning[]>();
  const peopleIssues: ParsedWarning[] = [];

  for (const w of warnings) {
    const p = parseWarning(w, stationNames, people);
    if (!p || !matchesShift(p, filter)) continue;
    if (p.kind === 'no-coverage') noCoverage.push(p);
    else if (p.kind === 'station' && p.station) {
      if (!byStation.has(p.station)) byStation.set(p.station, []);
      byStation.get(p.station)!.push(p);
    } else peopleIssues.push(p);
  }

  const stationBuckets = [...byStation.entries()]
    .map(([k, issues]) => makeBucket(k, [...issues].sort(bySeverity)))
    .sort(compareBuckets);
  const peopleBucket = makeBucket(PEOPLE_BUCKET, [...peopleIssues].sort(bySeverity));
  const all = [...stationBuckets, peopleBucket];
  const critical = noCoverage.length + all.reduce((n, b) => n + b.critical, 0);
  const warn = all.reduce((n, b) => n + b.warn, 0);
  const note = all.reduce((n, b) => n + b.note, 0);
  return {
    noCoverage,
    stations: stationBuckets,
    people: peopleBucket,
    counts: { critical, warn, note, total: critical + warn + note },
  };
}

// ─── Full-day PTO vs. assignment conflicts (computed from the data, not the warnings) ───

/**
 * Keys ("employeeId-date") of assignments whose employee has full-day PTO that day.
 * Such an assignment does not count toward coverage anywhere in the client.
 */
export function ptoConflictKeys(
  assignments: { employee_id: number; date: string }[],
  timeOff: { employee_id: number; date: string; off_type: string }[],
): Set<string> {
  const full = new Set(timeOff.filter(t => t.off_type === 'full').map(t => `${t.employee_id}-${t.date}`));
  const out = new Set<string>();
  for (const a of assignments) {
    const k = `${a.employee_id}-${a.date}`;
    if (full.has(k)) out.add(k);
  }
  return out;
}

/** Assignments that actually cover their station (i.e. not on full-day PTO). */
export function coveringAssignments<A extends { employee_id: number; date: string }>(
  assignments: A[],
  timeOff: { employee_id: number; date: string; off_type: string }[],
): A[] {
  const conflicts = ptoConflictKeys(assignments, timeOff);
  return assignments.filter(a => !conflicts.has(`${a.employee_id}-${a.date}`));
}
