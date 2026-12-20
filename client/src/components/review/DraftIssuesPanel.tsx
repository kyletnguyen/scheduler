import { useState } from 'react';
import type { ParsedWarning, WarningBuckets } from '../../utils/warnings';
import { shortDay } from '../../utils/issueCards';

const GROUPS = [
  { key: 'critical', head: 'Critical', bg: '#fdecea', line: '#f3b8b2', ink: '#8a1f17' },
  { key: 'review', head: 'Review', bg: '#fff7e6', line: '#f2d29b', ink: '#7a4a00' },
  { key: 'info', head: 'Info', bg: '#f6f7f9', line: '#e3e6ea', ink: '#3b4450' },
] as const;
const LIMIT = 6;

function sentence(i: ParsedWarning): string {
  return `${i.date ? `${shortDay(i.date)} · ` : ''}${i.station ? `${i.station} ` : ''}${i.message}`;
}

/** The draft's warnings, bucketed like the month view (warnings.ts): Critical / Review / Info. */
export default function DraftIssuesPanel({ buckets, shiftLabel }: { buckets: WarningBuckets; shiftLabel: string }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const all = [...buckets.noCoverage, ...buckets.stations.flatMap(s => s.issues), ...buckets.people.issues];
  const by = {
    critical: all.filter(i => i.severity === 'critical'),
    review: all.filter(i => i.severity === 'warn'),
    info: all.filter(i => i.severity === 'info' || i.severity === 'suggestion'),
  };
  return (
    <section aria-labelledby="draft-issues-heading" className="border border-gray-200 rounded-xl p-4 bg-white flex flex-col gap-3">
      <h2 id="draft-issues-heading" className="text-lg font-bold m-0">Issues in this draft</h2>
      {all.length === 0 && <p className="text-[14px] text-gray-800 m-0">No issues for the {shiftLabel} shift.</p>}
      {GROUPS.map(g => {
        const items = [...by[g.key]].sort((a, b) => (a.date ?? '9').localeCompare(b.date ?? '9'));
        if (items.length === 0) return null;
        const shown = open[g.key] ? items : items.slice(0, LIMIT);
        return (
          <div key={g.key} className="rounded-[10px] border" style={{ borderColor: g.line, backgroundColor: g.bg }}>
            <h3 className="px-3.5 pt-3 pb-1 font-bold text-[14px] m-0" style={{ color: g.ink }}>{g.head} · {items.length}</h3>
            <ul className="m-0 pl-8 pr-3.5 pb-3 flex flex-col gap-1.5 text-[14px] leading-snug">
              {shown.map((i, n) => <li key={`${n}-${i.raw}`}>{sentence(i)}</li>)}
            </ul>
            {items.length > LIMIT && (
              <button type="button" onClick={() => setOpen(o => ({ ...o, [g.key]: !o[g.key] }))} className="mx-3.5 mb-2 min-h-[44px] text-[13px] font-semibold text-[#1f4fd6] hover:underline">
                {open[g.key] ? 'Show fewer' : `Show all ${items.length}`}
              </button>
            )}
          </div>
        );
      })}
      <p className="text-[13px] text-gray-700 m-0">Showing {shiftLabel} issues. Change the shift above to see others.</p>
    </section>
  );
}
