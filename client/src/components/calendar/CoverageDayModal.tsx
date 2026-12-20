import { useEffect } from 'react';
import { format } from 'date-fns';
import type { Employee, ScheduleAssignment, TimeOffEntry } from '../../types';
import type { Severity } from '../../utils/warnings';
import { chipStyle, PALETTE, UI_COLORS, type StationDisplay } from '../../utils/stationStyles';

export interface DayIssue { shift: string; station: string; severity: Severity; message: string }

interface Props {
  date: string;
  shift: string;
  issues: DayIssue[];
  assignments: ScheduleAssignment[];
  employees: Employee[];
  timeOff: TimeOffEntry[];
  isLeaveConflict: (a: ScheduleAssignment) => boolean;
  getStationDisplay: (name: string) => StationDisplay;
  stationOrder: string[];
  removing: boolean;
  onRemove: (a: ScheduleAssignment, emp: Employee) => void;
  onNavigate: (dir: -1 | 1) => void;
  onShift: (shift: string) => void;
  onClose: () => void;
}

/** Who's working one shift on one day, grouped by station, with that day's issues. */
export default function CoverageDayModal(p: Props) {
  const { date, shift, onNavigate, onClose } = p;
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); onNavigate(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); onNavigate(1); }
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onNavigate, onClose]);

  const dayDate = new Date(date + 'T00:00:00');
  const issues = p.issues.filter(i => i.shift === shift || i.shift === '')
    .sort((a, b) => (a.severity === 'critical' ? 0 : 1) - (b.severity === 'critical' ? 0 : 1));
  const hasCrit = issues.some(i => i.severity === 'critical');
  const headerTone = hasCrit ? UI_COLORS.critical : issues.length > 0 ? UI_COLORS.warning : { bg: '#e7f5ec', fg: '#18502a' };
  const offOn = (empId: number) => p.timeOff.find(t => t.employee_id === empId && t.date === date);

  const onShift = p.assignments.filter(a => a.date === date && a.shift_name === shift);
  const working = onShift.filter(a => !p.isLeaveConflict(a));
  const conflicts = onShift.filter(a => p.isLeaveConflict(a));
  const offEmployees = p.employees.filter(e => offOn(e.id));

  const groups = new Map<string, ScheduleAssignment[]>();
  for (const a of working) {
    const s = a.station_name || 'Unassigned';
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s)!.push(a);
  }
  const order = [...p.stationOrder, 'Unassigned'];
  const sorted = [...groups.keys()].sort((a, b) => {
    const ai = order.indexOf(a), bi = order.indexOf(b);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="day-modal-title" className="bg-white rounded-xl shadow-2xl w-full max-w-lg mx-4" onClick={e => e.stopPropagation()}>
        <div className="px-3 py-2 rounded-t-xl flex items-center justify-between border-b" style={{ backgroundColor: headerTone.bg, color: headerTone.fg }}>
          <button onClick={() => onNavigate(-1)} className="min-w-[44px] min-h-[44px] text-lg font-bold" aria-label="Previous day">&#8249;</button>
          <div className="text-center flex-1">
            <h3 id="day-modal-title" className="font-bold text-base">{shift} shift — {format(dayDate, 'EEE, MMM d')}</h3>
            <p className="text-xs">{issues.length > 0 ? `${issues.length} issue${issues.length !== 1 ? 's' : ''} on this shift` : `${working.length} staff assigned`}</p>
          </div>
          <button onClick={() => onNavigate(1)} className="min-w-[44px] min-h-[44px] text-lg font-bold" aria-label="Next day">&#8250;</button>
          <button onClick={onClose} className="min-w-[44px] min-h-[44px] text-xl font-bold" aria-label="Close" autoFocus>&times;</button>
        </div>

        <div className="p-5 space-y-4 max-h-[60vh] overflow-y-auto">
          {issues.length > 0 && (
            <div>
              <h4 className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">Issues</h4>
              <ul className="space-y-1.5">
                {issues.map((issue, i) => {
                  const tone = issue.severity === 'critical' ? UI_COLORS.critical : issue.severity === 'warn' ? UI_COLORS.warning : { bg: '#f3f4f6', fg: '#374151' };
                  return (
                    <li key={i} className="flex items-start gap-2 px-3 py-2 rounded-lg text-sm" style={{ backgroundColor: tone.bg, color: tone.fg }}>
                      <span className="font-bold shrink-0">{issue.severity === 'critical' ? 'Critical' : issue.severity === 'warn' ? 'Review' : 'Note'}</span>
                      <span className="font-medium">{issue.message}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {conflicts.length > 0 && (
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider mb-2" style={{ color: UI_COLORS.critical.fg }}>
                On leave but still scheduled ({conflicts.length}) — not counted
              </h4>
              <div className="space-y-1">
                {conflicts.map(a => {
                  const emp = p.employees.find(e => e.id === a.employee_id);
                  return (
                    <div key={a.id} className="flex items-center gap-2 px-3 py-1.5 rounded text-sm border" style={{ backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg, borderColor: UI_COLORS.critical.fg }}>
                      <span className="font-semibold flex-1">{a.employee_name} — on leave · still on {a.station_name ? p.getStationDisplay(a.station_name).code : a.shift_name}</span>
                      {emp && (
                        <button onClick={() => p.onRemove(a, emp)} disabled={p.removing} className="shrink-0 px-2 min-h-[44px] rounded border text-xs font-semibold bg-white hover:bg-red-50 disabled:opacity-50" style={{ borderColor: UI_COLORS.critical.fg }}>
                          Remove assignment
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <h4 className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">Working {shift} ({working.length})</h4>
            {working.length > 0 ? (
              <div className="space-y-2">
                {sorted.map(sName => {
                  const group = groups.get(sName)!;
                  const sd = p.getStationDisplay(sName);
                  return (
                    <div key={sName}>
                      <div className="flex items-center gap-1.5 mb-1">
                        <span className="px-2 py-0.5 rounded text-xs font-bold" style={{ backgroundColor: sd.bg, color: sd.fg }}>{sd.code}</span>
                        <span className="text-xs font-semibold text-gray-700">{sName}</span>
                        <span className="text-xs text-gray-600">({group.length})</span>
                      </div>
                      <div className="space-y-0.5 pl-1">
                        {group.map(a => {
                          const emp = p.employees.find(e => e.id === a.employee_id);
                          const partial = offOn(a.employee_id)?.off_type === 'custom';
                          return (
                            <div key={a.id} className="flex items-center gap-1.5 px-3 py-1 bg-gray-50 rounded text-sm">
                              <span className="font-medium text-gray-800">{a.employee_name}</span>
                              <span className="text-xs px-1.5 py-0.5 rounded-sm font-bold uppercase bg-gray-200 text-gray-700">{emp?.role === 'admin' ? 'SUP' : emp?.role ?? '?'}</span>
                              {a.activity && a.activity !== 'work' && <span className="text-xs font-bold text-gray-700">{a.activity === 'training' ? 'TRN — not counted' : 'ORN — not counted'}</span>}
                              {partial && <span className="text-xs px-1.5 py-0.5 rounded-sm font-bold" style={chipStyle(PALETTE.pto)}>½ DAY</span>}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm italic px-3" style={{ color: UI_COLORS.critical.fg }}>No one assigned to this shift</p>
            )}
          </div>

          {offEmployees.length > 0 && (
            <div>
              <h4 className="text-xs font-bold text-gray-600 uppercase tracking-wider mb-2">Off / leave ({offEmployees.length})</h4>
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

          {['AM', 'PM', 'Night'].filter(s => s !== shift).map(other => {
            const n = p.issues.filter(i => i.shift === other).length;
            if (n === 0) return null;
            return (
              <div key={other} className="pt-2 border-t border-gray-100">
                <button onClick={() => p.onShift(other)} className="min-h-[44px] text-xs font-medium hover:underline" style={{ color: UI_COLORS.primary }}>
                  {other} shift has {n} issue{n !== 1 ? 's' : ''} &rarr;
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
