/**
 * Issue cards for the month view's issues strip: each server warning as a sentence, with a
 * suggested fix where the client can work one out ("Gaby (MLT) has no CLS at Chemistry ·
 * Sun 12/27 — Move Janelle BB→C and Vannie H→BB").
 *
 * The server's warnings stay the source of truth for *what* is wrong (so counts match the
 * server); coverage.ts supplies who is at the station and suggestFixes() who could fix it.
 *
 * Pure: no React / DOM imports.
 */
import { parseWarning, matchesShift, type ParsedWarning, type ShiftFilter, type WarningPerson } from './warnings';
import { suggestFixes, type CoverageRow, type FixContext, type FixSuggestion } from './coverage';
import type { MixResult } from './mix';

export type CardSeverity = 'critical' | 'review' | 'info';

export interface IssueCard {
  id: string;
  severity: CardSeverity;
  /** "Sun 12/27", "Week of 12/13" or "Month" */
  when: string;
  date: string | null;
  title: string;
  body: string;
  /** Best fix first; empty when the client has none to offer. */
  fixes: FixSuggestion[];
  /** Assignment to remove (leave conflicts). */
  removeAssignmentId?: number;
  employeeName?: string | null;
  station?: string | null;
  /** The warnings this card stands for. */
  raw: string[];
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "2026-12-27" → "Sun 12/27" */
export function shortDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${m}/${d}`;
}

export interface CardContext {
  warnings: string[];
  filter: ShiftFilter;
  stations: { id: number; name: string }[];
  people: (WarningPerson & { id: number; role: string })[];
  /** Grid code for a station name ("C"). */
  codeOf: (stationName: string) => string;
  /** Coverage band for the visible shift (cells give who is at a station). */
  coverage: CoverageRow[];
  /** Builds the fix context for a day (null = no suggestions, e.g. "All" view). */
  fixContext: (date: string) => FixContext | null;
  /** Assignment id for a person/day (leave conflicts). */
  assignmentFor: (employeeName: string, date: string) => { id: number; where: string } | null;
  leaveFor?: (employeeName: string, date: string) => string | null;
  mix?: { name: string; result: MixResult }[];
}

/** "Move Janelle BB→C and Vannie H→BB", "Call in Julie" */
export function fixText(fix: FixSuggestion, codeOfId: (id: number | null) => string): string {
  const parts = fix.moves.map((m, i) => m.assignment_id === undefined
    ? `call in ${m.name} for ${codeOfId(m.to_station_id)}`
    : `${i === 0 ? 'move ' : ''}${m.name} ${codeOfId(m.from_station_id)}→${codeOfId(m.to_station_id)}`);
  const sentence = parts.join(' and ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Button label for applying a fix. */
export function fixActionLabel(fix: FixSuggestion): string {
  if (fix.moves.length > 1) return 'Apply both moves';
  const m = fix.moves[0];
  return m.assignment_id === undefined ? `Call in ${m.name}` : `Move ${m.name}`;
}

const names = (ids: number[], ctx: CardContext) =>
  ids.map(id => ctx.people.find(p => p.id === id)?.name ?? `#${id}`);
const list = (xs: string[]) => xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;

export function buildIssueCards(ctx: CardContext): IssueCard[] {
  const stationNames = ctx.stations.map(s => s.name);
  const stationIdOf = new Map(ctx.stations.map(s => [s.name, s.id]));
  const codeOfId = (id: number | null) => {
    if (id == null) return 'off';
    const s = ctx.stations.find(x => x.id === id);
    return s ? ctx.codeOf(s.name) : '?';
  };
  const cellFor = (stationName: string, date: string) => {
    const id = stationIdOf.get(stationName);
    return ctx.coverage.find(r => r.station.id === id)?.cells.find(c => c.date === date);
  };
  const rowFor = (stationName: string) => ctx.coverage.find(r => r.station.name === stationName);

  const parsed = ctx.warnings
    .map(w => parseWarning(w, stationNames, ctx.people))
    .filter((p): p is ParsedWarning => !!p && matchesShift(p, ctx.filter));

  const cards: IssueCard[] = [];
  const withFixes = (date: string | null, stationName: string | null, kind: 'short' | 'mlt-alone') => {
    if (!date || !stationName) return [];
    const fc = ctx.fixContext(date);
    const sid = stationIdOf.get(stationName);
    return fc && sid !== undefined ? suggestFixes({ station_id: sid, kind }, fc) : [];
  };
  const suggestionSentence = (fixes: FixSuggestion[]) => {
    if (fixes.length === 0) return '';
    const [first, ...rest] = fixes;
    const alt = rest.find(f => f.kind !== first.kind) ?? rest[0];
    return ` ${fixText(first, codeOfId)}.${alt ? ` Or: ${fixText(alt, codeOfId).replace(/^./, c => c.toLowerCase())}.` : ''}`;
  };

  for (const p of parsed.filter(x => x.severity === 'critical')) {
    const when = p.date ? shortDay(p.date) : 'Month';
    const base = { id: p.raw, severity: 'critical' as const, when, date: p.date, raw: [p.raw], employeeName: p.employee, station: p.station };
    let m: RegExpMatchArray | null;

    if (p.kind === 'station' && p.station && (m = p.message.match(/needs (\d+) staff but only (\d+) assigned/))) {
      const cell = p.date ? cellFor(p.station, p.date) : undefined;
      const row = rowFor(p.station);
      const here = cell ? names(cell.people, ctx) : [];
      const fixes = withFixes(p.date, p.station, 'short');
      const needs = row ? row.needs.breakdown : `${m[1]} staff`;
      cards.push({
        ...base,
        title: `${p.station} has ${m[2]} of ${m[1]}`,
        body: `${here.length ? `${list(here)} only` : 'No one there'}; ${p.station} needs ${needs}.${suggestionSentence(fixes)}${fixes.length === 0 ? ' No one free and qualified can be moved in.' : ''}`,
        fixes,
      });
      continue;
    }
    if (p.kind === 'mlt-without-cls' || (p.kind === 'station' && p.station && /has no CLS assigned/.test(p.message))) {
      const stationName = p.station ?? stationNames.find(n => p.raw.includes(` at ${n} `)) ?? null;
      const cell = stationName && p.date ? cellFor(stationName, p.date) : undefined;
      const who = cell ? names(cell.people, ctx) : (p.employee ? [p.employee] : []);
      const fixes = withFixes(p.date, stationName, 'mlt-alone');
      cards.push({
        ...base,
        station: stationName,
        title: `${list(who) || 'An MLT'} (MLT) has no CLS at ${stationName ?? 'the station'}`,
        body: `MLTs must pair with a CLS or supervisor.${suggestionSentence(fixes)}${fixes.length === 0 ? ' No CLS is free to move in.' : ''}`,
        fixes,
      });
      continue;
    }
    if (p.kind === 'pto-conflict' && p.employee && p.date) {
      const a = ctx.assignmentFor(p.employee, p.date);
      const leave = ctx.leaveFor?.(p.employee, p.date) ?? 'PTO';
      cards.push({
        ...base,
        title: `${p.employee} is on ${leave} but still scheduled`,
        body: `Still on ${a?.where ?? 'the schedule'} — this day does not count as coverage. Remove the assignment, or deny the leave.`,
        fixes: [],
        removeAssignmentId: a?.id,
      });
      continue;
    }
    if (p.kind === 'no-coverage') {
      cards.push({ ...base, title: 'No one is scheduled on this shift', body: 'Every station is empty. Generate the month or assign people.', fixes: [] });
      continue;
    }
    // Everything else: the server's sentence, split at the first dash
    const [head, ...tail] = p.message.split(/\s+[—–-]\s+/);
    const title = p.station && !head.includes(p.station) ? `${p.station}: ${head}` : head;
    cards.push({ ...base, title: title.charAt(0).toUpperCase() + title.slice(1), body: tail.join(' — '), fixes: [] });
  }

  // Review: station mix
  const offMix = (ctx.mix ?? []).filter(x => x.result.off);
  if (offMix.length > 0) {
    const worst = [...offMix].sort((a, b) => b.result.maxOffPts - a.result.maxOffPts);
    const detail = worst.slice(0, 3).map(x => {
      const e = [...x.result.entries].sort((a, b) => b.offPts - a.offPts)[0];
      return `${x.name} ${e.code} ${Math.round(e.actual * 100)}% vs ${Math.round(e.target * 100)}%`;
    });
    cards.push({
      id: 'mix', severity: 'review', when: 'Month', date: null, raw: [],
      title: `${offMix.length} ${offMix.length === 1 ? 'person is' : 'people are'} 10+ points off their station mix`,
      body: `${detail.join(', ')}${offMix.length > 3 ? ', …' : ''}. Hover a tile in the Station mix column for the goal.`,
      fixes: [],
    });
  }

  // Review: warnings, grouped by kind
  const warns = parsed.filter(x => x.severity === 'warn');
  const groups = new Map<string, ParsedWarning[]>();
  for (const w of warns) {
    const k = w.kind === 'station' ? `station:${w.message.replace(/\d+/g, '#')}` : w.kind;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(w);
  }
  // Grouped person-level warnings get a title about the group, not the first person's message
  const groupTitle = (kind: string, ws: ParsedWarning[]): string | null => {
    const people = new Set(ws.map(w => w.employee).filter(Boolean)).size;
    const who = `${people} ${people === 1 ? 'person' : 'people'}`;
    if (kind === 'hours') return `${who} off their weekly hours target (${ws.length} weeks)`;
    if (kind === 'weekends') return `${who} with back-to-back weekends`;
    if (kind === 'blocked-day') return `${who} scheduled on a blocked day`;
    if (kind === 'partial-pto') return `${ws.length} partial-day PTO days need a station`;
    return null;
  };
  const weekOf = (w: ParsedWarning) => w.raw.match(/week of (\d{4}-\d{2}-\d{2})/)?.[1];
  for (const [k, ws] of groups) {
    const first = ws[0];
    const label = (w: ParsedWarning) => `${w.station ? `${w.station} ` : ''}${w.message}${w.date ? ` (${shortDay(w.date)})` : ''}`;
    const personItem = (w: ParsedWarning) => {
      const when = w.date ? shortDay(w.date) : weekOf(w) ? `week of ${shortDay(weekOf(w)!)}` : '';
      return [w.employee, when].filter(Boolean).join(' · ');
    };
    const gTitle = ws.length > 1 ? groupTitle(k, ws) : null;
    cards.push({
      id: `warn:${k}`, severity: 'review', when: ws.length === 1 && first.date ? shortDay(first.date) : 'Month', date: ws.length === 1 ? first.date : null,
      title: ws.length === 1 ? label(first) : gTitle ?? `${ws.length} × ${label(first).replace(/\s*\(.*\)$/, '')}`,
      body: ws.length === 1 ? '' : ws.slice(0, 4).map(w => (gTitle ? personItem(w) : w.date ? shortDay(w.date) : w.employee ?? '')).filter(Boolean).join(', ') + (ws.length > 4 ? ', …' : ''),
      fixes: [], raw: ws.map(w => w.raw), employeeName: ws.length === 1 ? first.employee : null, station: first.station,
    });
  }

  // Info: one card
  const notes = parsed.filter(x => x.severity === 'info' || x.severity === 'suggestion');
  if (notes.length > 0) {
    cards.push({
      id: 'info', severity: 'info', when: 'Month', date: null, raw: notes.map(n => n.raw),
      title: `${notes.length} note${notes.length === 1 ? '' : 's'}`,
      body: notes.slice(0, 3).map(n => `${n.station ? `${n.station}: ` : ''}${n.message}${n.date ? ` (${shortDay(n.date)})` : ''}`).join('; ') + (notes.length > 3 ? '; …' : ''),
      fixes: [],
    });
  }
  return cards;
}

/** Requirement label for a coverage row: "weekdays 1 CLS + 1 MLT", "daily 2 CLS + 1 MLT". */
export function coverageRuleLabel(row: CoverageRow): string {
  return `${row.rule} ${row.needs.breakdown}`;
}
