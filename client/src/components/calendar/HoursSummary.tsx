import type { Employee, ScheduleAssignment, TimeOffEntry } from '../../types';
import { weekendDaysWorked } from '../../utils/weekends';
import { monthWeeks } from '../../utils/draftDiff';
import { UI_COLORS } from '../../utils/stationStyles';
import type { BandModel } from './rosterModel';

interface Props {
  monthLabel: string;
  dates: string[];
  bands: BandModel[];
  assignments: ScheduleAssignment[];
  timeOff: TimeOffEntry[];
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;

/** Hours per week vs target, leave days and weekend days — collapsed under the grid. */
export default function HoursSummary({ monthLabel, dates, bands, assignments, timeOff }: Props) {
  const weeks = monthWeeks(dates, 0);
  const people: Employee[] = bands.flatMap(b => b.rows.filter(r => !r.guest).map(r => r.employee));
  return (
    <details className="mt-4 bg-white rounded-lg border border-gray-200">
      <summary className="px-4 min-h-[44px] flex items-center cursor-pointer text-sm font-bold text-gray-800">
        Hours summary — {monthLabel}
      </summary>
      <div className="overflow-x-auto border-t border-gray-200">
        <table className="text-[12px] w-full">
          <thead>
            <tr className="bg-gray-100 border-b-2 border-gray-300">
              <th scope="col" className="text-left px-3 py-2 font-bold text-gray-700">Employee</th>
              <th scope="col" className="text-center px-2 py-2 font-bold text-gray-700">Target</th>
              {weeks.map(w => <th key={w[0]} scope="col" className="text-center px-1.5 py-2 font-bold text-gray-700 whitespace-nowrap">{md(w[0])}–{md(w[w.length - 1])}</th>)}
              <th scope="col" className="text-center px-2 py-2 font-bold text-gray-700">Total</th>
              <th scope="col" className="text-center px-2 py-2 font-bold text-gray-700">Leave</th>
              <th scope="col" className="text-center px-2 py-2 font-bold text-gray-700" title="Saturdays and Sundays worked this month (days, not weekends)">Wknd days</th>
            </tr>
          </thead>
          <tbody>
            {people.map(emp => {
              const mine = assignments.filter(a => a.employee_id === emp.id);
              const days = new Set(mine.map(a => a.date));
              const wknd = weekendDaysWorked(days);
              const leave = timeOff.filter(t => t.employee_id === emp.id).length;
              return (
                <tr key={emp.id} className="border-b border-gray-100">
                  <th scope="row" className="text-left px-3 py-1.5 font-semibold text-gray-800 whitespace-nowrap">{emp.name}</th>
                  <td className="text-center px-2 py-1.5 text-gray-700">{emp.target_hours_week}h</td>
                  {weeks.map(w => {
                    const h = w.filter(d => days.has(d)).length * 8;
                    const over = h > emp.target_hours_week;
                    const under = h < emp.target_hours_week && w.length >= 5 && emp.employment_type !== 'per-diem';
                    return (
                      <td key={w[0]} className="text-center px-1.5 py-1.5">
                        <span
                          className={over || under ? 'px-1.5 py-0.5 rounded font-semibold' : 'text-gray-700'}
                          style={over ? { backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg } : under ? { backgroundColor: UI_COLORS.warning.bg, color: UI_COLORS.warning.fg } : undefined}
                        >
                          {h}h{over ? ' over' : under ? ' under' : ''}
                        </span>
                      </td>
                    );
                  })}
                  <td className="text-center px-2 py-1.5 font-bold text-gray-800">{days.size * 8}h</td>
                  <td className="text-center px-2 py-1.5 text-gray-800">{leave}</td>
                  <td className="text-center px-2 py-1.5 text-gray-800" title={wknd.label || 'No weekend days'}>{wknd.count}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

