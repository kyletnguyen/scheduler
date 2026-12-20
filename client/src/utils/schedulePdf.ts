import { jsPDF } from 'jspdf';
import { format, getDay, addDays, startOfMonth, endOfMonth, eachDayOfInterval, startOfWeek, endOfWeek } from 'date-fns';
import type { Employee, ScheduleAssignment, Shift, TimeOffEntry } from '../types';
import { PALETTE, UI_COLORS, hexToRgb, type StationDisplay, type Swatch } from './stationStyles';
import { weekendDaysWorked } from './weekends';

/**
 * PDF exports that mirror the hand-made posted paper sheet:
 *  - one landscape Letter page per role group (Supervisors, CLS, MLT)
 *  - one portrait page per employee (personal schedule, for emailing)
 *
 * Every coloured cell also carries a text code so the sheet reads when
 * printed in grayscale.
 */

export interface ScheduleExportInput {
  /** Any date in the month being exported. */
  month: Date;
  /** Employees in display order. */
  employees: Employee[];
  shifts: Shift[];
  /** Assignments for the month and (if available) the spill-over days of the next month. */
  assignments: ScheduleAssignment[];
  timeOff: TimeOffEntry[];
  getStationDisplay: (name: string) => StationDisplay;
  /** Saturdays (yyyy-MM-dd) whose weekend gets an ATTEST marker. Default: alternating weekends from the first full weekend. */
  attestWeekends?: string[];
  /** Holiday dates (yyyy-MM-dd) marked with an asterisk. Default: labHolidays() for the years shown. */
  holidays?: string[];
}

interface Cell {
  text: string;
  swatch: Swatch;
  /** Legend key + label. */
  legend: { code: string; label: string; swatch: Swatch };
  /** Long description for the personal calendar. */
  long: string;
}

const PTO_LEGEND = { code: 'PTO', label: 'Paid time off', swatch: PALETTE.pto };
const PARTIAL_LEGEND = { code: '½', label: 'Partial day off', swatch: PALETTE.pto };
const OFF_LEGEND = { code: 'OFF', label: 'Scheduled day off', swatch: PALETTE.off };
const PM_LEGEND = { code: 'PM', label: 'PM shift', swatch: PALETTE.pm };
const NIGHT_LEGEND = { code: 'N', label: 'Night shift', swatch: PALETTE.night };
const AM_LEGEND = { code: 'AM', label: 'AM shift (no station)', swatch: PALETTE.admin };

const LEGEND_ORDER = ['AM C', 'AM H', 'M', 'BB', 'ADM', 'AM', 'PM', 'N', 'PTO', '½', 'OFF'];

function rgb(hex: string): [number, number, number] {
  return hexToRgb(hex);
}

function hhmm(t: string | undefined): string {
  return (t ?? '').replace(':', '').padStart(4, '0');
}

const DEFAULT_SHIFT_NAME: Record<string, string> = { am: 'AM', pm: 'PM', night: 'Night' };

export function shiftHoursLabel(emp: Employee, shifts: Shift[]): string {
  const name = DEFAULT_SHIFT_NAME[emp.default_shift];
  const s = name ? shifts.find(x => x.name === name) : undefined;
  if (!s) return 'Varies';
  return `${hhmm(s.start_time)}-${hhmm(s.end_time)}`;
}

/** Index helpers shared by both exports. */
function buildIndex(input: ScheduleExportInput) {
  const assign = new Map<string, ScheduleAssignment>();
  for (const a of input.assignments) assign.set(`${a.employee_id}-${a.date}`, a);
  const off = new Map<string, TimeOffEntry>();
  for (const t of input.timeOff) off.set(`${t.employee_id}-${t.date}`, t);
  const scheduledMonths = new Set(input.assignments.map(a => a.date.slice(0, 7)));
  return { assign, off, scheduledMonths };
}

function assignmentCell(a: ScheduleAssignment, getStationDisplay: (n: string) => StationDisplay): Cell {
  if (a.shift_name === 'PM') {
    const where = a.station_name ? ` · ${a.station_name}` : '';
    return { text: 'PM', swatch: PALETTE.pm, legend: PM_LEGEND, long: `PM shift${where}` };
  }
  if (a.shift_name === 'Night') {
    const where = a.station_name ? ` · ${a.station_name}` : '';
    return { text: 'N', swatch: PALETTE.night, legend: NIGHT_LEGEND, long: `Night shift${where}` };
  }
  if (a.station_name) {
    const sd = getStationDisplay(a.station_name);
    const swatch = { bg: sd.bg, fg: sd.fg };
    const label = sd.isAdmin ? 'Admin / supervisor desk' : a.station_name;
    return {
      text: sd.sheetCode,
      swatch,
      legend: { code: sd.sheetCode, label, swatch },
      long: sd.isAdmin ? 'Admin (desk)' : a.station_name,
    };
  }
  return { text: 'AM', swatch: PALETTE.admin, legend: AM_LEGEND, long: 'AM shift' };
}

function resolveCell(
  emp: Employee,
  dateStr: string,
  idx: ReturnType<typeof buildIndex>,
  getStationDisplay: (n: string) => StationDisplay,
): Cell | null {
  const a = idx.assign.get(`${emp.id}-${dateStr}`);
  const off = idx.off.get(`${emp.id}-${dateStr}`);
  if (off?.off_type === 'full') {
    return { text: 'PTO', swatch: PALETTE.pto, legend: PTO_LEGEND, long: 'Paid time off' };
  }
  if (a) {
    const base = assignmentCell(a, getStationDisplay);
    if (off?.off_type === 'custom') {
      const hours = off.start_time && off.end_time ? ` (off ${off.start_time}–${off.end_time})` : '';
      return { ...base, text: `${base.text}½`, legend: PARTIAL_LEGEND, long: `${base.long}, partial day${hours}` };
    }
    return base;
  }
  if (off?.off_type === 'custom') {
    return { text: 'PTO½', swatch: PALETTE.pto, legend: PARTIAL_LEGEND, long: 'Partial day off' };
  }
  if (emp.employment_type === 'per-diem') return null;
  const dow = getDay(new Date(dateStr + 'T00:00:00'));
  if (dow === 0 || dow === 6) return null;
  // Only call it OFF once that month has actually been scheduled.
  if (!idx.scheduledMonths.has(dateStr.slice(0, 7))) return null;
  return { text: 'OFF', swatch: PALETTE.off, legend: OFF_LEGEND, long: 'Day off' };
}

/**
 * Columns for the posted sheet: the 1st of the month through the end of
 * the last week — extended to the following Friday (no extension when the
 * month already ends on a Friday or Saturday).
 */
export function postedSheetDays(month: Date): Date[] {
  const start = startOfMonth(month);
  let end = endOfMonth(month);
  const dow = getDay(end);
  if (dow !== 5 && dow !== 6) {
    end = addDays(end, (5 - dow + 7) % 7);
  }
  return eachDayOfInterval({ start, end });
}

/** Does the posted sheet need data from the following month? */
export function postedSheetSpillMonth(month: Date): string | null {
  const days = postedSheetDays(month);
  const last = days[days.length - 1];
  return last.getMonth() !== month.getMonth() ? format(last, 'yyyy-MM') : null;
}

/** Major holidays the lab marks on the sheet (observed dates not shifted). */
export function labHolidays(year: number): string[] {
  const nth = (month: number, dow: number, n: number) => {
    const first = new Date(year, month, 1);
    return new Date(year, month, 1 + ((dow - getDay(first) + 7) % 7) + (n - 1) * 7);
  };
  const lastMon = (month: number) => {
    const last = endOfMonth(new Date(year, month, 1));
    return addDays(last, -((getDay(last) - 1 + 7) % 7));
  };
  return [
    new Date(year, 0, 1),   // New Year's Day
    lastMon(4),             // Memorial Day
    new Date(year, 6, 4),   // Independence Day
    nth(8, 1, 1),           // Labor Day
    nth(10, 4, 4),          // Thanksgiving
    new Date(year, 11, 25), // Christmas
  ].map(d => format(d, 'yyyy-MM-dd'));
}

/** Default ATTEST weekends: every other weekend, starting with the first full Sat–Sun weekend of the month. */
export function defaultAttestWeekends(days: Date[]): string[] {
  const sats = days.filter((d, i) => getDay(d) === 6 && days[i + 1] && getDay(days[i + 1]) === 0);
  return sats.filter((_, i) => i % 2 === 0).map(d => format(d, 'yyyy-MM-dd'));
}

// ─────────────────────────── Posted sheet ───────────────────────────

const ROLE_GROUPS: { role: Employee['role']; title: string; bar: string }[] = [
  { role: 'admin', title: 'SUPERVISORS', bar: 'SUPERVISORS' },
  { role: 'cls', title: 'CLS', bar: 'CLS' },
  { role: 'mlt', title: 'MLT', bar: 'MLT' },
];

type Item =
  | { kind: 'bar'; label: string }
  | { kind: 'row'; emp: Employee };

export function exportPostedSchedulePdf(input: ScheduleExportInput): void {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 18;
  const idx = buildIndex(input);
  const days = postedSheetDays(input.month);
  const monthNum = input.month.getMonth();

  const nameW = 86;
  const hoursW = 30;
  const tableX = M;
  const tableW = W - 2 * M;
  const dayX0 = tableX + nameW + hoursW;
  const dayW = (tableW - nameW - hoursW) / days.length;

  const headerTop = M;
  const tableTop = 66;
  const markerH = 11;
  const headRowH = 13;
  const footerH = 92;
  const footerTop = H - M - footerH;
  const tableBottom = footerTop - 8;
  const barH = 12;
  const MIN_ROW = 17; // fits two lines of 7pt text (hours, long codes)
  const MAX_ROW = 26;

  const isWeekend = (d: Date) => getDay(d) === 0 || getDay(d) === 6;
  const attest = new Set(input.attestWeekends ?? defaultAttestWeekends(days));
  const holidays = new Set(input.holidays ?? [...new Set(days.map(d => d.getFullYear()))].flatMap(labHolidays));
  const holidaysShown = days.some(d => holidays.has(format(d, 'yyyy-MM-dd')));

  const setFill = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setFillColor(r, g, b); };
  const setDraw = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setDrawColor(r, g, b); };
  const setText = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setTextColor(r, g, b); };

  /** Centered text that wraps to two lines when it doesn't fit (never below 7pt). */
  const drawCellText = (text: string, cx: number, cy: number, maxW: number, size: number) => {
    pdf.setFontSize(size);
    const stack = text.startsWith('AM '); // "AM" over "C"/"H", like the paper sheet
    if (!stack && (pdf.getTextWidth(text) <= maxW || (!text.includes(' ') && !text.includes('-')))) {
      pdf.text(text, cx, cy + size * 0.35, { align: 'center' });
      return;
    }
    const parts = text.includes(' ') ? text.split(' ') : [text.replace(/-.*/, '-'), text.replace(/.*-/, '')];
    const lh = size * 1.05;
    pdf.text(parts[0], cx, cy - lh / 2 + size * 0.35, { align: 'center' });
    pdf.text(parts.slice(1).join(' '), cx, cy + lh / 2 + size * 0.35, { align: 'center' });
  };

  const drawPageHeader = (title: string) => {
    // Logo slot (left) intentionally left blank.
    const boxY = headerTop + 2;
    const boxH = 38;
    const schedX = M + 210;
    const schedW = 250;
    const titleX = schedX + schedW;
    const titleW = W - M - titleX;
    setDraw('#111827');
    pdf.setLineWidth(1);
    pdf.rect(schedX, boxY, schedW, boxH);
    pdf.rect(titleX, boxY, titleW, boxH);
    setText('#111827');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(24);
    pdf.text('SCHEDULE', schedX + schedW / 2, boxY + boxH / 2 + 8, { align: 'center' });
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(16);
    pdf.text(title, titleX + titleW / 2, boxY + boxH / 2 + 5.5, { align: 'center' });
  };

  const drawDateHeader = () => {
    // Markers row: ATTEST spans the Sat–Sun pair; holidays get an asterisk.
    const my = tableTop;
    pdf.setFont('helvetica', 'bold');
    days.forEach((d, i) => {
      const x = dayX0 + i * dayW;
      const ds = format(d, 'yyyy-MM-dd');
      if (attest.has(ds)) {
        const span = days[i + 1] && getDay(days[i + 1]) === 0 ? 2 : 1;
        setFill(UI_COLORS.weekend);
        setDraw('#374151');
        pdf.setLineWidth(0.6);
        pdf.rect(x, my, dayW * span, markerH, 'FD');
        setText('#111827');
        pdf.setFontSize(7);
        pdf.text('ATTEST', x + (dayW * span) / 2, my + markerH / 2 + 2.5, { align: 'center' });
      }
      if (holidays.has(ds)) {
        setText(d.getMonth() !== monthNum ? '#6b7280' : '#111827');
        pdf.setFontSize(13);
        pdf.text('*', x + dayW / 2, my + markerH - 0.5, { align: 'center' });
      }
    });
    const y1 = tableTop + markerH;
    const y2 = y1 + headRowH;
    // Corner: YEAR over MONTH
    setFill('#ffffff');
    setDraw('#374151');
    pdf.setLineWidth(0.6);
    pdf.rect(tableX, y1, nameW + hoursW, headRowH, 'FD');
    pdf.rect(tableX, y2, nameW + hoursW, headRowH, 'FD');
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.text(format(input.month, 'yyyy'), tableX + (nameW + hoursW) / 2, y1 + headRowH / 2 + 2.8, { align: 'center' });
    pdf.setFontSize(10);
    pdf.text(format(input.month, 'MMMM').toUpperCase(), tableX + (nameW + hoursW) / 2, y2 + headRowH / 2 + 3.5, { align: 'center' });

    days.forEach((d, i) => {
      const x = dayX0 + i * dayW;
      const spill = d.getMonth() !== monthNum;
      setFill(isWeekend(d) ? UI_COLORS.weekend : '#ffffff');
      setDraw('#9aa1ab');
      pdf.setLineWidth(0.4);
      pdf.rect(x, y1, dayW, headRowH, 'FD');
      pdf.rect(x, y2, dayW, headRowH, 'FD');
      setText(spill ? '#9ca3af' : '#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.text(format(d, 'EEE'), x + dayW / 2, y1 + headRowH / 2 + 2.5, { align: 'center' });
      pdf.setFontSize(8.5);
      pdf.text(format(d, 'd'), x + dayW / 2, y2 + headRowH / 2 + 3, { align: 'center' });
    });
    return y2 + headRowH;
  };

  const drawWeekendRules = (yTop: number, yBottom: number) => {
    // Heavier rules around each weekend block (left of Sat, right of Sun).
    setDraw('#374151');
    pdf.setLineWidth(1.1);
    days.forEach((d, i) => {
      const x = dayX0 + i * dayW;
      if (getDay(d) === 6) pdf.line(x, yTop, x, yBottom);
      if (getDay(d) === 0) pdf.line(x + dayW, yTop, x + dayW, yBottom);
    });
    // Frame
    pdf.setLineWidth(0.9);
    pdf.rect(tableX, tableTop + markerH, tableW, yBottom - tableTop - markerH);
    pdf.line(dayX0, tableTop + markerH, dayX0, yBottom);
  };

  const drawFooter = (used: Map<string, { code: string; label: string; swatch: Swatch }>) => {
    const y = footerTop;
    const h = footerH;
    setDraw('#111827');
    pdf.setLineWidth(0.8);

    // LEGEND
    const legW = 372;
    pdf.rect(M, y, legW, h);
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(9);
    pdf.text('LEGEND', M + 8, y + 13);
    const entries = [...used.values()].sort((a, b) => {
      const ai = LEGEND_ORDER.indexOf(a.code); const bi = LEGEND_ORDER.indexOf(b.code);
      return (ai === -1 ? 50 : ai) - (bi === -1 ? 50 : bi) || a.code.localeCompare(b.code);
    });
    if (holidaysShown) entries.push({ code: '*', label: 'Holiday', swatch: PALETTE.off });
    const cols = 3;
    const colW = (legW - 16) / cols;
    const rowH = 13.5;
    entries.forEach((e, i) => {
      const col = Math.floor(i / 5);
      const row = i % 5;
      if (col >= cols) return;
      const ex = M + 8 + col * colW;
      const ey = y + 20 + row * rowH;
      setFill(e.swatch.bg);
      setDraw(e.swatch.border ?? '#9aa1ab');
      pdf.setLineWidth(0.5);
      pdf.rect(ex, ey, 28, 11, 'FD');
      setText(e.swatch.fg);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.text(e.code, ex + 14, ey + 7.8, { align: 'center' });
      setText('#111827');
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.text(e.label, ex + 32, ey + 8, { maxWidth: colW - 36 });
    });

    // NOTES AND COMMENTS
    const notesX = M + legW + 10;
    const notesW = 236;
    setDraw('#111827');
    pdf.setLineWidth(0.8);
    pdf.rect(notesX, y, notesW, h);
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.text('NOTES AND COMMENTS', notesX + notesW / 2, y + 12, { align: 'center' });
    setDraw('#6b7280');
    pdf.setLineWidth(0.5);
    for (let i = 0; i < 4; i++) {
      const ly = y + 30 + i * 17;
      pdf.line(notesX + 8, ly, notesX + notesW - 8, ly);
    }

    // POSTED DATE/INITIALS (yellow box, left blank to fill by hand)
    const postX = notesX + notesW + 10;
    const postW = W - M - postX;
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7);
    pdf.text('POSTED DATE/INITIALS', postX + postW / 2, y + 20, { align: 'center' });
    setDraw('#111827');
    pdf.setLineWidth(0.8);
    pdf.line(postX + 6, y + 23, postX + postW - 6, y + 23);
    setFill('#fff176');
    pdf.rect(postX + 6, y + 32, postW - 12, 40, 'FD');
  };

  let firstPage = true;

  for (const group of ROLE_GROUPS) {
    const emps = input.employees.filter(e => e.role === group.role);
    if (emps.length === 0) continue;
    const am = emps.filter(e => e.default_shift === 'am' || e.default_shift === 'floater');
    const pmNight = [
      ...emps.filter(e => e.default_shift === 'pm'),
      ...emps.filter(e => e.default_shift === 'night'),
    ];
    const items: Item[] = [];
    if (am.length) {
      items.push({ kind: 'bar', label: `${group.bar} (AM)` });
      for (const emp of am) items.push({ kind: 'row', emp });
    }
    if (pmNight.length) {
      items.push({ kind: 'bar', label: `${group.bar} (PM/NIGHT)` });
      for (const emp of pmNight) items.push({ kind: 'row', emp });
    }

    const bars = items.filter(i => i.kind === 'bar').length;
    const rows = items.length - bars;
    // Row height comes from the headcount so a whole role group fits one page.
    const avail = tableBottom - (tableTop + markerH + 2 * headRowH) - bars * barH;
    const rowH = Math.max(MIN_ROW, Math.min(MAX_ROW, avail / Math.max(1, rows)));

    const startPage = () => {
      if (!firstPage) pdf.addPage();
      firstPage = false;
      drawPageHeader(group.title);
      return drawDateHeader();
    };

    let y = startPage();
    let used = new Map<string, { code: string; label: string; swatch: Swatch }>();
    let lastBar = '';
    let pageBars: { y: number; label: string }[] = [];

    const paintBar = (by: number, label: string) => {
      setFill(UI_COLORS.sectionBar);
      setDraw('#374151');
      pdf.setLineWidth(0.6);
      pdf.rect(tableX, by, tableW, barH, 'FD');
      setText('#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8);
      pdf.text(label, tableX + 4, by + barH / 2 + 2.8);
    };

    const finishPage = () => {
      drawWeekendRules(tableTop + markerH, y);
      // Section bars run uninterrupted across the sheet, over the weekend rules.
      for (const b of pageBars) paintBar(b.y, b.label);
      drawFooter(used);
    };

    const drawBar = (label: string) => {
      pageBars.push({ y, label });
      paintBar(y, label);
      y += barH;
    };

    for (const item of items) {
      const h = item.kind === 'bar' ? barH : rowH;
      if (y + h > tableBottom) {
        finishPage();
        y = startPage();
        used = new Map();
        pageBars = [];
        if (item.kind === 'row' && lastBar) drawBar(`${lastBar} (cont.)`);
      }
      if (item.kind === 'bar') {
        lastBar = item.label;
        drawBar(item.label);
        continue;
      }

      const emp = item.emp;
      // Name + hours cells
      setFill('#ffffff');
      setDraw('#9aa1ab');
      pdf.setLineWidth(0.4);
      pdf.rect(tableX, y, nameW, rowH, 'FD');
      pdf.rect(tableX + nameW, y, hoursW, rowH, 'FD');
      setText('#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(8.5);
      const nameLines = pdf.splitTextToSize(emp.name, nameW - 6).slice(0, 2) as string[];
      const nlh = 9;
      nameLines.forEach((ln, i) => {
        pdf.text(ln, tableX + 3, y + rowH / 2 - ((nameLines.length - 1) * nlh) / 2 + i * nlh + 3);
      });
      pdf.setFontSize(7);
      drawCellText(shiftHoursLabel(emp, input.shifts), tableX + nameW + hoursW / 2, y + rowH / 2, hoursW - 2, 7);

      // Day cells
      days.forEach((d, i) => {
        const x = dayX0 + i * dayW;
        const dateStr = format(d, 'yyyy-MM-dd');
        const cell = resolveCell(emp, dateStr, idx, input.getStationDisplay);
        setFill(cell ? cell.swatch.bg : isWeekend(d) ? UI_COLORS.weekend : '#ffffff');
        setDraw('#9aa1ab');
        pdf.setLineWidth(0.4);
        pdf.rect(x, y, dayW, rowH, 'FD');
        if (!cell) return;
        used.set(cell.legend.code, cell.legend);
        setText(cell.swatch.fg);
        pdf.setFont('helvetica', 'bold');
        drawCellText(cell.text, x + dayW / 2, y + rowH / 2, dayW - 2, 7.5);
      });
      y += rowH;
    }
    finishPage();
  }

  if (firstPage) {
    // No employees at all — still produce a page so the user gets feedback.
    drawPageHeader('');
    pdf.setFontSize(12);
    pdf.text('No employees to show.', M, tableTop + 20);
  }

  pdf.save(`schedule-posted-${format(input.month, 'yyyy-MM')}.pdf`);
}

// ─────────────────────────── Personal schedules ───────────────────────────

export function exportPersonalSchedulesPdf(input: ScheduleExportInput): number {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 36;
  const idx = buildIndex(input);
  const monthStart = startOfMonth(input.month);
  const monthEnd = endOfMonth(input.month);
  const gridDays = eachDayOfInterval({ start: startOfWeek(monthStart), end: endOfWeek(monthEnd) });
  const weeks = gridDays.length / 7;
  const monthKey = format(input.month, 'yyyy-MM');

  const setFill = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setFillColor(r, g, b); };
  const setDraw = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setDrawColor(r, g, b); };
  const setText = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setTextColor(r, g, b); };

  const ROLE_LABEL: Record<string, string> = { admin: 'Supervisor', cls: 'CLS', mlt: 'MLT' };
  let pages = 0;

  for (const emp of input.employees) {
    if (pages > 0) pdf.addPage();
    pages++;

    const mine = input.assignments.filter(a => a.employee_id === emp.id && a.date.startsWith(monthKey));
    const shiftsWorked = mine.length;
    const hours = shiftsWorked * 8;
    // Same definition as the month view's "Wknd days" column.
    const weekend = weekendDaysWorked(mine.map(a => a.date));
    const ptoDays = input.timeOff.filter(t => t.employee_id === emp.id && t.date.startsWith(monthKey) && t.off_type === 'full').length;
    const partialDays = input.timeOff.filter(t => t.employee_id === emp.id && t.date.startsWith(monthKey) && t.off_type === 'custom').length;

    // Title
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(20);
    pdf.text(emp.name, M, M + 16);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(11);
    setText('#374151');
    pdf.text(
      `${format(input.month, 'MMMM yyyy')} schedule  ·  ${ROLE_LABEL[emp.role] ?? emp.role.toUpperCase()}  ·  ${shiftHoursLabel(emp, input.shifts)}`,
      M, M + 34,
    );

    // Summary line
    const summary = [
      `Shifts: ${shiftsWorked}`,
      `Hours: ${hours}`,
      `Weekend days worked: ${weekend.count}${weekend.count ? ` (${weekend.label})` : ''}`,
      `PTO: ${ptoDays} day${ptoDays === 1 ? '' : 's'}${partialDays ? ` + ${partialDays} partial` : ''}`,
    ].join('     ');
    setFill('#f3f4f6');
    pdf.rect(M, M + 44, W - 2 * M, 22, 'F');
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    // Shrink a little if a long weekend list would run past the band.
    let summarySize = 10.5;
    pdf.setFontSize(summarySize);
    while (summarySize > 8 && pdf.getTextWidth(summary) > W - 2 * M - 16) {
      summarySize -= 0.5;
      pdf.setFontSize(summarySize);
    }
    pdf.text(summary, M + 8, M + 58.5);

    // Calendar grid
    const gridTop = M + 80;
    const colW = (W - 2 * M) / 7;
    const headH = 18;
    const cellH = Math.min(100, (H - M - 30 - gridTop - headH) / weeks);
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach((dn, i) => {
      const x = M + i * colW;
      setFill(i === 0 || i === 6 ? UI_COLORS.weekend : '#ffffff');
      setDraw('#6b7280');
      pdf.setLineWidth(0.6);
      pdf.rect(x, gridTop, colW, headH, 'FD');
      setText('#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9);
      pdf.text(dn, x + colW / 2, gridTop + 12.5, { align: 'center' });
    });

    gridDays.forEach((d, i) => {
      const col = i % 7;
      const row = Math.floor(i / 7);
      const x = M + col * colW;
      const y = gridTop + headH + row * cellH;
      const inMonth = d.getMonth() === input.month.getMonth();
      const wknd = col === 0 || col === 6;
      setFill(!inMonth ? '#f9fafb' : wknd ? UI_COLORS.weekend : '#ffffff');
      setDraw('#9aa1ab');
      pdf.setLineWidth(0.5);
      pdf.rect(x, y, colW, cellH, 'FD');
      if (!inMonth) return;

      setText('#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);
      pdf.text(format(d, 'd'), x + 5, y + 13);

      const cell = resolveCell(emp, format(d, 'yyyy-MM-dd'), idx, input.getStationDisplay);
      if (!cell) return;
      const chipW = Math.min(colW - 16, 52);
      const chipH = 18;
      const cx = x + (colW - chipW) / 2;
      const cy = y + cellH / 2 - chipH / 2 - 2;
      setFill(cell.swatch.bg);
      setDraw(cell.swatch.border ?? cell.swatch.bg);
      pdf.setLineWidth(0.6);
      pdf.rect(cx, cy, chipW, chipH, 'FD');
      setText(cell.swatch.fg);
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);
      pdf.text(cell.text, cx + chipW / 2, cy + chipH / 2 + 3.5, { align: 'center' });

      setText('#1f2937');
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      const lines = pdf.splitTextToSize(cell.long, colW - 8).slice(0, 2) as string[];
      lines.forEach((ln, li) => pdf.text(ln, x + colW / 2, cy + chipH + 10 + li * 9, { align: 'center' }));
    });

    setText('#6b7280');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.text(`Printed ${format(new Date(), 'MMM d, yyyy')}. Hours count 8 per shift. Check the posted schedule for last-minute changes.`, M, H - M);
  }

  if (pages === 0) {
    pdf.setFontSize(12);
    pdf.text('No employees to show.', M, M + 20);
  }

  pdf.save(`personal-schedules-${monthKey}.pdf`);
  return pages;
}
