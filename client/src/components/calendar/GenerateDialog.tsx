import { useState, useEffect } from 'react';
import { UI_COLORS } from '../../utils/stationStyles';

export type GenerateMode = 'keep' | 'from-today' | 'replace';

interface Props {
  monthLabel: string;
  /** Assignments currently in the month. */
  total: number;
  /** Assignments dated today or later (only used when the month contains today). */
  fromToday: number;
  /** Today's date label (e.g. "Sat 12/19"), or null when today is not in this month. */
  todayLabel: string | null;
  busy: boolean;
  onGenerate: (mode: GenerateMode) => void;
  onClose: () => void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Auto-Generate options. Default keeps every existing assignment (manual edits, past days)
 * and only fills the gaps; replacing is opt-in and says how much will be removed.
 */
export default function GenerateDialog({ monthLabel, total, fromToday, todayLabel, busy, onGenerate, onClose }: Props) {
  const [mode, setMode] = useState<GenerateMode>('keep');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const removed = mode === 'replace' ? total : mode === 'from-today' ? fromToday : 0;
  const destructive = removed > 0;

  const options: { value: GenerateMode; title: string; detail: string; hidden?: boolean }[] = [
    {
      value: 'keep',
      title: 'Keep existing assignments, fill gaps only',
      detail: total > 0
        ? `All ${plural(total, 'assignment')} stay exactly as they are (manual edits included); the generator plans the rest of the month around them.`
        : 'Nothing is scheduled yet — the whole month will be generated.',
    },
    {
      value: 'from-today',
      title: `Replace from today onward${todayLabel ? ` (${todayLabel})` : ''}`,
      detail: `Removes ${plural(fromToday, 'assignment')} dated today or later and regenerates those days. Past days are kept.`,
      hidden: !todayLabel || total === 0,
    },
    {
      value: 'replace',
      title: 'Replace the whole month',
      detail: `Removes all ${plural(total, 'assignment')}, including manual and forced ones, and starts over.`,
      hidden: total === 0,
    },
  ];

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={() => !busy && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-title"
        className="bg-white rounded-xl shadow-2xl w-full max-w-md mx-4 overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-5 py-4">
          <h3 id="generate-title" className="text-base font-bold text-gray-900">Auto-Generate — {monthLabel}</h3>
          <fieldset className="mt-3 space-y-2">
            <legend className="sr-only">What to do with existing assignments</legend>
            {options.filter(o => !o.hidden).map(o => (
              <label
                key={o.value}
                className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer ${mode === o.value ? 'border-blue-600 bg-blue-50/60' : 'border-gray-200 hover:bg-gray-50'}`}
              >
                <input
                  type="radio"
                  name="generate-mode"
                  value={o.value}
                  checked={mode === o.value}
                  onChange={() => setMode(o.value)}
                  className="mt-1 w-4 h-4"
                />
                <span>
                  <span className="block text-sm font-semibold text-gray-900">{o.title}</span>
                  <span className="block text-xs text-gray-600 mt-0.5 leading-relaxed">{o.detail}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {destructive && (
            <p className="mt-3 text-sm font-semibold px-3 py-2 rounded" style={{ backgroundColor: UI_COLORS.critical.bg, color: UI_COLORS.critical.fg }}>
              {plural(removed, 'assignment')} will be removed.
            </p>
          )}
        </div>
        <div className="px-5 py-3 bg-gray-50 flex justify-end gap-2 border-t border-gray-100">
          <button
            onClick={onClose}
            disabled={busy}
            className="px-4 min-h-[44px] text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={() => onGenerate(mode)}
            disabled={busy}
            className="px-4 min-h-[44px] text-sm font-semibold text-white rounded-lg hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: destructive ? UI_COLORS.critical.fg : UI_COLORS.primary }}
          >
            {busy ? 'Generating…' : destructive ? `Remove ${removed} & generate` : 'Generate'}
          </button>
        </div>
      </div>
    </div>
  );
}
