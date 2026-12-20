import { jsPDF } from 'jspdf';
import { format, getDay, addDays, endOfMonth } from 'date-fns';
import type { Employee, ScheduleAssignment, Shift, TimeOffEntry } from '../types';
import { PALETTE, UI_COLORS, hexToRgb, type StationDisplay, type Swatch } from './stationStyles';
import {
  buildPostedSheet, buildSheetIndex, personalSummary, personalWeeks, postedBox, resolveSheetCell, sheetDays,
  shiftHoursLabel as sheetShiftHoursLabel, HOURS_PER_SHIFT,
  type LegendEntry, type PrintExtras, type SheetItem,
} from './printSheet';
import { loadPrintExtras } from '../api/print';

/**
 * PDF exports that mirror the hand-made posted paper sheet:
 *  - one landscape Letter page per role group (Supervisors, CLS, MLT)
 *  - one portrait page per employee (personal schedule, for emailing)
 *
 * What goes on the page is built by utils/printSheet.ts (pure, tested); this file only draws.
 * Every coloured cell also carries a text code so the sheet reads when printed in grayscale.
 */

export interface ScheduleExportInput {
  /** Any date in the month being exported. */
  month: Date;
  /** Employees in display order. */
  employees: Employee[];
  shifts: Shift[];
  /** Assignments for the month and (if available) the spill-over days of the next month. */
  assignments: (ScheduleAssignment & { activity?: string | null })[];
  timeOff: (TimeOffEntry & { leave_type?: string | null })[];
  getStationDisplay: (name: string) => StationDisplay;
  /**
   * Latest post (Posted date / initials box, Notes) and the month's markers. Leave it out and
   * the export loads them itself (GET /api/posts, GET /api/markers); pass null to skip them.
   */
  extras?: PrintExtras | null;
}

const ATTEST_SWATCH: Swatch = { bg: '#c9cff0', fg: '#1d2a7a' };
const FLAG_INK = '#14622f';

function rgb(hex: string): [number, number, number] {
  return hexToRgb(hex);
}

export function shiftHoursLabel(emp: Employee, shifts: Shift[]): string {
  return sheetShiftHoursLabel(emp, shifts);
}

/**
 * Columns for the posted sheet: the 1st of the month through the end of
 * the last week — extended to the following Friday (no extension when the
 * month already ends on a Friday or Saturday).
 */
export function postedSheetDays(month: Date): Date[] {
  return sheetDays(format(month, 'yyyy-MM')).map(d => new Date(d + 'T00:00:00'));
}

/** Does the posted sheet need data from the following month? */
export function postedSheetSpillMonth(month: Date): string | null {
  const days = postedSheetDays(month);
  const last = days[days.length - 1];
  return last.getMonth() !== month.getMonth() ? format(last, 'yyyy-MM') : null;
}

/** Major holidays the lab marks on the sheet (observed dates not shifted). Used when markers can't be loaded. */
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

/** Months the posted sheet shows (the month, plus the spill-over month if any). */
function sheetMonths(month: Date): string[] {
  const spill = postedSheetSpillMonth(month);
  return [format(month, 'yyyy-MM'), ...(spill ? [spill] : [])];
}

/** Use the extras given, or load them (each part fails soft — see loadPrintExtras). */
async function resolveExtras(input: ScheduleExportInput): Promise<PrintExtras | null> {
  if (input.extras !== undefined) return input.extras;
  try {
    return await loadPrintExtras(sheetMonths(input.month));
  } catch {
    return null;
  }
}

/** Small flag glyph (the standard PDF fonts have no ⚑). */
function drawFlag(pdf: jsPDF, x: number, y: number, h: number) {
  const [r, g, b] = rgb(FLAG_INK);
  pdf.setDrawColor(r, g, b);
  pdf.setFillColor(r, g, b);
  pdf.setLineWidth(0.7);
  pdf.line(x, y, x, y + h);
  pdf.triangle(x, y, x + h * 0.7, y + h * 0.25, x, y + h * 0.5, 'F');
}

// ─────────────────────────── Posted sheet ───────────────────────────

/**
 * Draw and save the posted sheet. Returns a promise because, unless `input.extras` is given,
 * it first loads the latest post and the markers.
 */
export async function exportPostedSchedulePdf(input: ScheduleExportInput): Promise<void> {
  const extras = await resolveExtras(input);
  drawPostedSchedulePdf(input, extras);
}

function drawPostedSchedulePdf(input: ScheduleExportInput, extras: PrintExtras | null): void {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 18;
  const monthKey = format(input.month, 'yyyy-MM');
  const years = [...new Set([input.month.getFullYear(), input.month.getFullYear() + (input.month.getMonth() === 11 ? 1 : 0)])];
  const sheet = buildPostedSheet({
    month: monthKey,
    employees: input.employees,
    shifts: input.shifts,
    assignments: input.assignments,
    timeOff: input.timeOff,
    getStationDisplay: input.getStationDisplay,
    extras,
    fallbackHolidays: years.flatMap(labHolidays),
  });
  const days = sheet.days;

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

  const weekend = (d: string) => { const w = new Date(d + 'T00:00:00').getDay(); return w === 0 || w === 6; };
  const dowOf = (d: string) => new Date(d + 'T00:00:00').getDay();

  const setFill = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setFillColor(r, g, b); };
  const setDraw = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setDrawColor(r, g, b); };
  const setText = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setTextColor(r, g, b); };

  /** Centered text that wraps to two lines when it doesn't fit (never below 7pt). */
  const drawCellText = (text: string, cx: number, cy: number, maxW: number, size: number) => {
    pdf.setFontSize(size);
    const stack = text.startsWith('AM ') || text.startsWith('TRN '); // "AM" over "C", "TRN" over "M", like the paper sheet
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
    // Markers row: ATTEST spans the Sat–Sun pair; flag days get a flag (+ label); holidays an asterisk.
    const my = tableTop;
    sheet.markers.forEach((m, i) => {
      const x = dayX0 + i * dayW;
      const spill = m.date.slice(0, 7) !== monthKey;
      if (m.attest === 'start') {
        const span = m.attestSpan || 1;
        setFill(ATTEST_SWATCH.bg);
        setDraw('#374151');
        pdf.setLineWidth(0.6);
        pdf.rect(x, my, dayW * span, markerH, 'FD');
        setText(ATTEST_SWATCH.fg);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(span > 1 ? 7 : 5.5);
        pdf.text('ATTEST', x + (dayW * span) / 2, my + markerH / 2 + 2.5, { align: 'center' });
      }
      if (m.flag !== null) {
        drawFlag(pdf, x + 2, my + 1.5, markerH - 3);
        if (m.flag) {
          setText(FLAG_INK);
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(5.5);
          pdf.text(m.flag, x + 2 + markerH * 0.6, my + markerH / 2 + 2, { maxWidth: dayW * 2.5 });
        }
      }
      if (m.holiday) {
        setText(spill ? '#6b7280' : '#111827');
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(13);
        pdf.text('*', x + dayW - 3.5, my + markerH - 0.5, { align: 'center' });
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
      const date = new Date(d + 'T00:00:00');
      const spill = d.slice(0, 7) !== monthKey;
      setFill(weekend(d) ? UI_COLORS.weekend : '#ffffff');
      setDraw('#9aa1ab');
      pdf.setLineWidth(0.4);
      pdf.rect(x, y1, dayW, headRowH, 'FD');
      pdf.rect(x, y2, dayW, headRowH, 'FD');
      setText(spill ? '#9ca3af' : '#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(7);
      pdf.text(format(date, 'EEE'), x + dayW / 2, y1 + headRowH / 2 + 2.5, { align: 'center' });
      pdf.setFontSize(8.5);
      pdf.text(format(date, 'd'), x + dayW / 2, y2 + headRowH / 2 + 3, { align: 'center' });
    });
    return y2 + headRowH;
  };

  const drawWeekendRules = (yTop: number, yBottom: number) => {
    // Heavier rules around each weekend block (left of Sat, right of Sun).
    setDraw('#374151');
    pdf.setLineWidth(1.1);
    days.forEach((d, i) => {
      const x = dayX0 + i * dayW;
      if (dowOf(d) === 6) pdf.line(x, yTop, x, yBottom);
      if (dowOf(d) === 0) pdf.line(x + dayW, yTop, x + dayW, yBottom);
    });
    // Frame
    pdf.setLineWidth(0.9);
    pdf.rect(tableX, tableTop + markerH, tableW, yBottom - tableTop - markerH);
    pdf.line(dayX0, tableTop + markerH, dayX0, yBottom);
  };

  const drawFooter = (used: LegendEntry[]) => {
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
    const entries: (LegendEntry & { glyph?: 'flag' })[] = [...used];
    if (sheet.attestShown) entries.push({ code: 'ATTEST', label: 'Attest weekend', swatch: ATTEST_SWATCH });
    if (sheet.flagsShown) entries.push({ code: '', label: 'Flag day', swatch: PALETTE.off, glyph: 'flag' });
    if (sheet.holidaysShown) entries.push({ code: '*', label: 'Holiday', swatch: PALETTE.off });
    const cols = 3;
    const perCol = 5;
    const colW = (legW - 16) / cols;
    const rowH = 13.5;
    entries.forEach((e, i) => {
      const col = Math.floor(i / perCol);
      const row = i % perCol;
      if (col >= cols) return;
      const ex = M + 8 + col * colW;
      const ey = y + 20 + row * rowH;
      setFill(e.swatch.bg);
      setDraw(e.swatch.border ?? '#9aa1ab');
      pdf.setLineWidth(0.5);
      pdf.rect(ex, ey, 28, 11, 'FD');
      if (e.glyph === 'flag') {
        drawFlag(pdf, ex + 11, ey + 1.5, 8);
      } else {
        setText(e.swatch.fg);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(e.code.length > 4 ? 5.5 : 7);
        pdf.text(e.code, ex + 14, ey + 7.8, { align: 'center' });
      }
      setText('#111827');
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.text(e.label, ex + 32, ey + 8, { maxWidth: colW - 36 });
    });

    // NOTES AND COMMENTS (from the latest post)
    const notesX = M + legW + 10;
    const notesW = 236;
    setDraw('#111827');
    pdf.setLineWidth(0.8);
    pdf.rect(notesX, y, notesW, h);
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8);
    pdf.text('NOTES AND COMMENTS', notesX + notesW / 2, y + 12, { align: 'center' });
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    const noteLines = sheet.notes.flatMap(n => pdf.splitTextToSize(n, notesW - 16) as string[]).slice(0, 4);
    for (let i = 0; i < 4; i++) {
      const ly = y + 30 + i * 17;
      if (noteLines[i]) { setText('#111827'); pdf.text(noteLines[i], notesX + 8, ly - 3); }
      setDraw('#6b7280');
      pdf.setLineWidth(0.5);
      pdf.line(notesX + 8, ly, notesX + notesW - 8, ly);
    }

    // POSTED DATE/INITIALS (yellow box, filled from the latest post; blank to fill by hand otherwise)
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
    if (sheet.posted) {
      setText('#111827');
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(11);
      pdf.text(sheet.posted.text, postX + postW / 2, y + 50, { align: 'center' });
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(7.5);
      pdf.text(sheet.posted.version, postX + postW / 2, y + 63, { align: 'center' });
    }
  };

  let firstPage = true;

  for (const group of sheet.groups) {
    const items = group.items;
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
    let used = new Map<string, LegendEntry>();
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
      const order = group.legend.map(l => l.code);
      drawFooter([...used.values()].sort((a, b) => order.indexOf(a.code) - order.indexOf(b.code)));
    };

    const drawBar = (label: string) => {
      pageBars.push({ y, label });
      paintBar(y, label);
      y += barH;
    };

    for (const item of items as SheetItem[]) {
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
      drawCellText(item.hours, tableX + nameW + hoursW / 2, y + rowH / 2, hoursW - 2, 7);

      // Day cells
      item.cells.forEach((cell, i) => {
        const x = dayX0 + i * dayW;
        setFill(cell ? cell.swatch.bg : weekend(days[i]) ? UI_COLORS.weekend : '#ffffff');
        setDraw('#9aa1ab');
        pdf.setLineWidth(0.4);
        pdf.rect(x, y, dayW, rowH, 'FD');
        if (!cell) return;
        if (cell.dashed) {
          setDraw(cell.swatch.border ?? cell.swatch.fg);
          pdf.setLineDashPattern([1.5, 1.2], 0);
          pdf.rect(x + 1.2, y + 1.2, dayW - 2.4, rowH - 2.4);
          pdf.setLineDashPattern([], 0);
        }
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

  pdf.save(`schedule-posted-${monthKey}.pdf`);
}

// ─────────────────────────── Personal schedules ───────────────────────────

/**
 * Draw and save one portrait page per employee. Returns the page count straight away; the
 * file is saved once the latest post has loaded (unless `input.extras` is given).
 */
export function exportPersonalSchedulesPdf(input: ScheduleExportInput): number {
  const pages = input.employees.length;
  const draw = (extras: PrintExtras | null) => drawPersonalSchedulesPdf(input, extras);
  if (input.extras !== undefined) draw(input.extras);
  else resolveExtras(input).then(draw).catch(err => console.error('PDF export error:', err));
  return pages;
}

function drawPersonalSchedulesPdf(input: ScheduleExportInput, extras: PrintExtras | null): number {
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'letter' });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 36;
  const monthKey = format(input.month, 'yyyy-MM');
  const idx = buildSheetIndex(input.assignments, input.timeOff);
  const [yy, mm] = monthKey.split('-').map(Number);
  const first = new Date(yy, mm - 1, 1);
  const last = new Date(yy, mm, 0);
  const gridStart = addDays(first, -first.getDay());
  const gridEnd = addDays(last, 6 - last.getDay());
  const gridDays: Date[] = [];
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) gridDays.push(d);
  const weeks = gridDays.length / 7;
  const posted = postedBox(extras?.post);

  const setFill = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setFillColor(r, g, b); };
  const setDraw = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setDrawColor(r, g, b); };
  const setText = (hex: string) => { const [r, g, b] = rgb(hex); pdf.setTextColor(r, g, b); };

  const ROLE_LABEL: Record<string, string> = { admin: 'Supervisor', cls: 'CLS', mlt: 'MLT' };
  let pages = 0;

  for (const emp of input.employees) {
    if (pages > 0) pdf.addPage();
    pages++;

    const summary = personalSummary(emp, monthKey, input.assignments, input.timeOff);
    const weekRows = personalWeeks(emp, monthKey, input.assignments, input.timeOff);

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
    if (posted) {
      const label = `Posted ${posted.date} · ${posted.initials} · v${posted.version.replace('Version ', '')}`;
      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(9);
      const tw = pdf.getTextWidth(label) + 12;
      setFill('#ffe45c');
      setDraw('#111827');
      pdf.setLineWidth(0.6);
      pdf.rect(W - M - tw, M + 2, tw, 16, 'FD');
      setText('#111827');
      pdf.text(label, W - M - tw / 2, M + 13, { align: 'center' });
    }

    // Summary line
    const line = [
      `Shifts: ${summary.shifts}`,
      `Hours: ${summary.hours}`,
      `Weekend days worked: ${summary.weekend.count}${summary.weekend.count ? ` (${summary.weekend.label})` : ''}`,
      `Leave: ${summary.leaveText}${summary.partialDays ? ` + ${summary.partialDays} partial` : ''}`,
    ].join('     ');
    setFill('#f3f4f6');
    pdf.rect(M, M + 44, W - 2 * M, 22, 'F');
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    // Shrink a little if a long weekend list would run past the band.
    let summarySize = 10.5;
    pdf.setFontSize(summarySize);
    while (summarySize > 8 && pdf.getTextWidth(line) > W - 2 * M - 16) {
      summarySize -= 0.5;
      pdf.setFontSize(summarySize);
    }
    pdf.text(line, M + 8, M + 58.5);

    // Calendar grid
    const gridTop = M + 80;
    const colW = (W - 2 * M) / 7;
    const headH = 18;
    const weekTableH = 18 + weekRows.length * 14 + 6;
    const cellH = Math.min(92, (H - M - 30 - gridTop - headH - weekTableH - 10) / weeks);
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

      const cell = resolveSheetCell(emp, format(d, 'yyyy-MM-dd'), idx, input.getStationDisplay);
      if (!cell) return;
      if (wknd && (cell.kind === 'station' || cell.kind === 'pm' || cell.kind === 'night' || cell.kind === 'am' || cell.kind === 'activity')) {
        // Boxed days are working weekends.
        setDraw('#111827');
        pdf.setLineWidth(1.4);
        pdf.rect(x + 2, y + 2, colW - 4, cellH - 4);
      }
      const chipW = Math.min(colW - 16, 52);
      const chipH = 18;
      const cx = x + (colW - chipW) / 2;
      const cy = y + cellH / 2 - chipH / 2 - 2;
      setFill(cell.swatch.bg);
      setDraw(cell.swatch.border ?? cell.swatch.bg);
      pdf.setLineWidth(0.6);
      if (cell.dashed) pdf.setLineDashPattern([1.5, 1.2], 0);
      pdf.rect(cx, cy, chipW, chipH, 'FD');
      pdf.setLineDashPattern([], 0);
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

    // Weekly table: hours are flagged only in full, leave-free weeks.
    const tY = gridTop + headH + weeks * cellH + 12;
    const tW = W - 2 * M;
    const cols = [0, 0.3, 0.42, 0.54, 0.68];
    const heads = ['Week', 'Shifts', 'Hours', 'Leave', 'Note'];
    setFill('#eef0f3');
    pdf.rect(M, tY, tW, 16, 'F');
    setText('#111827');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    heads.forEach((hd, i) => pdf.text(hd, M + 6 + cols[i] * tW, tY + 11));
    weekRows.forEach((w, r) => {
      const ry = tY + 16 + r * 14;
      setDraw('#d5d9df');
      pdf.setLineWidth(0.4);
      pdf.line(M, ry, M + tW, ry);
      pdf.setFont('helvetica', 'normal');
      setText('#111827');
      const note = w.flag ? w.flagText : w.partialWeek ? 'part week' : w.leaveDays || w.partialDays ? 'includes leave' : '';
      [w.label, String(w.shifts), String(w.hours), w.leaveText, note].forEach((v, i) => {
        if (i === 4 && w.flag) { pdf.setFont('helvetica', 'bold'); setText('#7a4a00'); }
        pdf.text(v, M + 6 + cols[i] * tW, ry + 10);
      });
    });

    setText('#6b7280');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.text(`Printed ${format(new Date(), 'MMM d, yyyy')}. Hours count ${HOURS_PER_SHIFT} per shift. Boxed days are working weekends. Check the posted schedule for last-minute changes.`, M, H - M);
  }

  if (pages === 0) {
    pdf.setFontSize(12);
    pdf.text('No employees to show.', M, M + 20);
  }

  pdf.save(`personal-schedules-${monthKey}.pdf`);
  return pages;
}
