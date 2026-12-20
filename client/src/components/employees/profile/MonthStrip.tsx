import { Link } from 'react-router-dom';
import type { SheetCell } from '../../../utils/printSheet';
import { chipStyle } from '../../../utils/stationStyles';
import { btnSecondary, h2, muted } from '../../layout/styles';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface Props {
  monthLabel: string;
  days: { date: string; cell: SheetCell | null }[];
  summary: string;
  hasSchedule: boolean;
}

/** The person's month exactly as the posted sheet prints it; each day opens the day board. */
export default function MonthStrip({ monthLabel, days, summary, hasSchedule }: Props) {
  return (
    <section className="bg-white border border-[#e3e6ea] rounded-xl px-[18px] py-4" aria-labelledby="strip-heading">
      <div className="flex flex-wrap justify-between items-center gap-3 mb-3">
        <h2 id="strip-heading" className={h2}>{monthLabel} as it will print and email</h2>
        <Link to="/send" className={btnSecondary}>Post &amp; send</Link>
      </div>
      {!hasSchedule && <p className={`m-0 mb-2 text-[13px] ${muted}`}>This month hasn’t been generated yet — only leave shows.</p>}
      <div className="overflow-x-auto">
        <ol className="m-0 p-0 list-none grid gap-[3px] min-w-[1330px]" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(40px, 1fr))` }}>
          {days.map(({ date, cell }) => {
            const dow = new Date(date + 'T00:00:00Z').getUTCDay();
            const wk = dow === 0 || dow === 6;
            const text = cell?.text ?? (wk ? '' : '—');
            return (
              <li key={date}>
                <Link
                  to={`/day/${date}`}
                  aria-label={`${DOW[dow]} ${Number(date.slice(8))}: ${cell ? cell.long : 'not working'} — open the day board`}
                  className={`flex flex-col items-center gap-[3px] py-1 rounded-md no-underline min-h-[52px] hover:ring-2 hover:ring-[#1f4fd6] ${wk ? 'bg-[#eef0f3]' : ''}`}
                >
                  <span className="text-xs text-[#3b4450]">{Number(date.slice(8))}</span>
                  <span
                    className={`inline-flex items-center justify-center w-full h-6 rounded text-xs font-bold whitespace-nowrap ${cell?.dashed ? 'border border-dashed' : ''}`}
                    style={cell ? chipStyle(cell.swatch) : { color: '#6b7280' }}
                  >
                    {text}
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="mt-2.5 text-[#3b4450]">{summary}</div>
    </section>
  );
}
