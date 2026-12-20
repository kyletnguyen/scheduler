import { useState } from 'react';
import type { TimeOffWithLeave } from '../../../types';
import { LEAVE_TYPES, leaveInfo, type LeaveKind } from '../../../utils/leave';
import { chipStyle } from '../../../utils/stationStyles';
import { btnSecondary, h2, muted, sectionCard } from '../../layout/styles';

export interface StagedLeave {
  /** date → leave type to add */
  adds: Map<string, LeaveKind>;
  /** time-off ids to remove */
  removes: Set<number>;
}

interface Props {
  month: string;
  monthLabel: string;
  saved: TimeOffWithLeave[];
  staged: StagedLeave;
  onChange: (s: StagedLeave) => void;
  onMonth: (delta: number) => void;
  /** Days the person is scheduled (a leave day there becomes a conflict to fix). */
  scheduled: Set<string>;
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function LeaveSection({ month, monthLabel, saved, staged, onChange, onMonth, scheduled }: Props) {
  const [type, setType] = useState<LeaveKind>('pto');
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const byDate = new Map(saved.map(t => [t.date, t]));

  const click = (date: string) => {
    const adds = new Map(staged.adds);
    const removes = new Set(staged.removes);
    const existing = byDate.get(date);
    if (adds.has(date)) adds.delete(date);
    else if (existing && !removes.has(existing.id)) removes.add(existing.id);
    else if (existing && removes.has(existing.id)) removes.delete(existing.id);
    else adds.set(date, type);
    onChange({ adds, removes });
  };

  const pendingConflicts = [...staged.adds.keys()].filter(d => scheduled.has(d));

  return (
    <section className={sectionCard} aria-labelledby="leave-heading">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div className="flex items-center gap-1">
          <button type="button" className={btnSecondary} aria-label="Previous month" onClick={() => onMonth(-1)}>‹</button>
          <h2 id="leave-heading" className={`${h2} px-1`}>Leave · {monthLabel}</h2>
          <button type="button" className={btnSecondary} aria-label="Next month" onClick={() => onMonth(1)}>›</button>
        </div>
        <div role="group" aria-label="Leave type to add" className="flex flex-wrap gap-1.5">
          {LEAVE_TYPES.map(l => (
            <button key={l.type} type="button" aria-pressed={type === l.type} onClick={() => setType(l.type)}
              className={`min-h-[44px] px-3 rounded-full text-xs font-bold border ${type === l.type ? 'border-[#111418] ring-2 ring-[#111418]' : 'border-[#c9ced6]'}`}
              style={chipStyle(l.swatch)}>
              {type === l.type ? '✓ ' : ''}{l.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-7 gap-1 text-xs" role="grid" aria-label={`Leave calendar, ${monthLabel}`}>
        {DOW.map(d => <div key={d} className="text-center text-[#4a525d] font-bold py-0.5" role="columnheader">{d}</div>)}
        {Array.from({ length: lead }, (_, i) => <div key={`b${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`;
          const existing = byDate.get(date);
          const removing = existing && staged.removes.has(existing.id);
          const adding = staged.adds.get(date);
          const shown = adding ? leaveInfo(adding) : existing && !removing ? leaveInfo(existing.leave_type) : null;
          const partial = existing?.off_type === 'custom';
          const wk = (lead + i) % 7 === 0 || (lead + i) % 7 === 6;
          const tag = shown ? (partial && !adding ? `${shown.code}½` : shown.code) : removing ? 'remove' : '';
          const state = adding ? 'unsaved' : removing ? 'unsaved removal' : '';
          return (
            <button
              key={date}
              type="button"
              onClick={() => click(date)}
              aria-label={`${DOW[(lead + i) % 7]} ${i + 1}${shown ? `, ${shown.label}` : ''}${state ? ` (${state})` : ''}${scheduled.has(date) ? ', scheduled' : ''}`}
              className={`min-h-[48px] rounded-md flex flex-col items-center justify-center font-medium ${adding || removing ? 'outline-2 outline-dashed outline-[#7a4a00] -outline-offset-2' : ''}`}
              style={shown ? chipStyle(shown.swatch) : { backgroundColor: wk ? '#eef0f3' : '#f6f7f9', color: removing ? '#7a4a00' : '#111418' }}
            >
              <span>{i + 1}</span>
              {tag && <span className="text-xs font-bold leading-none">{tag}</span>}
              {!tag && scheduled.has(date) && <span className="text-[12px] leading-none text-[#4a525d]" aria-hidden>•</span>}
            </button>
          );
        })}
      </div>
      <p className={`m-0 text-[13px] ${muted}`}>
        Choose a type, then click days to add leave; click a leave day again to remove it. Changes save with the rest of the profile.
        PTO, sick and jury days count toward the week’s hours. • marks a scheduled day.
      </p>
      {pendingConflicts.length > 0 && (
        <p className="m-0 text-[13px] text-[#7a4a00] font-semibold">
          {pendingConflicts.length} new leave day{pendingConflicts.length === 1 ? ' is' : 's are'} already scheduled — after saving, remove {pendingConflicts.length === 1 ? 'that shift' : 'those shifts'} or regenerate the month.
        </p>
      )}
    </section>
  );
}
