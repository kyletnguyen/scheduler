import { Link } from 'react-router-dom';
import type React from 'react';
import type { SchedulePost } from '../../types';
import { chipStyle, type Swatch } from '../../utils/stationStyles';
import { LockGlyph } from './Chips';

export interface LegendItem {
  key: string;
  code: React.ReactNode;
  label: string;
  swatch: Swatch;
  /** Extra style on the chip (dashed outline etc.). */
  chipStyle?: React.CSSProperties;
  /** Stations: open the style editor. */
  onClick?: () => void;
}

/** "11/23/2026" from an ISO or "yyyy-MM-dd HH:mm:ss" timestamp. */
function stampDate(s: string): string {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[2])}/${Number(m[3])}/${m[1]}` : s;
}

interface Props {
  legend: LegendItem[];
  latestPost: SchedulePost | null;
  postsLoaded: boolean;
}

/** Legend (codes in use), notes from the latest post, and the posted stamp — like the sheet's footer. */
export default function MonthFooter({ legend, latestPost, postsLoaded }: Props) {
  return (
    <footer className="grid gap-4 mt-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
      <section aria-labelledby="legend-heading" className="border border-gray-200 rounded-[10px] p-3.5 bg-white">
        <h3 id="legend-heading" className="text-[12px] font-bold text-gray-600 mb-2.5">Legend (codes used this month)</h3>
        <ul className="flex flex-wrap gap-x-3.5 gap-y-2 text-[13px] list-none m-0 p-0">
          {legend.map(l => {
            const chip = (
              <span
                className="inline-flex items-center justify-center min-w-[30px] h-[22px] px-1 rounded text-[12px] font-bold"
                style={{ ...chipStyle(l.swatch), ...l.chipStyle }}
              >
                {l.code}
              </span>
            );
            return (
              <li key={l.key}>
                {l.onClick ? (
                  <button type="button" onClick={l.onClick} className="inline-flex items-center gap-1.5 min-h-[32px] hover:underline" title={`Change how ${l.label} looks`}>
                    {chip}{l.label}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 min-h-[32px]">{chip}{l.label}</span>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="notes-heading" className="border border-gray-200 rounded-[10px] p-3.5 bg-white flex flex-col gap-2">
        <h3 id="notes-heading" className="text-[12px] font-bold text-gray-600">Notes and comments (printed on the roster)</h3>
        {latestPost?.notes
          ? <p className="text-[14px] text-gray-900 whitespace-pre-wrap m-0">{latestPost.notes}</p>
          : <p className="text-[13px] text-gray-600 m-0">{postsLoaded ? 'No notes on the posted schedule.' : 'Loading…'}</p>}
        <Link to="/send" className="mt-auto self-start inline-flex items-center min-h-[44px] text-[13px] font-semibold text-[#1f4fd6] hover:underline">
          Edit notes on Post &amp; send →
        </Link>
      </section>

      <section
        aria-labelledby="posted-heading"
        className="rounded-[10px] p-3.5 flex flex-col gap-1.5"
        style={{ border: '2px dashed #c9a800', backgroundColor: '#fff8d6' }}
      >
        <h3 id="posted-heading" className="text-[12px] font-bold text-[#5c4300]">Posted date / initials</h3>
        <div className="text-[22px] font-bold text-gray-900">
          {latestPost ? `Posted ${stampDate(latestPost.posted_at)} · ${latestPost.initials} · v${latestPost.version}` : 'Not posted'}
        </div>
        <div className="text-[13px] text-[#4a525d]">
          {latestPost
            ? 'Changes after this are sent as updates from Post & send.'
            : 'Posting stamps the date and your initials, freezes this version and unlocks emailing.'}
        </div>
      </section>
    </footer>
  );
}

/** Legend chip for the lock / manual markers. */
export function MarkerLegendCode({ kind }: { kind: 'lock' | 'manual' }) {
  if (kind === 'lock') return <LockGlyph size={10} color="#263241" />;
  return <span aria-hidden="true" className="inline-block w-0 h-0" style={{ borderTop: '8px solid #1f4fd6', borderLeft: '8px solid transparent' }} />;
}
