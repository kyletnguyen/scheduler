/**
 * Leave types (PTO / Sick / LOA / Jury duty) and activity codes (TRN / ORN) — the codes the
 * lab's paper roster prints, shared by the profile's leave calendar, the day board, the
 * Stations & codes legend and the PDF exports.
 *
 * Pure: no React / DOM imports, so the server test suite can import it.
 */
import type { Swatch } from './stationStyles';

export type LeaveKind = 'pto' | 'sick' | 'loa' | 'jury';

export interface LeaveInfo {
  type: LeaveKind;
  /** Code printed in the cell (PTO / S / LOA / J). */
  code: string;
  label: string;
  /** Short rule shown in the legend. */
  rule: string;
  /** Leave that counts toward the week's hours (LOA doesn't). */
  countsTowardHours: boolean;
  swatch: Swatch;
}

export const LEAVE_TYPES: LeaveInfo[] = [
  { type: 'pto', code: 'PTO', label: 'Paid time off', rule: 'counts toward weekly hours', countsTowardHours: true, swatch: { bg: '#cfe2ff', fg: '#12397a' } },
  { type: 'sick', code: 'S', label: 'Sick', rule: 'counts toward weekly hours', countsTowardHours: true, swatch: { bg: '#fde2cf', fg: '#7a2e00' } },
  { type: 'jury', code: 'J', label: 'Jury duty', rule: 'counts toward weekly hours', countsTowardHours: true, swatch: { bg: '#efe3f7', fg: '#5a2178' } },
  { type: 'loa', code: 'LOA', label: 'Leave of absence', rule: 'date range, not counted', countsTowardHours: false, swatch: { bg: '#e4e8ee', fg: '#263241' } },
];

const BY_TYPE = new Map(LEAVE_TYPES.map(l => [l.type, l]));

export function leaveInfo(type: string | null | undefined): LeaveInfo {
  return BY_TYPE.get((type ?? 'pto') as LeaveKind) ?? BY_TYPE.get('pto')!;
}

/** The leave type of a time-off row; rows from servers before v2.2 have none → PTO. */
export function leaveTypeOf(t: { leave_type?: string | null }): LeaveKind {
  return leaveInfo(t.leave_type).type;
}

// ─── Activity codes on an assignment ───

export type ActivityCode = 'TRN' | 'ORN';

export interface ActivityInfo {
  code: ActivityCode;
  label: string;
  rule: string;
}

export const ACTIVITY_CODES: ActivityInfo[] = [
  { code: 'TRN', label: 'Training at a station', rule: 'not counted as coverage' },
  { code: 'ORN', label: 'Orientation', rule: 'not counted as coverage' },
];

/** Normalise an assignment's activity ('trn', 'training', 'ORN', …) to its printed code. */
export function activityCode(activity: string | null | undefined): ActivityCode | null {
  const a = (activity ?? '').trim().toLowerCase();
  if (!a) return null;
  if (a === 'trn' || a.startsWith('train')) return 'TRN';
  if (a === 'orn' || a.startsWith('orient')) return 'ORN';
  return null;
}

/**
 * Cell text for a training/orientation day: "TRN M" (training at Micro — the station's
 * letter, without the "AM" prefix), or "ORN".
 */
export function activityCellText(code: ActivityCode, stationCode: string | null | undefined): string {
  if (code === 'ORN') return 'ORN';
  const letter = (stationCode ?? '').replace(/^AM\s+/, '');
  return letter ? `TRN ${letter}` : 'TRN';
}
