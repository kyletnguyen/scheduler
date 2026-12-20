import type { MixEntry, MixResult } from '../../utils/mix';
import { MIX_FLAG_POINTS } from '../../utils/mix';

export interface MixLine { id: number; name: string; draft: MixResult; current: MixResult | null }

const pct = (x: number) => Math.round(x * 100);

/** The entry to show for a person: the one furthest off target in the draft. */
function focusEntry(r: MixResult): MixEntry | undefined {
  return [...r.entries].sort((a, b) => b.offPts - a.offPts || b.target - a.target)[0];
}

/** Station mix target vs draft, one bar per person (bar = draft share, tick = target). */
export default function DraftMixPanel({ lines }: { lines: MixLine[] }) {
  const rows = lines
    .map(l => ({ ...l, e: focusEntry(l.draft) }))
    .filter((l): l is MixLine & { e: MixEntry } => !!l.e && l.draft.benchDays > 0 && l.draft.entries.length > 1)
    .sort((a, b) => Number(b.draft.off) - Number(a.draft.off) || b.e.offPts - a.e.offPts || a.name.localeCompare(b.name));
  const off = rows.filter(r => r.draft.off).length;
  return (
    <section aria-labelledby="mix-heading" className="border border-gray-200 rounded-xl p-4 bg-white">
      <div className="flex justify-between items-baseline gap-2 mb-3 flex-wrap">
        <h2 id="mix-heading" className="text-lg font-bold m-0">Station mix in this draft</h2>
        <span className="text-[12px] text-gray-700">bar = draft · tick = target · {off} off by {MIX_FLAG_POINTS}+ points</span>
      </div>
      {rows.length === 0 ? <p className="text-[13px] text-gray-700 m-0">No one with two or more bench stations is scheduled.</p> : (
        <ul className="flex flex-col gap-3 list-none m-0 p-0">
          {rows.map(r => {
            const was = r.current?.entries.find(x => x.station_id === r.e.station_id);
            const color = r.draft.off ? '#b42318' : '#1f4fd6';
            return (
              <li key={r.id} className="grid items-center gap-2.5" style={{ gridTemplateColumns: '132px minmax(0, 1fr) 112px' }}>
                <div className="font-semibold text-[14px] truncate">{r.name} <span className="text-gray-700 font-medium">{r.e.code}</span></div>
                <div
                  role="img"
                  aria-label={`${r.name}: ${r.e.name} ${pct(r.e.actual)}% in the draft, target ${pct(r.e.target)}%${was ? `, now ${pct(was.actual)}%` : ''}`}
                  className="relative h-4 rounded bg-[#eef0f3]"
                >
                  <div className="absolute inset-y-0 left-0 rounded" style={{ width: `${pct(r.e.actual)}%`, backgroundColor: color }} />
                  <div className="absolute -top-1 -bottom-1 w-[3px] rounded-sm bg-[#111418]" style={{ left: `calc(${pct(r.e.target)}% - 1.5px)` }} />
                </div>
                <div className="text-right tabular-nums text-[13px]">
                  <span className="font-bold" style={{ color: r.draft.off ? '#b42318' : '#1d6b3a' }}>
                    {r.draft.off ? 'off' : 'ok'} {pct(r.e.actual)} / {pct(r.e.target)}
                  </span>
                  {was && pct(was.actual) !== pct(r.e.actual) && <span className="block text-[12px] text-gray-700">now {pct(was.actual)}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
