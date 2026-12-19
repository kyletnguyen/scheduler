import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, getDay, addMonths, subMonths } from 'date-fns';
import { useUpdateEmployee, useSaveConstraints, useEmployees } from '../../hooks/useEmployees';
import { useStations, useSaveEmployeeStations } from '../../hooks/useStations';
import { useTimeOff, useCreateTimeOff, useDeleteTimeOff, useClearTimeOff } from '../../hooks/useTimeOff';
import { usePTOImpact } from '../../hooks/useSchedule';
import type { Employee, DefaultShift, Station } from '../../types';
import { buildStationStyleMap, isAdminStation } from '../../utils/stationStyles';
import { isValidEmail, emailForApi } from '../../utils/email';
import toast from 'react-hot-toast';

interface Props {
  employee: Employee;
  onClose: () => void;
}

type Tab = 'details' | 'timeoff' | 'rules' | 'stations';

const TABS: { key: Tab; label: string }[] = [
  { key: 'details', label: 'Details' },
  { key: 'timeoff', label: 'Time Off' },
  { key: 'rules', label: 'Rules' },
  { key: 'stations', label: 'Stations' },
];

export default function EmployeeModal({ employee, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('details');
  // Unsaved edits on the current tab (switching tabs or closing discards them)
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<{ label: string; run: () => void } | null>(null);
  const reportDirty = useCallback((d: boolean) => setDirty(d), []);

  /** Run an action that would discard the current tab's edits — ask first if there are any. */
  const guard = (label: string, run: () => void) => {
    if (!dirty) { run(); return; }
    setPending({ label, run });
  };
  const switchTab = (next: Tab) => {
    if (next === tab) return;
    guard(`switch to ${TABS.find(t => t.key === next)?.label}`, () => { setDirty(false); setTab(next); });
  };
  const requestClose = () => guard('close', onClose);
  const currentLabel = TABS.find(t => t.key === tab)?.label ?? '';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={requestClose} />
      <div className="relative bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 pt-5 pb-3">
          <h2 className="text-lg font-bold text-gray-900">{employee.name}</h2>
          <button onClick={requestClose} className="text-gray-500 hover:text-gray-700 text-xl leading-none" aria-label="Close">&times;</button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 px-6 border-b border-gray-200" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => switchTab(t.key)}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px ${
                tab === t.key
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-600 hover:text-gray-800'
              }`}
            >
              {t.label}
              {tab === t.key && dirty && <span className="ml-1" style={{ color: '#7a4a00' }} title="Unsaved changes">•</span>}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {tab === 'details' && <DetailsTab employee={employee} onClose={onClose} onDirtyChange={reportDirty} />}
          {tab === 'timeoff' && <TimeOffTab employee={employee} />}
          {tab === 'rules' && <RulesTab employee={employee} onClose={onClose} onDirtyChange={reportDirty} />}
          {tab === 'stations' && <StationsTab employee={employee} onClose={onClose} onDirtyChange={reportDirty} />}
        </div>

        {/* Unsaved-changes confirmation */}
        {pending && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/70 rounded-xl" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title">
            <div className="bg-white border border-gray-200 rounded-xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden">
              <div className="px-5 py-4">
                <h3 id="unsaved-title" className="text-base font-bold text-gray-900">Discard unsaved changes?</h3>
                <p className="text-sm text-gray-600 mt-2">
                  You have unsaved changes on the {currentLabel} tab. If you {pending.label} now, they will be lost.
                </p>
              </div>
              <div className="px-5 py-3 bg-gray-50 flex justify-end gap-2 border-t border-gray-100">
                <button
                  autoFocus
                  onClick={() => setPending(null)}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
                >
                  Keep editing
                </button>
                <button
                  onClick={() => { const run = pending.run; setPending(null); setDirty(false); run(); }}
                  className="px-4 py-2 text-sm font-medium text-white rounded-lg hover:opacity-90"
                  style={{ backgroundColor: '#b42318' }}
                >
                  Discard changes
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Details Tab ───

const SHIFT_OPTIONS: { value: DefaultShift; label: string; desc: string; color: string; activeColor: string }[] = [
  { value: 'am', label: 'AM', desc: 'Day shift', color: 'border-gray-200 bg-white hover:bg-gray-50', activeColor: 'border-2 border-amber-300 bg-amber-50 text-amber-800 shadow-sm' },
  { value: 'pm', label: 'PM', desc: 'Evening shift', color: 'border-gray-200 bg-white hover:bg-gray-50', activeColor: 'border-2 border-indigo-300 bg-indigo-50 text-indigo-800 shadow-sm' },
  { value: 'night', label: 'Night', desc: 'Overnight', color: 'border-gray-200 bg-white hover:bg-gray-50', activeColor: 'border-2 border-gray-400 bg-gray-100 text-gray-800 shadow-sm' },
  { value: 'floater', label: 'Floater', desc: 'Flexible', color: 'border-gray-200 bg-white hover:bg-gray-50', activeColor: 'border-2 border-teal-300 bg-teal-50 text-teal-800 shadow-sm' },
];

const ROLE_OPTIONS: { value: Employee['role']; label: string; desc: string }[] = [
  { value: 'cls', label: 'CLS', desc: 'Clinical Lab Scientist' },
  { value: 'mlt', label: 'MLT', desc: 'Medical Lab Technician' },
  { value: 'admin', label: 'Admin', desc: 'Administrative' },
];

function DetailsTab({ employee, onClose, onDirtyChange }: { employee: Employee; onClose: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const updateMutation = useUpdateEmployee();
  const [name, setName] = useState(employee.name);
  const [type, setType] = useState(employee.employment_type);
  const [hours, setHours] = useState(employee.target_hours_week);
  const [shift, setShift] = useState<DefaultShift>(employee.default_shift);
  const [role, setRole] = useState<Employee['role']>(employee.role);
  const [email, setEmail] = useState(employee.email ?? '');
  const [emailTouched, setEmailTouched] = useState(false);
  const emailValid = isValidEmail(email);
  const showEmailError = emailTouched && !emailValid;

  const isDirty = name !== employee.name || type !== employee.employment_type || hours !== employee.target_hours_week
    || shift !== employee.default_shift || role !== employee.role || email.trim() !== (employee.email ?? '');
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);

  const handleSave = () => {
    if (!name.trim() || !emailValid) return;
    updateMutation.mutate(
      { id: employee.id, name: name.trim(), employment_type: type, target_hours_week: hours, default_shift: shift, role, email: emailForApi(email) },
      {
        onSuccess: () => { toast.success('Updated'); onDirtyChange?.(false); onClose(); },
        onError: (err) => toast.error(err.message),
      }
    );
  };

  return (
    <div className="space-y-5">
      {/* Name */}
      <div>
        <label className="block text-sm font-semibold text-gray-700 mb-1.5">Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />
      </div>

      {/* Email */}
      <div>
        <label htmlFor="employee-email" className="block text-sm font-semibold text-gray-700 mb-1.5">
          Email <span className="font-normal text-gray-500">(optional)</span>
        </label>
        <input
          id="employee-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onBlur={() => setEmailTouched(true)}
          aria-invalid={showEmailError}
          aria-describedby="employee-email-hint"
          placeholder="name@example.org"
          autoComplete="off"
          className={`w-full border rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:border-transparent ${
            showEmailError ? 'border-[#b42318] focus:ring-[#b42318]' : 'border-gray-300 focus:ring-blue-500'
          }`}
        />
        <p id="employee-email-hint" className={`text-xs mt-1 ${showEmailError ? 'text-[#b42318] font-medium' : 'text-gray-500'}`}>
          {showEmailError ? 'Enter a full address like name@example.org, or leave it blank.' : 'Used to send this person their personal schedule.'}
        </p>
      </div>

      {/* Role */}
      <div>
        <label className="block text-sm font-semibold text-gray-700 mb-1.5">Role</label>
        <div className="grid grid-cols-3 gap-2">
          {ROLE_OPTIONS.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => setRole(r.value)}
              className={`px-3 py-2.5 rounded-lg border text-center transition-all ${
                role === r.value
                  ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-200'
                  : 'border-gray-200 bg-white hover:bg-gray-50'
              }`}
            >
              <div className={`text-sm font-bold ${role === r.value ? 'text-blue-700' : 'text-gray-700'}`}>{r.label}</div>
              <div className="text-[10px] text-gray-400 mt-0.5">{r.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Employment Type + Hours */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-semibold text-gray-700 mb-1.5">Employment</label>
          <select value={type} onChange={(e) => setType(e.target.value as Employee['employment_type'])}
            className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-white">
            <option value="full-time">Full-Time</option>
            <option value="part-time">Part-Time</option>
            <option value="per-diem">Per Diem</option>
          </select>
        </div>
        <div>
          <label className="block text-sm font-semibold text-gray-700 mb-1.5">Target Hrs/Week</label>
          <input type="number" value={hours} onChange={(e) => setHours(Number(e.target.value))}
            min={0} max={80} step={0.5}
            className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent" />
        </div>
      </div>

      {/* Default Shift */}
      <div>
        <label className="block text-sm font-semibold text-gray-700 mb-1.5">Default Shift</label>
        <div className="grid grid-cols-4 gap-2">
          {SHIFT_OPTIONS.map((s) => (
            <button
              key={s.value}
              type="button"
              onClick={() => setShift(s.value)}
              className={`px-2 py-2.5 rounded-lg border text-center transition-all ${
                shift === s.value ? s.activeColor : s.color
              }`}
            >
              <div className={`text-sm font-bold ${shift === s.value ? '' : 'text-gray-600'}`}>{s.label}</div>
              <div className="text-[10px] text-gray-400 mt-0.5">{s.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Save */}
      <div className="pt-2">
        <button onClick={handleSave} disabled={updateMutation.isPending || !name.trim() || !emailValid}
          className="px-5 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed">
          {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
}

// ─── Time Off Tab ───

const OFF_TYPE_COLORS: Record<string, string> = {
  full: 'bg-red-500 text-white',
  custom: 'bg-orange-500 text-white',
};

function TimeOffTab({ employee }: { employee: Employee }) {
  const [currentDate, setCurrentDate] = useState(new Date());
  const [offType, setOffType] = useState<'full' | 'custom'>('full');
  const [customStart, setCustomStart] = useState('09:00');
  const [customEnd, setCustomEnd] = useState('13:00');
  const month = format(currentDate, 'yyyy-MM');

  const { data: timeOff } = useTimeOff({ employee_id: employee.id, month });
  const { data: allMonthTimeOff } = useTimeOff({ month }); // everyone's time off this month
  const { data: allEmployees } = useEmployees();
  const createMutation = useCreateTimeOff();
  const deleteMutation = useDeleteTimeOff();
  const clearMutation = useClearTimeOff();

  // Build "who else is off" index: date -> list of other employee names
  const othersOffByDate = new Map<string, string[]>();
  if (allMonthTimeOff && allEmployees) {
    const empNameMap = new Map(allEmployees.map(e => [e.id, e.name]));
    for (const entry of allMonthTimeOff) {
      if (entry.employee_id === employee.id) continue;
      if (entry.off_type !== 'full') continue;
      const names = othersOffByDate.get(entry.date) ?? [];
      const name = empNameMap.get(entry.employee_id);
      if (name) names.push(name);
      othersOffByDate.set(entry.date, names);
    }
  }

  // Drag-to-select range state
  const [dragStart, setDragStart] = useState<string | null>(null);
  const [dragEnd, setDragEnd] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const timeOffMap = new Map(timeOff?.map((t) => [t.date, t]) ?? []);
  const start = startOfMonth(currentDate);
  const end = endOfMonth(currentDate);
  const days = eachDayOfInterval({ start, end });
  const startPad = getDay(start);

  const fullDayCount = timeOff?.filter(t => t.off_type === 'full').length ?? 0;
  const customCount = timeOff?.filter(t => t.off_type === 'custom').length ?? 0;

  // PTO impact check — only for full-day PTO entries
  const fullDayDates = (timeOff ?? []).filter(t => t.off_type === 'full').map(t => t.date);
  const { data: ptoImpact, isLoading: impactLoading } = usePTOImpact(employee.id, fullDayDates);

  // Get sorted range between two date strings
  const getRange = (a: string, b: string): string[] => {
    const d1 = new Date(a + 'T00:00:00');
    const d2 = new Date(b + 'T00:00:00');
    const from = d1 <= d2 ? d1 : d2;
    const to = d1 <= d2 ? d2 : d1;
    return eachDayOfInterval({ start: from, end: to }).map(d => format(d, 'yyyy-MM-dd'));
  };

  const isInDragRange = (dateStr: string): boolean => {
    if (!dragStart || !dragEnd) return false;
    const range = getRange(dragStart, dragEnd);
    return range.includes(dateStr);
  };

  const handleMouseDown = (dateStr: string) => {
    // If clicking an existing entry, just remove it (single click delete)
    const existing = timeOffMap.get(dateStr);
    if (existing) {
      deleteMutation.mutate(existing.id, { onError: (err) => toast.error(err.message) });
      return;
    }
    setDragStart(dateStr);
    setDragEnd(dateStr);
    setIsDragging(true);
  };

  const handleMouseEnter = (dateStr: string) => {
    if (isDragging) setDragEnd(dateStr);
  };

  const handleMouseUp = () => {
    if (!isDragging || !dragStart || !dragEnd) {
      setIsDragging(false);
      return;
    }
    setIsDragging(false);

    const range = getRange(dragStart, dragEnd);
    // Only add dates that don't already have time off
    const newDates = range.filter(d => !timeOffMap.has(d));
    if (newDates.length > 0) {
      createMutation.mutate(
        {
          employee_id: employee.id, dates: newDates, off_type: offType,
          ...(offType === 'custom' ? { start_time: customStart, end_time: customEnd } : {}),
        },
        { onError: (err) => toast.error(err.message) }
      );
    }
    setDragStart(null);
    setDragEnd(null);
  };

  return (
    <div className="space-y-4">
      {/* PTO Impact Warning */}
      {ptoImpact && ptoImpact.issues.length > 0 && (
        <div className={`rounded-lg border p-3 ${
          ptoImpact.has_critical
            ? 'bg-red-50 border-red-200'
            : 'bg-amber-50 border-amber-200'
        }`}>
          <div className="flex items-start gap-2">
            <span className={`text-lg leading-none mt-0.5 ${ptoImpact.has_critical ? 'text-red-500' : 'text-amber-500'}`}>
              {ptoImpact.has_critical ? '!!' : '!'}
            </span>
            <div className="flex-1 min-w-0">
              <div className={`text-xs font-bold ${ptoImpact.has_critical ? 'text-red-800' : 'text-amber-800'}`}>
                {ptoImpact.has_critical ? 'Critical Coverage Gaps' : 'Scheduling Warnings'}
              </div>
              <p className={`text-[11px] mt-0.5 ${ptoImpact.has_critical ? 'text-red-700' : 'text-amber-700'}`}>
                Approving this PTO will cause {ptoImpact.issues.length} issue{ptoImpact.issues.length !== 1 ? 's' : ''} with the current schedule:
              </p>
              <div className="mt-2 space-y-1 max-h-[120px] overflow-y-auto">
                {ptoImpact.issues.map((issue, i) => (
                  <div key={i} className="flex items-start gap-1.5 text-[11px]">
                    <span className={`w-1.5 h-1.5 rounded-full mt-1 shrink-0 ${
                      issue.severity === 'critical' ? 'bg-red-500' : 'bg-amber-500'
                    }`} />
                    <span className={issue.severity === 'critical' ? 'text-red-700' : 'text-amber-700'}>
                      <span className="font-semibold">{format(new Date(issue.date + 'T00:00:00'), 'EEE M/d')}</span>
                      {' — '}
                      {issue.message}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {impactLoading && fullDayDates.length > 0 && (
        <div className="text-[11px] text-gray-400 flex items-center gap-1.5">
          <span className="inline-block w-3 h-3 border-2 border-gray-300 border-t-transparent rounded-full animate-spin" />
          Checking schedule impact...
        </div>
      )}

    <div className="flex gap-6">
      {/* Left: mode picker + summary */}
      <div className="flex flex-col gap-3 w-[320px] shrink-0">
        {/* Mode toggle card */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-3">
          <span className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block mb-2">Type</span>
          <div className="flex gap-1.5">
            <button onClick={() => setOffType('full')}
              className={`flex-1 text-xs px-3 py-2 rounded-lg font-medium transition-all ${
                offType === 'full'
                  ? 'bg-red-500 text-white shadow-sm'
                  : 'bg-white border border-gray-200 text-gray-500 hover:bg-gray-50'
              }`}>
              Full Day
            </button>
            <button onClick={() => setOffType('custom')}
              className={`flex-1 text-xs px-3 py-2 rounded-lg font-medium transition-all ${
                offType === 'custom'
                  ? 'bg-orange-500 text-white shadow-sm'
                  : 'bg-white border border-gray-200 text-gray-500 hover:bg-gray-50'
              }`}>
              Partial Day
            </button>
          </div>

          {/* Custom hours */}
          {offType === 'custom' && (
            <div className="bg-orange-50 border border-orange-200 rounded-lg p-2.5 mt-2.5">
              <span className="text-[10px] font-semibold text-orange-600 block mb-1.5">Hours off</span>
              <div className="flex items-center gap-1.5">
                <input type="time" value={customStart} onChange={(e) => setCustomStart(e.target.value)}
                  className="border border-orange-200 rounded px-2 py-1.5 text-xs flex-1 bg-white focus:outline-none focus:ring-1 focus:ring-orange-400" />
                <span className="text-[10px] text-orange-400 font-medium">to</span>
                <input type="time" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)}
                  className="border border-orange-200 rounded px-2 py-1.5 text-xs flex-1 bg-white focus:outline-none focus:ring-1 focus:ring-orange-400" />
              </div>
            </div>
          )}
        </div>

        <p className="text-[10px] text-gray-400 leading-snug">
          {offType === 'full'
            ? 'Click or drag across dates to mark full-day PTO. Click a marked date to remove it.'
            : `Click or drag dates to mark off ${customStart}–${customEnd}. Click a marked date to remove.`
          }
        </p>

        {/* Summary */}
        {timeOff && timeOff.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-semibold text-gray-700">
                Scheduled Off
                <span className="text-gray-400 font-normal ml-1">({timeOff.length})</span>
              </span>
              <button
                onClick={() => {
                  if (!confirm(`Clear all ${timeOff.length} entries for ${format(currentDate, 'MMM yyyy')}?`)) return;
                  clearMutation.mutate(
                    { employeeId: employee.id, month },
                    { onSuccess: (r) => toast.success(`Cleared ${r.deleted} entries`), onError: (err) => toast.error(err.message) }
                  );
                }}
                className="text-[10px] text-red-500 hover:text-red-700 font-medium"
              >
                Clear All
              </button>
            </div>

            {/* Counts */}
            <div className="flex gap-3 mb-2 text-[10px]">
              {fullDayCount > 0 && (
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-red-500" />
                  <span className="text-gray-600">{fullDayCount} full</span>
                </span>
              )}
              {customCount > 0 && (
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-orange-500" />
                  <span className="text-gray-600">{customCount} partial</span>
                </span>
              )}
            </div>

            <div className="max-h-[160px] overflow-y-auto space-y-0.5">
              {timeOff.map((t) => (
                <div key={t.id} className="flex items-center gap-1.5 text-xs text-gray-600 group py-0.5">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${OFF_TYPE_COLORS[t.off_type]?.split(' ')[0] ?? 'bg-red-500'}`} />
                  <span className="font-medium">{format(new Date(t.date + 'T00:00:00'), 'EEE, MMM d')}</span>
                  <span className="text-gray-400 text-[10px]">
                    {t.off_type === 'custom' && t.start_time ? `${t.start_time}–${t.end_time}` : 'All day'}
                  </span>
                  <button
                    onClick={() => deleteMutation.mutate(t.id, { onError: (err) => toast.error(err.message) })}
                    className="text-red-400 hover:text-red-600 opacity-0 group-hover:opacity-100 transition-opacity ml-auto"
                  >
                    &times;
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Calendar */}
      <div className="flex-1 max-w-[360px] select-none" onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp}>
        <div className="flex items-center justify-between mb-2">
          <button onClick={() => setCurrentDate(subMonths(currentDate, 1))}
            className="px-2.5 py-1 text-sm hover:bg-gray-100 rounded-lg text-gray-500">&larr;</button>
          <span className="text-sm font-bold text-gray-800">{format(currentDate, 'MMMM yyyy')}</span>
          <button onClick={() => setCurrentDate(addMonths(currentDate, 1))}
            className="px-2.5 py-1 text-sm hover:bg-gray-100 rounded-lg text-gray-500">&rarr;</button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center">
          {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d, i) => (
            <div key={i} className="text-[10px] font-bold text-gray-400 py-1">{d}</div>
          ))}
          {Array.from({ length: startPad }).map((_, i) => <div key={`pad-${i}`} />)}
          {days.map((day) => {
            const dateStr = format(day, 'yyyy-MM-dd');
            const entry = timeOffMap.get(dateStr);
            const isWknd = getDay(day) === 0 || getDay(day) === 6;
            const inRange = isInDragRange(dateStr);
            const othersOff = othersOffByDate.get(dateStr) ?? [];
            const othersTooltip = othersOff.length > 0 ? `\nAlso off: ${othersOff.join(', ')}` : '';
            return (
              <div
                key={dateStr}
                onMouseDown={(e) => { e.preventDefault(); handleMouseDown(dateStr); }}
                onMouseEnter={() => handleMouseEnter(dateStr)}
                title={entry
                  ? `${entry.off_type === 'custom' && entry.start_time ? `Off ${entry.start_time}–${entry.end_time}` : 'Full day off'} — click to remove${othersTooltip}`
                  : othersOff.length > 0 ? `Also off: ${othersOff.join(', ')}` : undefined
                }
                className={`py-2 rounded-lg text-xs font-medium transition-all cursor-pointer relative ${
                  entry
                    ? `${OFF_TYPE_COLORS[entry.off_type] ?? OFF_TYPE_COLORS.full} hover:opacity-70 shadow-sm`
                    : inRange
                      ? offType === 'custom'
                        ? 'bg-orange-200 text-orange-800 ring-1 ring-orange-300'
                        : 'bg-red-200 text-red-800 ring-1 ring-red-300'
                      : isWknd
                        ? 'bg-amber-50 text-gray-600 hover:bg-amber-100'
                        : 'hover:bg-gray-100 text-gray-600'
                }`}
              >
                {format(day, 'd')}
                {othersOff.length > 0 && (
                  <span className={`absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full text-[7px] font-bold flex items-center justify-center ${
                    entry ? 'bg-white text-red-600' : 'bg-amber-400 text-white'
                  }`}>
                    {othersOff.length}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>

    {/* Others off overlap — show when this employee has PTO dates that overlap with others */}
    {(() => {
      if (!timeOff || timeOff.length === 0) return null;
      const myDates = timeOff.filter(t => t.off_type === 'full').map(t => t.date);
      const overlaps = new Map<string, string[]>(); // person -> dates they overlap
      for (const date of myDates) {
        const others = othersOffByDate.get(date) ?? [];
        for (const name of others) {
          if (!overlaps.has(name)) overlaps.set(name, []);
          overlaps.get(name)!.push(date);
        }
      }
      if (overlaps.size === 0) return null;
      return (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mt-1">
          <div className="text-xs font-bold text-amber-800 mb-1.5">Others off on overlapping dates</div>
          <div className="space-y-1">
            {[...overlaps.entries()].sort(([,a],[,b]) => b.length - a.length).map(([name, dates]) => (
              <div key={name} className="flex items-center gap-2 text-[11px]">
                <span className="font-semibold text-amber-700 min-w-[80px]">{name}</span>
                <div className="flex flex-wrap gap-1">
                  {dates.map(d => (
                    <span key={d} className="bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded text-[10px]">
                      {format(new Date(d + 'T00:00:00'), 'M/d')}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    })()}
    </div>
  );
}

// ─── Rules Tab ───

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface RequiredShift {
  date: string;
  shift: string;
}

function RulesTab({ employee, onClose, onDirtyChange }: { employee: Employee; onClose: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const saveMutation = useSaveConstraints();
  const existing = employee.constraints ?? [];

  const [weekendAvail, setWeekendAvail] = useState<string>(
    existing.find((c) => c.rule_type === 'weekend_availability')?.rule_value ?? 'alternating'
  );
  const [weekendGroup, setWeekendGroup] = useState<string>(
    existing.find((c) => c.rule_type === 'weekend_group')?.rule_value ?? 'auto'
  );
  // Weekend off-day pattern
  const existingOffPattern = existing.find((c) => c.rule_type === 'weekend_off_pattern')?.rule_value;
  const parsedOffPattern = (() => {
    if (!existingOffPattern || existingOffPattern === 'auto') return { before: 'auto', after: 'auto' };
    try { return JSON.parse(existingOffPattern); } catch { return { before: 'auto', after: 'auto' }; }
  })();
  const [offBefore, setOffBefore] = useState<string>(parsedOffPattern.before ?? 'auto');
  const [offAfter, setOffAfter] = useState<string>(parsedOffPattern.after ?? 'auto');

  const [blockedDays, setBlockedDays] = useState<Set<string>>(
    new Set(existing.filter((c) => c.rule_type === 'blocked_day').map((c) => c.rule_value))
  );
  const [requiredShifts, setRequiredShifts] = useState<RequiredShift[]>(
    existing
      .filter((c) => c.rule_type === 'required_shift')
      .map((c) => { try { return JSON.parse(c.rule_value) as RequiredShift; } catch { return null; } })
      .filter((v): v is RequiredShift => v !== null)
  );
  const [newReqDate, setNewReqDate] = useState('');
  const [newReqShift, setNewReqShift] = useState('am');

  const toggleDay = (day: string) => {
    const next = new Set(blockedDays);
    if (next.has(day)) next.delete(day); else next.add(day);
    setBlockedDays(next);
  };

  const addRequiredShift = () => {
    if (!newReqDate) return;
    if (requiredShifts.some((r) => r.date === newReqDate)) { toast.error('Date already has a required shift'); return; }
    setRequiredShifts([...requiredShifts, { date: newReqDate, shift: newReqShift }]);
    setNewReqDate('');
  };

  const buildConstraints = () => {
    const constraints: { rule_type: string; rule_value: string }[] = [];
    constraints.push({ rule_type: 'weekend_availability', rule_value: weekendAvail });
    if (weekendAvail === 'alternating') {
      constraints.push({ rule_type: 'weekend_group', rule_value: weekendGroup });
    }
    if (weekendAvail !== 'none' && (offBefore !== 'auto' || offAfter !== 'auto')) {
      constraints.push({ rule_type: 'weekend_off_pattern', rule_value: JSON.stringify({ before: offBefore, after: offAfter }) });
    }
    for (const day of [...blockedDays].sort()) constraints.push({ rule_type: 'blocked_day', rule_value: day });
    for (const req of [...requiredShifts].sort((a, b) => a.date.localeCompare(b.date))) {
      constraints.push({ rule_type: 'required_shift', rule_value: JSON.stringify(req) });
    }
    return constraints;
  };

  // Dirty = current rules differ from what the tab opened with
  const snapshot = JSON.stringify(buildConstraints());
  const [initialSnapshot] = useState(snapshot);
  const isDirty = snapshot !== initialSnapshot;
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);

  const handleSave = () => {
    const constraints = buildConstraints();

    saveMutation.mutate(
      { employeeId: employee.id, constraints },
      {
        onSuccess: () => { toast.success('Rules saved'); onDirtyChange?.(false); onClose(); },
        onError: (err) => toast.error(err.message),
      }
    );
  };

  return (
    <div className="space-y-5">
      {/* Weekends */}
      <div>
        <label className="block text-sm font-semibold text-gray-700 mb-2">Weekend Availability</label>
        <div className="grid grid-cols-2 gap-2">
          {[
            { value: 'all', label: 'All weekends' },
            { value: 'alternating', label: 'Alternating (every other)' },
            { value: 'once_a_month', label: 'Once a month' },
            { value: 'none', label: 'No weekends' },
          ].map((opt) => (
            <label key={opt.value}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                weekendAvail === opt.value ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'
              }`}>
              <input type="radio" name="weekend" value={opt.value}
                checked={weekendAvail === opt.value}
                onChange={() => setWeekendAvail(opt.value)}
                className="text-blue-600" />
              <span className="text-sm text-gray-700">{opt.label}</span>
            </label>
          ))}
        </div>
        {weekendAvail === 'alternating' && (
          <div className="mt-3 pl-1">
            <label className="block text-xs font-medium text-gray-600 mb-1.5">Weekend Group</label>
            <div className="flex gap-2">
              {[
                { value: 'auto', label: 'Auto' },
                { value: 'A', label: 'Group A (1st, 3rd)' },
                { value: 'B', label: 'Group B (2nd, 4th)' },
              ].map((opt) => (
                <label key={opt.value}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer text-xs transition-colors ${
                    weekendGroup === opt.value ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'
                  }`}>
                  <input type="radio" name="weekendGroup" value={opt.value}
                    checked={weekendGroup === opt.value}
                    onChange={() => setWeekendGroup(opt.value)}
                    className="text-blue-600" />
                  <span className="text-gray-700">{opt.label}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        {weekendAvail !== 'none' && (
          <div className="mt-3 pl-1">
            <label className="block text-xs font-medium text-gray-600 mb-1.5">Days Off When Working Weekends</label>
            <div className="flex gap-3">
              <div className="flex-1">
                <span className="block text-[11px] text-gray-500 mb-1">Off-day before weekend</span>
                <select value={offBefore} onChange={(e) => setOffBefore(e.target.value)}
                  className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="auto">Auto (alternates Thu/Fri)</option>
                  <option value="thu">Always Thursday</option>
                  <option value="fri">Always Friday</option>
                </select>
              </div>
              <div className="flex-1">
                <span className="block text-[11px] text-gray-500 mb-1">Off-day after weekend</span>
                <select value={offAfter} onChange={(e) => setOffAfter(e.target.value)}
                  className="w-full border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="auto">Auto (alternates Mon/Tue)</option>
                  <option value="mon">Always Monday</option>
                  <option value="tue">Always Tuesday</option>
                </select>
              </div>
            </div>
            <p className="text-[10px] text-gray-400 mt-1">Choose fixed off-days or let the system alternate each on-weekend</p>
          </div>
        )}
      </div>

      {/* Blocked days */}
      <div>
        <label className="block text-sm font-semibold text-gray-700 mb-2">Never Works On</label>
        <div className="flex gap-2">
          {DAY_NAMES.map((name, idx) => (
            <button key={idx} onClick={() => toggleDay(String(idx))}
              className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                blockedDays.has(String(idx))
                  ? 'bg-red-500 text-white'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}>
              {name}
            </button>
          ))}
        </div>
      </div>

      {/* Required shifts */}
      <div>
        <label className="block text-sm font-semibold text-gray-700 mb-2">Must Work Specific Shift</label>
        <div className="flex gap-2 mb-2">
          <input type="date" value={newReqDate} onChange={(e) => setNewReqDate(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm flex-1 focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <select value={newReqShift} onChange={(e) => setNewReqShift(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            <option value="am">AM</option>
            <option value="pm">PM</option>
            <option value="night">Night</option>
          </select>
          <button onClick={addRequiredShift}
            className="px-3 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700">
            Add
          </button>
        </div>
        {requiredShifts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {requiredShifts.map((req) => (
              <span key={req.date} className="bg-orange-100 text-orange-800 text-xs px-2 py-1 rounded-lg flex items-center gap-1.5">
                {req.date} &rarr; {req.shift.toUpperCase()}
                <button onClick={() => setRequiredShifts(requiredShifts.filter((r) => r.date !== req.date))}
                  className="text-orange-500 hover:text-orange-700">&times;</button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="pt-1">
        <button onClick={handleSave} disabled={saveMutation.isPending}
          className="px-5 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
          {saveMutation.isPending ? 'Saving...' : 'Save Rules'}
        </button>
      </div>
    </div>
  );
}

// ─── Stations Tab ───

// Normalize raw weights so they sum to exactly 100 (rounded ints).
function normalizeToPercents(raw: Map<number, number>): Map<number, number> {
  if (raw.size === 0) return new Map();
  const total = [...raw.values()].reduce((a, b) => a + b, 0);
  if (total === 0) {
    // All zero — split evenly
    const each = Math.floor(100 / raw.size);
    const remainder = 100 - each * raw.size;
    const out = new Map<number, number>();
    let i = 0;
    for (const k of raw.keys()) {
      out.set(k, each + (i < remainder ? 1 : 0));
      i++;
    }
    return out;
  }
  // Scale proportionally, then distribute rounding error
  const scaled: { id: number; exact: number; floor: number }[] = [];
  for (const [id, w] of raw) {
    const exact = (w / total) * 100;
    scaled.push({ id, exact, floor: Math.floor(exact) });
  }
  const floorSum = scaled.reduce((a, b) => a + b.floor, 0);
  let remainder = 100 - floorSum;
  // Give leftover to the largest fractional parts
  scaled.sort((a, b) => (b.exact - b.floor) - (a.exact - a.floor));
  const out = new Map<number, number>();
  for (const item of scaled) {
    out.set(item.id, item.floor + (remainder > 0 ? 1 : 0));
    if (remainder > 0) remainder--;
  }
  return out;
}


/** Individual percentage slider — owns its value during drag to prevent parent re-renders. */
const PercentSlider = React.memo(function PercentSlider({
  stationId,
  stationName,
  bg,
  fg,
  abbr,
  pct,
  sum,
  suffix,
  note,
  disabled,
  onCommit,
}: {
  stationId: number;
  stationName: string;
  bg: string;
  fg: string;
  abbr: string | undefined;
  pct: number;
  /** Total the value is a share of (bench total), or null when not a share (desk weight). */
  sum: number | null;
  suffix: string;
  note?: string;
  disabled: boolean;
  onCommit: (id: number, value: number) => void;
}) {
  // Value while dragging (null = show the committed value from the parent)
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [inputText, setInputText] = useState('');
  const dragging = useRef(false);

  const display = dragValue ?? pct;

  const commitInput = () => {
    const parsed = parseInt(inputText, 10);
    if (!isNaN(parsed)) {
      const clamped = Math.max(0, Math.min(100, parsed));
      onCommit(stationId, clamped);
    }
    setEditing(false);
  };

  return (
    <div className={`rounded-lg border px-4 py-3 ${sum === null ? 'bg-gray-50 border-dashed border-gray-300' : 'bg-white border-gray-200'}`}>
      <div className="flex items-center justify-between mb-2 gap-3">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          {abbr && (
            <span
              className="px-1.5 h-5 rounded text-xs font-bold flex items-center justify-center"
              style={{ backgroundColor: bg, color: fg }}
            >
              {abbr}
            </span>
          )}
          <span className="text-sm font-medium text-gray-800">{stationName}</span>
          {note && <span className="text-xs text-gray-500">{note}</span>}
        </div>
        {sum !== null && !editing && (
          <span className="ml-auto text-xs text-gray-500 tabular-nums whitespace-nowrap" title="Weight ÷ total bench weight">
            {display} / {sum} =
          </span>
        )}
        {editing ? (
          <div className="flex items-center gap-1">
            <input
              type="number"
              min={0}
              max={100}
              autoFocus
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onBlur={commitInput}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitInput();
                if (e.key === 'Escape') setEditing(false);
              }}
              className="w-[52px] text-right text-base font-bold text-gray-800 tabular-nums border border-gray-300 rounded px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-green-400"
            />
            <span className="text-base font-bold text-gray-500">{suffix}</span>
          </div>
        ) : (
          <button
            onClick={() => { setInputText(String(display)); setEditing(true); }}
            className="text-base font-bold text-gray-800 tabular-nums w-[48px] text-right hover:text-green-600 cursor-text"
            title="Click to type a value"
          >
            {display}{suffix}
          </button>
        )}
      </div>
      <input
        type="range"
        min={0}
        max={100}
        value={display}
        onPointerDown={() => { dragging.current = true; }}
        onPointerUp={(e) => {
          dragging.current = false;
          setDragValue(null);
          onCommit(stationId, Number(e.currentTarget.value));
        }}
        onLostPointerCapture={(e) => {
          if (dragging.current) {
            dragging.current = false;
            setDragValue(null);
            onCommit(stationId, Number(e.currentTarget.value));
          }
        }}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (dragging.current) setDragValue(v);
          else onCommit(stationId, v);
        }}
        className="station-slider"
        style={{
          '--track-color': fg,
          '--fill-pct': `${display}%`,
        } as React.CSSProperties}
        disabled={disabled}
      />
    </div>
  );
});

// Redistribute: keep changedId at newValue, scale others proportionally so sum = 100.
function redistribute(current: Map<number, number>, changedId: number, newValue: number): Map<number, number> {
  const clamped = Math.max(0, Math.min(100, Math.round(newValue)));
  if (current.size <= 1) {
    const out = new Map<number, number>();
    out.set(changedId, 100);
    return out;
  }
  const others = [...current.entries()].filter(([id]) => id !== changedId);
  const remaining = 100 - clamped;
  const othersTotal = others.reduce((a, [, v]) => a + v, 0);
  const out = new Map<number, number>();
  out.set(changedId, clamped);
  if (othersTotal === 0) {
    const each = Math.floor(remaining / others.length);
    let leftover = remaining - each * others.length;
    for (const [id] of others) {
      out.set(id, each + (leftover > 0 ? 1 : 0));
      if (leftover > 0) leftover--;
    }
  } else {
    const scaled: { id: number; exact: number; floor: number }[] = others.map(([id, v]) => {
      const exact = (v / othersTotal) * remaining;
      return { id, exact, floor: Math.floor(exact) };
    });
    const floorSum = scaled.reduce((a, b) => a + b.floor, 0);
    let leftover = remaining - floorSum;
    scaled.sort((a, b) => (b.exact - b.floor) - (a.exact - a.floor));
    for (const item of scaled) {
      out.set(item.id, item.floor + (leftover > 0 ? 1 : 0));
      if (leftover > 0) leftover--;
    }
  }
  return out;
}

/** SVG Pie chart — read-only visual showing station distribution */
function StationPieChart({ slices, size = 140 }: {
  slices: { color: string; textColor: string; abbr: string; pct: number }[];
  size?: number;
}) {
  const r = size / 2;
  const ir = r * 0.55; // donut inner radius
  // Start angle of each slice (cumulative, starting at the top)
  const startAngles = slices.map((_, i) =>
    -90 + slices.slice(0, i).reduce((sum, sl) => sum + (sl.pct > 0 ? (sl.pct / 100) * 360 : 0), 0));

  const paths = slices.map((slice, i) => {
    if (slice.pct <= 0) return null;
    const angle = (slice.pct / 100) * 360;
    const startAngle = startAngles[i];
    const endAngle = startAngle + angle;

    // Full circle special case
    if (slice.pct >= 100) {
      return (
        <circle key={i} cx={r} cy={r} r={(r + ir) / 2} fill="none"
          stroke={slice.color} strokeWidth={r - ir} />
      );
    }

    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const x1 = r + r * Math.cos(toRad(startAngle));
    const y1 = r + r * Math.sin(toRad(startAngle));
    const x2 = r + r * Math.cos(toRad(endAngle));
    const y2 = r + r * Math.sin(toRad(endAngle));
    const ix1 = r + ir * Math.cos(toRad(startAngle));
    const iy1 = r + ir * Math.sin(toRad(startAngle));
    const ix2 = r + ir * Math.cos(toRad(endAngle));
    const iy2 = r + ir * Math.sin(toRad(endAngle));
    const large = angle > 180 ? 1 : 0;

    // Label position (midpoint of arc)
    const midAngle = toRad(startAngle + angle / 2);
    const lr = (r + ir) / 2;
    const lx = r + lr * Math.cos(midAngle);
    const ly = r + lr * Math.sin(midAngle);

    return (
      <g key={i}>
        <path
          d={`M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} L ${ix2} ${iy2} A ${ir} ${ir} 0 ${large} 0 ${ix1} ${iy1} Z`}
          fill={slice.color}
          stroke="#ffffff"
          strokeWidth={1.5}
        />
        {angle > 20 && (
          <text x={lx} y={ly} textAnchor="middle" dominantBaseline="central"
            className="text-xs font-bold pointer-events-none" fill={slice.textColor}>
            {slice.abbr}
          </text>
        )}
      </g>
    );
  });

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {/* Empty state ring */}
      <circle cx={r} cy={r} r={(r + ir) / 2} fill="none" stroke="#e5e7eb" strokeWidth={r - ir} />
      {paths}
    </svg>
  );
}

function StationsTab({ employee, onClose, onDirtyChange }: { employee: Employee; onClose: () => void; onDirtyChange?: (dirty: boolean) => void }) {
  const { data: allStations = [] } = useStations();
  const saveMutation = useSaveEmployeeStations();

  const stationStyleMap = useMemo(() => buildStationStyleMap(allStations), [allStations]);

  // Bench percents always sum to 100 — moving one slider redistributes the others.
  // Admin (desk) is NOT part of the bench mix (the engine's target excludes it),
  // so it keeps its own independent weight.
  const initial = useMemo(() => {
    const raw = new Map<number, number>();
    let desk: { id: number; weight: number } | null = null;
    for (const s of employee.stations ?? []) {
      if (isAdminStation(s)) desk = { id: s.id, weight: s.weight ?? 50 };
      else raw.set(s.id, s.weight ?? 50);
    }
    return { percents: normalizeToPercents(raw), desk };
  }, [employee.stations]);

  const [percents, setPercents] = useState<Map<number, number>>(initial.percents);
  const [desk, setDesk] = useState<{ id: number; weight: number } | null>(initial.desk);

  const isDirty = useMemo(() => {
    if (percents.size !== initial.percents.size) return true;
    for (const [id, v] of percents) if (initial.percents.get(id) !== v) return true;
    if ((desk?.id ?? null) !== (initial.desk?.id ?? null)) return true;
    if ((desk?.weight ?? null) !== (initial.desk?.weight ?? null)) return true;
    return false;
  }, [percents, desk, initial]);
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);

  const toggleStation = (station: Station) => {
    if (isAdminStation(station)) {
      setDesk(desk ? null : { id: station.id, weight: initial.desk?.weight ?? 50 });
      return;
    }
    const id = station.id;
    const next = new Map(percents);
    if (next.has(id)) {
      next.delete(id);
      setPercents(normalizeToPercents(next));
    } else {
      const newCount = next.size + 1;
      const newShare = Math.round(100 / newCount);
      next.set(id, 0);
      setPercents(redistribute(next, id, newShare));
    }
  };

  const commitPercent = useCallback((id: number, value: number) => {
    setPercents(prev => redistribute(prev, id, value));
  }, []);

  const commitDesk = useCallback((id: number, value: number) => {
    setDesk({ id, weight: Math.max(0, Math.min(100, Math.round(value))) });
  }, []);

  const handleSave = () => {
    const payload = [...percents.entries()].map(([station_id, weight]) => ({ station_id, weight }));
    if (desk) payload.push({ station_id: desk.id, weight: desk.weight });
    saveMutation.mutate(
      { employeeId: employee.id, stations: payload },
      {
        onSuccess: () => { toast.success('Stations saved'); onDirtyChange?.(false); onClose(); },
        onError: (err) => toast.error(err.message),
      }
    );
  };

  const benchStations = allStations.filter(s => percents.has(s.id));
  const benchSum = [...percents.values()].reduce((a, b) => a + b, 0);
  const deskStation = desk ? allStations.find(s => s.id === desk.id) : undefined;
  const isSupervisor = employee.role === 'admin';
  const selectedCount = benchStations.length + (desk ? 1 : 0);

  // Build pie slices from selected bench stations (DB order)
  const pieSlices = useMemo(() =>
    allStations
      .filter(s => percents.has(s.id))
      .map(s => {
        const style = stationStyleMap[s.name];
        return {
          color: style?.bg ?? '#e4e8ee',
          textColor: style?.fg ?? '#263241',
          abbr: style?.code ?? s.name.charAt(0),
          pct: percents.get(s.id) ?? 0,
        };
      }),
    [percents, allStations, stationStyleMap]
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600">
        Click a station to add it. Drag a slider to adjust — the bench stations auto-balance to keep 100%.
        {' '}Admin (desk) is not part of the bench mix{isSupervisor ? '; set the desk weight separately below.' : '.'}
      </p>

      {/* Station toggle pills */}
      <div className="flex flex-wrap gap-2">
        {allStations.map((station) => {
          const isSelected = isAdminStation(station) ? desk?.id === station.id : percents.has(station.id);
          const style = stationStyleMap[station.name];
          return (
            <button
              key={station.id}
              onClick={() => toggleStation(station)}
              aria-pressed={isSelected}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all border ${
                isSelected
                  ? 'border-transparent shadow-sm'
                  : 'bg-gray-100 border-gray-200 text-gray-600 hover:bg-gray-200'
              }`}
              style={isSelected && style ? { backgroundColor: style.bg, color: style.fg } : undefined}
            >
              {isSelected && style ? `${style.code} · ` : ''}{station.name}
            </button>
          );
        })}
        {allStations.length === 0 && (
          <span className="text-sm text-gray-500">No stations configured yet.</span>
        )}
      </div>

      {/* Pie chart + sliders */}
      {benchStations.length > 0 && (
        <div className="flex gap-5 items-start">
          {/* Pie */}
          <div className="shrink-0 text-center">
            <StationPieChart slices={pieSlices} />
            <div className="text-xs text-gray-600 mt-1">Bench mix</div>
          </div>

          {/* Sliders */}
          <div className="flex-1 space-y-2 min-w-0">
            <div className="flex items-center justify-between text-xs text-gray-600">
              <span>Share of bench days (Admin excluded)</span>
              <span className="tabular-nums">Total <span className="font-semibold text-gray-900">{benchSum}%</span></span>
            </div>
            {benchStations.map((station) => {
              const style = stationStyleMap[station.name];
              return (
                <PercentSlider
                  key={station.id}
                  stationId={station.id}
                  stationName={station.name}
                  bg={style?.bg ?? '#e4e8ee'}
                  fg={style?.fg ?? '#263241'}
                  abbr={style?.code}
                  pct={percents.get(station.id) ?? 0}
                  sum={benchSum}
                  suffix="%"
                  disabled={benchStations.length < 2}
                  onCommit={commitPercent}
                />
              );
            })}
          </div>
        </div>
      )}

      {desk && deskStation && (
        <PercentSlider
          stationId={deskStation.id}
          stationName={deskStation.name}
          bg={stationStyleMap[deskStation.name]?.bg ?? '#e4e8ee'}
          fg={stationStyleMap[deskStation.name]?.fg ?? '#263241'}
          abbr={stationStyleMap[deskStation.name]?.code}
          pct={desk.weight}
          sum={null}
          suffix=""
          note="Desk weight (not part of station mix)"
          disabled={false}
          onCommit={commitDesk}
        />
      )}

      <div className="pt-1 flex items-center gap-3">
        <button onClick={handleSave} disabled={saveMutation.isPending || selectedCount === 0}
          className="px-5 py-2 bg-green-600 text-white rounded-lg text-sm font-medium hover:bg-green-700 disabled:opacity-50">
          {saveMutation.isPending ? 'Saving...' : 'Save Preferences'}
        </button>
        {isDirty && <span className="text-xs font-medium" style={{ color: '#7a4a00' }}>Unsaved changes</span>}
      </div>
    </div>
  );
}
