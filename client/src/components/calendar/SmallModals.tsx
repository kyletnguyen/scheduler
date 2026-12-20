import { useEffect } from 'react';
import { format } from 'date-fns';
import type { Employee, ScheduleAssignment } from '../../types';
import { UI_COLORS, type StationDisplay } from '../../utils/stationStyles';

function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
}

/** Leave but still assigned: quick fix. */
export function LeaveConflictModal({ assignment: a, employee: emp, leave, where, removing, onRemove, onOther, onClose }: {
  assignment: ScheduleAssignment; employee: Employee; leave: string; where: string; removing: boolean;
  onRemove: () => void; onOther: () => void; onClose: () => void;
}) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="conflict-title" className="bg-white rounded-xl shadow-2xl w-full max-w-sm mx-4 overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 border-b" style={{ backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg, borderColor: UI_COLORS.critical.fg + '33' }}>
          <h3 id="conflict-title" className="text-base font-bold">{emp.name} — {leave} · still on {where}</h3>
          <p className="text-xs font-medium">{format(new Date(a.date + 'T00:00:00'), 'EEEE, MMM d')} · {a.shift_name}{a.station_name ? ` @ ${a.station_name}` : ''}</p>
        </div>
        <p className="px-5 py-4 text-sm text-gray-700 leading-relaxed">
          {emp.name} has full-day leave but is still on the schedule. This assignment is <b>not counted as coverage</b>
          {a.station_name ? <> — {a.station_name} is short until someone else is placed there</> : null}.
        </p>
        <div className="px-5 py-3 bg-gray-50 flex justify-end gap-2 border-t border-gray-100">
          <button onClick={onOther} className="px-3 min-h-[44px] text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
            Other actions…
          </button>
          <button onClick={onRemove} disabled={removing} autoFocus className="px-4 min-h-[44px] text-sm font-semibold text-white rounded-lg hover:opacity-90 disabled:opacity-50" style={{ backgroundColor: UI_COLORS.critical.fg }}>
            Remove assignment
          </button>
        </div>
      </div>
    </div>
  );
}

/** One person's month: days per station. */
export function EmployeeDetailModal({ employee: emp, assignments, monthLabel, getStationDisplay, onClose }: {
  employee: Employee; assignments: ScheduleAssignment[]; monthLabel: string;
  getStationDisplay: (name: string) => StationDisplay; onClose: () => void;
}) {
  useEscape(onClose);
  const mine = assignments.filter(a => a.employee_id === emp.id);
  const counts: Record<string, number> = {};
  for (const a of mine) { const s = a.station_name || 'Unassigned'; counts[s] = (counts[s] || 0) + 1; }
  const sorted = Object.entries(counts).sort(([, a], [, b]) => b - a);
  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="emp-detail-title" className="bg-white rounded-xl shadow-2xl w-full max-w-sm mx-4" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3 rounded-t-xl border-b border-gray-200 bg-gray-50 flex items-center justify-between">
          <div>
            <h3 id="emp-detail-title" className="text-gray-900 font-bold text-base">{emp.name}</h3>
            <p className="text-gray-600 text-xs">{mine.length} day{mine.length !== 1 ? 's' : ''} scheduled in {monthLabel}</p>
          </div>
          <button onClick={onClose} autoFocus className="min-w-[44px] min-h-[44px] text-gray-600 hover:text-gray-900 text-xl font-bold" aria-label="Close">&times;</button>
        </div>
        <div className="p-5">
          {sorted.length > 0 ? (
            <div className="space-y-2">
              {sorted.map(([station, count]) => {
                const sd = getStationDisplay(station);
                const pct = mine.length > 0 ? Math.round(count / mine.length * 100) : 0;
                return (
                  <div key={station}>
                    <div className="flex items-center gap-2 text-sm">
                      <span className="text-xs font-bold px-2 py-0.5 rounded shrink-0" style={{ backgroundColor: sd.bg, color: sd.fg }}>{sd.code}</span>
                      <span className="text-gray-700 flex-1 font-medium">{station}</span>
                      <span className="font-bold text-gray-900">{count}</span>
                      <span className="text-gray-600 text-xs w-10 text-right">{pct}%</span>
                    </div>
                    <div className="ml-9 mt-0.5 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: sd.fg }} />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-gray-600 italic">No schedule data for this month</p>
          )}
        </div>
      </div>
    </div>
  );
}
