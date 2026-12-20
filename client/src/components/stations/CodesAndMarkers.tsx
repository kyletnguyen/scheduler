import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { fetchMarkers, saveMarkers } from '../../api/posts';
import type { DayMarker, MarkerKind } from '../../types';
import { ACTIVITY_CODES, LEAVE_TYPES } from '../../utils/leave';
import { PALETTE, chipStyle } from '../../utils/stationStyles';
import { violationDate } from '../../utils/rulesChecklist';
import { weekendLabel } from '../../utils/weekendStrip';
import { btnPrimary, btnSecondary, card, h2, input, label, muted, warnBox } from '../layout/styles';

const KIND_LABEL: Record<MarkerKind, string> = { attest: 'ATTEST', flag: 'Flag day', holiday: 'Holiday' };

function dayOf(date: string) {
  return new Date(date + 'T00:00:00Z').getUTCDay();
}

/** "Dec 5–6, Dec 19–20" for ATTEST markers (a Saturday + its Sunday read as one weekend). */
function attestText(markers: DayMarker[]): string {
  const dates = markers.filter(m => m.kind === 'attest').map(m => m.date).sort();
  const out: string[] = [];
  for (const d of dates) {
    const sat = dayOf(d) === 0 ? new Date(Date.parse(d + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10) : d;
    const label = dayOf(sat) === 6 ? weekendLabel(sat) : violationDate(d);
    if (!out.includes(label)) out.push(label);
  }
  return out.join(', ');
}

function MarkerEditor({ month, initial, onDone }: { month: string; initial: DayMarker[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<DayMarker[]>(initial);
  const [y, m] = month.split('-').map(Number);
  const min = `${month}-01`;
  const max = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
  const save = useMutation({
    mutationFn: () => saveMarkers(month, rows.filter(r => r.date)),
    onSuccess: () => {
      toast.success('Markers saved');
      qc.invalidateQueries({ queryKey: ['markers', month] });
      qc.invalidateQueries({ queryKey: ['post-status', month] });
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const update = (i: number, patch: Partial<DayMarker>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="flex flex-col gap-2 mt-2">
      {rows.length === 0 && <p className={`m-0 ${muted}`}>No markers. Add one below.</p>}
      <ul className="m-0 p-0 list-none flex flex-col gap-2">
        {rows.map((r, i) => (
          <li key={i} className="flex flex-wrap items-end gap-2">
            <label className={label}>Date<input type="date" className={input} min={min} max={max} value={r.date} onChange={e => update(i, { date: e.target.value })} /></label>
            <label className={label}>Kind
              <select className={input} value={r.kind} onChange={e => update(i, { kind: e.target.value as MarkerKind })}>
                {(Object.keys(KIND_LABEL) as MarkerKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </select>
            </label>
            <label className={`${label} flex-1 min-w-[140px]`}>Label<input className={input} maxLength={60} value={r.label ?? ''} onChange={e => update(i, { label: e.target.value })} /></label>
            <button type="button" className={btnSecondary} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove<span className="sr-only"> marker {i + 1}</span></button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btnSecondary} onClick={() => setRows([...rows, { date: min, kind: 'flag', label: '' }])}>Add marker</button>
        <button type="button" className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save markers'}</button>
        <button type="button" className={btnSecondary} onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

export default function CodesAndMarkers({ month, setMonth }: { month: string; setMonth: (m: string) => void }) {
  const markers = useQuery({ queryKey: ['markers', month], queryFn: () => fetchMarkers(month) });
  const [editing, setEditing] = useState(false);
  const list = markers.data ?? [];
  const flags = list.filter(m => m.kind === 'flag');
  const holidays = list.filter(m => m.kind === 'holiday');

  const codes = [
    ...LEAVE_TYPES.map(l => ({ code: l.code, label: l.label, rule: l.rule, swatch: l.swatch, dashed: false })),
    { code: 'OFF', label: 'Scheduled day off', rule: 'full and part-time only', swatch: PALETTE.off, dashed: false },
    ...ACTIVITY_CODES.map(a => ({
      code: a.code === 'TRN' ? 'TRN M' : a.code, label: a.label, rule: a.rule,
      swatch: a.code === 'TRN' ? { ...PALETTE.micro, border: PALETTE.micro.fg } : { bg: '#ffffff', fg: '#111418', border: '#3b4450' }, dashed: true,
    })),
  ];

  return (
    <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
      <section className={`${card} p-4`} aria-labelledby="codes-heading">
        <h2 id="codes-heading" className={`${h2} mb-3`}>Leave and activity codes</h2>
        <ul className="m-0 p-0 list-none flex flex-col gap-2">
          {codes.map(c => (
            <li key={c.code} className="flex items-center gap-2.5">
              <span className={`inline-flex items-center justify-center min-w-[52px] h-6 rounded text-xs font-bold ${c.dashed ? 'border border-dashed' : ''}`}
                style={{ ...chipStyle(c.swatch), ...(c.dashed ? { borderColor: c.swatch.border, boxShadow: 'none' } : {}) }}>{c.code}</span>
              <span className="flex-1">{c.label}</span>
              <span className={`text-xs ${muted}`}>{c.rule}</span>
            </li>
          ))}
        </ul>
        <p className={`m-0 mt-3 text-[13px] ${muted}`}>Leave is added on each person’s profile. TRN uses the station’s letter (TRN M = training at Micro).</p>
      </section>

      <section className={`${card} p-4`} aria-labelledby="markers-heading">
        <div className="flex flex-wrap items-end justify-between gap-2 mb-3">
          <h2 id="markers-heading" className={h2}>Calendar markers</h2>
          <label className="flex flex-col gap-1 text-[13px] font-semibold">
            Month
            <input type="month" className={input} value={month} onChange={e => { if (e.target.value) { setMonth(e.target.value); setEditing(false); } }} />
          </label>
        </div>
        {markers.isLoading && <p className={muted}>Loading markers…</p>}
        {markers.isError && <p className={warnBox}>Couldn’t load markers: {(markers.error as Error).message}</p>}
        {markers.data && !editing && (
          <div className="flex flex-col gap-2">
            <div className="flex gap-2.5 items-center"><span className="min-w-[60px] text-center font-bold text-[#1d2a7a] bg-[#c9cff0] rounded px-1 py-0.5 text-xs">ATTEST</span>
              <span>Weekends: {attestText(list) || 'none'}</span></div>
            <div className="flex gap-2.5 items-center"><span className="min-w-[60px] text-center font-bold text-[#14622f]" aria-hidden>⚑</span>
              <span>Flag days: {flags.length ? flags.map(f => `${violationDate(f.date)}${f.label ? ` (${f.label})` : ''}`).join(', ') : 'none'}</span></div>
            <div className="flex gap-2.5 items-center"><span className="min-w-[60px] text-center font-bold text-[#1d2a7a]" aria-hidden>✱</span>
              <span>Holidays: {holidays.length ? holidays.map(f => `${violationDate(f.date)}${f.label ? ` (${f.label})` : ''}`).join(', ') : 'none'}</span></div>
            {list.some(m => (m as DayMarker & { synthesized?: boolean }).synthesized) && (
              <p className={`m-0 text-[13px] ${muted}`}>These are the defaults from the policy settings. Saving the markers keeps them for this month even if the policy changes.</p>
            )}
            <button type="button" className={`${btnSecondary} self-start mt-1`} onClick={() => setEditing(true)}>Edit markers</button>
          </div>
        )}
        {markers.data && editing && <MarkerEditor key={`${month}-${markers.dataUpdatedAt}`} month={month} initial={markers.data} onDone={() => setEditing(false)} />}
        <p className={`m-0 mt-3 text-[13px] ${muted}`}>Markers print above the date row and appear in the legend only when used. ATTEST and holiday defaults come from the policy on the Rules page.</p>
      </section>
    </div>
  );
}
