import React, { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, getDay, addMonths, subMonths, addDays as addDaysFns, subDays } from 'date-fns';
import { useSchedule, useShifts, useWarnings, useDeleteAssignment, useUpdateAssignment, useSwapAssignments, useGenerateSchedule } from '../../hooks/useSchedule';
import { useEmployees } from '../../hooks/useEmployees';
import { useTimeOff } from '../../hooks/useTimeOff';
import { useStations, useUpdateStation } from '../../hooks/useStations';
import { createAssignment, fetchSchedule } from '../../api/schedules';
import { fetchTimeOff } from '../../api/timeOff';
import AssignmentModal from './AssignmentModal';
import AssignmentActionsModal from './AssignmentActionsModal';
import StationStyleEditor from './StationStyleEditor';
import { weekendDaysWorked } from '../../utils/weekends';
import type { Shift, ScheduleAssignment, Employee, Station, TimeOffEntry } from '../../types';
import {
  buildStationStyleMap, getStationStyle, chipStyle, benchShares, isAdminStation,
  PALETTE, UI_COLORS, type StationDisplay, type Swatch,
} from '../../utils/stationStyles';
import { exportPostedSchedulePdf, exportPersonalSchedulesPdf, postedSheetSpillMonth } from '../../utils/schedulePdf';
import toast from 'react-hot-toast';

type ShiftFilter = 'am' | 'pm' | 'night' | 'all';
type ShiftKey = 'am' | 'pm' | 'night';

const SHIFT_FILTERS: { value: ShiftFilter; label: string }[] = [
  { value: 'am', label: 'AM' },
  { value: 'pm', label: 'PM' },
  { value: 'night', label: 'Night' },
  { value: 'all', label: 'All' },
];

/** Shift name (as stored on assignments) for each shift key. */
const SHIFT_NAME: Record<ShiftKey, string> = { am: 'AM', pm: 'PM', night: 'Night' };

/** Chip for a shift when there is no station (or when working outside the home shift). */
const SHIFT_CHIP: Record<string, { code: string; swatch: Swatch }> = {
  AM: { code: 'AM', swatch: PALETTE.admin },
  PM: { code: 'PM', swatch: PALETTE.pm },
  Night: { code: 'N', swatch: PALETTE.night },
};

const FILTER_STORAGE_KEY = 'schedule-shift-filter';

/** Day column width (px). 31 days + name column fit at 1280px wide. */
const DAY_COL_W = 28;
const NAME_COL_W = 132;

function Chip({ swatch, label, title }: { swatch: Swatch; label: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center justify-center h-[22px] w-[26px] rounded text-[12px] font-bold leading-none tracking-tighter whitespace-nowrap overflow-hidden"
      style={chipStyle(swatch)}
    >
      {label}
    </span>
  );
}

function severityOf(w: string): 'critical' | 'warn' | 'info' | 'suggestion' {
  if (w.startsWith('CRITICAL:') || w.startsWith('SCHEDULE ERROR:')) return 'critical';
  if (w.startsWith('INFO:')) return 'info';
  if (w.startsWith('SUGGESTION:')) return 'suggestion';
  return 'warn';
}

/** Station mix flag: actual share this many points (or more) away from the target is red. */
const MIX_FLAG_POINTS = 10;

export default function MonthGrid() {
  const [currentDate, setCurrentDate] = useState(new Date());
  const month = format(currentDate, 'yyyy-MM');
  const qc = useQueryClient();

  const { data: assignments = [] } = useSchedule(month);
  const { data: shifts = [] } = useShifts();
  const { data: rawEmployees = [] } = useEmployees();
  const { data: timeOff = [] } = useTimeOff({ month });
  const { data: liveWarnings = [] } = useWarnings(month);
  const { data: stationsData = [] } = useStations();
  const updateStation = useUpdateStation();
  const deleteAssignment = useDeleteAssignment(month);
  const updateAssignment = useUpdateAssignment(month);
  const swapAssignments = useSwapAssignments(month);
  const generateSchedule = useGenerateSchedule(month);

  const stationStyleMap = React.useMemo(() => buildStationStyleMap(stationsData), [stationsData]);
  const getStationDisplay = React.useCallback((name: string): StationDisplay => {
    if (stationStyleMap[name]) return stationStyleMap[name];
    return getStationStyle(name, stationsData);
  }, [stationStyleMap, stationsData]);

  const [editingStation, setEditingStation] = useState<Station | null>(null);
  const [actionsModal, setActionsModal] = useState<{ assignment: ScheduleAssignment; employee: Employee } | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Shift filter (default AM), remembered between visits
  const [shiftFilter, setShiftFilterState] = useState<ShiftFilter>(() => {
    const saved = localStorage.getItem(FILTER_STORAGE_KEY);
    return saved === 'pm' || saved === 'night' || saved === 'all' || saved === 'am' ? saved : 'am';
  });
  const setShiftFilter = (f: ShiftFilter) => {
    setShiftFilterState(f);
    localStorage.setItem(FILTER_STORAGE_KEY, f);
  };
  const visibleShiftKeys: ShiftKey[] = shiftFilter === 'all' ? ['am', 'pm', 'night'] : [shiftFilter];
  const visibleShiftNames = new Set(visibleShiftKeys.map(k => SHIFT_NAME[k]));

  // Sort employees: shift → role (Admin → CLS → MLT) → custom order (or alphabetical)
  const SHIFT_ORDER: Record<string, number> = { am: 0, pm: 1, night: 2, floater: 3 };
  const ROLE_ORDER: Record<string, number> = { admin: 0, cls: 1, mlt: 2 };

  // Custom sort order persisted in localStorage per shift+role group
  const [customOrder, setCustomOrder] = useState<Record<string, number[]>>(() => {
    try {
      return JSON.parse(localStorage.getItem('schedule-employee-order') ?? '{}');
    } catch { return {}; }
  });
  const saveCustomOrder = (order: Record<string, number[]>) => {
    setCustomOrder(order);
    localStorage.setItem('schedule-employee-order', JSON.stringify(order));
  };

  const employees = [...rawEmployees].sort((a, b) => {
    const shiftDiff = (SHIFT_ORDER[a.default_shift] ?? 9) - (SHIFT_ORDER[b.default_shift] ?? 9);
    if (shiftDiff !== 0) return shiftDiff;
    const roleDiff = (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9);
    if (roleDiff !== 0) return roleDiff;
    // Custom order within role group, fallback to alphabetical
    const groupKey = `${a.default_shift}-${a.role}`;
    const order = customOrder[groupKey];
    if (order) {
      const ai = order.indexOf(a.id);
      const bi = order.indexOf(b.id);
      if (ai >= 0 && bi >= 0) return ai - bi;
      if (ai >= 0) return -1;
      if (bi >= 0) return 1;
    }
    return a.name.localeCompare(b.name);
  });

  // Floaters only appear in the "All" view (they have no home shift section).
  const visibleEmployees = employees.filter(e =>
    shiftFilter === 'all' || e.default_shift === shiftFilter);

  // Drag state for reordering within role groups
  const [dragEmpId, setDragEmpId] = useState<number | null>(null);
  const [dragOverEmpId, setDragOverEmpId] = useState<number | null>(null);

  const handleDragStart = (empId: number) => setDragEmpId(empId);
  const handleDragOver = (e: React.DragEvent, empId: number) => {
    e.preventDefault();
    if (dragEmpId === null || dragEmpId === empId) return;
    const dragEmp = employees.find(e => e.id === dragEmpId);
    const overEmp = employees.find(e => e.id === empId);
    if (!dragEmp || !overEmp) return;
    // Only allow drag within same shift+role group
    if (dragEmp.default_shift !== overEmp.default_shift || dragEmp.role !== overEmp.role) return;
    setDragOverEmpId(empId);
  };
  const handleDrop = (empId: number) => {
    if (dragEmpId === null || dragEmpId === empId) { setDragEmpId(null); setDragOverEmpId(null); return; }
    const dragEmp = employees.find(e => e.id === dragEmpId);
    const overEmp = employees.find(e => e.id === empId);
    if (!dragEmp || !overEmp || dragEmp.default_shift !== overEmp.default_shift || dragEmp.role !== overEmp.role) {
      setDragEmpId(null); setDragOverEmpId(null); return;
    }
    const groupKey = `${dragEmp.default_shift}-${dragEmp.role}`;
    const groupEmps = employees.filter(e => e.default_shift === dragEmp.default_shift && e.role === dragEmp.role);
    const currentOrder = groupEmps.map(e => e.id);
    const fromIdx = currentOrder.indexOf(dragEmpId);
    const toIdx = currentOrder.indexOf(empId);
    currentOrder.splice(fromIdx, 1);
    currentOrder.splice(toIdx, 0, dragEmpId);
    saveCustomOrder({ ...customOrder, [groupKey]: currentOrder });
    setDragEmpId(null);
    setDragOverEmpId(null);
  };

  const [modal, setModal] = useState<{ date: string; shift: Shift; employee?: Employee } | null>(null);
  const [showWarnings, setShowWarnings] = useState(true);
  const [coverageModal, setCoverageModal] = useState<{ date: string; shift: string } | null>(null);
  const [employeeDetail, setEmployeeDetail] = useState<number | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    confirmColor?: string;
    onConfirm: () => void;
  } | null>(null);
  const warnings = liveWarnings;

  // Arrow key navigation for coverage modal
  const navigateCoverageDay = useCallback((direction: 'prev' | 'next') => {
    if (!coverageModal) return;
    const current = new Date(coverageModal.date + 'T00:00:00');
    const newDate = direction === 'next' ? addDaysFns(current, 1) : subDays(current, 1);
    const newDateStr = format(newDate, 'yyyy-MM-dd');
    // Stay within the current month
    const monthStart = format(startOfMonth(currentDate), 'yyyy-MM-dd');
    const monthEnd = format(endOfMonth(currentDate), 'yyyy-MM-dd');
    if (newDateStr >= monthStart && newDateStr <= monthEnd) {
      setCoverageModal({ date: newDateStr, shift: coverageModal.shift });
    }
  }, [coverageModal, currentDate]);

  useEffect(() => {
    if (!coverageModal) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); navigateCoverageDay('prev'); }
      if (e.key === 'ArrowRight') { e.preventDefault(); navigateCoverageDay('next'); }
      if (e.key === 'Escape') { setCoverageModal(null); setEmployeeDetail(null); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [coverageModal, navigateCoverageDay]);

  const start = startOfMonth(currentDate);
  const end = endOfMonth(currentDate);
  const days = eachDayOfInterval({ start, end });
  const monthIsScheduled = assignments.length > 0;

  // Index: employee_id -> date -> assignment
  const assignmentIndex = new Map<string, ScheduleAssignment>();
  for (const a of assignments) {
    assignmentIndex.set(`${a.employee_id}-${a.date}`, a);
  }

  // Index: employee_id -> date -> off_type
  const timeOffIndex = new Map<number, Map<string, string>>();
  for (const t of timeOff) {
    if (!timeOffIndex.has(t.employee_id)) timeOffIndex.set(t.employee_id, new Map());
    timeOffIndex.get(t.employee_id)!.set(t.date, t.off_type);
  }

  // Index: date -> list of coverage issues (parsed from warnings)
  const stationNames = stationsData.map(s => s.name);
  const coverageByDate = new Map<string, { shift: string; station: string; severity: 'critical' | 'warn' | 'info' | 'suggestion'; message: string }[]>();
  for (const w of warnings) {
    const dateMatch = w.match(/(\d{4}-\d{2}-\d{2})/);
    if (!dateMatch) continue;
    const date = dateMatch[1];

    // Determine shift from warning text
    const shiftMatch = w.match(/\((\w+)\)\s*$/) || w.match(/\b(AM|PM|Night)\b\s+shift/i);
    const shift = shiftMatch ? shiftMatch[1] : '';

    // Determine station
    let station = '';
    for (const sn of stationNames) {
      if (w.includes(sn)) { station = sn; break; }
    }

    // Simplified message
    const msg = w
      .replace(/^(CRITICAL|SCHEDULE ERROR|PIVOTAL|SUGGESTION|INFO): /, '')
      .replace(/on\s+\d{4}-\d{2}-\d{2}/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!coverageByDate.has(date)) coverageByDate.set(date, []);
    coverageByDate.get(date)!.push({ shift, station, severity: severityOf(w), message: msg });
  }

  // Cross-shift index: employees assigned to a shift different from their default
  // Maps target shift group (lowercase) -> list of { employee, cross-shift assignments for that group }
  const crossShiftByGroup = new Map<string, { emp: Employee; assignments: ScheduleAssignment[] }[]>();
  for (const emp of employees) {
    if (emp.default_shift === 'floater') continue;
    const crossAssignments = assignments.filter(a => {
      if (a.employee_id !== emp.id) return false;
      const assignedShift = a.shift_name.toLowerCase();
      return assignedShift !== emp.default_shift;
    });
    if (crossAssignments.length === 0) continue;
    // Group by target shift
    const byShift = new Map<string, ScheduleAssignment[]>();
    for (const a of crossAssignments) {
      const s = a.shift_name.toLowerCase();
      if (!byShift.has(s)) byShift.set(s, []);
      byShift.get(s)!.push(a);
    }
    for (const [shiftGroup, shiftAssignments] of byShift) {
      if (!crossShiftByGroup.has(shiftGroup)) crossShiftByGroup.set(shiftGroup, []);
      crossShiftByGroup.get(shiftGroup)!.push({ emp, assignments: shiftAssignments });
    }
  }

  const handleCellClick = (emp: Employee, dateStr: string) => {
    const key = `${emp.id}-${dateStr}`;
    const existing = assignmentIndex.get(key);

    if (existing) {
      setActionsModal({ assignment: existing, employee: emp });
      return;
    }

    // Find the shift to assign based on employee's default
    const shiftName = emp.default_shift === 'floater' ? null : emp.default_shift;
    const shift = shiftName
      ? shifts.find((s) => s.name.toLowerCase() === shiftName)
      : null;

    if (shift) {
      setModal({ date: dateStr, shift, employee: emp });
    } else {
      // Floater — show modal to pick shift
      setModal({ date: dateStr, shift: shifts[0], employee: emp });
    }
  };

  // ── Remove with Undo ──
  const removeAssignment = (a: ScheduleAssignment, emp: Employee) => {
    const snapshot = { employee_id: a.employee_id, shift_id: a.shift_id, date: a.date, station_id: a.station_id ?? null };
    const what = `${emp.name} · ${a.shift_name}${a.station_name ? ` ${a.station_name}` : ''} · ${format(new Date(a.date + 'T00:00:00'), 'EEE M/d')}`;
    deleteAssignment.mutate(a.id, {
      onSuccess: () => {
        setActionsModal(null);
        toast((t) => (
          <span className="flex items-center gap-3 text-sm">
            <span>Removed {what}</span>
            <button
              className="font-semibold hover:underline shrink-0"
              style={{ color: UI_COLORS.primary }}
              onClick={() => {
                toast.dismiss(t.id);
                createAssignment({ ...snapshot, force: true })
                  .then(() => {
                    qc.invalidateQueries({ queryKey: ['schedule'] });
                    qc.invalidateQueries({ queryKey: ['warnings'] });
                    toast.success('Assignment restored');
                  })
                  .catch((err: Error) => toast.error(`Could not restore: ${err.message}`));
              }}
            >
              Undo
            </button>
          </span>
        ), { duration: 8000 });
      },
      onError: (err) => toast.error(err.message),
    });
  };

  // ── PDF exports ──
  const runExport = async (kind: 'posted' | 'personal') => {
    setExportMenuOpen(false);
    setExporting(true);
    try {
      let allAssignments: ScheduleAssignment[] = assignments;
      let allTimeOff: TimeOffEntry[] = timeOff;
      const spill = kind === 'posted' ? postedSheetSpillMonth(currentDate) : null;
      if (spill) {
        // The posted sheet runs to the end of the last week, into next month.
        try {
          const [nextAssignments, nextTimeOff] = await Promise.all([
            qc.fetchQuery({ queryKey: ['schedule', spill], queryFn: () => fetchSchedule(spill) }),
            fetchTimeOff({ month: spill }),
          ]);
          allAssignments = [...assignments, ...nextAssignments];
          allTimeOff = [...timeOff, ...nextTimeOff];
        } catch {
          // Next month unavailable — those days print blank.
        }
      }
      const input = {
        month: currentDate,
        employees: employees.filter(e => e.is_active !== 0),
        shifts,
        assignments: allAssignments,
        timeOff: allTimeOff,
        getStationDisplay,
      };
      if (kind === 'posted') {
        exportPostedSchedulePdf(input);
        toast.success('Posted schedule exported');
      } else {
        const n = exportPersonalSchedulesPdf(input);
        toast.success(`Exported ${n} personal schedule${n === 1 ? '' : 's'}`);
      }
    } catch (err) {
      console.error('PDF export error:', err);
      toast.error('Failed to export PDF');
    } finally {
      setExporting(false);
    }
  };

  const todayStr = format(new Date(), 'yyyy-MM-dd');

  // Pre-compute warnings grouped by shift for display above the grid
  type ShiftIssue = { severity: 'critical' | 'warn' | 'info' | 'suggestion'; date: string; msg: string; station: string };
  const warningsByShift = (() => {
    const result: Record<ShiftKey, { stationIssues: Map<string, ShiftIssue[]>; noCoverageDates: string[] }> = {
      am: { stationIssues: new Map(), noCoverageDates: [] },
      pm: { stationIssues: new Map(), noCoverageDates: [] },
      night: { stationIssues: new Map(), noCoverageDates: [] },
    };
    const sNames = stationsData.map(s => s.name);

    for (const w of warnings) {
      // "No coverage" warnings
      const noCovrMatch = w.match(/No coverage for (\w+) shift on (\d{4}-\d{2}-\d{2})/);
      if (noCovrMatch) {
        const shift = noCovrMatch[1].toLowerCase() as ShiftKey;
        const dateStr = format(new Date(noCovrMatch[2] + 'T00:00:00'), 'EEE M/d');
        if (result[shift]) result[shift].noCoverageDates.push(dateStr);
        continue;
      }

      // Station-specific warnings
      let matchedStation = '';
      for (const sn of sNames) {
        if (w.includes(sn)) { matchedStation = sn; break; }
      }
      if (!matchedStation) continue;

      const shiftMatch = w.match(/\((\w+)\)\s*$/) || w.match(/\b(AM|PM|Night)\b\s+shift/i);
      const shift = (shiftMatch ? shiftMatch[1].toLowerCase() : '') as ShiftKey;
      if (!result[shift]) continue;

      const clean = w.replace(/^(CRITICAL|SCHEDULE ERROR|PIVOTAL|SUGGESTION|INFO): /, '');
      const dateMatch = clean.match(/(\d{4}-\d{2}-\d{2})/);
      const dateStr = dateMatch ? format(new Date(dateMatch[1] + 'T00:00:00'), 'EEE M/d') : '';
      const msg = clean
        .replace(matchedStation, '')
        .replace(/\s*\(\w+\)\s*$/, '')
        .replace(/on\s+\d{4}-\d{2}-\d{2}/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[—\-–\s]+/, '');

      const map = result[shift].stationIssues;
      if (!map.has(matchedStation)) map.set(matchedStation, []);
      map.get(matchedStation)!.push({ severity: severityOf(w), date: dateStr, msg, station: matchedStation });
    }
    return result;
  })();

  // Issues panel for one shift — criticals first, minimum 12px text
  const renderShiftWarnings = (shiftKey: ShiftKey) => {
    const data = warningsByShift[shiftKey];
    const all = [...data.stationIssues.values()].flat();
    const critCount = data.noCoverageDates.length + all.filter(i => i.severity === 'critical').length;
    const warnCount = all.filter(i => i.severity === 'warn').length;
    const noteCount = all.filter(i => i.severity === 'info' || i.severity === 'suggestion').length;
    if (critCount + warnCount + noteCount === 0) return null;

    const tone = critCount > 0 ? UI_COLORS.critical : warnCount > 0 ? UI_COLORS.warning : { bg: '#f3f4f6', fg: '#374151' };
    const stationCards = [...data.stationIssues.entries()].sort(([, a], [, b]) => {
      const ca = a.filter(i => i.severity === 'critical').length;
      const cb = b.filter(i => i.severity === 'critical').length;
      if (ca !== cb) return cb - ca;
      const wa = a.filter(i => i.severity === 'warn').length;
      const wb = b.filter(i => i.severity === 'warn').length;
      if (wa !== wb) return wb - wa;
      return b.length - a.length;
    });

    const counts = [
      critCount > 0 ? `${critCount} critical` : null,
      warnCount > 0 ? `${warnCount} warning${warnCount !== 1 ? 's' : ''}` : null,
      noteCount > 0 ? `${noteCount} note${noteCount !== 1 ? 's' : ''}` : null,
    ].filter(Boolean).join(' · ');

    return (
      <div key={shiftKey} className="mb-3 border rounded-lg overflow-hidden bg-white" style={{ borderColor: tone.fg + '55' }}>
        <div className="flex items-center justify-between px-3 py-2 border-b" style={{ backgroundColor: tone.bg, color: tone.fg, borderColor: tone.fg + '33' }}>
          <span className="text-sm font-bold flex items-center gap-2">
            <span className="w-5 h-5 rounded-full text-xs font-bold flex items-center justify-center bg-white" style={{ color: tone.fg }} aria-hidden>!</span>
            {SHIFT_NAME[shiftKey]} shift — {counts}
          </span>
          <button onClick={() => setShowWarnings(false)} className="text-[12px] font-medium min-h-[44px] -my-2 px-2 underline-offset-2 hover:underline">Hide issues</button>
        </div>

        {/* No coverage dates (critical) */}
        {data.noCoverageDates.length > 0 && (
          <div className="px-3 py-2 border-b border-gray-100">
            <div className="text-xs font-bold mb-1" style={{ color: UI_COLORS.critical.fg }}>! No staff assigned:</div>
            <div className="flex flex-wrap gap-1">
              {data.noCoverageDates.map(d => (
                <span key={d} className="text-xs px-1.5 py-0.5 rounded font-semibold" style={{ backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg }}>{d}</span>
              ))}
            </div>
          </div>
        )}

        {/* Station cards — stations with criticals first */}
        {stationCards.length > 0 && (
          <div className="p-2 grid grid-cols-2 xl:grid-cols-4 gap-2">
            {stationCards.map(([stationName, issues]) => {
              const sd = getStationDisplay(stationName);
              const criticalIssues = issues.filter(i => i.severity === 'critical');
              const warnIssues = issues.filter(i => i.severity === 'warn');
              const noteIssues = issues.filter(i => i.severity === 'info' || i.severity === 'suggestion');

              // Group notes by message pattern (aggregate dates)
              const notesByMsg = new Map<string, string[]>();
              for (const issue of noteIssues) {
                if (!notesByMsg.has(issue.msg)) notesByMsg.set(issue.msg, []);
                if (issue.date) notesByMsg.get(issue.msg)!.push(issue.date);
              }

              return (
                <div key={stationName} className="border border-gray-200 rounded overflow-hidden">
                  <div className="px-2 py-1 flex items-center justify-between gap-2" style={{ backgroundColor: sd.bg, color: sd.fg }}>
                    <span className="text-xs font-bold truncate">{sd.code} · {stationName}</span>
                    <span className="text-xs font-semibold shrink-0">
                      {criticalIssues.length > 0 && <span style={{ color: UI_COLORS.critical.fg }}>{criticalIssues.length} critical</span>}
                      {criticalIssues.length === 0 && issues.length}
                    </span>
                  </div>
                  <div className="px-2 py-1 max-h-[160px] overflow-y-auto space-y-0.5">
                    {criticalIssues.map((issue, i) => (
                      <div key={`c${i}`} className="flex items-start gap-1 text-xs" style={{ color: UI_COLORS.critical.fg }}>
                        <span className="shrink-0 font-bold">!</span>
                        <span className="font-medium">{issue.date ? `${issue.date}: ` : ''}{issue.msg}</span>
                      </div>
                    ))}
                    {warnIssues.map((issue, i) => (
                      <div key={`w${i}`} className="flex items-start gap-1 text-xs" style={{ color: UI_COLORS.warning.fg }}>
                        <span className="shrink-0 font-bold">~</span>
                        <span>{issue.date ? `${issue.date}: ` : ''}{issue.msg}</span>
                      </div>
                    ))}
                    {[...notesByMsg.entries()].map(([msg, dates]) => (
                      <div key={msg} className="text-xs text-gray-600 mt-0.5">
                        <div className="flex items-start gap-1">
                          <span className="shrink-0">·</span>
                          <span>{msg} <span className="text-gray-500">({dates.length}d)</span></span>
                        </div>
                        <div className="flex flex-wrap gap-0.5 ml-3 mt-0.5">
                          {dates.slice(0, 6).map(d => (
                            <span key={d} className="bg-gray-100 text-gray-700 text-xs px-1 rounded">{d}</span>
                          ))}
                          {dates.length > 6 && <span className="text-xs text-gray-500">+{dates.length - 6} more</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  /** Code chip + tooltip for one employee/day. Returns null content for empty days. */
  const renderCellContent = (emp: Employee, dateStr: string, isWknd: boolean): { content: React.ReactNode; title: string } => {
    const assignment = assignmentIndex.get(`${emp.id}-${dateStr}`);
    const offType = timeOffIndex.get(emp.id)?.get(dateStr);

    if (offType === 'full') {
      return { content: <Chip swatch={PALETTE.pto} label="PTO" />, title: `${emp.name} — PTO (full day)` };
    }
    if (offType === 'custom' && assignment) {
      const station = assignment.station_name ? getStationDisplay(assignment.station_name) : null;
      return {
        content: <Chip swatch={PALETTE.pto} label={`${station ? station.code : ''}½`} />,
        title: `${emp.name} — partial PTO + ${assignment.shift_name}${assignment.station_name ? ` @ ${assignment.station_name}` : ''} (click to change, swap or remove)`,
      };
    }
    if (offType === 'custom') {
      return { content: <Chip swatch={PALETTE.pto} label="½" />, title: `${emp.name} — partial PTO` };
    }
    if (assignment) {
      const isCrossShift = emp.default_shift !== 'floater' && assignment.shift_name.toLowerCase() !== emp.default_shift;
      const shiftChip = SHIFT_CHIP[assignment.shift_name];
      const station = assignment.station_name ? getStationDisplay(assignment.station_name) : null;
      const actionHint = ' (click to change station, swap or remove)';
      const where = `${assignment.shift_name}${assignment.station_name ? ` @ ${assignment.station_name}` : ''}`;

      // Moved to cover a same-role coworker's partial PTO? (MLT covers MLT, CLS/admin covers CLS)
      const homeStationName = emp.role === 'admin' ? 'Admin' : emp.stations?.[0]?.name ?? null;
      const isAtHomeStation = homeStationName === assignment.station_name;
      const hasSameRolePTOCoworker = assignment.station_id != null && assignments.some(other => {
        if (other.id === assignment.id || other.date !== dateStr || other.station_id !== assignment.station_id) return false;
        if (timeOffIndex.get(other.employee_id)?.get(dateStr) !== 'custom') return false;
        const otherEmp = employees.find(e => e.id === other.employee_id);
        if (!otherEmp) return false;
        if (otherEmp.role === 'mlt') return emp.role === 'mlt';
        return emp.role === 'cls' || emp.role === 'admin';
      });
      const isCovering = hasSameRolePTOCoworker && !isAtHomeStation;

      if (isCrossShift && shiftChip) {
        return {
          content: <Chip swatch={shiftChip.swatch} label={shiftChip.code} />,
          title: `${emp.name} — working ${where} (normally ${emp.default_shift.toUpperCase()})${actionHint}`,
        };
      }
      if (station && isCovering && homeStationName) {
        return {
          content: <Chip swatch={{ bg: station.bg, fg: station.fg }} label={`${station.code}*`} />,
          title: `${emp.name} — ${where}, covers 2nd half (home: ${homeStationName})${actionHint}`,
        };
      }
      if (station) {
        return { content: <Chip swatch={{ bg: station.bg, fg: station.fg }} label={station.code} />, title: `${emp.name} — ${where}${actionHint}` };
      }
      if (shiftChip) {
        return { content: <Chip swatch={shiftChip.swatch} label={shiftChip.code} />, title: `${emp.name} — ${where} (no station)${actionHint}` };
      }
      return { content: <span className="text-[12px] font-semibold">{assignment.shift_name.charAt(0)}</span>, title: `${emp.name} — ${where}${actionHint}` };
    }
    // Not scheduled: weekday off for full/part-time staff once the month is scheduled
    if (monthIsScheduled && !isWknd && emp.employment_type !== 'per-diem') {
      return { content: <Chip swatch={PALETTE.off} label="OFF" />, title: `${emp.name} — day off. Click to assign.` };
    }
    return { content: null, title: `Assign ${emp.name} on ${format(new Date(dateStr + 'T00:00:00'), 'EEE M/d')}` };
  };

  const dayColClass = (day: Date) => {
    const dow = getDay(day);
    const isWknd = dow === 0 || dow === 6;
    return `${isWknd ? 'bg-[#eef0f3]' : ''} ${dow === 6 ? 'border-l-2 border-l-[#b8bec8]' : ''} ${dow === 0 ? 'border-r-2 border-r-[#b8bec8]' : ''}`;
  };

  const ROLE_LABEL: Record<string, string> = { admin: 'Supervisors', cls: 'CLS', mlt: 'MLT' };
  const groupLabelOf = (shift: string) => shift === 'am' ? 'AM' : shift === 'pm' ? 'PM' : shift.charAt(0).toUpperCase() + shift.slice(1);

  const issuesForHeader = (dStr: string) =>
    (coverageByDate.get(dStr) ?? []).filter(i => visibleShiftNames.has(i.shift));

  const legendItems: { key: string; swatch: Swatch; code: string; label: string }[] = [
    { key: 'pm', swatch: PALETTE.pm, code: 'PM', label: 'PM shift' },
    { key: 'n', swatch: PALETTE.night, code: 'N', label: 'Night' },
    { key: 'pto', swatch: PALETTE.pto, code: 'PTO', label: 'PTO' },
    { key: 'half', swatch: PALETTE.pto, code: '½', label: 'Partial day' },
    { key: 'off', swatch: PALETTE.off, code: 'OFF', label: 'Day off' },
  ];

  return (
    <div>
      <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
        <div className="flex items-center gap-4">
          <h2 className="text-2xl font-bold text-gray-900">Schedule</h2>
          {/* Shift filter */}
          <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5" role="group" aria-label="Shift filter">
            {SHIFT_FILTERS.map(f => (
              <button
                key={f.value}
                onClick={() => setShiftFilter(f.value)}
                aria-pressed={shiftFilter === f.value}
                className={`px-3 min-h-[44px] rounded-md text-sm font-semibold transition-colors ${
                  shiftFilter === f.value ? 'text-white' : 'text-gray-700 hover:bg-gray-100'
                }`}
                style={shiftFilter === f.value ? { backgroundColor: UI_COLORS.primary } : undefined}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <button
              onClick={() => setExportMenuOpen(o => !o)}
              disabled={exporting}
              aria-haspopup="menu"
              aria-expanded={exportMenuOpen}
              className="px-3 min-h-[44px] bg-white border border-gray-300 rounded text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
            >
              {exporting ? 'Exporting…' : 'Export PDF ▾'}
            </button>
            {exportMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setExportMenuOpen(false)} />
                <div role="menu" className="absolute right-0 mt-1 z-40 w-72 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
                  <button role="menuitem" onClick={() => runExport('posted')} className="w-full text-left px-3 py-2 hover:bg-gray-50">
                    <div className="text-sm font-semibold text-gray-900">Posted schedule</div>
                    <div className="text-xs text-gray-600">One landscape page per role: Supervisors, CLS, MLT</div>
                  </button>
                  <button role="menuitem" onClick={() => runExport('personal')} className="w-full text-left px-3 py-2 hover:bg-gray-50 border-t border-gray-100">
                    <div className="text-sm font-semibold text-gray-900">Export personal schedules</div>
                    <div className="text-xs text-gray-600">One portrait page per employee, for emailing</div>
                  </button>
                </div>
              </>
            )}
          </div>
          <button
            onClick={() => {
              setConfirmDialog({
                title: 'Auto-Generate Schedule',
                message: `Generate schedule for ${format(currentDate, 'MMMM yyyy')}? This will remove all existing assignments for this month, including any manual or forced assignments.`,
                confirmLabel: 'Generate',
                onConfirm: () => {
                  setConfirmDialog(null);
                  generateSchedule.mutate({ clear: true }, {
                    onSuccess: (data) => {
                      toast.success(`Generated ${data.inserted} assignments`);
                      setShowWarnings(true);
                    },
                    onError: (err) => toast.error(err.message),
                  });
                },
              });
            }}
            disabled={generateSchedule.isPending}
            className="px-3 min-h-[44px] text-white rounded text-sm font-medium hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: UI_COLORS.primary }}
          >
            {generateSchedule.isPending ? 'Generating...' : 'Auto-Generate'}
          </button>
          <button
            onClick={() => setCurrentDate(subMonths(currentDate, 1))}
            className="px-3 min-h-[44px] bg-white border border-gray-300 rounded text-sm hover:bg-gray-50"
            aria-label="Previous month"
          >
            &larr; Prev
          </button>
          <span className="text-lg font-semibold min-w-[150px] text-center">
            {format(currentDate, 'MMMM yyyy')}
          </span>
          <button
            onClick={() => setCurrentDate(addMonths(currentDate, 1))}
            className="px-3 min-h-[44px] bg-white border border-gray-300 rounded text-sm hover:bg-gray-50"
            aria-label="Next month"
          >
            Next &rarr;
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 mb-3 text-[12px] items-center text-gray-700">
        {stationsData.map(station => {
          const sd = getStationDisplay(station.name);
          return (
            <button
              key={station.id}
              className="flex items-center gap-1.5 hover:underline"
              onClick={() => setEditingStation(station)}
              title={`Click to customize ${station.name}`}
            >
              <Chip swatch={{ bg: sd.bg, fg: sd.fg }} label={sd.code} />
              <span>{station.name}</span>
            </button>
          );
        })}
        <span className="text-gray-300" aria-hidden>|</span>
        {legendItems.map(li => (
          <span key={li.key} className="flex items-center gap-1.5">
            <Chip swatch={li.swatch} label={li.code} />
            <span>{li.label}</span>
          </span>
        ))}
        <span className="flex items-center gap-1.5"><span className="font-bold">*</span> covers 2nd half</span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-[26px] h-[22px] rounded border border-[#b8bec8] bg-[#eef0f3]" aria-hidden /> Weekend
        </span>
      </div>

      {/* Station style editor popover */}
      {editingStation && (
        <StationStyleEditor
          station={editingStation}
          currentStyle={getStationDisplay(editingStation.name)}
          onSave={(color, abbr) => {
            updateStation.mutate(
              { id: editingStation.id, name: editingStation.name, color, abbr },
              {
                onSuccess: () => {
                  toast.success(`Updated ${editingStation.name} style`);
                  setEditingStation(null);
                },
                onError: (err) => toast.error(err.message),
              }
            );
          }}
          onClose={() => setEditingStation(null)}
        />
      )}

      {/* Assignment actions modal (edit/swap/remove) */}
      {actionsModal && (() => {
        const { assignment: a, employee: emp } = actionsModal;
        const sameShift = assignments
          .filter(other =>
            other.date === a.date &&
            other.shift_id === a.shift_id &&
            other.id !== a.id
          )
          .map(other => ({
            assignment: other,
            employee: employees.find(e => e.id === other.employee_id)!,
          }))
          .filter(x => x.employee);
        return (
          <AssignmentActionsModal
            assignment={a}
            employee={emp}
            sameShiftAssignments={sameShift}
            stations={stationsData}
            getStationDisplay={getStationDisplay}
            onChangeStation={(stationId) => {
              updateAssignment.mutate(
                { id: a.id, station_id: stationId },
                {
                  onSuccess: () => {
                    toast.success('Station updated');
                    setActionsModal(null);
                  },
                  onError: (err) => toast.error(err.message),
                }
              );
            }}
            onSwap={(otherId) => {
              swapAssignments.mutate(
                { a: a.id, b: otherId },
                {
                  onSuccess: () => {
                    toast.success('Stations swapped');
                    setActionsModal(null);
                  },
                  onError: (err) => toast.error(err.message),
                }
              );
            }}
            onRemove={() => removeAssignment(a, emp)}
            onClose={() => setActionsModal(null)}
          />
        );
      })()}

      {/* Issues for the visible shift(s) */}
      {showWarnings ? (
        visibleShiftKeys.map(k => renderShiftWarnings(k))
      ) : (
        <button onClick={() => setShowWarnings(true)} className="mb-3 min-h-[44px] text-sm font-medium hover:underline" style={{ color: UI_COLORS.primary }}>
          Show issues
        </button>
      )}

      {/* Roster grid */}
      <div className="bg-white rounded-lg shadow-md border border-gray-200 overflow-auto max-h-[calc(100vh-150px)]">
        <table
          className="text-xs border-separate border-spacing-0 table-fixed w-full"
          style={{ minWidth: NAME_COL_W + DAY_COL_W * days.length }}
        >
          <colgroup>
            <col style={{ width: NAME_COL_W }} />
            {days.map(d => <col key={d.toISOString()} style={{ width: DAY_COL_W }} />)}
          </colgroup>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 top-0 z-30 bg-gray-100 border-r-2 border-b-2 border-gray-300 px-3 py-1 text-left text-sm font-bold text-gray-800"
              >
                Employee
              </th>
              {days.map((day) => {
                const dStr = format(day, 'yyyy-MM-dd');
                const dIsWknd = getDay(day) === 0 || getDay(day) === 6;
                const dIsToday = dStr === todayStr;
                const dIssues = issuesForHeader(dStr);
                const dHasCrit = dIssues.some(i => i.severity === 'critical');
                const dHasWarn = !dHasCrit && dIssues.some(i => i.severity === 'warn');
                const tone = dHasCrit ? UI_COLORS.critical : dHasWarn ? UI_COLORS.warning : null;
                const clickShift = shiftFilter !== 'all'
                  ? SHIFT_NAME[shiftFilter]
                  : (dIssues.find(i => i.severity === 'critical')?.shift || dIssues[0]?.shift || 'AM');
                const dTooltip = [
                  format(day, 'EEEE, MMM d') + (dIsToday ? ' (today)' : ''),
                  ...dIssues.filter(i => i.severity === 'critical' || i.severity === 'warn')
                    .map(i => `${i.severity === 'critical' ? '! ' : '~ '}${i.shift}: ${i.message}`),
                  'Click for coverage details',
                ].join('\n');

                return (
                  <th
                    key={dStr}
                    scope="col"
                    title={dTooltip}
                    onClick={() => setCoverageModal({ date: dStr, shift: clickShift })}
                    className={`sticky top-0 z-20 px-0 py-1 text-center border-b-2 border-gray-300 cursor-pointer select-none ${dayColClass(day)} ${
                      tone ? '' : dIsWknd ? '' : 'bg-gray-50'
                    }`}
                    style={{
                      ...(tone ? { backgroundColor: tone.bg, color: tone.fg } : { color: dIsToday ? UI_COLORS.primary : '#374151' }),
                      ...(dIsToday ? { boxShadow: `inset 0 -3px 0 ${UI_COLORS.primary}` } : {}),
                    }}
                  >
                    <div className="leading-tight">
                      <div className="text-[12px] font-semibold">{format(day, 'EEEEEE')}</div>
                      <div className={`text-[13px] ${dIsToday || tone ? 'font-extrabold' : 'font-bold'}`}>{format(day, 'd')}</div>
                      <div className="text-[12px] font-extrabold h-[14px]" aria-label={dHasCrit ? 'critical issue' : dHasWarn ? 'warning' : undefined}>
                        {dHasCrit ? '!' : dHasWarn ? '~' : ''}
                      </div>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleEmployees.map((emp, idx) => {
              const prevShift = idx > 0 ? visibleEmployees[idx - 1].default_shift : null;
              const prevRole = idx > 0 ? visibleEmployees[idx - 1].role : null;
              const showGroupHeader = emp.default_shift !== prevShift;
              const showRoleBanner = showGroupHeader || emp.role !== prevRole;
              const nextShift = idx < visibleEmployees.length - 1 ? visibleEmployees[idx + 1].default_shift : null;
              const isLastInGroup = nextShift !== emp.default_shift;
              return (
                <React.Fragment key={emp.id}>
                  {showGroupHeader && shiftFilter === 'all' && (
                    <tr>
                      <td colSpan={days.length + 1} className="sticky left-0 bg-gray-200 px-3 py-1.5 text-xs font-bold text-gray-700 uppercase tracking-wider border-b border-gray-300">
                        {groupLabelOf(emp.default_shift)} Shift
                      </td>
                    </tr>
                  )}
                  {showRoleBanner && (
                    <tr>
                      <td colSpan={days.length + 1} className="sticky left-0 bg-gray-50 px-3 py-1 text-xs font-bold uppercase tracking-wider text-gray-600 border-b border-gray-200">
                        {ROLE_LABEL[emp.role] ?? emp.role.toUpperCase()}
                      </td>
                    </tr>
                  )}
                  <tr
                    className={`group ${dragOverEmpId === emp.id ? 'outline-2 outline-offset-[-2px] outline-blue-500' : ''}`}
                    draggable
                    onDragStart={() => handleDragStart(emp.id)}
                    onDragOver={(e) => handleDragOver(e, emp.id)}
                    onDrop={() => handleDrop(emp.id)}
                    onDragEnd={() => { setDragEmpId(null); setDragOverEmpId(null); }}
                  >
                    <td className="sticky left-0 z-10 bg-white group-hover:bg-gray-50 px-2 py-0.5 border-r-2 border-b border-gray-200 border-r-gray-300 font-semibold text-gray-900 whitespace-nowrap text-[13px] overflow-hidden">
                      <div className="flex items-center gap-1.5">
                        <span className="cursor-grab active:cursor-grabbing text-gray-400 hover:text-gray-600 select-none" title="Drag to reorder">&#x2630;</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); setEmployeeDetail(employeeDetail === emp.id ? null : emp.id); }}
                          className="hover:underline text-left font-semibold truncate"
                          title={`${emp.name} · ${emp.role.toUpperCase()} · ${emp.employment_type}`}
                        >
                          {emp.name}
                        </button>
                        {emp.employment_type === 'per-diem' && <span className="text-[12px] font-normal text-gray-500" title="Per diem">pd</span>}
                      </div>
                    </td>
                    {days.map((day) => {
                      const dateStr = format(day, 'yyyy-MM-dd');
                      const dow = getDay(day);
                      const offType = timeOffIndex.get(emp.id)?.get(dateStr);
                      const { content, title } = renderCellContent(emp, dateStr, dow === 0 || dow === 6);
                      return (
                        <td
                          key={dateStr}
                          onClick={() => offType !== 'full' && handleCellClick(emp, dateStr)}
                          className={`text-center p-0 h-[28px] border-b border-gray-200 transition-colors hover:bg-blue-50 ${offType === 'full' ? 'cursor-default' : 'cursor-pointer'} ${dayColClass(day)}`}
                          title={title}
                        >
                          <div className="flex items-center justify-center">{content}</div>
                        </td>
                      );
                    })}
                  </tr>
                  {/* Guest rows: cross-shift employees working in this shift group */}
                  {isLastInGroup && (crossShiftByGroup.get(emp.default_shift) ?? []).map(({ emp: guestEmp, assignments: guestAssignments }) => {
                    const guestIndex = new Map<string, ScheduleAssignment>();
                    for (const a of guestAssignments) guestIndex.set(a.date, a);
                    return (
                      <tr key={`guest-${guestEmp.id}-${emp.default_shift}`}>
                        <td className="sticky left-0 z-10 bg-gray-50 px-2 py-0.5 border-r-2 border-b border-gray-200 border-r-gray-300 text-gray-600 whitespace-nowrap text-[13px] overflow-hidden">
                          <div className="flex items-center gap-1.5" title={`${guestEmp.name} normally works ${guestEmp.default_shift.toUpperCase()}`}>
                            <span className="italic truncate">{guestEmp.name}</span>
                            <span className="text-[12px] text-gray-500 uppercase">{guestEmp.default_shift}</span>
                          </div>
                        </td>
                        {days.map((day) => {
                          const dateStr = format(day, 'yyyy-MM-dd');
                          const ga = guestIndex.get(dateStr);
                          let guestCell: React.ReactNode = null;
                          if (ga) {
                            const station = ga.station_name ? getStationDisplay(ga.station_name) : null;
                            const sc = SHIFT_CHIP[ga.shift_name];
                            guestCell = station
                              ? <Chip swatch={{ bg: station.bg, fg: station.fg }} label={station.code} />
                              : sc ? <Chip swatch={sc.swatch} label={sc.code} /> : null;
                          }
                          return (
                            <td
                              key={dateStr}
                              onClick={() => ga && setActionsModal({ assignment: ga, employee: guestEmp })}
                              className={`text-center p-0 h-[28px] border-b border-gray-200 ${ga ? 'cursor-pointer hover:bg-blue-50' : ''} ${dayColClass(day)}`}
                              title={ga
                                ? `${guestEmp.name} (normally ${guestEmp.default_shift.toUpperCase()}) — ${ga.shift_name}${ga.station_name ? ` @ ${ga.station_name}` : ''} (click to change station, swap or remove)`
                                : ''}
                            >
                              <div className="flex items-center justify-center">{guestCell}</div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </React.Fragment>
              );
            })}
            {visibleEmployees.length === 0 && (
              <tr>
                <td colSpan={days.length + 1} className="px-4 py-8 text-center text-gray-500">
                  {employees.length === 0
                    ? 'No employees yet. Add some on the Employees page first.'
                    : `No one has ${SHIFT_FILTERS.find(f => f.value === shiftFilter)?.label} as their default shift.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Employee Hours & Station Summary */}
      {assignments.length > 0 && (
        <div className="mt-4 bg-white rounded-lg shadow-md border border-gray-200 overflow-x-auto">
          <div className="px-4 py-3 border-b border-gray-200 bg-gray-50 flex items-baseline justify-between gap-3 flex-wrap">
            <h3 className="text-sm font-bold text-gray-800">
              Hours & Station Summary — {format(currentDate, 'MMMM yyyy')}
              {shiftFilter !== 'all' && <span className="font-medium text-gray-600"> · {SHIFT_NAME[shiftFilter]} staff</span>}
            </h3>
            <span className="text-xs text-gray-600">
              Stations: actual share of bench days / target from weights (Admin excluded). <span className="font-bold" style={{ color: UI_COLORS.critical.fg }}>Red</span> = {MIX_FLAG_POINTS} or more points off.
            </span>
          </div>
          {(() => {
            // Build Sun-Sat week buckets from the month's days
            const weeks: { label: string; dates: Set<string> }[] = [];
            let currentWeekStart: Date | null = null;
            let currentDates = new Set<string>();

            for (const day of days) {
              const dow = getDay(day);
              if (dow === 0 && currentWeekStart !== null) {
                weeks.push({ label: `${format(currentWeekStart, 'M/d')}–${format(days[days.indexOf(day) - 1], 'M/d')}`, dates: currentDates });
                currentDates = new Set<string>();
                currentWeekStart = day;
              }
              if (currentWeekStart === null) currentWeekStart = day;
              currentDates.add(format(day, 'yyyy-MM-dd'));
            }
            if (currentDates.size > 0 && currentWeekStart) {
              const lastDay = days[days.length - 1];
              weeks.push({ label: `${format(currentWeekStart, 'M/d')}–${format(lastDay, 'M/d')}`, dates: currentDates });
            }

            // Shift group separators
            let lastShift = '';

            return (
              <table className="text-[12px] w-full">
                <thead>
                  <tr className="bg-gray-100 border-b-2 border-gray-300">
                    <th className="text-left px-3 py-2.5 font-bold text-gray-700 sticky left-0 bg-gray-100 z-10">Employee</th>
                    <th className="text-center px-2 py-2.5 font-bold text-gray-700">Target</th>
                    {weeks.map((wk, i) => (
                      <th key={i} className="text-center px-1.5 py-2.5 font-bold text-gray-700 whitespace-nowrap">{wk.label}</th>
                    ))}
                    <th className="text-center px-2 py-2.5 font-bold text-gray-700">Total</th>
                    <th className="text-center px-2 py-2.5 font-bold text-gray-700">PTO</th>
                    <th className="text-center px-2 py-2.5 font-bold text-gray-700 leading-tight" title="Saturdays and Sundays worked this month (days, not weekends)">Wknd days</th>
                    <th className="text-left px-2 py-2.5 font-bold text-gray-700">Stations <span className="font-normal text-gray-600">(actual / target)</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleEmployees.map((emp, empIdx) => {
                    const empAssignments = assignments.filter(a => a.employee_id === emp.id);
                    const empDates = new Set(empAssignments.map(a => a.date));
                    const totalDays = empDates.size;
                    const target = emp.target_hours_week;
                    // Same helper as the personal PDF's "Weekend days worked"
                    const wknd = weekendDaysWorked(empDates);
                    const totalHours = totalDays * 8;
                    const empTimeOffDays = days.filter(d => timeOffIndex.get(emp.id)?.has(format(d, 'yyyy-MM-dd'))).length;

                    // Station mix: actual share of bench days vs target from weights (Admin excluded)
                    const benchCounts = new Map<string, number>();
                    let benchDays = 0;
                    let deskDays = 0;
                    let noStation = 0;
                    for (const a of empAssignments) {
                      if (!a.station_name) { noStation++; continue; }
                      if (getStationDisplay(a.station_name).isAdmin) { deskDays++; continue; }
                      benchDays++;
                      benchCounts.set(a.station_name, (benchCounts.get(a.station_name) ?? 0) + 1);
                    }
                    const prefs = (emp.stations ?? []).filter(s => !isAdminStation(s));
                    const { shares } = benchShares(prefs.map(s => ({ stationId: s.id, name: s.name, abbr: s.abbr, weight: s.weight ?? 50 })));
                    const hasTarget = prefs.length > 0;
                    const stationRows = [
                      ...prefs.map(s => ({ name: s.name, target: shares.get(s.id) ?? 0 })),
                      ...[...benchCounts.keys()].filter(n => !prefs.some(p => p.name === n)).map(n => ({ name: n, target: 0 })),
                    ]
                      .map(r => ({ ...r, actual: benchDays > 0 ? (benchCounts.get(r.name) ?? 0) / benchDays : 0, count: benchCounts.get(r.name) ?? 0 }))
                      .sort((a, b) => b.target - a.target || b.actual - a.actual);

                    const showSep = emp.default_shift !== lastShift;
                    lastShift = emp.default_shift;
                    const isEven = empIdx % 2 === 0;

                    return (
                      <React.Fragment key={emp.id}>
                        {showSep && (
                          <tr className="bg-gray-200">
                            <td colSpan={weeks.length + 6} className="px-4 py-1.5 text-xs font-bold text-gray-600 uppercase tracking-wider border-y border-gray-300">
                              {groupLabelOf(emp.default_shift)} Shift
                            </td>
                          </tr>
                        )}
                        <tr className={`border-b border-gray-100 hover:bg-blue-50/40 transition-colors ${isEven ? 'bg-white' : 'bg-gray-50/60'}`}>
                          <td className={`sticky left-0 z-10 px-3 py-2 font-semibold text-gray-800 ${isEven ? 'bg-white' : 'bg-gray-50'}`}>
                            <div className="flex items-center gap-x-1.5 gap-y-0.5 flex-wrap">
                              <span className="whitespace-nowrap">{emp.name}</span>
                              <span className="text-xs px-1.5 py-0.5 rounded font-medium bg-gray-100 text-gray-700">{emp.role === 'admin' ? 'SUP' : emp.role.toUpperCase()}</span>
                              {emp.employment_type === 'per-diem' && <span className="text-xs text-gray-600 whitespace-nowrap">per diem</span>}
                              {emp.employment_type === 'part-time' && <span className="text-xs text-gray-600 whitespace-nowrap">part-time</span>}
                            </div>
                          </td>
                          <td className="text-center px-2 py-2 text-gray-600 font-medium">{target}h</td>
                          {weeks.map((wk, i) => {
                            const wkDays = [...wk.dates].filter(d => empDates.has(d)).length;
                            const wkHours = wkDays * 8;
                            const over = wkHours > target;
                            const under = wkHours < target && wk.dates.size >= 5;
                            return (
                              <td key={i} className="text-center px-1.5 py-2">
                                <span
                                  className={`font-semibold ${over || under ? 'px-1.5 py-0.5 rounded' : 'text-gray-700'}`}
                                  style={over ? { backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg } : under ? { backgroundColor: UI_COLORS.warning.bg, color: UI_COLORS.warning.fg } : undefined}
                                  title={over ? 'Over target' : under ? 'Under target' : undefined}
                                >
                                  {wkHours}h
                                </span>
                              </td>
                            );
                          })}
                          <td className="text-center px-2 py-2">
                            <span className="font-bold text-gray-800 bg-gray-100 px-2 py-0.5 rounded">{totalHours}h</span>
                          </td>
                          <td className="text-center px-2 py-2">
                            <span className={empTimeOffDays > 0 ? 'font-bold text-gray-900' : 'text-gray-500'}>{empTimeOffDays}</span>
                          </td>
                          <td className="text-center px-2 py-2" title={wknd.count > 0 ? `Weekend days worked: ${wknd.label}` : 'No weekend days'}>
                            <span className={wknd.count > 0 ? 'font-semibold text-gray-900' : 'text-gray-500'}>{wknd.count}</span>
                          </td>
                          {/* Chips wrap — no fixed min width, so the table fits at 1280px */}
                          <td className="px-2 py-2 min-w-[170px]">
                            <div className="flex flex-wrap gap-1">
                              {stationRows.map(r => {
                                const sd = getStationDisplay(r.name);
                                const actualPct = Math.round(r.actual * 100);
                                const targetPct = Math.round(r.target * 100);
                                const off = hasTarget && benchDays > 0 && Math.abs(actualPct - targetPct) >= MIX_FLAG_POINTS;
                                return (
                                  <span
                                    key={r.name}
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded text-[12px] tabular-nums whitespace-nowrap ${off ? 'font-bold ring-1 ring-inset' : 'font-medium'}`}
                                    style={off
                                      ? { backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg, ['--tw-ring-color' as string]: UI_COLORS.critical.fg }
                                      : { backgroundColor: sd.bg, color: sd.fg }}
                                    title={`${r.name}: ${r.count} of ${benchDays} bench day${benchDays !== 1 ? 's' : ''} (${actualPct}%)${hasTarget ? `; target ${targetPct}% from weights` : '; no station weights set'}${off ? ` — ${MIX_FLAG_POINTS} or more points off` : ''}`}
                                  >
                                    {sd.code} {actualPct}%{hasTarget ? ` / ${targetPct}%` : ''}
                                  </span>
                                );
                              })}
                              {deskDays > 0 && (() => {
                                const sd = stationsData.find(s => isAdminStation(s));
                                const st = sd ? getStationDisplay(sd.name) : null;
                                return (
                                  <span
                                    className="inline-flex items-center px-1.5 py-0.5 rounded text-[12px] font-medium"
                                    style={{ backgroundColor: st?.bg ?? PALETTE.admin.bg, color: st?.fg ?? PALETTE.admin.fg }}
                                    title="Admin desk days — not part of the station mix"
                                  >
                                    {st?.code ?? 'AD'} {deskDays}d desk
                                  </span>
                                );
                              })()}
                              {noStation > 0 && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[12px] text-gray-600 border border-gray-300" title="Shifts with no station">
                                  {noStation}d no station
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            );
          })()}
        </div>
      )}

      {modal && (
        <AssignmentModal
          date={modal.date}
          shift={modal.shift}
          month={month}
          preselectedEmployee={modal.employee}
          onClose={() => setModal(null)}
        />
      )}

      {/* Confirm Dialog */}
      {confirmDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setConfirmDialog(null)}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4">
              <h3 className="text-base font-bold text-gray-900">{confirmDialog.title}</h3>
              <p className="text-sm text-gray-600 mt-2 leading-relaxed">{confirmDialog.message}</p>
            </div>
            <div className="px-5 py-3 bg-gray-50 flex justify-end gap-2 border-t border-gray-100">
              <button
                onClick={() => setConfirmDialog(null)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={confirmDialog.onConfirm}
                className={`px-4 py-2 text-sm font-medium text-white rounded-lg hover:opacity-90 ${confirmDialog.confirmColor ?? ''}`}
                style={confirmDialog.confirmColor ? undefined : { backgroundColor: UI_COLORS.primary }}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Coverage Gap Modal */}
      {coverageModal && (() => {
        const { date, shift } = coverageModal;
        const dayDate = new Date(date + 'T00:00:00');
        const issues = (coverageByDate.get(date) ?? [])
          .filter(i => i.shift === shift)
          .sort((a, b) => (a.severity === 'critical' ? 0 : 1) - (b.severity === 'critical' ? 0 : 1));
        const allDayIssues = coverageByDate.get(date) ?? [];
        const hasCrit = issues.some(i => i.severity === 'critical');
        const headerTone = hasCrit ? UI_COLORS.critical : issues.length > 0 ? UI_COLORS.warning : { bg: '#e7f5ec', fg: '#18502a' };

        // Find who's working this shift on this date
        const shiftAssignments = assignments.filter(a => a.date === date && a.shift_name === shift);
        // Find who's off
        const offEmployees = employees.filter(emp => timeOffIndex.get(emp.id)?.has(date));

        return (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => { setCoverageModal(null); setEmployeeDetail(null); }}>
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg mx-4" onClick={e => e.stopPropagation()}>
              {/* Header with day navigation */}
              <div className="px-5 py-3 rounded-t-xl flex items-center justify-between border-b" style={{ backgroundColor: headerTone.bg, color: headerTone.fg }}>
                <button
                  onClick={(e) => { e.stopPropagation(); navigateCoverageDay('prev'); }}
                  className="opacity-70 hover:opacity-100 text-lg font-bold px-1"
                  title="Previous day (Left arrow)"
                  aria-label="Previous day"
                >&#8249;</button>
                <div className="text-center flex-1">
                  <h3 className="font-bold text-base">{shift} Shift — {format(dayDate, 'EEE, MMM d')}</h3>
                  <p className="text-xs">
                    {issues.length > 0
                      ? `${issues.length} issue${issues.length !== 1 ? 's' : ''} on this shift`
                      : `${shiftAssignments.length} staff assigned`
                    }
                  </p>
                </div>
                <button
                  onClick={(e) => { e.stopPropagation(); navigateCoverageDay('next'); }}
                  className="opacity-70 hover:opacity-100 text-lg font-bold px-1"
                  title="Next day (Right arrow)"
                  aria-label="Next day"
                >&#8250;</button>
                <button onClick={() => { setCoverageModal(null); setEmployeeDetail(null); }} className="opacity-70 hover:opacity-100 text-xl font-bold ml-2" aria-label="Close">&times;</button>
              </div>

              <div className="p-5 space-y-4 max-h-[60vh] overflow-y-auto">
                {/* Issues */}
                {issues.length > 0 && (
                  <div>
                    <h4 className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">Issues</h4>
                    <div className="space-y-1.5">
                      {issues.map((issue, i) => {
                        const tone = issue.severity === 'critical' ? UI_COLORS.critical
                          : issue.severity === 'warn' ? UI_COLORS.warning
                          : { bg: '#f3f4f6', fg: '#374151' };
                        return (
                          <div key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg text-sm" style={{ backgroundColor: tone.bg, color: tone.fg }}>
                            <span className="font-bold shrink-0 mt-0.5">{
                              issue.severity === 'critical' ? '!' : issue.severity === 'warn' ? '~' : '\u2139'
                            }</span>
                            <div>
                              <div className="font-medium">{issue.message}</div>
                              {issue.station && <div className="text-xs mt-0.5">Station: {issue.station}</div>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Who's working — grouped by station */}
                <div>
                  <h4 className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">
                    Working {shift} ({shiftAssignments.length})
                  </h4>
                  {shiftAssignments.length > 0 ? (() => {
                    // Group assignments by station
                    const stationGroups = new Map<string, typeof shiftAssignments>();
                    for (const a of shiftAssignments) {
                      const sName = a.station_name || 'Unassigned';
                      if (!stationGroups.has(sName)) stationGroups.set(sName, []);
                      stationGroups.get(sName)!.push(a);
                    }
                    // Sort: real stations first, Admin last
                    const stationOrder = ['Hematology/UA', 'Chemistry', 'Microbiology', 'Blood Bank', 'Admin', 'Unassigned'];
                    const sortedStations = [...stationGroups.keys()].sort((a, b) => {
                      const ai = stationOrder.indexOf(a); const bi = stationOrder.indexOf(b);
                      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
                    });
                    return (
                      <div className="space-y-2">
                        {sortedStations.map(sName => {
                          const group = stationGroups.get(sName)!;
                          const sd = getStationDisplay(sName);
                          return (
                            <div key={sName}>
                              <div className="flex items-center gap-1.5 mb-1">
                                <span className="px-2 py-0.5 rounded text-xs font-bold" style={{ backgroundColor: sd.bg, color: sd.fg }}>
                                  {sd.code}
                                </span>
                                <span className="text-xs font-semibold text-gray-700">{sName}</span>
                                <span className="text-xs text-gray-500">({group.length})</span>
                              </div>
                              <div className="space-y-0.5 pl-1">
                                {(() => {
                                  // Find who has partial PTO in this station group
                                  const partialPTOEmps = group
                                    .filter(a => timeOffIndex.get(a.employee_id)?.get(date) === 'custom')
                                    .map(a => ({ name: a.employee_name, role: employees.find(e => e.id === a.employee_id)?.role }));
                                  return group.map(a => {
                                    const empInfo = employees.find(e => e.id === a.employee_id);
                                    const isPartialPTO = timeOffIndex.get(a.employee_id)?.get(date) === 'custom';
                                    // Role-aware: only show "covers" for same-role partial PTO coworker
                                    const empHome = empInfo?.role === 'admin' ? 'Admin'
                                      : empInfo?.stations?.[0]?.name ?? null;
                                    const sameRolePTONames = partialPTOEmps
                                      .filter(p => {
                                        if (p.role === 'mlt') return empInfo?.role === 'mlt';
                                        return empInfo?.role === 'cls' || empInfo?.role === 'admin';
                                      })
                                      .map(p => p.name);
                                    const isCovering = !isPartialPTO && sameRolePTONames.length > 0
                                      && empHome !== sName;
                                    return (
                                      <div key={a.id} className="flex items-center gap-1.5 px-3 py-1 bg-gray-50 rounded text-sm">
                                        <span className="font-medium text-gray-800">{a.employee_name}</span>
                                        <span className="text-xs px-1.5 py-0.5 rounded-sm font-bold uppercase bg-gray-200 text-gray-700">
                                          {empInfo?.role === 'admin' ? 'SUP' : empInfo?.role ?? '?'}
                                        </span>
                                        {isPartialPTO && (
                                          <span className="text-xs px-1.5 py-0.5 rounded-sm font-bold" style={chipStyle(PALETTE.pto)}>
                                            ½ DAY
                                          </span>
                                        )}
                                        {isCovering && (
                                          <span className="text-xs px-1.5 py-0.5 rounded-sm font-bold" style={{ backgroundColor: UI_COLORS.warning.bg, color: UI_COLORS.warning.fg }}>
                                            covers 2nd half for {sameRolePTONames.join(', ')}
                                          </span>
                                        )}
                                      </div>
                                    );
                                  });
                                })()}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })() : (
                    <p className="text-sm italic px-3" style={{ color: UI_COLORS.critical.fg }}>No one assigned to this shift</p>
                  )}
                </div>

                {/* Who's off */}
                {offEmployees.length > 0 && (
                  <div>
                    <h4 className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">
                      Off / PTO ({offEmployees.length})
                    </h4>
                    <div className="flex flex-wrap gap-1.5">
                      {offEmployees.map(emp => (
                        <span key={emp.id} className="px-2 py-1 rounded text-xs font-medium flex items-center gap-1" style={chipStyle(PALETTE.pto)}>
                          {emp.name}
                          <span className="text-xs font-bold uppercase opacity-80">{emp.role === 'admin' ? 'SUP' : emp.role}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Other shifts summary */}
                {['AM', 'PM', 'Night'].filter(s => s !== shift).map(otherShift => {
                  const otherIssues = allDayIssues.filter(i => i.shift === otherShift);
                  if (otherIssues.length === 0) return null;
                  return (
                    <div key={otherShift} className="pt-2 border-t border-gray-100">
                      <button
                        onClick={() => setCoverageModal({ date, shift: otherShift })}
                        className="text-xs font-medium hover:underline"
                        style={{ color: UI_COLORS.primary }}
                      >
                        {otherShift} shift has {otherIssues.length} issue{otherIssues.length !== 1 ? 's' : ''} &rarr;
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Employee Detail Modal */}
      {employeeDetail !== null && (() => {
        const emp = employees.find(e => e.id === employeeDetail);
        if (!emp) return null;
        const empSchedule = assignments.filter(a => a.employee_id === emp.id);
        const stationCounts: Record<string, number> = {};
        for (const a of empSchedule) {
          const s = a.station_name || 'Unassigned';
          stationCounts[s] = (stationCounts[s] || 0) + 1;
        }
        const sorted = Object.entries(stationCounts).sort(([, a], [, b]) => b - a);
        return (
          <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => setEmployeeDetail(null)}>
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-sm mx-4" onClick={e => e.stopPropagation()}>
              <div className="px-5 py-3 rounded-t-xl border-b border-gray-200 bg-gray-50 flex items-center justify-between">
                <div>
                  <h3 className="text-gray-900 font-bold text-base">{emp.name}</h3>
                  <p className="text-gray-600 text-xs">
                    {empSchedule.length} day{empSchedule.length !== 1 ? 's' : ''} scheduled in {format(new Date(month + '-01T00:00:00'), 'MMMM yyyy')}
                  </p>
                </div>
                <button onClick={() => setEmployeeDetail(null)} className="text-gray-500 hover:text-gray-800 text-xl font-bold" aria-label="Close">&times;</button>
              </div>
              <div className="p-5">
                {sorted.length > 0 ? (
                  <div className="space-y-2">
                    {sorted.map(([station, count]) => {
                      const sd = getStationDisplay(station);
                      const pct = empSchedule.length > 0 ? Math.round(count / empSchedule.length * 100) : 0;
                      return (
                        <div key={station}>
                          <div className="flex items-center gap-2 text-sm">
                            <span className="text-xs font-bold px-2 py-0.5 rounded shrink-0" style={{ backgroundColor: sd.bg, color: sd.fg }}>
                              {sd.code}
                            </span>
                            <span className="text-gray-700 flex-1 font-medium">{station}</span>
                            <span className="font-bold text-gray-900">{count}</span>
                            <span className="text-gray-600 text-xs w-10 text-right">{pct}%</span>
                          </div>
                          <div className="ml-9 mt-0.5">
                            <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                              <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: sd.fg }} />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500 italic">No schedule data for this month</p>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
