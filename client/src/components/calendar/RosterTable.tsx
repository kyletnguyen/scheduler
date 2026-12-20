import React, { memo } from 'react';
import type { CoverageRow } from '../../utils/coverage';
import { coverageText } from '../../utils/coverage';
import { coverageRuleLabel } from '../../utils/issueCards';
import type { MarkerSlot } from '../../utils/monthView';
import { dayOfWeek } from '../../utils/monthView';
import { chipStyle, UI_COLORS, type StationDisplay } from '../../utils/stationStyles';
import { formatDayLabel } from '../../utils/availability';
import { LockGlyph, ManualTick, PinGlyph } from './Chips';
import type { MixTiles } from '../../utils/mixTiles';
import { ruleLeftOf, type BandModel, type CellView, type RowModel } from './rosterModel';

/** Name on the first line, hours under it. */
export const NAME_W = 140;
/** 26px days keep the whole month on screen at 1280px wide (the mix column may scroll). */
export const DAY_W = 26;
/** Name + 31 days + this fit a 1440px window with the sidebar; tiles wrap to a second line when needed. */
export const MIX_W = 218;
/** Body row height: day chips, and two lines of mix tiles. */
const ROW_H = 36;
const DRAFT_BLUE = '#1f4fd6';

const WEEKEND_BG = '#eef0f3';
const RULE = '#9aa3ae';
const HAIR = '#e6e9ed';
const WEEKDAY2 = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const LONG_DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const dayBorder = (date: string, i: number) => (ruleLeftOf(date, i) ? `2px solid ${RULE}` : `1px solid ${HAIR}`);
const longDate = (d: string) => { const [, m, dd] = d.split('-').map(Number); return `${LONG_DAY[dayOfWeek(d)]}, ${MONTHS[m - 1]} ${dd}`; };

export interface FocusCell { empId: number; date: string; guest: boolean }

interface Props {
  label: string;
  dates: string[];
  todayStr: string;
  markers: MarkerSlot[];
  coverage: CoverageRow[];
  coverageLabel: string;
  bands: BandModel[];
  focus: FocusCell | null;
  getStationDisplay: (name: string) => StationDisplay;
  onFocusCell: (f: FocusCell) => void;
  onActivateCell: (f: FocusCell) => void;
  onGridKeyDown: (e: React.KeyboardEvent) => void;
  onDateClick: (date: string) => void;
  onNameClick: (empId: number) => void;
  drag: {
    overId: number | null;
    onStart: (id: number) => void;
    onOver: (e: React.DragEvent, id: number) => void;
    onDrop: (id: number) => void;
    onEnd: () => void;
  };
  emptyMessage?: string;
  /** Draft mode: changed cells are outlined, header says so. */
  draftMode?: boolean;
}

export default function RosterTable(p: Props) {
  const { dates } = p;
  const width = NAME_W + DAY_W * dates.length + MIX_W;
  const firstRow = p.bands[0]?.rows[0];
  const focusOrFirst: FocusCell | null = p.focus ?? (firstRow ? { empId: firstRow.employee.id, date: dates[0], guest: firstRow.guest } : null);

  return (
    <div className="bg-white rounded-lg border border-gray-200 overflow-auto max-h-[calc(100vh-120px)]">
      <table
        role="grid"
        aria-label={p.label}
        aria-describedby="roster-keys-help"
        className="border-separate border-spacing-0 table-fixed text-[12px]"
        style={{ width, minWidth: width }}
        onKeyDown={p.onGridKeyDown}
      >
        <colgroup>
          <col style={{ width: NAME_W }} />
          {dates.map(d => <col key={d} style={{ width: DAY_W }} />)}
          <col style={{ width: MIX_W }} />
        </colgroup>
        <thead className="sticky top-0 z-20 bg-white">
          {/* Markers: ATTEST weekends, flags, holidays */}
          <tr>
            <td className="sticky left-0 z-10 bg-white h-[20px]" />
            {p.markers.map(m => (
              <td
                key={m.date}
                colSpan={m.span}
                title={m.labels.join(' · ') || undefined}
                className="text-center text-[12px] font-bold leading-[20px] whitespace-nowrap overflow-hidden"
                style={{
                  backgroundColor: m.attest ? '#dfe3f6' : undefined,
                  color: m.attest ? '#2c3a8c' : m.flag ? '#1f7a3a' : '#2c3a8c',
                  borderLeft: m.attest ? `1px solid #c3c9ee` : undefined,
                }}
              >
                {m.text ? <span aria-label={m.labels.join(', ')}>{m.span === 1 && m.attest ? m.text.replace('ATTEST', 'ATT') : m.text}</span> : null}
              </td>
            ))}
            <td className="bg-white" />
          </tr>
          {/* Dates */}
          <tr>
            <th scope="col" className="sticky left-0 z-10 bg-[#fafbfc] text-left px-3 text-[12px] font-bold text-gray-700 border-y border-gray-300 border-r border-r-gray-300">
              Staff · hours
            </th>
            {dates.map((d, i) => {
              const dow = dayOfWeek(d);
              const today = d === p.todayStr;
              return (
                <th
                  key={d}
                  scope="col"
                  className="p-0 border-y border-gray-300 font-normal"
                  style={{ backgroundColor: dow === 0 || dow === 6 ? WEEKEND_BG : '#fafbfc', borderLeft: dayBorder(d, i) }}
                >
                  <button
                    type="button"
                    onClick={() => p.onDateClick(d)}
                    aria-label={`${longDate(d)}${today ? ' (today)' : ''} — who's working`}
                    className="w-full min-h-[44px] flex flex-col items-center justify-center leading-tight hover:bg-blue-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1f4fd6]"
                    style={today ? { boxShadow: `inset 0 -3px 0 ${UI_COLORS.primary}`, color: UI_COLORS.primary } : { color: '#3b4450' }}
                  >
                    <span className="text-[12px]">{WEEKDAY2[dow]}</span>
                    <span className="text-[13px] font-bold text-gray-900" style={today ? { color: UI_COLORS.primary } : undefined}>{Number(d.slice(8))}</span>
                  </button>
                </th>
              );
            })}
            <th scope="col" className="bg-[#fafbfc] text-left px-2 text-[12px] font-bold text-gray-700 border-y border-gray-300 border-l border-l-gray-300">
              Station mix (actual · goal){p.draftMode ? <span className="block font-semibold text-[#163aa3]">in the draft</span> : null}
            </th>
          </tr>
          {/* Coverage band */}
          <tr>
            <td colSpan={dates.length + 2} className="bg-[#f6f7f9] border-b border-gray-200 p-0">
              <div className="sticky left-0 inline-block px-3 py-1 text-[12px] font-bold text-gray-700">
                {p.coverageLabel} · blank = minimum met · <span aria-hidden="true">⚠</span><span className="sr-only">warning sign</span> = an MLT with no CLS at that station
              </div>
            </td>
          </tr>
          {p.coverage.map(row => {
            const sd = p.getStationDisplay(row.station.name);
            const rule = coverageRuleLabel(row);
            const summary = [row.shortDays ? `${row.shortDays} short` : '', row.mltAloneDays ? `${row.mltAloneDays} ⚠` : ''].filter(Boolean).join(' · ');
            return (
              <tr key={row.station.id}>
                <th scope="row" className="sticky left-0 z-10 bg-white border-b border-gray-100 border-r border-r-gray-300 px-3 py-1 text-left font-normal">
                  {/* Two short lines so nothing is cut off: what the station needs, then when */}
                  <span className="flex items-center gap-2 min-w-0" title={`${row.station.name}: ${rule}`}>
                    <span className="inline-flex shrink-0 items-center justify-center min-w-[26px] h-[18px] px-1 rounded text-[12px] font-bold" style={chipStyle({ bg: sd.bg, fg: sd.fg })}>{sd.code}</span>
                    <span className="flex flex-col min-w-0 leading-tight">
                      <span className="text-gray-800 text-[12px] whitespace-nowrap">{row.needs.breakdown}</span>
                      <span className="text-gray-600 text-[12px]">{row.rule === 'weekdays' ? 'weekdays' : 'every day'}</span>
                    </span>
                  </span>
                </th>
                {row.cells.map((c, i) => {
                  const t = coverageText(c);
                  const what = c.short ? `${c.have} of ${c.need} — short` : c.mltAlone ? 'an MLT with no CLS' : c.exempt ? 'no weekend minimum' : 'minimum met';
                  return (
                    <td
                      key={c.date}
                      aria-label={`${row.station.name}, ${formatDayLabel(c.date)}: ${what}`}
                      title={`${row.station.name} · ${formatDayLabel(c.date)}: ${what}`}
                      className="text-center border-b border-gray-100 text-[12px] font-bold leading-none whitespace-nowrap"
                      style={{
                        color: UI_COLORS.critical.fg,
                        backgroundColor: t ? UI_COLORS.critical.bg : (dayOfWeek(c.date) % 6 === 0 ? WEEKEND_BG : undefined),
                        borderLeft: dayBorder(c.date, i),
                        letterSpacing: t.length > 3 ? '-0.04em' : undefined,
                      }}
                    >
                      {t}
                    </td>
                  );
                })}
                <td className="border-b border-gray-100 border-l border-l-gray-300 px-3 text-[12px] font-semibold whitespace-nowrap" style={{ color: summary ? UI_COLORS.critical.fg : '#3b4450' }}>
                  {summary || 'met'}
                </td>
              </tr>
            );
          })}
          <tr aria-hidden="true"><td colSpan={dates.length + 2} className="h-[3px] bg-gray-300 p-0" /></tr>
        </thead>
        <tbody>
          {p.bands.map(band => (
            <React.Fragment key={band.key}>
              <tr>
                <th scope="colgroup" colSpan={dates.length + 2} className="p-0 text-left bg-[#f7e7a1] border-y border-[#e6d27a]">
                  <span className="sticky left-0 inline-block px-3 py-1 text-[12px] font-bold text-[#3b2f00]">{band.title}</span>
                </th>
              </tr>
              {band.rows.map(row => (
                <RosterRow
                  key={row.key}
                  row={row}
                  focusDate={focusOrFirst && focusOrFirst.empId === row.employee.id && focusOrFirst.guest === row.guest ? focusOrFirst.date : null}
                  dragOver={p.drag.overId === row.employee.id && !row.guest}
                  onFocusCell={p.onFocusCell}
                  onActivateCell={p.onActivateCell}
                  onNameClick={p.onNameClick}
                  drag={p.drag}
                  getStationDisplay={p.getStationDisplay}
                />
              ))}
            </React.Fragment>
          ))}
          {p.bands.length === 0 && (
            <tr>
              <td colSpan={dates.length + 2} className="px-4 py-8 text-center text-gray-600 text-sm">{p.emptyMessage}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

interface RowProps {
  row: RowModel;
  focusDate: string | null;
  dragOver: boolean;
  onFocusCell: (f: FocusCell) => void;
  onActivateCell: (f: FocusCell) => void;
  onNameClick: (empId: number) => void;
  drag: Props['drag'];
  getStationDisplay: (name: string) => StationDisplay;
}

const RosterRow = memo(function RosterRow({ row, focusDate, dragOver, onFocusCell, onActivateCell, onNameClick, drag, getStationDisplay }: RowProps) {
  const emp = row.employee;
  const draggable = !row.guest;
  return (
    <tr
      data-row={row.key}
      className={dragOver ? 'outline-2 -outline-offset-2 outline-blue-500' : undefined}
      draggable={draggable}
      onDragStart={draggable ? () => drag.onStart(emp.id) : undefined}
      onDragOver={draggable ? e => drag.onOver(e, emp.id) : undefined}
      onDrop={draggable ? () => drag.onDrop(emp.id) : undefined}
      onDragEnd={draggable ? drag.onEnd : undefined}
    >
      <th
        scope="row"
        style={{ height: ROW_H }}
        className={`sticky left-0 z-10 px-3 border-b border-gray-100 border-r border-r-gray-300 text-left font-normal ${row.guest ? 'bg-gray-50' : 'bg-white'} ${draggable ? 'cursor-grab' : ''}`}
        title={draggable ? `${emp.name} · drag to reorder` : `${emp.name} normally works ${emp.default_shift.toUpperCase()}`}
      >
        <span className="flex flex-col justify-center whitespace-nowrap leading-tight">
          <span className="flex items-baseline gap-1 min-w-0">
            <button
              type="button"
              onClick={() => onNameClick(emp.id)}
              className={`text-[13px] font-semibold text-gray-900 hover:underline truncate ${row.guest ? 'italic' : ''}`}
            >
              {emp.name}
            </button>
            {row.tag && <span className="text-[12px] text-gray-600 shrink-0">{row.tag}</span>}
          </span>
          {row.hours && <span className="text-[12px] text-gray-700 tabular-nums">{row.hours}</span>}
        </span>
      </th>
      {row.cells.map(c => (
        <Cell
          key={c.date}
          cell={c}
          focused={focusDate === c.date}
          onFocus={() => onFocusCell({ empId: emp.id, date: c.date, guest: row.guest })}
          onActivate={() => onActivateCell({ empId: emp.id, date: c.date, guest: row.guest })}
        />
      ))}
      <td className="border-b border-gray-100 border-l border-l-gray-300 px-2 py-[2px] align-middle">
        <MixTileList tiles={row.tiles} getStationDisplay={getStationDisplay} />
      </td>
    </tr>
  );
});

/** Station mix tiles: the grid's colours, % of bench days, goal under each; off-goal tiles outlined red. */
function MixTileList({ tiles, getStationDisplay }: { tiles: MixTiles | null; getStationDisplay: (name: string) => StationDisplay }) {
  if (!tiles) return null;
  if (tiles.tiles.length === 0) {
    return tiles.note ? <span className="text-[12px] text-[#3b4450]">{tiles.note}</span> : null;
  }
  return (
    <ul className="m-0 p-0 list-none flex flex-wrap gap-x-2 gap-y-1" aria-label={tiles.sentence}>
      {tiles.tiles.map(t => {
        const sd = getStationDisplay(t.name);
        return (
          <li key={t.station_id} title={t.title} className="flex flex-col items-start leading-none">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span
                className="inline-flex items-center h-[17px] px-1 rounded text-[12px] font-bold tabular-nums"
                style={{ ...chipStyle({ bg: sd.bg, fg: sd.fg }), ...(t.off ? { boxShadow: `0 0 0 2px ${UI_COLORS.critical.fg}` } : {}) }}
              >
                {t.label}
              </span>
              {t.cue && <span className="text-[12px] font-bold tabular-nums" style={{ color: UI_COLORS.critical.fg }}>{t.cue}</span>}
            </span>
            <span className="text-[12px] leading-[15px] whitespace-nowrap tabular-nums" style={{ color: t.off ? UI_COLORS.critical.fg : '#3b4450', fontWeight: t.off ? 700 : 500 }}>
              {t.sub}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function Cell({ cell, focused, onFocus, onActivate }: { cell: CellView; focused: boolean; onFocus: () => void; onActivate: () => void }) {
  const { state, swatch } = cell;
  const mark = cell.draftMark;
  const style: React.CSSProperties = {
    backgroundColor: cell.conflict ? UI_COLORS.critical.bg : cell.weekend ? WEEKEND_BG : undefined,
    borderLeft: cell.ruleLeft ? `2px solid ${RULE}` : `1px solid ${HAIR}`,
    height: ROW_H,
    ...(mark ? { boxShadow: `inset 0 0 0 2px ${DRAFT_BLUE}` } : {}),
  };
  const line1 = mark ? mark.main : state.code;
  const chip: React.CSSProperties | undefined = swatch
    ? cell.conflict
      ? { backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg, boxShadow: `inset 0 0 0 2px ${UI_COLORS.critical.fg}` }
      : { ...chipStyle(swatch), ...(cell.dashed ? { boxShadow: `inset 0 0 0 1.5px ${swatch.fg}` } : {}) }
    : undefined;
  return (
    <td
      role="gridcell"
      tabIndex={focused ? 0 : -1}
      data-cell={`${cell.date}`}
      data-draft={mark?.change}
      data-pinned={cell.override ? cell.override.kind : undefined}
      aria-label={cell.ariaLabel}
      title={cell.ariaLabel}
      onFocus={onFocus}
      onClick={onActivate}
      className="relative p-[2px] border-b border-gray-100 cursor-pointer hover:bg-blue-50 focus:outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1f4fd6] focus-visible:z-[5]"
      style={style}
    >
      {swatch && (
        <span
          className="flex flex-col items-center justify-center w-full h-[32px] rounded text-[12px] font-bold leading-[12px] whitespace-nowrap overflow-hidden"
          style={{ ...chip, letterSpacing: line1.length > 2 ? '-0.06em' : undefined }}
          aria-hidden="true"
        >
          <span>{line1}</span>
          {mark?.was
            ? <s className="text-[11px] leading-[12px] font-semibold opacity-80" style={{ textDecorationThickness: 1 }}>{mark.was}</s>
            : !mark && state.line2 && <span>{state.line2}</span>}
        </span>
      )}
      {state.locked && (
        <span className="absolute bottom-[2px] left-[2px] leading-none rounded-sm bg-white/85 p-[1px]" aria-hidden="true">
          <LockGlyph size={9} color="#111418" />
        </span>
      )}
      {cell.override && (
        <span className="absolute top-[1px] left-[1px] leading-none" aria-hidden="true">
          <PinGlyph size={10} color={DRAFT_BLUE} />
        </span>
      )}
      {state.manual && !mark && <ManualTick />}
    </td>
  );
}
