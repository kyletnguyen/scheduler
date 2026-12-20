import type { Employee } from '../../types';
import type { DiffCell } from '../../utils/draftDiff';
import { diffKey } from '../../utils/draftDiff';
import { dayOfWeek } from '../../utils/monthView';
import { formatDayLabel } from '../../utils/availability';
import { chipStyle, type Swatch } from '../../utils/stationStyles';

export interface CodeView { code: string; swatch: Swatch | null; label: string }

interface Props {
  weeks: string[][];
  people: Employee[];
  cells: Map<string, DiffCell>;
  onlyChanged: boolean;
  /** Code + colours for one side of a cell (null row = not scheduled). */
  view: (row: DiffCell['before'] | DiffCell['after'] | undefined) => CodeView;
}

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKEND = '#eef0f3';

/** Week-by-week diff: old code struck through above the new one; changed cells outlined. */
export default function DiffGrid({ weeks, people, cells, onlyChanged, view }: Props) {
  return (
    <div className="flex flex-col gap-4">
      {weeks.map(week => {
        const changedIn = (emp: Employee) => week.some(d => { const c = cells.get(diffKey(emp.id, d)); return !!c && c.change !== 'unchanged'; });
        const changers = people.filter(changedIn);
        const rows = onlyChanged ? changers : people;
        const [, m, d] = week[0].split('-').map(Number);
        const cols = `140px repeat(${week.length}, minmax(44px, 1fr))`;
        return (
          <section key={week[0]} className="border border-gray-200 rounded-xl overflow-hidden bg-white" aria-label={`Week of ${DAY[dayOfWeek(week[0])]} ${MON[m - 1]} ${d}`}>
            <div className="flex flex-wrap justify-between items-center gap-2 px-4 py-3 border-b border-gray-200 bg-[#fafbfc]">
              <h3 className="font-bold text-[14px] m-0">
                Week of {DAY[dayOfWeek(week[0])]} {MON[m - 1]} {d} · {changers.length === 0 ? 'no changes' : `${changers.length} ${changers.length === 1 ? 'person changes' : 'people change'}`}
              </h3>
              <span className="text-[13px] text-gray-700">Changed cells are outlined; the old code is struck through above</span>
            </div>
            {rows.length === 0 ? (
              <p className="px-4 py-3 text-[13px] text-gray-700 m-0">Nothing changes this week.</p>
            ) : (
              <div className="overflow-x-auto">
                <div role="table" aria-label="Draft changes" className="min-w-[520px]">
                  <div role="row" className="grid text-[12px] font-bold text-gray-700 border-b border-gray-200" style={{ gridTemplateColumns: cols }}>
                    <div role="columnheader" className="px-4 py-2">Person</div>
                    {week.map(day => (
                      <div role="columnheader" key={day} className="py-2 text-center" style={{ backgroundColor: dayOfWeek(day) % 6 === 0 ? WEEKEND : undefined }}>
                        {DAY[dayOfWeek(day)]} {Number(day.slice(8))}
                      </div>
                    ))}
                  </div>
                  {rows.map(emp => (
                    <div role="row" key={emp.id} className="grid border-b border-gray-100 min-h-[50px]" style={{ gridTemplateColumns: cols }}>
                      <div role="rowheader" className="flex items-center px-4 font-semibold text-[14px]">{emp.name}</div>
                      {week.map(day => {
                        const c = cells.get(diffKey(emp.id, day));
                        const before = view(c?.before);
                        const after = view(c?.after);
                        const changed = !!c && c.change !== 'unchanged';
                        const label = !c ? 'not scheduled'
                          : changed ? `${before.label} → ${after.label}` : `${after.label}, unchanged`;
                        return (
                          <div
                            role="cell"
                            key={day}
                            aria-label={`${emp.name}, ${formatDayLabel(day)}: ${label}`}
                            className="flex flex-col items-center justify-center gap-0.5 p-1"
                            style={{ backgroundColor: dayOfWeek(day) % 6 === 0 ? WEEKEND : undefined }}
                          >
                            <span aria-hidden="true" className="text-[12px] h-[15px] leading-[15px] line-through" style={{ color: '#8a1f17' }}>
                              {changed ? before.code || 'off' : ''}
                            </span>
                            <span
                              aria-hidden="true"
                              className="inline-flex items-center justify-center min-w-[36px] h-[24px] px-1 rounded text-[12px] font-bold"
                              style={{
                                ...(after.swatch ? chipStyle(after.swatch) : { color: '#3b4450' }),
                                outline: changed ? '2px solid #1f4fd6' : undefined,
                              }}
                            >
                              {after.code || (changed ? 'off' : '')}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
