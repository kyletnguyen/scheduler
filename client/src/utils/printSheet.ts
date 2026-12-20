/**
 * Data for the PDF exports (utils/schedulePdf.ts draws it with jsPDF):
 *  - which day columns the posted sheet shows, and the marker row above the dates
 *    (ATTEST spans, ⚑ flag days, ✱ holidays) from GET /api/markers;
 *  - the Posted date / initials box and the Notes lines from the latest post (GET /api/posts);
 *  - each person's cell for each day: station code, PM / N, leave (PTO / S / LOA / J),
 *    partial day, training / orientation (TRN / ORN), or OFF;
 *  - the personal page's weekly table, flagging hours only in full, leave-free weeks.
 *
 * Pure: no jsPDF / React / DOM imports, so the server test suite can test it.
 */
import type { DayMarker, Employee, ScheduleAssignment, Shift, TimeOffEntry } from '../types';
import { PALETTE, type StationDisplay, type Swatch } from './stationStyles';
import { activityCellText, activityCode, leaveInfo, type LeaveInfo } from './leave';
import { weekendDaysWorked } from './weekends';

// ─── Dates (UTC-safe strings) ───

const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function utc(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
export function addDays(date: string, n: number): string {
  return new Date(utc(date) + n * 864e5).toISOString().slice(0, 10);
}
export function dow(date: string): number {
  return new Date(utc(date)).getUTCDay();
}
export const isWeekend = (date: string) => dow(date) === 0 || dow(date) === 6;

function monthLast(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * Posted-sheet columns: the 1st through the end of the month, extended to the following
 * Friday (no extension when the month already ends on a Friday or Saturday).
 */
export function sheetDays(month: string): string[] {
  let end = monthLast(month);
  const d = dow(end);
  if (d !== 5 && d !== 6) end = addDays(end, (5 - d + 7) % 7);
  return datesBetween(`${month}-01`, end);
}

/** Default ATTEST weekends: every other weekend from the first full Sat–Sun of the sheet. */
export function defaultAttestSaturdays(days: string[]): string[] {
  const sats = days.filter((d, i) => dow(d) === 6 && days[i + 1] && dow(days[i + 1]) === 0);
  return sats.filter((_, i) => i % 2 === 0);
}

// ─── Latest post ───

export interface PrintPost {
  posted_at: string;
  initials: string;
  version: number;
  notes: string | null;
}

export interface PrintExtras {
  post: PrintPost | null;
  /** null = couldn't load → the built-in defaults are used. */
  markers: DayMarker[] | null;
}

/** The newest post (highest version; ties → latest posted_at). */
export function latestPost<T extends PrintPost>(posts: T[]): T | null {
  return [...posts].sort((a, b) => b.version - a.version || String(b.posted_at).localeCompare(String(a.posted_at)))[0] ?? null;
}

function postedDate(postedAt: string): string {
  // SQLite "YYYY-MM-DD HH:MM:SS" (UTC) or ISO; show the local calendar date.
  const iso = /^\d{4}-\d{2}-\d{2} \d/.test(postedAt) ? postedAt.replace(' ', 'T') + 'Z' : postedAt;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return postedAt.slice(0, 10);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

export interface PostedBox {
  /** "11/23/2026" */
  date: string;
  initials: string;
  /** "11/23/2026 JA" — what the lab writes in the yellow box. */
  text: string;
  /** "Version 4" */
  version: string;
}

export function postedBox(post: PrintPost | null | undefined): PostedBox | null {
  if (!post) return null;
  const date = postedDate(post.posted_at);
  const initials = post.initials.toUpperCase();
  return { date, initials, text: `${date} ${initials}`, version: `Version ${post.version}` };
}

/** Notes from the post as lines (blank lines dropped), at most `max`. */
export function notesLines(notes: string | null | undefined, max = 4): string[] {
  return (notes ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, max);
}

// ─── Marker row ───

export interface MarkerCell {
  date: string;
  /** 'start' on the first day of an ATTEST span (span = 1 or 2 days), 'cont' on the second. */
  attest: 'start' | 'cont' | null;
  attestSpan: number;
  /** A flag day: its label ('' when none). null = no flag. */
  flag: string | null;
  holiday: boolean;
  holidayLabel: string | null;
}

/**
 * The row above the dates. With markers from the server they are used as-is (the v2.2
 * server already adds the ATTEST and holiday defaults); without (null) the built-in
 * defaults apply: ATTEST every other weekend from the first full one, plus `fallbackHolidays`.
 */
export function markerCells(days: string[], markers: DayMarker[] | null, fallbackHolidays: string[] = []): MarkerCell[] {
  const attest = new Set<string>();
  const flags = new Map<string, string>();
  const holidays = new Map<string, string | null>();
  if (markers) {
    for (const m of markers) {
      if (m.kind === 'attest') attest.add(m.date);
      else if (m.kind === 'flag') flags.set(m.date, m.label ?? '');
      else if (m.kind === 'holiday') holidays.set(m.date, m.label ?? null);
    }
  } else {
    for (const sat of defaultAttestSaturdays(days)) attest.add(sat);
    for (const h of fallbackHolidays) holidays.set(h, null);
  }
  const cells: MarkerCell[] = days.map(date => ({
    date, attest: null, attestSpan: 0, flag: flags.has(date) ? flags.get(date)! : null,
    holiday: holidays.has(date), holidayLabel: holidays.get(date) ?? null,
  }));
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (!attest.has(c.date) || c.attest === 'cont') continue;
    const next = cells[i + 1];
    // A marked Saturday covers its Sunday too (the paper sheet spans the pair).
    const pair = dow(c.date) === 6 && next && dow(next.date) === 0;
    c.attest = 'start';
    c.attestSpan = pair ? 2 : 1;
    if (pair) { next.attest = 'cont'; next.attestSpan = 0; }
  }
  return cells;
}

// ─── Cells ───

export interface LegendEntry {
  code: string;
  label: string;
  swatch: Swatch;
}

export type CellKind = 'station' | 'am' | 'pm' | 'night' | 'leave' | 'partial' | 'activity' | 'off';

export interface SheetCell {
  kind: CellKind;
  text: string;
  swatch: Swatch;
  legend: LegendEntry;
  /** Long description for the personal calendar. */
  long: string;
  /** Leave type for a leave cell. */
  leave?: LeaveInfo;
  /** Dashed border (training / orientation). */
  dashed?: boolean;
}

const PARTIAL_LEGEND: LegendEntry = { code: '½', label: 'Partial day off', swatch: PALETTE.pto };
const OFF_LEGEND: LegendEntry = { code: 'OFF', label: 'Scheduled day off', swatch: PALETTE.off };
const PM_LEGEND: LegendEntry = { code: 'PM', label: 'PM shift', swatch: PALETTE.pm };
const NIGHT_LEGEND: LegendEntry = { code: 'N', label: 'Night shift', swatch: PALETTE.night };
const AM_LEGEND: LegendEntry = { code: 'AM', label: 'AM shift (no station)', swatch: PALETTE.admin };
const ORN_SWATCH: Swatch = { bg: '#ffffff', fg: '#111418', border: '#3b4450' };

export const LEGEND_ORDER = ['AM C', 'AM H', 'M', 'BB', 'ADM', 'AM', 'PM', 'N', 'TRN', 'ORN', 'PTO', 'S', 'J', 'LOA', '½', 'OFF'];

export interface SheetIndex {
  assign: Map<string, ScheduleAssignment & { activity?: string | null }>;
  off: Map<string, TimeOffEntry & { leave_type?: string | null }>;
  scheduledMonths: Set<string>;
}

export function buildSheetIndex(assignments: (ScheduleAssignment & { activity?: string | null })[], timeOff: (TimeOffEntry & { leave_type?: string | null })[]): SheetIndex {
  const assign = new Map<string, ScheduleAssignment & { activity?: string | null }>();
  for (const a of assignments) assign.set(`${a.employee_id}-${a.date}`, a);
  const off = new Map<string, TimeOffEntry & { leave_type?: string | null }>();
  for (const t of timeOff) off.set(`${t.employee_id}-${t.date}`, t);
  return { assign, off, scheduledMonths: new Set(assignments.map(a => a.date.slice(0, 7))) };
}

function assignmentCell(a: ScheduleAssignment & { activity?: string | null }, getStationDisplay: (n: string) => StationDisplay): SheetCell {
  const act = activityCode(a.activity);
  if (act) {
    const sd = a.station_name ? getStationDisplay(a.station_name) : null;
    const text = activityCellText(act, sd?.sheetCode);
    const swatch: Swatch = act === 'TRN' && sd ? { bg: sd.bg, fg: sd.fg, border: sd.fg } : ORN_SWATCH;
    const label = act === 'TRN' ? 'Training at a station' : 'Orientation';
    return {
      kind: 'activity', text, swatch, dashed: true,
      legend: { code: act, label: `${label} (not counted as coverage)`, swatch },
      long: `${label}${a.station_name ? ` · ${a.station_name}` : ''}`,
    };
  }
  if (a.shift_name === 'PM') {
    return { kind: 'pm', text: 'PM', swatch: PALETTE.pm, legend: PM_LEGEND, long: `PM shift${a.station_name ? ` · ${a.station_name}` : ''}` };
  }
  if (a.shift_name === 'Night') {
    return { kind: 'night', text: 'N', swatch: PALETTE.night, legend: NIGHT_LEGEND, long: `Night shift${a.station_name ? ` · ${a.station_name}` : ''}` };
  }
  if (a.station_name) {
    const sd = getStationDisplay(a.station_name);
    const swatch = { bg: sd.bg, fg: sd.fg };
    return {
      kind: 'station', text: sd.sheetCode, swatch,
      legend: { code: sd.sheetCode, label: sd.isAdmin ? 'Admin / supervisor desk' : a.station_name, swatch },
      long: sd.isAdmin ? 'Admin (desk)' : a.station_name,
    };
  }
  return { kind: 'am', text: 'AM', swatch: PALETTE.admin, legend: AM_LEGEND, long: 'AM shift' };
}

function leaveCell(info: LeaveInfo): SheetCell {
  return {
    kind: 'leave', text: info.code, swatch: info.swatch, leave: info,
    legend: { code: info.code, label: info.label, swatch: info.swatch }, long: info.label,
  };
}

/** One person's cell for one day (null = blank: weekend off, per diem, or not scheduled yet). */
export function resolveSheetCell(
  emp: Pick<Employee, 'id' | 'employment_type'>,
  date: string,
  idx: SheetIndex,
  getStationDisplay: (n: string) => StationDisplay,
): SheetCell | null {
  const a = idx.assign.get(`${emp.id}-${date}`);
  const off = idx.off.get(`${emp.id}-${date}`);
  if (off?.off_type === 'full') return leaveCell(leaveInfo(off.leave_type));
  if (a) {
    const base = assignmentCell(a, getStationDisplay);
    if (off?.off_type === 'custom') {
      const hours = off.start_time && off.end_time ? ` (off ${off.start_time}–${off.end_time})` : '';
      return { ...base, kind: 'partial', text: `${base.text}½`, legend: PARTIAL_LEGEND, long: `${base.long}, partial day${hours}` };
    }
    return base;
  }
  if (off?.off_type === 'custom') {
    return { kind: 'partial', text: 'PTO½', swatch: PALETTE.pto, legend: PARTIAL_LEGEND, long: 'Partial day off' };
  }
  if (emp.employment_type === 'per-diem') return null;
  if (isWeekend(date)) return null;
  // Only call it OFF once that month has actually been scheduled.
  if (!idx.scheduledMonths.has(date.slice(0, 7))) return null;
  return { kind: 'off', text: 'OFF', swatch: PALETTE.off, legend: OFF_LEGEND, long: 'Day off' };
}

export function sortLegend(entries: Iterable<LegendEntry>): LegendEntry[] {
  return [...entries].sort((a, b) => {
    const ai = LEGEND_ORDER.indexOf(a.code), bi = LEGEND_ORDER.indexOf(b.code);
    return (ai === -1 ? 50 : ai) - (bi === -1 ? 50 : bi) || a.code.localeCompare(b.code);
  });
}

// ─── Posted sheet ───

function hhmm(t: string | undefined): string {
  return (t ?? '').replace(':', '').padStart(4, '0');
}
const DEFAULT_SHIFT_NAME: Record<string, string> = { am: 'AM', pm: 'PM', night: 'Night' };

export function shiftHoursLabel(emp: Pick<Employee, 'default_shift'>, shifts: Shift[]): string {
  const name = DEFAULT_SHIFT_NAME[emp.default_shift];
  const s = name ? shifts.find(x => x.name === name) : undefined;
  if (!s) return 'Varies';
  return `${hhmm(s.start_time)}-${hhmm(s.end_time)}`;
}

export interface SheetInput {
  /** yyyy-MM */
  month: string;
  employees: Employee[];
  shifts: Shift[];
  assignments: (ScheduleAssignment & { activity?: string | null })[];
  timeOff: (TimeOffEntry & { leave_type?: string | null })[];
  getStationDisplay: (name: string) => StationDisplay;
  extras?: PrintExtras | null;
  /** Used only when markers couldn't be loaded. */
  fallbackHolidays?: string[];
}

export type SheetItem =
  | { kind: 'bar'; label: string }
  | { kind: 'row'; emp: Employee; hours: string; cells: (SheetCell | null)[] };

export interface SheetGroup {
  role: Employee['role'];
  title: string;
  items: SheetItem[];
  legend: LegendEntry[];
}

export interface PostedSheetData {
  month: string;
  days: string[];
  markers: MarkerCell[];
  holidaysShown: boolean;
  flagsShown: boolean;
  attestShown: boolean;
  posted: PostedBox | null;
  notes: string[];
  groups: SheetGroup[];
}

const ROLE_GROUPS: { role: Employee['role']; title: string }[] = [
  { role: 'admin', title: 'SUPERVISORS' },
  { role: 'cls', title: 'CLS' },
  { role: 'mlt', title: 'MLT' },
];

export function buildPostedSheet(input: SheetInput): PostedSheetData {
  const days = sheetDays(input.month);
  const idx = buildSheetIndex(input.assignments, input.timeOff);
  const markers = markerCells(days, input.extras?.markers ?? null, input.fallbackHolidays ?? []);
  const groups: SheetGroup[] = [];
  for (const g of ROLE_GROUPS) {
    const emps = input.employees.filter(e => e.role === g.role);
    if (emps.length === 0) continue;
    const am = emps.filter(e => e.default_shift === 'am' || e.default_shift === 'floater');
    const pmNight = [...emps.filter(e => e.default_shift === 'pm'), ...emps.filter(e => e.default_shift === 'night')];
    const items: SheetItem[] = [];
    const legend = new Map<string, LegendEntry>();
    const row = (emp: Employee): SheetItem => {
      const cells = days.map(d => resolveSheetCell(emp, d, idx, input.getStationDisplay));
      for (const c of cells) if (c) legend.set(c.legend.code, c.legend);
      return { kind: 'row', emp, hours: shiftHoursLabel(emp, input.shifts), cells };
    };
    if (am.length) { items.push({ kind: 'bar', label: `${g.title} (AM)` }); items.push(...am.map(row)); }
    if (pmNight.length) { items.push({ kind: 'bar', label: `${g.title} (PM/NIGHT)` }); items.push(...pmNight.map(row)); }
    groups.push({ role: g.role, title: g.title, items, legend: sortLegend(legend.values()) });
  }
  return {
    month: input.month,
    days,
    markers,
    holidaysShown: markers.some(m => m.holiday),
    flagsShown: markers.some(m => m.flag !== null),
    attestShown: markers.some(m => m.attest !== null),
    posted: postedBox(input.extras?.post),
    notes: notesLines(input.extras?.post?.notes),
    groups,
  };
}

// ─── Personal page ───

export const HOURS_PER_SHIFT = 8;

export interface WeekRow {
  /** Sunday */
  start: string;
  /** Saturday */
  end: string;
  /** "Nov 29 – Dec 5" (only the in-month part is counted; the label shows the whole week). */
  label: string;
  shifts: number;
  hours: number;
  leaveDays: number;
  /** "2 PTO", "1 S + 1 PTO", "—" */
  leaveText: string;
  partialDays: number;
  /** The week runs into another month, so its numbers are incomplete. */
  partialWeek: boolean;
  /** Hours vs the weekly target — only in full, leave-free weeks. */
  flag: 'under' | 'over' | null;
  /** "8 h under 40 h", "" */
  flagText: string;
}

function weekLabel(start: string, end: string): string {
  const [, m1, d1] = start.split('-').map(Number);
  const [, m2, d2] = end.split('-').map(Number);
  return m1 === m2 ? `${MON[m1 - 1]} ${d1} – ${d2}` : `${MON[m1 - 1]} ${d1} – ${MON[m2 - 1]} ${d2}`;
}

/**
 * Sun–Sat weeks of the month for one person. Hours are flagged against their weekly target
 * only when the week is entirely inside the month and has no leave or partial days — a
 * short week because of PTO, or a week cut by the month boundary, is not a problem.
 */
export function personalWeeks(
  emp: Pick<Employee, 'id' | 'target_hours_week' | 'employment_type'>,
  month: string,
  assignments: { employee_id: number; date: string }[],
  timeOff: { employee_id: number; date: string; off_type: string; leave_type?: string | null }[],
): WeekRow[] {
  const first = `${month}-01`;
  const last = monthLast(month);
  const mine = new Set(assignments.filter(a => a.employee_id === emp.id).map(a => a.date));
  const off = timeOff.filter(t => t.employee_id === emp.id);
  const rows: WeekRow[] = [];
  for (let start = addDays(first, -dow(first)); start <= last; start = addDays(start, 7)) {
    const end = addDays(start, 6);
    const inMonth = datesBetween(start, end).filter(d => d >= first && d <= last);
    const shifts = inMonth.filter(d => mine.has(d)).length;
    const full = off.filter(t => t.off_type === 'full' && inMonth.includes(t.date));
    const partialDays = off.filter(t => t.off_type === 'custom' && inMonth.includes(t.date)).length;
    const byCode = new Map<string, number>();
    for (const t of full) { const c = leaveInfo(t.leave_type).code; byCode.set(c, (byCode.get(c) ?? 0) + 1); }
    const leaveText = full.length ? [...byCode.entries()].map(([c, n]) => `${n} ${c}`).join(' + ') : '—';
    const partialWeek = inMonth.length < 7;
    const hours = shifts * HOURS_PER_SHIFT;
    let flag: WeekRow['flag'] = null;
    const target = emp.target_hours_week ?? 0;
    if (!partialWeek && full.length === 0 && partialDays === 0 && target > 0 && emp.employment_type !== 'per-diem') {
      if (hours < target) flag = 'under';
      else if (hours > target) flag = 'over';
    }
    const flagText = flag === 'under' ? `${target - hours} h under ${target} h` : flag === 'over' ? `${hours - target} h over ${target} h` : '';
    rows.push({ start, end, label: weekLabel(start, end), shifts, hours, leaveDays: full.length, leaveText, partialDays, partialWeek, flag, flagText });
  }
  return rows;
}

export interface PersonalSummary {
  shifts: number;
  hours: number;
  weekend: ReturnType<typeof weekendDaysWorked>;
  /** "2 PTO + 1 S" or "none" */
  leaveText: string;
  leaveDays: number;
  partialDays: number;
}

export function personalSummary(
  emp: Pick<Employee, 'id'>,
  month: string,
  assignments: { employee_id: number; date: string }[],
  timeOff: { employee_id: number; date: string; off_type: string; leave_type?: string | null }[],
): PersonalSummary {
  const mine = assignments.filter(a => a.employee_id === emp.id && a.date.startsWith(month));
  const off = timeOff.filter(t => t.employee_id === emp.id && t.date.startsWith(month));
  const full = off.filter(t => t.off_type === 'full');
  const byCode = new Map<string, number>();
  for (const t of full) { const c = leaveInfo(t.leave_type).code; byCode.set(c, (byCode.get(c) ?? 0) + 1); }
  return {
    shifts: mine.length,
    hours: mine.length * HOURS_PER_SHIFT,
    weekend: weekendDaysWorked(mine.map(a => a.date)),
    leaveText: full.length ? [...byCode.entries()].map(([c, n]) => `${n} ${c}`).join(' + ') : 'none',
    leaveDays: full.length,
    partialDays: off.filter(t => t.off_type === 'custom').length,
  };
}

/** "Sat Dec 5" */
export function dayLabel(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${DOW_SHORT[dow(date)]} ${MON[m - 1]} ${d}`;
}
