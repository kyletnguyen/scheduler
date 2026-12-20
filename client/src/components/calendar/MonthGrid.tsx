import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { format, addMonths, subMonths } from 'date-fns';
import toast from 'react-hot-toast';
import { useSchedule, useShifts, useWarnings, useSwapAssignments, useMarkers, usePosts, useSettings } from '../../hooks/useSchedule';
import { useEmployees } from '../../hooks/useEmployees';
import { useTimeOff } from '../../hooks/useTimeOff';
import { useStations, useUpdateStation } from '../../hooks/useStations';
import { createAssignment, deleteAssignment, fetchSchedule, updateAssignment } from '../../api/schedules';
import { fetchTimeOff } from '../../api/timeOff';
import AssignmentModal from './AssignmentModal';
import AssignmentActionsModal from './AssignmentActionsModal';
import StationStyleEditor from './StationStyleEditor';
import RosterTable, { type FocusCell } from './RosterTable';
import IssuesStrip from './IssuesStrip';
import MonthFooter, { MarkerLegendCode, type LegendItem } from './MonthFooter';
import CoverageDayModal, { type DayIssue } from './CoverageDayModal';
import HoursSummary from './HoursSummary';
import { EmployeeDetailModal, LeaveConflictModal } from './SmallModals';
import { buildRosterModel, LOA_SWATCH, SHIFT_CHIP } from './rosterModel';
import { useGridEdits } from './useGridEdits';
import { bucketWarnings, parseWarning } from '../../utils/warnings';
import { coverageBand, isFullDayLeave, leaveConflictKeys, type FixSuggestion } from '../../utils/coverage';
import { buildIssueCards, fixText, type IssueCard } from '../../utils/issueCards';
import {
  groupRoster, markerSlots, monthDates, gridKey, matchStationCode, stationForCode, keyboardCodes,
  LEAVE_CODE, LEAVE_LABEL, addDays, type ShiftFilter, type ShiftKey,
} from '../../utils/monthView';
import { employeeAvailability, stationEligibilityFor, formatDayLabel } from '../../utils/availability';
import type { Shift, ScheduleAssignment, Employee, Station, TimeOffEntry } from '../../types';
import { buildStationStyleMap, getStationStyle, PALETTE, UI_COLORS, type StationDisplay } from '../../utils/stationStyles';
import { exportPostedSchedulePdf, exportPersonalSchedulesPdf, postedSheetSpillMonth } from '../../utils/schedulePdf';

const SHIFT_FILTERS: { value: ShiftFilter; label: string }[] = [
  { value: 'am', label: 'AM' },
  { value: 'pm', label: 'PM' },
  { value: 'night', label: 'Night' },
  { value: 'all', label: 'All' },
];
const SHIFT_NAME: Record<ShiftKey, string> = { am: 'AM', pm: 'PM', night: 'Night' };
const FILTER_STORAGE_KEY = 'schedule-shift-filter';
const ORDER_STORAGE_KEY = 'schedule-employee-order';
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
/** How long to wait for a second letter of a two-letter code (B → BB). */
const CODE_WAIT_MS = 800;

export default function MonthGrid() {
  const [searchParams, setSearchParams] = useSearchParams();
  const qp = searchParams.get('month');
  const month = qp && MONTH_RE.test(qp) ? qp : format(new Date(), 'yyyy-MM');
  const currentDate = useMemo(() => new Date(`${month}-01T00:00:00`), [month]);
  const setMonth = (d: Date) => setSearchParams({ month: format(d, 'yyyy-MM') }, { replace: true });
  const qc = useQueryClient();

  const { data: assignments = [] } = useSchedule(month);
  const { data: shifts = [] } = useShifts();
  const { data: rawEmployees = [] } = useEmployees();
  const { data: timeOff = [] } = useTimeOff({ month });
  const { data: warnings = [] } = useWarnings(month);
  const { data: stationsData = [] } = useStations();
  const { data: markers = [] } = useMarkers(month);
  const { data: settingsData } = useSettings();
  const mltAloneWeekend = settingsData?.settings.mlt_alone_weekend_hema_chem;
  const { data: posts, isFetched: postsLoaded } = usePosts(month);
  const updateStation = useUpdateStation();
  const swapAssignments = useSwapAssignments(month);
  const edits = useGridEdits(month);

  const employees = useMemo(() => rawEmployees.filter(e => e.is_active !== 0), [rawEmployees]);
  const empById = useMemo(() => new Map(employees.map(e => [e.id, e])), [employees]);
  const dates = useMemo(() => monthDates(month), [month]);
  const todayStr = format(new Date(), 'yyyy-MM-dd');

  const stationStyleMap = useMemo(() => buildStationStyleMap(stationsData), [stationsData]);
  const getStationDisplay = useCallback((name: string): StationDisplay =>
    stationStyleMap[name] ?? getStationStyle(name, stationsData), [stationStyleMap, stationsData]);

  // ── Shift filter (default AM), remembered between visits ──
  const [shiftFilter, setShiftFilterState] = useState<ShiftFilter>(() => {
    const saved = localStorage.getItem(FILTER_STORAGE_KEY);
    return saved === 'pm' || saved === 'night' || saved === 'all' || saved === 'am' ? saved : 'am';
  });
  const setShiftFilter = (f: ShiftFilter) => { setShiftFilterState(f); localStorage.setItem(FILTER_STORAGE_KEY, f); };
  const visibleShiftNames = useMemo(
    () => new Set((shiftFilter === 'all' ? ['am', 'pm', 'night'] as ShiftKey[] : [shiftFilter]).map(k => SHIFT_NAME[k])),
    [shiftFilter],
  );
  /** Coverage band, suggestions and new assignments use this shift ("All" → AM). */
  const bandShift: ShiftKey = shiftFilter === 'all' ? 'am' : shiftFilter;
  const bandShiftRow = shifts.find(s => s.name.toLowerCase() === bandShift);

  // ── Row order (drag to reorder within a band), persisted ──
  const [customOrder, setCustomOrder] = useState<Record<string, number[]>>(() => {
    try { return JSON.parse(localStorage.getItem(ORDER_STORAGE_KEY) ?? '{}'); } catch { return {}; }
  });

  // ── Grouping + view model ──
  const guestIds = useMemo(() => {
    if (shiftFilter === 'all') return [];
    const ids = new Set<number>();
    for (const a of assignments) {
      const e = empById.get(a.employee_id);
      if (e && e.default_shift !== shiftFilter && a.shift_name.toLowerCase() === shiftFilter) ids.add(e.id);
    }
    return [...ids];
  }, [assignments, empById, shiftFilter]);
  const bands = useMemo(() => groupRoster(employees, shiftFilter, { customOrder, guestIds }), [employees, shiftFilter, customOrder, guestIds]);
  const model = useMemo(() => buildRosterModel({
    bands, dates, assignments, timeOff, shifts, stations: stationsData, getStationDisplay, visibleShiftNames,
  }), [bands, dates, assignments, timeOff, shifts, stationsData, getStationDisplay, visibleShiftNames]);
  const flatRows = useMemo(() => model.flatMap(b => b.rows), [model]);

  const slots = useMemo(() => markerSlots(dates, markers), [dates, markers]);
  const coverage = useMemo(() => coverageBand({
    dates, stations: stationsData, assignments, people: employees, timeOff, shift: bandShift, shiftId: bandShiftRow?.id, mltAloneWeekend,
  }), [dates, stationsData, assignments, employees, timeOff, bandShift, bandShiftRow, mltAloneWeekend]);

  const assignmentIndex = useMemo(() => new Map(assignments.map(a => [`${a.employee_id}|${a.date}`, a])), [assignments]);
  const timeOffIndex = useMemo(() => new Map(timeOff.map(t => [`${t.employee_id}|${t.date}`, t])), [timeOff]);
  const leaveConflicts = useMemo(() => leaveConflictKeys(assignments, timeOff), [assignments, timeOff]);
  const isLeaveConflict = useCallback((a: { employee_id: number; date: string }) => leaveConflicts.has(`${a.employee_id}-${a.date}`), [leaveConflicts]);
  const leaveName = (t?: TimeOffEntry) => (t?.leave_type ? LEAVE_LABEL[t.leave_type] ?? 'PTO' : 'PTO');
  const codeOfAssignment = useCallback((a: ScheduleAssignment) =>
    a.station_name ? getStationDisplay(a.station_name).code : SHIFT_CHIP[a.shift_name]?.code ?? a.shift_name, [getStationDisplay]);

  // ── Issue cards ──
  const mixRows = useMemo(() => model.flatMap(b => b.rows).filter(r => !r.guest && r.mix).map(r => ({ name: r.employee.name, result: r.mix! })), [model]);
  const cards = useMemo(() => buildIssueCards({
    warnings, filter: shiftFilter, stations: stationsData, people: employees,
    codeOf: name => getStationDisplay(name).code,
    coverage,
    fixContext: date => (bandShiftRow ? {
      date, shift: bandShift, shiftId: bandShiftRow.id, stations: stationsData, assignments, people: employees, timeOff,
    } : null),
    assignmentFor: (name, date) => {
      const e = employees.find(x => x.name === name);
      const a = e ? assignmentIndex.get(`${e.id}|${date}`) : undefined;
      return a ? { id: a.id, where: codeOfAssignment(a) } : null;
    },
    leaveFor: (name, date) => {
      const e = employees.find(x => x.name === name);
      return e ? leaveName(timeOffIndex.get(`${e.id}|${date}`)) : null;
    },
    mix: mixRows,
  }), [warnings, shiftFilter, stationsData, employees, getStationDisplay, coverage, bandShiftRow, bandShift, assignments, timeOff, assignmentIndex, codeOfAssignment, timeOffIndex, mixRows]);
  const counts = useMemo(() => bucketWarnings(warnings, stationsData, shiftFilter, employees).counts, [warnings, stationsData, shiftFilter, employees]);
  const reviewCount = counts.warn + mixRows.filter(m => m.result.off).length;
  const latestPost = posts?.[0] ?? null;

  // ── Modals ──
  const [editingStation, setEditingStation] = useState<Station | null>(null);
  const [actionsModal, setActionsModal] = useState<{ assignment: ScheduleAssignment; employee: Employee } | null>(null);
  const [assignModal, setAssignModal] = useState<{ date: string; shift: Shift; employee: Employee } | null>(null);
  const [conflictModal, setConflictModal] = useState<{ assignment: ScheduleAssignment; employee: Employee } | null>(null);
  const [dayModal, setDayModal] = useState<{ date: string; shift: string } | null>(null);
  const [employeeDetail, setEmployeeDetail] = useState<number | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const modalOpen = !!(actionsModal || assignModal || conflictModal || dayModal || employeeDetail !== null || editingStation);

  // ── Focus (roving tabindex) ──
  const [focus, setFocus] = useState<FocusCell | null>(null);
  const tableWrap = useRef<HTMLDivElement>(null);
  const focusDom = useCallback((f: FocusCell) => {
    requestAnimationFrame(() => {
      const row = flatRows.find(r => r.employee.id === f.empId && r.guest === f.guest);
      const el = row && tableWrap.current?.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(row.key)}"] td[data-cell="${f.date}"]`);
      el?.focus();
    });
  }, [flatRows]);
  const moveFocus = useCallback((f: FocusCell) => { setFocus(f); focusDom(f); }, [focusDom]);
  const returnFocus = useCallback(() => { if (focus) focusDom(focus); }, [focus, focusDom]);

  const homeShiftFor = useCallback((emp: Employee, guest: boolean): Shift | undefined => {
    const key = guest || emp.default_shift === 'floater' ? bandShift : emp.default_shift;
    return shifts.find(s => s.name.toLowerCase() === key) ?? shifts[0];
  }, [bandShift, shifts]);

  const activateCell = useCallback((f: FocusCell) => {
    setFocus(f);
    const emp = empById.get(f.empId);
    if (!emp) return;
    const a = assignmentIndex.get(`${emp.id}|${f.date}`);
    const t = timeOffIndex.get(`${emp.id}|${f.date}`);
    if (a && isLeaveConflict(a)) { setConflictModal({ assignment: a, employee: emp }); return; }
    if (a) { setActionsModal({ assignment: a, employee: emp }); return; }
    if (t && isFullDayLeave(t)) {
      toast(`${emp.name} is on ${leaveName(t)} ${formatDayLabel(f.date)}. Remove the time off on the Employees page to schedule them.`);
      return;
    }
    const shift = homeShiftFor(emp, f.guest);
    if (shift) setAssignModal({ date: f.date, shift, employee: emp });
  }, [empById, assignmentIndex, timeOffIndex, isLeaveConflict, homeShiftFor]);

  // ── Edits ──
  const whatOf = (a: ScheduleAssignment) => `${a.shift_name}${a.station_name ? ` ${codeOfAssignment(a)}` : ''}`;
  const removeAssignment = (a: ScheduleAssignment, emp: Employee) => {
    setActionsModal(null);
    setConflictModal(null);
    void edits.remove(emp, a, whatOf(a));
  };

  /** Typed station code on a cell: move the assignment there, or assign the person there. */
  const applyCode = async (f: FocusCell, code: string) => {
    const emp = empById.get(f.empId);
    const station = stationForCode(code, stationsData, s => getStationDisplay(s.name).code);
    if (!emp || !station) { toast.error(`No station has the code ${code}`); return; }
    const day = formatDayLabel(f.date);
    const t = timeOffIndex.get(`${emp.id}|${f.date}`);
    const a = assignmentIndex.get(`${emp.id}|${f.date}`);
    const elig = stationEligibilityFor(emp, stationsData, station.id);
    if (!elig?.eligible) {
      toast.error(`${emp.name} can't work ${station.name}${elig ? ` (${elig.reasons.join(', ')})` : ''}.`);
      return;
    }
    if (a) {
      if (a.station_id === station.id) { toast(`${emp.name} is already on ${code} ${day}.`); return; }
      if (a.locked) { toast(`${emp.name}'s ${day} is locked. Press L to unlock it first.`); return; }
      await edits.move(emp, a, station.id, `Moved ${emp.name} ${codeOfAssignment(a)}→${code} · ${day}`);
      return;
    }
    if (t && isFullDayLeave(t)) { toast.error(`${emp.name} is on ${leaveName(t)} ${day}.`); return; }
    const shift = homeShiftFor(emp, f.guest);
    if (!shift) return;
    const av = employeeAvailability(emp, f.date, timeOff, assignments, { stations: stationsData });
    const data = { employee_id: emp.id, shift_id: shift.id, date: f.date, station_id: station.id };
    if (!av.available && !av.overridable) { toast.error(av.blocks.map(b => b.sentence).join(' ')); return; }
    if (!av.available) {
      toast(tt => (
        <span className="flex items-center gap-3 text-sm">
          <span>{av.blocks.map(b => b.sentence).join(' ')}</span>
          <button className="font-semibold hover:underline shrink-0 min-h-[32px] text-[#1f4fd6]" onClick={() => { toast.dismiss(tt.id); void edits.create(emp, data, `${shift.name} ${code}`, true); }}>
            Assign anyway
          </button>
        </span>
      ), { duration: 8000 });
      return;
    }
    await edits.create(emp, data, `${shift.name} ${code}`);
  };

  const codes = useMemo(() => keyboardCodes(stationsData, s => getStationDisplay(s.name).code), [stationsData, getStationDisplay]);
  const typed = useRef<{ text: string; timer: number | null }>({ text: '', timer: null });
  const clearTyped = () => { if (typed.current.timer) window.clearTimeout(typed.current.timer); typed.current = { text: '', timer: null }; };

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    if (!(e.target instanceof HTMLElement) || !e.target.matches('td[data-cell]')) return;
    const key = gridKey(e, codes);
    if (!key) return;
    const f = focus;
    if (!f) return;
    e.preventDefault();
    const rowIdx = Math.max(0, flatRows.findIndex(r => r.employee.id === f.empId && r.guest === f.guest));
    const colIdx = Math.max(0, dates.indexOf(f.date));
    const at = (r: number, c: number): FocusCell => {
      const row = flatRows[Math.min(flatRows.length - 1, Math.max(0, r))];
      return { empId: row.employee.id, guest: row.guest, date: dates[Math.min(dates.length - 1, Math.max(0, c))] };
    };
    const emp = empById.get(f.empId);
    const a = emp ? assignmentIndex.get(`${emp.id}|${f.date}`) : undefined;
    if (key.type !== 'char') clearTyped();
    switch (key.type) {
      case 'move': moveFocus(at(rowIdx + key.dRow, colIdx + key.dCol)); break;
      case 'home': moveFocus(at(rowIdx, 0)); break;
      case 'end': moveFocus(at(rowIdx, dates.length - 1)); break;
      case 'open': activateCell(f); break;
      case 'undo': edits.undo(); break;
      case 'escape': break;
      case 'lock':
        if (!emp || !a) toast('Nothing to lock — this day is empty.');
        else void edits.setLocked(emp, a, !a.locked);
        break;
      case 'delete':
        if (!emp || !a) break;
        if (a.locked) toast(`${emp.name}'s ${formatDayLabel(a.date)} is locked. Press L to unlock it first.`);
        else void edits.remove(emp, a, whatOf(a));
        break;
      case 'char': {
        const commit = (code: string) => {
          clearTyped();
          void applyCode(f, code).then(() => moveFocus(at(rowIdx, colIdx + 1)));
        };
        let text = typed.current.text + key.char;
        let m = matchStationCode(text, codes);
        if (!m.exact && !m.pending && typed.current.text) { text = key.char; m = matchStationCode(text, codes); }
        if (typed.current.timer) window.clearTimeout(typed.current.timer);
        if (m.exact && !m.pending) { commit(m.exact); break; }
        if (m.pending) {
          const exact = m.exact;
          typed.current = { text, timer: window.setTimeout(() => (exact ? commit(exact) : clearTyped()), CODE_WAIT_MS) };
          break;
        }
        clearTyped();
        toast(`No station code “${text}”. Codes: ${codes.join(', ')}.`);
        break;
      }
    }
  };

  // Ctrl+Z anywhere on the page (outside inputs and dialogs) undoes the last grid change.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || modalOpen) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || t.closest('td[data-cell]'))) return;
      e.preventDefault();
      edits.undo();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [edits, modalOpen]);

  // ── Fixes from the issue cards ──
  const applyFix = (card: IssueCard, fix: FixSuggestion) => {
    const code = (id: number | null) => (id == null ? 'off' : getStationDisplay(stationsData.find(s => s.id === id)?.name ?? '').code);
    const label = fixText(fix, code);
    const shift = bandShiftRow;
    if (!card.date || !shift) return;
    const date = card.date;
    void edits.applySteps(label, fix.moves.map(m => ({
      run: async () => {
        if (m.assignment_id !== undefined) {
          const id = m.assignment_id;
          const back = m.from_station_id;
          await updateAssignment(id, { station_id: m.to_station_id });
          return async () => { await updateAssignment(id, { station_id: back }); };
        }
        const created = await createAssignment({ employee_id: m.employee_id, shift_id: shift.id, date, station_id: m.to_station_id });
        return () => deleteAssignment(created.id);
      },
    })));
  };
  const showDay = (card: IssueCard) => {
    if (!card.date) return;
    const emp = card.employeeName ? employees.find(e => e.name === card.employeeName) : undefined;
    const row = flatRows.find(r => r.employee.id === emp?.id) ?? flatRows[0];
    if (row) moveFocus({ empId: row.employee.id, guest: row.guest, date: card.date });
  };

  // ── Drag to reorder (within a band's home shift + role) ──
  const [dragId, setDragId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const sameGroup = useCallback((a?: Employee, b?: Employee) => !!a && !!b && a.default_shift === b.default_shift && a.role === b.role, []);
  const drag = useMemo(() => ({
    overId: dragOverId,
    onStart: (id: number) => setDragId(id),
    onOver: (e: React.DragEvent, id: number) => {
      e.preventDefault();
      if (dragId !== null && dragId !== id && sameGroup(empById.get(dragId), empById.get(id))) setDragOverId(id);
    },
    onDrop: (id: number) => {
      const from = dragId === null ? undefined : empById.get(dragId);
      const to = empById.get(id);
      setDragId(null); setDragOverId(null);
      if (!from || !to || from.id === to.id || !sameGroup(from, to)) return;
      const key = `${from.default_shift}-${from.role}`;
      const order = (bands.flatMap(b => b.rows).filter(r => !r.guest && sameGroup(r.employee, from))).map(r => r.employee.id);
      order.splice(order.indexOf(from.id), 1);
      order.splice(order.indexOf(to.id), 0, from.id);
      const next = { ...customOrder, [key]: order };
      setCustomOrder(next);
      localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(next));
    },
    onEnd: () => { setDragId(null); setDragOverId(null); },
  }), [dragOverId, dragId, empById, sameGroup, bands, customOrder]);

  // ── Day modal issues (parsed warnings by date) ──
  const dayIssues = useMemo(() => {
    const by = new Map<string, DayIssue[]>();
    const names = stationsData.map(s => s.name);
    for (const w of warnings) {
      const p = parseWarning(w, names, employees);
      if (!p?.date) continue;
      if (!by.has(p.date)) by.set(p.date, []);
      by.get(p.date)!.push({ shift: p.shift ? SHIFT_NAME[p.shift] : '', station: p.station ?? '', severity: p.severity, message: p.station ? `${p.station}: ${p.message}` : p.message });
    }
    return by;
  }, [warnings, stationsData, employees]);
  const navigateDay = useCallback((dir: -1 | 1) => {
    setDayModal(m => {
      if (!m) return m;
      const next = addDays(m.date, dir);
      return next.startsWith(month) ? { ...m, date: next } : m;
    });
  }, [month]);
  const closeDay = useCallback(() => setDayModal(null), []);

  // ── Legend: codes in use ──
  const legend = useMemo((): LegendItem[] => {
    const used = new Set<string>();
    for (const b of model) for (const r of b.rows) for (const c of r.cells) {
      const a = c.assignment;
      const k = c.state.kind;
      if (k === 'work' && a?.station_name && !c.crossShift) used.add(`st:${a.station_name}`);
      else if (k === 'work' && a) used.add(`sh:${a.shift_name}`);
      if (k === 'training') { used.add('trn'); if (a?.station_name) used.add(`st:${a.station_name}`); }
      if (k === 'orientation') used.add('orn');
      if ((k === 'leave' || k === 'leave-conflict') && c.state.leaveCode) used.add(`lv:${c.state.leaveCode}`);
      if (k === 'leave-conflict') used.add('conflict');
      if (k === 'partial') used.add('half');
      if (k === 'off') used.add('off');
      if (c.state.locked) used.add('lock');
      if (c.state.manual) used.add('manual');
    }
    const items: LegendItem[] = [];
    for (const s of stationsData) {
      if (!used.has(`st:${s.name}`)) continue;
      const sd = getStationDisplay(s.name);
      items.push({ key: `st:${s.id}`, code: sd.code, label: s.name, swatch: { bg: sd.bg, fg: sd.fg }, onClick: () => setEditingStation(s) });
    }
    for (const [name, chip] of Object.entries(SHIFT_CHIP)) if (used.has(`sh:${name}`)) items.push({ key: `sh:${name}`, code: chip.code, label: `${chip.label} (outside home shift)`, swatch: chip.swatch });
    if (used.has('trn')) items.push({ key: 'trn', code: 'TRN', label: 'Training (not coverage)', swatch: PALETTE.admin, chipStyle: { boxShadow: `inset 0 0 0 1.5px ${PALETTE.admin.fg}` } });
    if (used.has('orn')) items.push({ key: 'orn', code: 'ORN', label: 'Orientation', swatch: PALETTE.admin, chipStyle: { boxShadow: `inset 0 0 0 1.5px ${PALETTE.admin.fg}` } });
    for (const [lt, code] of Object.entries(LEAVE_CODE)) if (used.has(`lv:${code}`)) items.push({ key: `lv:${lt}`, code, label: LEAVE_LABEL[lt], swatch: code === 'LOA' ? LOA_SWATCH : PALETTE.pto });
    if (used.has('conflict')) items.push({ key: 'conflict', code: 'PTO', label: `On leave but still scheduled (${leaveConflicts.size})`, swatch: { bg: UI_COLORS.critical.bg, fg: UI_COLORS.critical.fg }, chipStyle: { boxShadow: `inset 0 0 0 2px ${UI_COLORS.critical.fg}` } });
    if (used.has('half')) items.push({ key: 'half', code: '½', label: 'Partial day off', swatch: PALETTE.pto });
    if (used.has('off')) items.push({ key: 'off', code: 'OFF', label: 'Day off', swatch: PALETTE.off });
    if (used.has('lock')) items.push({ key: 'lock', code: <MarkerLegendCode kind="lock" />, label: 'Locked (kept when regenerating)', swatch: { bg: '#ffffff', fg: '#263241', border: '#d5d9df' } });
    if (used.has('manual')) items.push({ key: 'manual', code: <MarkerLegendCode kind="manual" />, label: 'Edited by hand', swatch: { bg: '#ffffff', fg: '#263241', border: '#d5d9df' } });
    if (slots.some(s => s.attest)) items.push({ key: 'att', code: 'ATT', label: 'Attest weekend', swatch: { bg: '#dfe3f6', fg: '#2c3a8c' } });
    if (slots.some(s => s.flag)) items.push({ key: 'flag', code: '⚑', label: 'Flag', swatch: { bg: '#ffffff', fg: '#1f7a3a', border: '#d5d9df' } });
    if (slots.some(s => s.holiday)) items.push({ key: 'hol', code: '✱', label: 'Holiday', swatch: { bg: '#ffffff', fg: '#2c3a8c', border: '#d5d9df' } });
    items.push({ key: 'wknd', code: '', label: 'Weekend', swatch: { bg: '#eef0f3', fg: '#263241', border: '#b8bec8' } });
    return items;
  }, [model, stationsData, getStationDisplay, leaveConflicts, slots]);

  // ── PDF exports ──
  const runExport = async (kind: 'posted' | 'personal') => {
    setExportMenuOpen(false);
    setExporting(true);
    try {
      let allAssignments: ScheduleAssignment[] = assignments;
      let allTimeOff: TimeOffEntry[] = timeOff;
      const spill = kind === 'posted' ? postedSheetSpillMonth(currentDate) : null;
      if (spill) {
        try {
          const [na, nt] = await Promise.all([
            qc.fetchQuery({ queryKey: ['schedule', spill], queryFn: () => fetchSchedule(spill) }),
            fetchTimeOff({ month: spill }),
          ]);
          allAssignments = [...assignments, ...na];
          allTimeOff = [...timeOff, ...nt];
        } catch { /* next month unavailable — those days print blank */ }
      }
      const input = { month: currentDate, employees, shifts, assignments: allAssignments, timeOff: allTimeOff, getStationDisplay };
      if (kind === 'posted') { exportPostedSchedulePdf(input); toast.success('Posted schedule exported'); }
      else { const n = exportPersonalSchedulesPdf(input); toast.success(`Exported ${n} personal schedule${n === 1 ? '' : 's'}`); }
    } catch (err) {
      console.error('PDF export error:', err);
      toast.error('Failed to export PDF');
    } finally {
      setExporting(false);
    }
  };

  const monthLabel = format(currentDate, 'MMMM yyyy');
  const filterLabel = SHIFT_FILTERS.find(f => f.value === shiftFilter)?.label ?? '';
  const statusTone = counts.critical > 0 ? UI_COLORS.critical : reviewCount > 0 ? UI_COLORS.warning : { bg: '#e7f5ec', fg: '#18502a' };
  const statusText = [
    latestPost ? `Posted v${latestPost.version}` : 'Draft · not posted',
    counts.critical > 0 ? `${counts.critical} critical` : null,
    reviewCount > 0 ? `${reviewCount} to review` : null,
    counts.critical === 0 && reviewCount === 0 && assignments.length > 0 ? 'no issues' : null,
  ].filter(Boolean).join(' · ');

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <h2 className="text-2xl font-bold text-gray-900">Schedule</h2>
          <div className="inline-flex rounded-lg border border-gray-300 bg-white overflow-hidden" role="group" aria-label="Shift">
            {SHIFT_FILTERS.map(f => (
              <button
                key={f.value}
                onClick={() => setShiftFilter(f.value)}
                aria-pressed={shiftFilter === f.value}
                className={`px-3.5 min-h-[44px] text-sm font-semibold ${shiftFilter === f.value ? '' : 'text-gray-700 hover:bg-gray-100'}`}
                style={shiftFilter === f.value ? { backgroundColor: '#fbeeb0', color: '#5c4300' } : undefined}
              >
                {f.label}
              </button>
            ))}
          </div>
          <span className="inline-flex items-center gap-2 px-3 py-2 rounded-full text-[13px] font-semibold" style={{ backgroundColor: statusTone.bg, color: statusTone.fg }}>
            <span aria-hidden="true" className="w-2 h-2 rounded-full" style={{ backgroundColor: statusTone.fg }} />
            {statusText}
          </span>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Link
            to={`/review?month=${month}`}
            className="inline-flex items-center px-4 min-h-[44px] rounded-lg border border-gray-300 bg-white text-sm font-semibold text-gray-900 hover:bg-gray-50"
          >
            Auto-Generate…
          </Link>
          <div className="relative">
            <button
              onClick={() => setExportMenuOpen(o => !o)}
              disabled={exporting}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              className="px-4 min-h-[44px] bg-white border border-gray-300 rounded-lg text-sm font-semibold text-gray-900 hover:bg-gray-50 disabled:opacity-50"
            >
              {exporting ? 'Exporting…' : 'Export PDF ▾'}
            </button>
            {exportMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setExportMenuOpen(false)} />
                <div role="menu" className="absolute right-0 mt-1 z-40 w-72 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
                  <button role="menuitem" onClick={() => runExport('posted')} className="w-full text-left px-3 py-2 min-h-[44px] hover:bg-gray-50">
                    <div className="text-sm font-semibold text-gray-900">Posted schedule</div>
                    <div className="text-xs text-gray-600">One landscape page per role: Supervisors, CLS, MLT</div>
                  </button>
                  <button role="menuitem" onClick={() => runExport('personal')} className="w-full text-left px-3 py-2 min-h-[44px] hover:bg-gray-50 border-t border-gray-100">
                    <div className="text-sm font-semibold text-gray-900">Export personal schedules</div>
                    <div className="text-xs text-gray-600">One portrait page per employee, for emailing</div>
                  </button>
                </div>
              </>
            )}
          </div>
          <Link to="/send" className="inline-flex items-center px-4 min-h-[44px] rounded-lg text-sm font-semibold text-white hover:opacity-90" style={{ backgroundColor: UI_COLORS.primary }}>
            Post &amp; email…
          </Link>
          <div className="flex items-center gap-1 ml-2">
            <button onClick={() => setMonth(subMonths(currentDate, 1))} className="w-11 h-11 bg-white border border-gray-300 rounded-lg text-lg hover:bg-gray-50" aria-label="Previous month">‹</button>
            <span className="text-lg font-bold min-w-[160px] text-center" aria-live="polite">{monthLabel}</span>
            <button onClick={() => setMonth(addMonths(currentDate, 1))} className="w-11 h-11 bg-white border border-gray-300 rounded-lg text-lg hover:bg-gray-50" aria-label="Next month">›</button>
          </div>
        </div>
      </div>

      <IssuesStrip
        cards={cards}
        busy={edits.busy}
        onApplyFix={applyFix}
        onRemoveAssignment={card => {
          const a = assignments.find(x => x.id === card.removeAssignmentId);
          const emp = a ? empById.get(a.employee_id) : undefined;
          if (a && emp) removeAssignment(a, emp);
        }}
        onShowDay={showDay}
      />

      <p id="roster-keys-help" className="text-[12px] text-gray-600 mb-1.5">
        Keyboard: arrows move · Enter opens · type a station code ({codes.join(', ')}) to assign or move · L locks · Delete removes · Ctrl+Z undoes
      </p>
      <div ref={tableWrap}>
        <RosterTable
          label={`${monthLabel} schedule, ${filterLabel} shift`}
          dates={dates}
          todayStr={todayStr}
          markers={slots}
          coverage={coverage}
          coverageLabel={`Coverage · ${SHIFT_NAME[bandShift]}`}
          bands={model}
          focus={focus}
          getStationDisplay={getStationDisplay}
          onFocusCell={setFocus}
          onActivateCell={activateCell}
          onGridKeyDown={onGridKeyDown}
          onDateClick={d => setDayModal({ date: d, shift: SHIFT_NAME[bandShift] })}
          onNameClick={setEmployeeDetail}
          drag={drag}
          emptyMessage={employees.length === 0 ? 'No employees yet. Add some on the Employees page first.' : `No one has ${filterLabel} as their home shift.`}
        />
      </div>

      <MonthFooter legend={legend} latestPost={latestPost} postsLoaded={postsLoaded} />

      {assignments.length > 0 && (
        <HoursSummary monthLabel={monthLabel} dates={dates} bands={model} assignments={assignments} timeOff={timeOff} />
      )}

      {editingStation && (
        <StationStyleEditor
          station={editingStation}
          currentStyle={getStationDisplay(editingStation.name)}
          onSave={(color, abbr) => {
            updateStation.mutate(
              { id: editingStation.id, name: editingStation.name, color, abbr },
              {
                onSuccess: () => { toast.success(`Updated ${editingStation.name} style`); setEditingStation(null); },
                onError: err => toast.error(err.message),
              },
            );
          }}
          onClose={() => setEditingStation(null)}
        />
      )}

      {actionsModal && (() => {
        const { assignment: a, employee: emp } = actionsModal;
        const sameShift = assignments
          .filter(o => o.date === a.date && o.shift_id === a.shift_id && o.id !== a.id)
          .map(o => ({ assignment: o, employee: empById.get(o.employee_id)! }))
          .filter(x => x.employee);
        const close = () => { setActionsModal(null); returnFocus(); };
        return (
          <AssignmentActionsModal
            assignment={a}
            employee={emp}
            sameShiftAssignments={sameShift}
            stations={stationsData}
            getStationDisplay={getStationDisplay}
            onChangeStation={stationId => {
              if (stationId == null) {
                void updateAssignment(a.id, { station_id: null }).then(() => {
                  qc.invalidateQueries({ queryKey: ['schedule', month] });
                  qc.invalidateQueries({ queryKey: ['warnings', month] });
                }, err => toast.error(err.message));
                close();
                return;
              }
              const st = stationsData.find(s => s.id === stationId);
              void edits.move(emp, a, stationId, `Moved ${emp.name} ${codeOfAssignment(a)}→${st ? getStationDisplay(st.name).code : '?'} · ${formatDayLabel(a.date)}`)
                .then(ok => { if (ok) close(); });
            }}
            onSwap={otherId => {
              swapAssignments.mutate({ a: a.id, b: otherId }, {
                onSuccess: () => { toast.success('Stations swapped'); close(); },
                onError: err => toast.error(err.message),
              });
            }}
            onRemove={() => { removeAssignment(a, emp); returnFocus(); }}
            onClose={close}
          />
        );
      })()}

      {assignModal && (
        <AssignmentModal
          date={assignModal.date}
          shift={assignModal.shift}
          month={month}
          preselectedEmployee={assignModal.employee}
          onClose={() => { setAssignModal(null); returnFocus(); }}
        />
      )}

      {conflictModal && (
        <LeaveConflictModal
          assignment={conflictModal.assignment}
          employee={conflictModal.employee}
          leave={leaveName(timeOffIndex.get(`${conflictModal.employee.id}|${conflictModal.assignment.date}`))}
          where={codeOfAssignment(conflictModal.assignment)}
          removing={edits.busy}
          onRemove={() => { removeAssignment(conflictModal.assignment, conflictModal.employee); returnFocus(); }}
          onOther={() => { setActionsModal(conflictModal); setConflictModal(null); }}
          onClose={() => { setConflictModal(null); returnFocus(); }}
        />
      )}

      {dayModal && (
        <CoverageDayModal
          date={dayModal.date}
          shift={dayModal.shift}
          issues={dayIssues.get(dayModal.date) ?? []}
          assignments={assignments}
          employees={employees}
          timeOff={timeOff}
          isLeaveConflict={isLeaveConflict}
          getStationDisplay={getStationDisplay}
          stationOrder={stationsData.map(s => s.name)}
          removing={edits.busy}
          onRemove={removeAssignment}
          onNavigate={navigateDay}
          onShift={s => setDayModal(m => (m ? { ...m, shift: s } : m))}
          onClose={closeDay}
        />
      )}

      {employeeDetail !== null && empById.get(employeeDetail) && (
        <EmployeeDetailModal
          employee={empById.get(employeeDetail)!}
          assignments={assignments}
          monthLabel={monthLabel}
          getStationDisplay={getStationDisplay}
          onClose={() => setEmployeeDetail(null)}
        />
      )}
    </div>
  );
}
