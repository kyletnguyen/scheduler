/**
 * View model for the roster grid: bands → rows → cells, with the colours, text and labels
 * each cell renders. Built once per data change (not per focus move) in MonthGrid.
 */
import type { Employee, ScheduleAssignment, Shift, Station, TimeOffEntry } from '../../types';
import { cellState, dayOfWeek, personalHours, type CellState, type RosterBand } from '../../utils/monthView';
import { mixVsTarget, type MixResult } from '../../utils/mix';
import { mixTiles, type MixTiles } from '../../utils/mixTiles';
import { draftKey, type DraftMark, type DraftOverride } from '../../utils/draftMode';
import { formatDayLabel } from '../../utils/availability';
import { PALETTE, type StationDisplay, type Swatch } from '../../utils/stationStyles';

/** Chip for a shift when there is no station (or when working outside the home shift). */
export const SHIFT_CHIP: Record<string, { code: string; swatch: Swatch; label: string }> = {
  AM: { code: 'AM', swatch: PALETTE.admin, label: 'AM shift' },
  PM: { code: 'PM', swatch: PALETTE.pm, label: 'PM shift' },
  Night: { code: 'N', swatch: PALETTE.night, label: 'Night shift' },
};

export const LOA_SWATCH: Swatch = { bg: '#dfe3e8', fg: '#263241' };

export interface CellView {
  date: string;
  state: CellState;
  assignment?: ScheduleAssignment;
  /** null = blank cell */
  swatch: Swatch | null;
  conflict: boolean;
  /** Training / orientation: dashed outline. */
  dashed: boolean;
  /** Working a shift other than their home shift. */
  crossShift: boolean;
  ariaLabel: string;
  weekend: boolean;
  /** Heavier rule on the left (weekend boundaries). */
  ruleLeft: boolean;
  /** Draft mode: how this cell changes from the saved month. */
  draftMark?: DraftMark;
  /** Draft mode: the manager's edit on this cell (pin or day off). */
  override?: DraftOverride;
}

export interface RowModel {
  key: string;
  employee: Employee;
  guest: boolean;
  hours: string;
  tag: string;
  cells: CellView[];
  mix: MixResult | null;
  /** The "Station mix (actual · goal)" tiles. */
  tiles: MixTiles | null;
}

export interface BandModel {
  key: string;
  title: string;
  role: string;
  rows: RowModel[];
}

export interface RosterModelInput {
  bands: RosterBand<Employee>[];
  dates: string[];
  assignments: ScheduleAssignment[];
  timeOff: TimeOffEntry[];
  shifts: Shift[];
  stations: Station[];
  getStationDisplay: (name: string) => StationDisplay;
  /** Shift names shown ("AM"…); guests only show assignments on these. */
  visibleShiftNames: Set<string>;
  /** Draft mode: changed cells and the manager's edits, keyed by draftKey(employee, date). */
  draft?: { marks: Map<string, DraftMark>; overrides: Map<string, DraftOverride> };
}

export const isWeekendDate = (d: string) => { const w = dayOfWeek(d); return w === 0 || w === 6; };
/** Saturday and Monday get a heavier left rule, framing the weekend like the paper sheet. */
export const ruleLeftOf = (d: string, i: number) => i > 0 && (dayOfWeek(d) === 6 || dayOfWeek(d) === 1);

export function buildRosterModel(inp: RosterModelInput): BandModel[] {
  const { dates, getStationDisplay } = inp;
  const byKey = new Map(inp.assignments.map(a => [`${a.employee_id}|${a.date}`, a]));
  const offByKey = new Map(inp.timeOff.map(t => [`${t.employee_id}|${t.date}`, t]));
  const shiftByKey = new Map(inp.shifts.map(s => [s.name.toLowerCase(), s]));
  const monthScheduled = inp.assignments.length > 0;

  const codeOf = (a: { shift_name: string; station_name?: string | null }) =>
    a.station_name ? getStationDisplay(a.station_name).code : SHIFT_CHIP[a.shift_name]?.code ?? a.shift_name;
  const whereOf = (a: { shift_name: string; station_name?: string | null }) =>
    `${a.station_name ?? 'no station'}${a.shift_name !== 'AM' ? ` (${a.shift_name})` : ''}`;

  return inp.bands.map(band => ({
    key: band.key,
    title: band.title,
    role: band.role,
    rows: band.rows.map(({ employee: emp, guest }): RowModel => {
      const home = shiftByKey.get(emp.default_shift);
      const cells = dates.map((date, i): CellView => {
        let a = byKey.get(`${emp.id}|${date}`);
        if (guest && a && !inp.visibleShiftNames.has(a.shift_name)) a = undefined;
        const t = guest ? undefined : offByKey.get(`${emp.id}|${date}`);
        const state = cellState(date, a, t, { employmentType: guest ? 'per-diem' : emp.employment_type, codeOf, whereOf, monthScheduled });
        const crossShift = !!a && emp.default_shift !== 'floater' && a.shift_name.toLowerCase() !== emp.default_shift;
        let swatch: Swatch | null = null;
        let code = state.code;
        switch (state.kind) {
          case 'work':
          case 'training': {
            const sd = a?.station_name ? getStationDisplay(a.station_name) : null;
            const shiftChip = a ? SHIFT_CHIP[a.shift_name] : undefined;
            if (crossShift && state.kind === 'work' && shiftChip) {
              // Working outside the home shift: show the shift, like the sheet's "PM" cells
              swatch = shiftChip.swatch;
              code = shiftChip.code;
            } else swatch = sd ? { bg: sd.bg, fg: sd.fg } : shiftChip?.swatch ?? PALETTE.admin;
            break;
          }
          case 'orientation': swatch = PALETTE.admin; break;
          case 'leave': swatch = state.leaveCode === 'LOA' ? LOA_SWATCH : PALETTE.pto; break;
          case 'leave-conflict': swatch = PALETTE.pto; break;
          case 'partial': swatch = PALETTE.pto; break;
          case 'off': swatch = PALETTE.off; break;
          default: swatch = null;
        }
        const k = draftKey(emp.id, date);
        const draftMark = guest ? undefined : inp.draft?.marks.get(k);
        const override = guest ? undefined : inp.draft?.overrides.get(k);
        if (draftMark?.change === 'removed') swatch = PALETTE.off;
        const draftNote = [
          draftMark ? `${draftMark.sentence}` : '',
          override ? (override.kind === 'pin' ? 'kept by you (pinned)' : 'kept off by you (pinned)') : '',
        ].filter(Boolean).join(' · ');
        const shiftNote = crossShift && a ? ` (${a.shift_name} shift; normally ${emp.default_shift.toUpperCase()})` : '';
        return {
          date,
          state: code === state.code ? state : { ...state, code },
          assignment: a,
          swatch,
          conflict: state.kind === 'leave-conflict',
          dashed: state.kind === 'training' || state.kind === 'orientation',
          crossShift,
          ariaLabel: `${emp.name}, ${formatDayLabel(date)}: ${draftMark?.change === 'removed' ? 'Day off' : state.label}${shiftNote}${draftNote ? ` · ${draftNote}` : ''}`,
          weekend: isWeekendDate(date),
          ruleLeft: ruleLeftOf(date, i),
          draftMark,
          override,
        };
      });
      const mix = guest ? null : mixVsTarget(
        emp,
        inp.assignments.filter(x => x.employee_id === emp.id),
        inp.stations,
        s => getStationDisplay(s.name).code,
      );
      const tiles = guest ? null : mixTiles(
        emp,
        inp.assignments.filter(x => x.employee_id === emp.id),
        inp.stations,
        s => getStationDisplay(s.name).code,
      );
      return {
        key: `${band.key}-${emp.id}${guest ? '-guest' : ''}`,
        employee: emp,
        guest,
        hours: personalHours(home),
        tag: guest ? emp.default_shift.toUpperCase() : emp.employment_type === 'per-diem' ? 'per diem' : emp.employment_type === 'part-time' ? 'part-time' : '',
        cells,
        mix,
        tiles,
      };
    }),
  }));
}
