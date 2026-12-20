export type DraftMode = 'keep' | 'from' | 'all';
export interface DraftForm { mode: DraftMode; from: string }

interface Props {
  form: DraftForm;
  monthStart: string;
  monthEnd: string;
  dirty: boolean;
  busy: boolean;
  onChange: (f: DraftForm) => void;
  onRebuild: () => void;
}

const OPTIONS: { value: DraftMode; title: string; detail: string }[] = [
  { value: 'keep', title: 'Keep the schedule, fill gaps only', detail: 'Every existing assignment stays; only empty days are planned.' },
  { value: 'from', title: 'Replace from a date', detail: 'Days before the date stay as they are; from the date on, the month is rebuilt.' },
  { value: 'all', title: 'Replace the whole month', detail: 'Every day is rebuilt, manual edits included.' },
];

/** Draft settings: what to keep, and Rebuild. Locked cells and leave are always kept. */
export default function DraftSettingsForm({ form, monthStart, monthEnd, dirty, busy, onChange, onRebuild }: Props) {
  return (
    <form
      className="flex flex-col gap-4 border border-gray-200 rounded-xl p-4 bg-white"
      onSubmit={e => { e.preventDefault(); onRebuild(); }}
      aria-labelledby="draft-settings-heading"
    >
      <h2 id="draft-settings-heading" className="text-base font-bold text-gray-900 m-0">Draft settings</h2>
      <fieldset className="border-0 p-0 m-0 flex flex-col gap-1">
        <legend className="text-[12px] font-bold text-gray-700 mb-1">What to replace</legend>
        {OPTIONS.map(o => (
          <label key={o.value} className="flex gap-2.5 items-start min-h-[44px] py-1 cursor-pointer">
            <input
              type="radio"
              name="draft-mode"
              value={o.value}
              checked={form.mode === o.value}
              onChange={() => onChange({ ...form, mode: o.value })}
              className="w-[22px] h-[22px] mt-0.5 shrink-0"
            />
            <span>
              <span className="block text-[14px] font-semibold text-gray-900">{o.title}</span>
              <span className="block text-[13px] text-gray-700">{o.detail}</span>
            </span>
          </label>
        ))}
        {form.mode === 'from' && (
          <label className="flex items-center gap-2 ml-8 text-[13px] text-gray-800">
            From
            <input
              type="date"
              value={form.from}
              min={monthStart}
              max={monthEnd}
              onChange={e => onChange({ ...form, from: e.target.value })}
              className="min-h-[44px] px-2 border border-gray-300 rounded-lg text-[14px]"
            />
          </label>
        )}
      </fieldset>
      <fieldset className="border-0 p-0 m-0 flex flex-col gap-1">
        <legend className="text-[12px] font-bold text-gray-700 mb-1">Kept as they are</legend>
        <label className="flex gap-2.5 items-center min-h-[44px] text-[14px] text-gray-800">
          <input type="checkbox" checked readOnly disabled className="w-[22px] h-[22px]" /> Locked cells
        </label>
        <label className="flex gap-2.5 items-center min-h-[44px] text-[14px] text-gray-800">
          <input type="checkbox" checked={form.mode === 'keep'} readOnly disabled className="w-[22px] h-[22px]" /> Manual edits{form.mode === 'keep' ? '' : form.mode === 'from' ? ' (before the date only)' : ' (replaced)'}
        </label>
        <label className="flex gap-2.5 items-center min-h-[44px] text-[14px] text-gray-800">
          <input type="checkbox" checked readOnly disabled className="w-[22px] h-[22px]" /> Training and orientation
        </label>
        <label className="flex gap-2.5 items-center min-h-[44px] text-[14px] text-gray-800">
          <input type="checkbox" checked readOnly disabled className="w-[22px] h-[22px]" /> PTO and leave
        </label>
      </fieldset>
      <p className="text-[13px] text-gray-700 bg-[#f6f7f9] rounded-lg p-2.5 m-0">
        Same staff, rules and leave always give the same draft, so what you accept is exactly what you see here.
      </p>
      <button
        type="submit"
        disabled={busy}
        className="min-h-[44px] rounded-lg border font-semibold disabled:opacity-50"
        style={dirty ? { backgroundColor: '#1f4fd6', color: '#fff', borderColor: '#1f4fd6' } : { color: '#1f4fd6', borderColor: '#1f4fd6', backgroundColor: '#fff' }}
      >
        {busy ? 'Building…' : dirty ? 'Rebuild with these settings' : 'Rebuild draft'}
      </button>
    </form>
  );
}
