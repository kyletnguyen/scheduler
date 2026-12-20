import { useMemo, useState } from 'react';
import { useEmployees } from '../../hooks/useEmployees';
import { useShifts, useCreateAssignment, useSchedule } from '../../hooks/useSchedule';
import { useStations } from '../../hooks/useStations';
import { useTimeOff } from '../../hooks/useTimeOff';
import { ApiError } from '../../api/schedules';
import type { Shift, Employee } from '../../types';
import {
  rankCandidates, stationEligibility, defaultStationId, stationOptionLabel, formatDayLabel,
  type Candidate, type CandidateGroup,
} from '../../utils/availability';
import { explainAssignError, type AssignErrorExplanation } from '../../utils/assignErrors';
import toast from 'react-hot-toast';

interface Props {
  date: string;
  shift: Shift;
  month: string;
  preselectedEmployee?: Employee;
  onClose: () => void;
}

const ROLE_LABEL: Record<string, string> = { cls: 'CLS', mlt: 'MLT', admin: 'Supervisor' };

/** Neighbouring month whose assignments matter for the adjacent-weekend check (±8 days), or ''. */
function neighbourMonth(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d <= 8) return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  if (d > daysInMonth - 8) return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return '';
}

function optionText(c: Candidate<Employee>): string {
  const e = c.employee;
  const tag = [ROLE_LABEL[e.role] ?? e.role, e.employment_type !== 'full-time' ? e.employment_type : null].filter(Boolean).join(', ');
  return `${e.name} (${tag})${c.label ? ` — ${c.label}` : ''}`;
}

export default function AssignmentModal({ date, shift: initialShift, month, preselectedEmployee, onClose }: Props) {
  const { data: employees = [] } = useEmployees();
  const { data: shifts = [] } = useShifts();
  const { data: stations = [] } = useStations();
  const { data: schedule = [] } = useSchedule(month);
  const { data: neighbourSchedule = [] } = useSchedule(neighbourMonth(date));
  const { data: timeOff = [] } = useTimeOff({ month: date.slice(0, 7) });
  const createAssignment = useCreateAssignment(month);

  const [selectedEmployee, setSelectedEmployee] = useState<number | ''>(preselectedEmployee?.id ?? '');
  const [selectedShift, setSelectedShift] = useState<number>(initialShift.id);
  /** null = use the person's default station; 'none' = explicitly no station. */
  const [stationChoice, setStationChoice] = useState<number | 'none' | null>(null);
  const [serverError, setServerError] = useState<AssignErrorExplanation | null>(null);

  const shiftName = (shifts.find(s => s.id === selectedShift) ?? initialShift).name;

  const candidates = useMemo(() => rankCandidates(employees, {
    date,
    shiftName,
    timeOff,
    assignments: [...schedule, ...neighbourSchedule],
    stations,
  }), [employees, date, shiftName, timeOff, schedule, neighbourSchedule, stations]);

  const groups = useMemo(() => {
    const by = new Map<CandidateGroup, Candidate<Employee>[]>();
    for (const c of candidates) {
      if (!by.has(c.group)) by.set(c.group, []);
      by.get(c.group)!.push(c);
    }
    return by;
  }, [candidates]);

  const selected = candidates.find(c => c.employee.id === selectedEmployee);
  const selectedEmp = selected?.employee;

  const eligibility = useMemo(
    () => (selectedEmp ? stationEligibility(selectedEmp, stations) : []),
    [selectedEmp, stations],
  );
  const eligibleStations = eligibility.filter(e => e.eligible).sort((a, b) => b.share - a.share);
  const ineligibleStations = eligibility.filter(e => !e.eligible);
  const defaultStation = selectedEmp ? defaultStationId(selectedEmp, stations) : null;
  const stationId = stationChoice === 'none' ? null : (stationChoice ?? defaultStation);
  const stationName = stations.find(s => s.id === stationId)?.name;

  const unavailable = selected && !selected.availability.available;
  const hardBlocked = unavailable && !selected.availability.overridable;
  const needsOverride = unavailable && selected.availability.overridable;

  const submitAssignment = (force: boolean) => {
    if (!selectedEmp) return;
    setServerError(null);
    createAssignment.mutate(
      {
        employee_id: selectedEmp.id,
        shift_id: selectedShift,
        date,
        station_id: stationId,
        force,
      },
      {
        onSuccess: () => {
          toast.success(`${selectedEmp.name} added to ${formatDayLabel(date)}`);
          onClose();
        },
        onError: (err) => {
          const status = err instanceof ApiError ? err.status : undefined;
          setServerError(explainAssignError(status, err.message, { employeeName: selectedEmp.name, stationName }));
        },
      },
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hardBlocked) return;
    // Someone shown as unavailable is only ever assigned through the explicit "Assign anyway" button
    submitAssignment(!!needsOverride);
  };

  const groupLabel: Record<CandidateGroup, string> = {
    available: `Available — ${shiftName} staff`,
    other_shift: 'Available — other shifts',
    override: 'Unavailable — only with "Assign anyway"',
    blocked: "Can't be scheduled this day",
  };

  const pending = createAssignment.isPending;

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="assign-shift-title"
        className="bg-white rounded-lg shadow-xl p-6 w-[28rem] max-w-[95vw]"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="assign-shift-title" className="text-lg font-semibold mb-1">Assign Shift</h3>
        <p className="text-sm text-gray-600 mb-4">{formatDayLabel(date)}</p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div>
            <label htmlFor="assign-employee" className="block text-xs font-medium text-gray-600 mb-1">Employee</label>
            <select
              id="assign-employee"
              value={selectedEmployee}
              onChange={(e) => {
                setSelectedEmployee(e.target.value ? Number(e.target.value) : '');
                setStationChoice(null);
                setServerError(null);
              }}
              className={`w-full border rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${unavailable ? 'text-gray-500' : ''}`}
            >
              <option value="">Select employee...</option>
              {(['available', 'other_shift', 'override', 'blocked'] as CandidateGroup[]).map(g => {
                const list = groups.get(g);
                if (!list?.length) return null;
                const greyed = g === 'override' || g === 'blocked';
                return (
                  <optgroup key={g} label={groupLabel[g]}>
                    {list.map(c => (
                      <option
                        key={c.employee.id}
                        value={c.employee.id}
                        disabled={g === 'blocked'}
                        className={greyed ? 'text-gray-400' : g === 'other_shift' ? 'text-gray-600' : 'text-gray-900'}
                      >
                        {optionText(c)}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
            {selected && selected.availability.available && selected.label && (
              <p className="text-xs text-gray-500 mt-1">Note: {selected.label}</p>
            )}
          </div>

          <div>
            <label htmlFor="assign-shift" className="block text-xs font-medium text-gray-600 mb-1">Shift</label>
            <select
              id="assign-shift"
              value={selectedShift}
              onChange={(e) => { setSelectedShift(Number(e.target.value)); setServerError(null); }}
              className="w-full border rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.start_time}–{s.end_time})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="assign-station" className="block text-xs font-medium text-gray-600 mb-1">Station</label>
            <select
              id="assign-station"
              value={stationId ?? ''}
              disabled={!selectedEmp}
              onChange={(e) => { setStationChoice(e.target.value ? Number(e.target.value) : 'none'); setServerError(null); }}
              className="w-full border rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50 disabled:text-gray-400"
            >
              {!selectedEmp && <option value="">Pick an employee first</option>}
              {selectedEmp && eligibleStations.length > 0 && (
                <optgroup label={`${selectedEmp.name} can work`}>
                  {eligibleStations.map(e => (
                    <option key={e.station.id} value={e.station.id}>
                      {e.station.name}
                      {e.share > 0 && eligibleStations.filter(x => x.share > 0).length > 1 ? ` (${Math.round(e.share * 100)}% of bench days)` : ''}
                      {e.station.id === defaultStation ? ' — usual' : ''}
                    </option>
                  ))}
                </optgroup>
              )}
              {selectedEmp && ineligibleStations.length > 0 && (
                <optgroup label="Not allowed">
                  {ineligibleStations.map(e => (
                    <option key={e.station.id} value={e.station.id} disabled className="text-gray-400">
                      {stationOptionLabel(e)}
                    </option>
                  ))}
                </optgroup>
              )}
              {selectedEmp && <option value="">No station</option>}
            </select>
          </div>

          {selected && unavailable && !serverError && (
            <div
              role="status"
              className={`rounded-lg px-3 py-2 border ${hardBlocked ? 'bg-red-50 border-red-200' : 'bg-amber-50 border-amber-200'}`}
            >
              {selected.availability.blocks.map(b => (
                <p key={b.kind} className={`text-sm font-medium ${hardBlocked ? 'text-red-800' : 'text-amber-800'}`}>{b.sentence}</p>
              ))}
              <p className={`text-xs mt-1 ${hardBlocked ? 'text-red-700' : 'text-amber-700'}`}>
                {hardBlocked
                  ? "This can't be overridden here."
                  : 'You can still assign them — use "Assign anyway".'}
              </p>
            </div>
          )}

          {serverError && (
            <div
              role="alert"
              className={`rounded-lg px-3 py-2 border ${serverError.overridable ? 'bg-amber-50 border-amber-200' : 'bg-red-50 border-red-200'}`}
            >
              <p className={`text-sm font-medium ${serverError.overridable ? 'text-amber-800' : 'text-red-800'}`}>{serverError.message}</p>
              {serverError.overridable && (
                <div className="flex gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => submitAssignment(true)}
                    disabled={pending}
                    className="px-3 py-1.5 bg-amber-600 text-white rounded text-xs font-medium hover:bg-amber-700 disabled:opacity-50"
                  >
                    {pending ? 'Assigning...' : 'Assign anyway'}
                  </button>
                  <button type="button" onClick={() => setServerError(null)} className="px-3 py-1.5 bg-gray-200 rounded text-xs hover:bg-gray-300">
                    Back
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="flex gap-2 justify-end mt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 bg-gray-200 rounded text-sm hover:bg-gray-300">
              Cancel
            </button>
            {!(serverError?.overridable) && (
              <button
                type="submit"
                disabled={!selectedEmp || pending || !!hardBlocked}
                className={`px-4 py-2 text-white rounded text-sm disabled:opacity-50 ${
                  needsOverride ? 'bg-amber-600 hover:bg-amber-700' : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {pending ? 'Adding...' : needsOverride ? 'Assign anyway' : 'Assign'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
