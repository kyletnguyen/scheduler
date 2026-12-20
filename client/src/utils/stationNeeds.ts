/**
 * How many people a station needs on a shift — the same numbers the schedule engine
 * checks when it writes "<Station> needs N staff but only M assigned" warnings
 * (server/src/services/scheduleGenerator.ts: getCLSNeeded + getMLTSlots).
 *
 *   CLS needed = min_staff_<shift>  (falls back to min_staff, then 1)
 *   MLT slots  = min_mlt, or 1 when the station allows MLTs (require_cls = 1), else 0
 *   total      = CLS needed + MLT slots
 *
 * Pure: no React / DOM imports, so the server test suite can run it against the seed data.
 */

export type ShiftKey = 'am' | 'pm' | 'night';

export interface StationNeedsInput {
  require_cls: number;
  min_staff?: number | null;
  min_staff_am?: number | null;
  min_staff_pm?: number | null;
  min_staff_night?: number | null;
  /** Not on the client Station type, but GET /api/stations returns it (SELECT *). */
  min_mlt?: number | null;
}

export interface StationNeeds {
  cls: number;
  mlt: number;
  total: number;
  /** e.g. "3 (2 CLS + 1 MLT)" or "1 (1 CLS)" */
  label: string;
  /** e.g. "2 CLS + 1 MLT" or "1 CLS" */
  breakdown: string;
}

/** CLS (or supervisor) seats on this shift — the editable "CLS Needed" number. */
export function clsNeeded(station: StationNeedsInput, shift: string): number {
  const s = shift.toLowerCase();
  if (s === 'am') return station.min_staff_am ?? station.min_staff ?? 1;
  if (s === 'pm') return station.min_staff_pm ?? station.min_staff ?? 1;
  if (s === 'night') return station.min_staff_night ?? station.min_staff ?? 1;
  return station.min_staff ?? 1;
}

/** MLT seats the engine adds on top of the CLS seats (same on every shift). */
export function mltSlots(station: StationNeedsInput): number {
  return station.min_mlt || (station.require_cls === 1 ? 1 : 0);
}

export function stationNeeds(station: StationNeedsInput, shift: string): StationNeeds {
  const cls = clsNeeded(station, shift);
  const mlt = mltSlots(station);
  const total = cls + mlt;
  const breakdown = mlt > 0 ? `${cls} CLS + ${mlt} MLT` : `${cls} CLS`;
  return { cls, mlt, total, breakdown, label: `${total} (${breakdown})` };
}
