/**
 * Schedule export: frozen month snapshots, per-person views, diffs, and the
 * e-mail / calendar artifacts sent to staff when a schedule is posted.
 *
 * Everything below `snapshotMonth` is a pure function of a snapshot, so a posted
 * version renders identically no matter what is edited in the live schedule later.
 *
 * Privacy rule: every renderer here takes ONE person and only that person's days.
 * Nothing that reaches an e-mail or .ics ever includes another employee's name.
 *
 * Time zones (.ics): events use TZID=<machine IANA zone> with a generated VTIMEZONE.
 * The VTIMEZONE is derived from Intl: DST transitions for the year before, of and
 * after the event year are located to the minute. If they follow a stable
 * "nth weekday of month" rule, an RRULE-based definition is emitted (what Outlook
 * handles best); otherwise each transition is emitted as its own observance.
 * If Intl cannot resolve a zone (or the caller passes timeZone: 'floating'), the
 * file falls back to floating local times (no TZID, no VTIMEZONE), which calendar
 * apps interpret in the viewer's own zone.
 */
import type { Database } from 'better-sqlite3';
import crypto from 'crypto';
import { effectiveMarkers } from './settings.js';

// ─── Types ───

export type MarkerKind = 'attest' | 'flag' | 'holiday';
export type SendKind = 'full' | 'changes';

export interface SnapAssignment {
  employee_id: number;
  date: string;
  shift_id: number;
  shift_name: string;
  start_time: string;
  end_time: string;
  crosses_midnight: number;
  station_id: number | null;
  station_name: string | null;
  station_abbr: string | null;
}

export interface SnapTimeOff {
  employee_id: number;
  date: string;
  off_type: 'full' | 'custom';
  start_time: string | null;
  end_time: string | null;
}

export interface SnapMarker { date: string; kind: MarkerKind; label: string | null }

export interface MonthSnapshot {
  month: string;
  taken_at: string;
  assignments: SnapAssignment[];
  timeOff: SnapTimeOff[];
  markers: SnapMarker[];
}

export interface Person { id: number; name: string; email: string | null }

export interface PostInfo {
  id: number;
  month: string;
  version: number;
  posted_at: string;
  initials: string;
  notes: string | null;
}

export interface EmployeeDay {
  date: string;
  /** "Tue Dec 1" */
  label: string;
  weekday: string;
  is_weekend: boolean;
  kind: 'shift' | 'pto' | 'off';
  /** Paper-sheet code: "AM C", "M", "PM", "N", "PTO"; '' when off */
  code: string;
  shift_id: number | null;
  shift_name: string | null;
  start_time: string | null;
  end_time: string | null;
  crosses_midnight: boolean;
  station_id: number | null;
  station_name: string | null;
  station_abbr: string | null;
  hours: number;
  /** Partial-day time off on a worked or off day */
  partial_pto: { start_time: string | null; end_time: string | null } | null;
  markers: SnapMarker[];
}

export interface EmployeeMonth {
  employee_id: number;
  month: string;
  month_label: string;
  days: EmployeeDay[];
  totals: { shifts: number; hours: number; weekends: number; pto_dates: string[] };
}

export interface DayChange { date: string; label: string; was: EmployeeDay; now: EmployeeDay }

// ─── Date helpers (UTC-safe, no local-zone surprises) ───

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function ymd(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
}
function dowOf(date: string): number {
  const [y, m, d] = ymd(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export function addDays(date: string, n: number): string {
  const [y, m, d] = ymd(date);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function monthDates(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}
export function dayLabel(date: string): string {
  const [, m, d] = ymd(date);
  return `${WEEKDAYS[dowOf(date)]} ${MONTHS[m - 1]} ${d}`;
}
/** posted_at (ISO) → "11/23/2026" in the machine's local zone */
export function postedDate(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}
function minutesOf(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
}
/** "06:30" → "0630" */
function hhmm(t: string | null): string {
  return (t ?? '').replace(':', '').padStart(4, '0');
}
function shiftHours(start: string, end: string): number {
  let mins = minutesOf(end) - minutesOf(start);
  if (mins <= 0) mins += 24 * 60;
  return Math.round((mins / 60) * 100) / 100;
}
function fmtHours(h: number): string {
  return Number.isInteger(h) ? String(h) : h.toFixed(2).replace(/0$/, '');
}

// ─── Print codes ───

const AM_CODE_BY_STATION: Record<string, string> = {
  'microbiology': 'M',
  'chemistry': 'AM C',
  'hematology/ua': 'AM H',
  'hematology': 'AM H',
  'blood bank': 'BB',
  'admin': 'ADM',
};
const AM_CODE_BY_ABBR: Record<string, string> = { MC: 'M', CH: 'AM C', HM: 'AM H', BB: 'BB', AD: 'ADM' };

export function printCode(shiftName: string, stationName: string | null, stationAbbr: string | null): string {
  const s = shiftName.trim().toLowerCase();
  if (s === 'pm') return 'PM';
  if (s === 'night') return 'N';
  if (s === 'am') {
    if (stationName && AM_CODE_BY_STATION[stationName.trim().toLowerCase()]) return AM_CODE_BY_STATION[stationName.trim().toLowerCase()];
    if (stationAbbr && AM_CODE_BY_ABBR[stationAbbr.trim().toUpperCase()]) return AM_CODE_BY_ABBR[stationAbbr.trim().toUpperCase()];
    if (stationAbbr || stationName) return `AM ${stationAbbr || stationName}`;
    return 'AM';
  }
  return shiftName.toUpperCase();
}

// ─── Snapshot ───

export function snapshotMonth(db: Database, month: string): MonthSnapshot {
  const assignments = db.prepare(`
    SELECT sa.employee_id, sa.date, sa.shift_id, s.name AS shift_name,
           COALESCE(o.start_time, s.start_time) AS start_time,
           COALESCE(o.end_time, s.end_time) AS end_time,
           s.crosses_midnight, sa.station_id,
           st.name AS station_name, NULLIF(st.abbr, '') AS station_abbr
    FROM schedule_assignments sa
    JOIN shifts s ON s.id = sa.shift_id
    LEFT JOIN employee_shift_overrides o ON o.employee_id = sa.employee_id AND o.shift_id = sa.shift_id
    LEFT JOIN stations st ON st.id = sa.station_id
    WHERE substr(sa.date, 1, 7) = ?
    ORDER BY sa.employee_id, sa.date
  `).all(month) as SnapAssignment[];

  const timeOff = db.prepare(`
    SELECT employee_id, date, off_type, start_time, end_time
    FROM time_off WHERE substr(date, 1, 7) = ?
    ORDER BY employee_id, date
  `).all(month) as SnapTimeOff[];

  // Stored markers, or the ones synthesized from settings when the month has none
  const markers: SnapMarker[] = effectiveMarkers(db, month).map(({ date, kind, label }) => ({ date, kind, label }));

  return { month, taken_at: new Date().toISOString(), assignments, timeOff, markers };
}

export function emptySnapshot(month: string): MonthSnapshot {
  return { month, taken_at: '', assignments: [], timeOff: [], markers: [] };
}

interface SnapIndex {
  snap: MonthSnapshot;
  asg: Map<string, SnapAssignment>;
  off: Map<string, SnapTimeOff>;
  markers: Map<string, SnapMarker[]>;
}
const indexCache = new WeakMap<MonthSnapshot, SnapIndex>();
function indexOf(snap: MonthSnapshot): SnapIndex {
  let ix = indexCache.get(snap);
  if (ix) return ix;
  ix = { snap, asg: new Map(), off: new Map(), markers: new Map() };
  for (const a of snap.assignments) ix.asg.set(`${a.employee_id}|${a.date}`, a);
  for (const t of snap.timeOff) ix.off.set(`${t.employee_id}|${t.date}`, t);
  for (const m of snap.markers ?? []) {
    if (!ix.markers.has(m.date)) ix.markers.set(m.date, []);
    ix.markers.get(m.date)!.push(m);
  }
  indexCache.set(snap, ix);
  return ix;
}

/**
 * One person's day. If a person is both assigned and on full-day PTO (PTO added
 * after the schedule was built), the assignment wins: it is what is on the board.
 */
export function dayFor(snap: MonthSnapshot, employeeId: number, date: string): EmployeeDay {
  const ix = indexOf(snap);
  const a = ix.asg.get(`${employeeId}|${date}`);
  const t = ix.off.get(`${employeeId}|${date}`);
  const dow = dowOf(date);
  const base: EmployeeDay = {
    date, label: dayLabel(date), weekday: WEEKDAYS[dow], is_weekend: dow === 0 || dow === 6,
    kind: 'off', code: '', shift_id: null, shift_name: null, start_time: null, end_time: null,
    crosses_midnight: false, station_id: null, station_name: null, station_abbr: null, hours: 0,
    partial_pto: t && t.off_type !== 'full' ? { start_time: t.start_time, end_time: t.end_time } : null,
    markers: ix.markers.get(date) ?? [],
  };
  if (a) {
    return {
      ...base,
      kind: 'shift',
      code: printCode(a.shift_name, a.station_name, a.station_abbr),
      shift_id: a.shift_id, shift_name: a.shift_name, start_time: a.start_time, end_time: a.end_time,
      crosses_midnight: !!a.crosses_midnight || minutesOf(a.end_time) <= minutesOf(a.start_time),
      station_id: a.station_id, station_name: a.station_name, station_abbr: a.station_abbr,
      hours: shiftHours(a.start_time, a.end_time),
    };
  }
  if (t && t.off_type === 'full') return { ...base, kind: 'pto', code: 'PTO', partial_pto: null };
  return base;
}

export function employeeMonthFromSnapshot(snap: MonthSnapshot, employeeId: number): EmployeeMonth {
  const days = monthDates(snap.month).map(d => dayFor(snap, employeeId, d));
  const worked = days.filter(d => d.kind === 'shift');
  const weekends = new Set(worked.filter(d => d.is_weekend).map(d => (dowOf(d.date) === 0 ? addDays(d.date, -1) : d.date)));
  return {
    employee_id: employeeId,
    month: snap.month,
    month_label: monthLabel(snap.month),
    days,
    totals: {
      shifts: worked.length,
      hours: Math.round(worked.reduce((s, d) => s + d.hours, 0) * 100) / 100,
      weekends: weekends.size,
      pto_dates: days.filter(d => d.kind === 'pto').map(d => d.date),
    },
  };
}

/** The live (unposted) month for one person. */
export function buildEmployeeMonth(db: Database, employeeId: number, month: string): EmployeeMonth {
  return employeeMonthFromSnapshot(snapshotMonth(db, month), employeeId);
}

// ─── Diff ───

function dayKey(d: EmployeeDay): string {
  if (d.kind === 'shift') return `S|${d.shift_id}|${d.station_id ?? ''}|${d.start_time}|${d.end_time}`;
  if (d.kind === 'pto') return 'PTO';
  return 'OFF';
}

/** Per employee (only those with at least one change): the days whose assignment differs. */
export function diffSnapshots(a: MonthSnapshot | null, b: MonthSnapshot): Record<number, DayChange[]> {
  const prev = a ?? emptySnapshot(b.month);
  const ids = new Set<number>();
  for (const s of [prev, b]) {
    for (const x of s.assignments) ids.add(x.employee_id);
    for (const x of s.timeOff) if (x.off_type === 'full') ids.add(x.employee_id);
  }
  const dates = [...new Set([...monthDates(prev.month), ...monthDates(b.month)])].sort();
  const out: Record<number, DayChange[]> = {};
  for (const id of [...ids].sort((x, y) => x - y)) {
    const changes: DayChange[] = [];
    for (const date of dates) {
      const was = dayFor(prev, id, date);
      const now = dayFor(b, id, date);
      if (dayKey(was) !== dayKey(now)) changes.push({ date, label: now.label, was, now });
    }
    if (changes.length) out[id] = changes;
  }
  return out;
}

// ─── Text helpers ───

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
function timeRange(d: EmployeeDay): string {
  return d.kind === 'shift' ? `${hhmm(d.start_time)}–${hhmm(d.end_time)}` : '';
}
/** Short human description of a day, used in Was → Now and subjects. */
export function describeDay(d: EmployeeDay): string {
  if (d.kind === 'pto') return 'PTO';
  if (d.kind === 'off') return 'Off';
  return [d.code, d.station_name, timeRange(d)].filter(Boolean).join(' ');
}
function markerText(m: SnapMarker): string {
  if (m.kind === 'holiday') return `✱ ${m.label || 'Holiday'}`;
  if (m.kind === 'attest') return m.label || 'Attest';
  return `⚑ ${m.label || 'Flag'}`;
}
function postLine(post: PostInfo): string {
  return `posted ${postedDate(post.posted_at)} · ${post.initials} · v${post.version}`;
}
function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}
function ptoSummary(dates: string[]): string {
  if (!dates.length) return 'none';
  return dates.map(d => { const [, m, day] = ymd(d); return `${MONTHS[m - 1]} ${day}`; }).join(', ');
}

// ─── Subjects ───

export function fullSubject(month: EmployeeMonth, post: PostInfo): string {
  const [mm, dd] = postedDate(post.posted_at).split('/');
  const n = month.totals.shifts;
  const v = post.version > 1 ? ` (v${post.version})` : '';
  return `Your ${month.month_label} schedule — ${n} shift${n === 1 ? '' : 's'}, posted ${mm}/${dd}${v}`;
}

export function changesSubject(changes: DayChange[], monthLbl: string, post: PostInfo): string {
  if (changes.length === 0) return `No changes to your ${monthLbl} schedule (v${post.version})`;
  if (changes.length === 1) {
    const c = changes[0];
    const now = c.now.kind === 'pto' ? 'PTO' : c.now.kind === 'off' ? 'off' : [c.now.code, c.now.station_name].filter(Boolean).join(' – ');
    return `Schedule change: ${c.label} — now ${now}`;
  }
  return `Schedule changes: ${changes.length} days in ${monthLbl} (v${post.version})`;
}

// ─── HTML (table layout, inline CSS: Outlook-safe, 600px) ───

const FONT = "font-family:'Segoe UI',Arial,Helvetica,sans-serif;";
const C = { primary: '#1f4fd6', text: '#111827', muted: '#4b5563', line: '#d1d5db', postedBg: '#fff8d6', postedBorder: '#c9a800', warnText: '#7a4a00', warnBg: '#fff7e6', weekend: '#f3f4f6' };

function htmlDoc(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:16px 8px;">
${body}
</td></tr></table>
</body></html>`;
}

function card(inner: string): string {
  return `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:#ffffff;border:1px solid ${C.line};${FONT}color:${C.text};font-size:14px;line-height:1.4;">
${inner}
</table>`;
}

function headerRows(title: string, greeting: string, post: PostInfo): string {
  return `<tr><td style="background:${C.primary};color:#ffffff;padding:16px 20px;font-size:20px;font-weight:bold;${FONT}">${escapeHtml(title)}</td></tr>
<tr><td style="padding:16px 20px 8px 20px;font-size:15px;">${escapeHtml(greeting)}</td></tr>
<tr><td style="padding:4px 20px 12px 20px;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="background:${C.postedBg};border:2px solid ${C.postedBorder};padding:6px 12px;font-size:13px;font-weight:bold;color:${C.text};${FONT}">Posted ${escapeHtml(postedDate(post.posted_at))} · ${escapeHtml(post.initials)} · v${post.version}</td>
  </tr></table>
</td></tr>`;
}

function notesRow(post: PostInfo): string {
  if (!post.notes?.trim()) return '';
  return `<tr><td style="padding:0 20px 12px 20px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="border:1px solid ${C.line};padding:8px 12px;font-size:13px;"><strong>Notes and comments</strong><br>${escapeHtml(post.notes.trim()).replace(/\r?\n/g, '<br>')}</td>
  </tr></table>
</td></tr>`;
}

const REPLY_NOTE = 'Questions or a problem with a date? Reply to this e-mail or talk to your supervisor as soon as possible.';

function footerRows(): string {
  return `<tr><td style="padding:12px 20px 4px 20px;font-size:13px;color:${C.muted};">${escapeHtml(REPLY_NOTE)}</td></tr>
<tr><td style="padding:4px 20px 16px 20px;font-size:12px;color:${C.muted};">The attached calendar file (.ics) adds these shifts to Outlook. This message contains only your own schedule.</td></tr>`;
}

function summaryRow(m: EmployeeMonth): string {
  const cell = (label: string, value: string) =>
    `<td valign="top" style="padding:8px 10px;border:1px solid ${C.line};${FONT}"><div style="font-size:12px;color:${C.muted};">${escapeHtml(label)}</div><div style="font-size:18px;font-weight:bold;">${escapeHtml(value)}</div></td>`;
  return `<tr><td style="padding:0 20px 12px 20px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;"><tr>
    ${cell('Shifts', String(m.totals.shifts))}
    ${cell('Hours', fmtHours(m.totals.hours))}
    ${cell('Weekends', String(m.totals.weekends))}
    ${cell('PTO', m.totals.pto_dates.length ? `${m.totals.pto_dates.length} day${m.totals.pto_dates.length === 1 ? '' : 's'}` : 'None')}
  </tr></table>
  ${m.totals.pto_dates.length ? `<div style="font-size:12px;color:${C.muted};padding-top:4px;">PTO: ${escapeHtml(ptoSummary(m.totals.pto_dates))}</div>` : ''}
</td></tr>`;
}

function daysTable(m: EmployeeMonth): string {
  const th = (t: string) => `<th align="left" style="padding:6px 8px;border-bottom:2px solid ${C.line};font-size:12px;color:${C.muted};${FONT}">${t}</th>`;
  const rows = m.days.map(d => {
    const bg = d.kind === 'pto' ? C.warnBg : d.is_weekend ? C.weekend : '#ffffff';
    const muted = d.kind === 'off' ? `color:${C.muted};` : '';
    const td = (content: string, extra = '') => `<td style="padding:5px 8px;border-bottom:1px solid ${C.line};font-size:13px;${muted}${extra}${FONT}">${content}</td>`;
    const marks = d.markers.length ? `<br><span style="font-size:12px;color:${C.warnText};">${escapeHtml(d.markers.map(markerText).join(' · '))}</span>` : '';
    const partial = d.partial_pto ? `<br><span style="font-size:12px;color:${C.warnText};">Partial PTO ${escapeHtml(hhmm(d.partial_pto.start_time))}–${escapeHtml(hhmm(d.partial_pto.end_time))}</span>` : '';
    const code = d.kind === 'off' ? 'Off' : escapeHtml(d.code);
    const codeStyle = d.kind === 'pto' ? `font-weight:bold;color:${C.warnText};` : d.kind === 'shift' ? 'font-weight:bold;' : '';
    return `<tr style="background:${bg};">${td(escapeHtml(d.label) + marks, 'white-space:nowrap;')}${td(code, codeStyle + 'white-space:nowrap;')}${td(escapeHtml(d.station_name ?? '') + partial)}${td(escapeHtml(timeRange(d)), 'white-space:nowrap;')}</tr>`;
  }).join('\n');
  return `<tr><td style="padding:0 20px 8px 20px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
    <tr>${th('Date')}${th('Shift')}${th('Station')}${th('Time')}</tr>
${rows}
  </table>
</td></tr>`;
}

/** The inner card for a full schedule (shared by e-mail and print). */
export function renderPersonCard(person: Person, m: EmployeeMonth, post: PostInfo): string {
  return card(
    headerRows(`${m.month_label} schedule`, `Hi ${firstName(person.name)}, here is your schedule for ${m.month_label}.`, post) +
    summaryRow(m) + notesRow(post) + daysTable(m) + footerRows(),
  );
}

export function renderEmailHtml(person: Person, m: EmployeeMonth, post: PostInfo): string {
  return htmlDoc(`${m.month_label} schedule`, renderPersonCard(person, m, post));
}

export function renderEmailText(person: Person, m: EmployeeMonth, post: PostInfo): string {
  const lines: string[] = [];
  lines.push(`Hi ${firstName(person.name)},`, '');
  lines.push(`Here is your schedule for ${m.month_label}.`);
  lines.push(`Posted ${postedDate(post.posted_at)} · ${post.initials} · v${post.version}`, '');
  lines.push(`Shifts: ${m.totals.shifts}   Hours: ${fmtHours(m.totals.hours)}   Weekends: ${m.totals.weekends}   PTO: ${ptoSummary(m.totals.pto_dates)}`, '');
  if (post.notes?.trim()) lines.push('Notes and comments:', post.notes.trim(), '');
  for (const d of m.days) {
    const cols = d.kind === 'off'
      ? `${d.label.padEnd(12)}Off`
      : `${d.label.padEnd(12)}${d.code.padEnd(6)}${(d.station_name ?? '').padEnd(15)}${timeRange(d)}`;
    const extra = [
      ...d.markers.map(markerText),
      ...(d.partial_pto ? [`Partial PTO ${hhmm(d.partial_pto.start_time)}–${hhmm(d.partial_pto.end_time)}`] : []),
    ];
    lines.push(cols.trimEnd() + (extra.length ? `   (${extra.join('; ')})` : ''));
  }
  lines.push('', REPLY_NOTE, '', 'The attached calendar file (.ics) adds these shifts to Outlook.');
  return lines.join('\r\n') + '\r\n';
}

export function renderChangesHtml(person: Person, changes: DayChange[], monthLbl: string, post: PostInfo): string {
  const th = (t: string) => `<th align="left" style="padding:6px 8px;border-bottom:2px solid ${C.line};font-size:12px;color:${C.muted};${FONT}">${t}</th>`;
  const rows = changes.map(c => {
    const td = (content: string, extra = '') => `<td style="padding:6px 8px;border-bottom:1px solid ${C.line};font-size:13px;${extra}${FONT}">${content}</td>`;
    return `<tr>${td(escapeHtml(c.label), 'white-space:nowrap;')}${td(escapeHtml(describeDay(c.was)), `color:${C.muted};text-decoration:line-through;`)}${td('→', `color:${C.muted};`)}${td(escapeHtml(describeDay(c.now)), 'font-weight:bold;')}</tr>`;
  }).join('\n');
  const body = changes.length
    ? `<tr><td style="padding:0 20px 8px 20px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
    <tr>${th('Date')}${th('Was')}${th('')}${th('Now')}</tr>
${rows}
  </table>
</td></tr>`
    : `<tr><td style="padding:0 20px 8px 20px;font-size:14px;">Nothing changed for you in this version.</td></tr>`;
  const n = changes.length;
  return htmlDoc(`${monthLbl} schedule changes`, card(
    headerRows(`${monthLbl} schedule change${n === 1 ? '' : 's'}`,
      `Hi ${firstName(person.name)}, your ${monthLbl} schedule changed on ${n} day${n === 1 ? '' : 's'}. Everything else stays the same.`, post) +
    notesRow(post) + body + footerRows(),
  ));
}

export function renderChangesText(person: Person, changes: DayChange[], monthLbl: string, post: PostInfo): string {
  const n = changes.length;
  const lines = [
    `Hi ${firstName(person.name)},`, '',
    `Your ${monthLbl} schedule changed on ${n} day${n === 1 ? '' : 's'}. Everything else stays the same.`,
    `Posted ${postedDate(post.posted_at)} · ${post.initials} · v${post.version}`, '',
  ];
  if (post.notes?.trim()) lines.push('Notes and comments:', post.notes.trim(), '');
  for (const c of changes) lines.push(`${c.label.padEnd(12)}was ${describeDay(c.was)}  →  now ${describeDay(c.now)}`);
  lines.push('', REPLY_NOTE);
  return lines.join('\r\n') + '\r\n';
}

// ─── iCalendar (RFC 5545) ───

/** Escape a TEXT value. */
function icsText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Fold to ≤ 75 octets per physical line (continuations start with one space), never splitting a UTF-8 character. */
export function foldLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let curBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (curBytes + b > limit) {
      out.push(cur);
      cur = ' ';
      curBytes = 1;
      limit = 75;
    }
    cur += ch;
    curBytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

function icsDate(date: string): string { return date.replace(/-/g, ''); }
function icsLocal(date: string, time: string): string { return `${icsDate(date)}T${hhmm(time)}00`; }
function icsUtc(iso: string): string {
  const d = iso ? new Date(iso) : new Date();
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
function shiftKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '') || 'shift';
}
export function eventUid(day: Pick<EmployeeDay, 'shift_name' | 'date'>, employeeId: number): string {
  return `${shiftKey(day.shift_name ?? '')}-emp${employeeId}-${icsDate(day.date)}@lab-scheduler`;
}

// VTIMEZONE generation from Intl.
const dtfCache = new Map<string, Intl.DateTimeFormat>();
function offsetMinutes(tz: string, utcMs: number): number {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    dtfCache.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(utcMs))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second);
  return Math.round((wall - Math.floor(utcMs / 1000) * 1000) / 60000);
}

interface Transition { utc: number; from: number; to: number; local: Date /* wall clock before the change, as a UTC-based Date */ }
function transitions(tz: string, year: number): Transition[] {
  const out: Transition[] = [];
  const DAY = 86400000;
  let t = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  let off = offsetMinutes(tz, t);
  while (t < end) {
    const next = Math.min(t + DAY, end);
    const offNext = offsetMinutes(tz, next);
    if (offNext !== off) {
      let lo = t, hi = next;
      while (hi - lo > 60000) {
        const mid = lo + Math.max(60000, Math.floor((hi - lo) / 120000) * 60000);
        if (offsetMinutes(tz, mid) === off) lo = mid; else hi = mid;
      }
      out.push({ utc: hi, from: off, to: offNext, local: new Date(hi + off * 60000) });
    }
    t = next;
    off = offNext;
  }
  return out;
}
function fmtOffset(min: number): string {
  const sign = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}${String(a % 60).padStart(2, '0')}`;
}
function fmtLocal(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, '');
}
const BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
function ruleOf(tr: Transition): { month: number; wd: number; nth: number; time: string } {
  const d = tr.local;
  const day = d.getUTCDate();
  const dim = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  let nth = Math.ceil(day / 7);
  if (nth >= 4 && day + 7 > dim) nth = -1;
  return { month: d.getUTCMonth() + 1, wd: d.getUTCDay(), nth, time: fmtLocal(d).slice(9) };
}
function ruleDay(year: number, month: number, wd: number, nth: number): number {
  if (nth > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return 1 + ((wd - first + 7) % 7) + (nth - 1) * 7;
  }
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = new Date(Date.UTC(year, month - 1, dim)).getUTCDay();
  return dim - ((last - wd + 7) % 7);
}

/** VTIMEZONE lines for `tz`, valid for events in `year`; null if the zone can't be resolved. */
export function vtimezone(tz: string, year: number): string[] | null {
  try {
    offsetMinutes(tz, Date.UTC(year, 0, 1));
  } catch {
    return null;
  }
  const years = [year - 1, year, year + 1];
  const all = years.flatMap(y => transitions(tz, y));
  const lines = ['BEGIN:VTIMEZONE', `TZID:${tz}`];
  if (all.length === 0) {
    const off = fmtOffset(offsetMinutes(tz, Date.UTC(year, 6, 1)));
    lines.push('BEGIN:STANDARD', 'DTSTART:19700101T000000', `TZOFFSETFROM:${off}`, `TZOFFSETTO:${off}`, 'END:STANDARD', 'END:VTIMEZONE');
    return lines;
  }
  const kindOf = (t: Transition) => (t.to > t.from ? 'DAYLIGHT' : 'STANDARD');
  // Try a stable yearly rule per kind: same month/weekday/nth/time and same offsets every year.
  const groups = new Map<string, Transition[]>();
  for (const t of all) {
    const k = kindOf(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }
  let ruleBased = [...groups.values()].every(g => g.length === years.length);
  const rules = new Map<string, ReturnType<typeof ruleOf>>();
  if (ruleBased) {
    for (const [k, g] of groups) {
      const r = ruleOf(g[0]);
      const ok = g.every(t =>
        t.from === g[0].from && t.to === g[0].to &&
        t.local.getUTCMonth() + 1 === r.month &&
        t.local.getUTCDate() === ruleDay(t.local.getUTCFullYear(), r.month, r.wd, r.nth) &&
        fmtLocal(t.local).slice(9) === r.time);
      if (!ok) { ruleBased = false; break; }
      rules.set(k, r);
    }
  }
  if (ruleBased) {
    for (const [k, g] of groups) {
      const r = rules.get(k)!;
      lines.push(`BEGIN:${k}`, `DTSTART:${fmtLocal(g[0].local)}`,
        `RRULE:FREQ=YEARLY;BYMONTH=${r.month};BYDAY=${r.nth}${BYDAY[r.wd]}`,
        `TZOFFSETFROM:${fmtOffset(g[0].from)}`, `TZOFFSETTO:${fmtOffset(g[0].to)}`, `END:${k}`);
    }
  } else {
    for (const t of all) {
      const k = kindOf(t);
      lines.push(`BEGIN:${k}`, `DTSTART:${fmtLocal(t.local)}`, `TZOFFSETFROM:${fmtOffset(t.from)}`, `TZOFFSETTO:${fmtOffset(t.to)}`, `END:${k}`);
    }
  }
  lines.push('END:VTIMEZONE');
  return lines;
}

export function machineTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

export interface IcsOptions {
  /** Days whose shift was removed (changes send): emitted with the same UID and STATUS:CANCELLED. */
  cancelled?: EmployeeDay[];
  /** IANA zone; default the machine's. 'floating' forces floating local times. */
  timeZone?: string;
}

export function buildIcs(person: Person, days: EmployeeDay[], post: PostInfo, opts: IcsOptions = {}): string {
  const tzWanted = opts.timeZone ?? machineTimeZone();
  const year = Number(post.month.slice(0, 4));
  const vtz = tzWanted && tzWanted !== 'floating' ? vtimezone(tzWanted, year) : null;
  const tzParam = vtz ? `;TZID=${tzWanted}` : '';
  const stamp = icsUtc(post.posted_at);
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lab Scheduler//Schedule Export 2.1//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(`${firstName(person.name)} – ${monthLabel(post.month)} schedule`)}`,
  ];
  if (vtz) lines.push(...vtz);

  const event = (d: EmployeeDay, status: 'CONFIRMED' | 'CANCELLED') => {
    if (d.kind !== 'shift' || !d.start_time || !d.end_time) return;
    const endDate = d.crosses_midnight ? addDays(d.date, 1) : d.date;
    const summary = d.station_name ? `${d.code} – ${d.station_name}` : d.code;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${eventUid(d, person.id)}`,
      `SEQUENCE:${post.version}`,
      `DTSTAMP:${stamp}`,
      `DTSTART${tzParam}:${icsLocal(d.date, d.start_time)}`,
      `DTEND${tzParam}:${icsLocal(endDate, d.end_time)}`,
      `SUMMARY:${icsText(summary)}`,
      ...(d.station_name ? [`LOCATION:${icsText(d.station_name)}`] : []),
      `DESCRIPTION:${icsText(`${d.shift_name} shift ${hhmm(d.start_time)}–${hhmm(d.end_time)}. Schedule ${postLine(post)}.`)}`,
      `STATUS:${status}`,
      `TRANSP:${status === 'CANCELLED' ? 'TRANSPARENT' : 'OPAQUE'}`,
      'END:VEVENT',
    );
  };
  for (const d of days) event(d, 'CONFIRMED');
  for (const d of opts.cancelled ?? []) event(d, 'CANCELLED');
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

// ─── RFC 5322 / MIME (.eml) ───

/** Strip anything that could break out of a header line. */
function headerSafe(s: string): string {
  return s.replace(/[\r\n\0]+/g, ' ').trim();
}
const EMAIL_RE = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
export function isValidEmail(s: string | null | undefined): s is string {
  return !!s && s.length <= 254 && EMAIL_RE.test(s.trim());
}

/** RFC 2047 encoded-words (UTF-8, base64), ≤ 75 chars each, split on character boundaries. */
export function encodeHeaderWords(s: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words: string[] = [];
  let chunk = '';
  for (const ch of s) {
    if (Buffer.byteLength(chunk + ch, 'utf8') > 45) { words.push(chunk); chunk = ''; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map(w => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

function addressHeader(name: string, email: string): string {
  const n = headerSafe(name);
  const display = /^[A-Za-z0-9 .'-]*$/.test(n) ? `"${n}"` : encodeHeaderWords(n);
  return `${display} <${headerSafe(email)}>`;
}

function b64Body(content: string): string {
  return (Buffer.from(content, 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
}

export interface EmlInput {
  to: { name: string; email: string };
  subject: string;
  text: string;
  html: string;
  attachment?: { filename: string; content: string; contentType: string };
  /** Optional From; an unsent Outlook draft fills it from the account if omitted. */
  from?: { name?: string; email: string } | null;
}

export function buildEml(input: EmlInput): string {
  const id = crypto.randomBytes(12).toString('hex');
  const mixed = `=_mixed_${id}`;
  const alt = `=_alt_${id}`;
  const h: string[] = ['X-Unsent: 1'];
  if (input.from && isValidEmail(input.from.email)) {
    h.push(`From: ${input.from.name ? addressHeader(input.from.name, input.from.email) : `<${headerSafe(input.from.email)}>`}`);
  }
  h.push(
    `To: ${addressHeader(input.to.name, input.to.email)}`,
    `Subject: ${encodeHeaderWords(headerSafe(input.subject))}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
  );
  const parts: string[] = [
    ...h, '',
    'This is a multi-part message in MIME format.', '',
    `--${mixed}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`, '',
    `--${alt}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    b64Body(input.text), '',
    `--${alt}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '',
    b64Body(input.html), '',
    `--${alt}--`, '',
  ];
  if (input.attachment) {
    const fn = headerSafe(input.attachment.filename).replace(/["\\]/g, '_');
    parts.push(
      `--${mixed}`,
      `Content-Type: ${input.attachment.contentType}; name="${fn}"`,
      `Content-Disposition: attachment; filename="${fn}"`,
      'Content-Transfer-Encoding: base64', '',
      b64Body(input.attachment.content), '',
    );
  }
  parts.push(`--${mixed}--`, '');
  return parts.join('\r\n');
}

// ─── Composition: one person's message for one posted version ───

export interface ComposedMessage {
  kind: SendKind;
  subject: string;
  html: string;
  text: string;
  ics: string;
  icsFilename: string;
  month: EmployeeMonth;
  changes: DayChange[];
}

/**
 * Everything needed to preview or write one person's message.
 * `prev` is the previous posted version's snapshot (null for v1).
 */
export function composeMessage(
  person: Person, post: PostInfo, snap: MonthSnapshot, prev: MonthSnapshot | null, kind: SendKind, opts: { timeZone?: string } = {},
): ComposedMessage {
  const month = employeeMonthFromSnapshot(snap, person.id);
  const changes = diffSnapshots(prev, snap)[person.id] ?? [];
  const icsFilename = `schedule-${post.month}-v${post.version}.ics`;
  if (kind === 'full') {
    return {
      kind, month, changes, icsFilename,
      subject: fullSubject(month, post),
      html: renderEmailHtml(person, month, post),
      text: renderEmailText(person, month, post),
      ics: buildIcs(person, month.days.filter(d => d.kind === 'shift'), post, { timeZone: opts.timeZone }),
    };
  }
  // Changes: updated/new shifts are re-published; a shift that is gone (or moved to a
  // different shift, which changes its UID) is cancelled under its old UID.
  const nowShifts = changes.filter(c => c.now.kind === 'shift').map(c => c.now);
  const nowUids = new Set(nowShifts.map(d => eventUid(d, person.id)));
  const cancelled = changes
    .filter(c => c.was.kind === 'shift' && !nowUids.has(eventUid(c.was, person.id)))
    .map(c => c.was);
  return {
    kind, month, changes, icsFilename,
    subject: changesSubject(changes, month.month_label, post),
    html: renderChangesHtml(person, changes, month.month_label, post),
    text: renderChangesText(person, changes, month.month_label, post),
    ics: buildIcs(person, nowShifts, post, { cancelled, timeZone: opts.timeZone }),
  };
}

export function composeEml(person: Person & { email: string }, msg: ComposedMessage, from?: EmlInput['from']): string {
  return buildEml({
    to: { name: person.name, email: person.email },
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
    attachment: { filename: msg.icsFilename, content: msg.ics, contentType: 'text/calendar; method=PUBLISH; charset=UTF-8' },
    from,
  });
}

// ─── File names ───

/** A Windows/macOS-safe file name stem (no separators, no reserved names, bounded length). */
export function safeFileStem(s: string): string {
  let out = s.normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(out)) out = `_${out}`;
  return out.slice(0, 80) || 'employee';
}
