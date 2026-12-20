import { useEffect, useRef, useState } from 'react';
import type { DraftBase } from './useDraftMode';

type Mode = 'keep' | 'from' | 'all';

const OPTIONS: { value: Mode; title: string; detail: string }[] = [
  { value: 'keep', title: 'Fill gaps only (keep the schedule)', detail: 'Everything already on the schedule stays. Only empty days are planned.' },
  { value: 'from', title: 'Replace from a date', detail: 'Days before the date and your hand edits stay. From the date on, the rest is planned again.' },
  { value: 'all', title: 'Replace the whole month', detail: 'Your hand edits are replaced too. Locked cells and leave stay.' },
];

interface Props {
  month: string;
  monthLabel: string;
  monthStart: string;
  monthEnd: string;
  defaultFrom: string;
  /** False on an older server without draft previews. */
  supported: boolean;
  onPreview: (b: DraftBase) => void;
  onClose: () => void;
}

/** Auto-Generate: what to keep, then Preview. Nothing is saved until the draft is accepted. */
export default function GenerateDialog({ month, monthLabel, monthStart, monthEnd, defaultFrom, supported, onPreview, onClose }: Props) {
  const [mode, setMode] = useState<Mode>('keep');
  const [from, setFrom] = useState(defaultFrom);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);

  const fromOk = from >= monthStart && from <= monthEnd;
  const submit = () => {
    if (mode === 'from' && !fromOk) return;
    onPreview(mode === 'all' ? { month, clear: true } : mode === 'from' ? { month, from } : { month });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="gen-title"
        className="bg-white rounded-xl shadow-2xl border border-gray-200 w-[460px] max-w-[95vw] p-5 flex flex-col gap-4"
        onClick={e => e.stopPropagation()}
        onSubmit={e => { e.preventDefault(); submit(); }}
      >
        <div>
          <h2 id="gen-title" className="m-0 text-lg font-bold text-gray-900">Auto-Generate {monthLabel}</h2>
          <p className="m-0 mt-1 text-[13px] text-gray-700">You'll see the draft on the schedule first. Nothing is saved until you accept it.</p>
        </div>
        <fieldset className="border-0 p-0 m-0 flex flex-col gap-1">
          <legend className="sr-only">What to do with the current schedule</legend>
          {OPTIONS.map((o, i) => (
            <label key={o.value} className={`flex gap-2.5 items-start rounded-lg px-2 py-2 cursor-pointer ${mode === o.value ? 'bg-[#eef2fd]' : 'hover:bg-gray-50'}`}>
              <input
                ref={i === 0 ? first : undefined}
                type="radio"
                name="gen-mode"
                value={o.value}
                checked={mode === o.value}
                onChange={() => setMode(o.value)}
                className="w-[20px] h-[20px] mt-0.5 shrink-0 accent-[#1f4fd6]"
              />
              <span className="flex-1">
                <span className="block text-[14px] font-semibold text-gray-900">{o.title}</span>
                <span className="block text-[13px] text-gray-700">{o.detail}</span>
                {o.value === 'from' && mode === 'from' && (
                  <span className="flex items-center gap-2 mt-1.5 text-[13px] text-gray-800">
                    From
                    <input
                      type="date"
                      aria-label="Replace from"
                      value={from}
                      min={monthStart}
                      max={monthEnd}
                      onChange={e => setFrom(e.target.value)}
                      className="min-h-[40px] px-2 border border-gray-300 rounded-lg text-[14px]"
                    />
                    {!fromOk && <span className="text-[#8a1f17] font-semibold">Pick a day in {monthLabel}</span>}
                  </span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
        {!supported && (
          <p role="alert" className="m-0 rounded-lg p-2.5 text-[13px]" style={{ backgroundColor: '#fdecea', color: '#8a1f17' }}>
            This server can't preview drafts. Update the app, then try again.
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="min-h-[44px] px-4 rounded-lg border border-gray-300 bg-white font-semibold hover:bg-gray-50">Cancel</button>
          <button
            type="submit"
            disabled={!supported || (mode === 'from' && !fromOk)}
            className="min-h-[44px] px-5 rounded-lg font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: '#1f4fd6' }}
          >
            Preview
          </button>
        </div>
      </form>
    </div>
  );
}
