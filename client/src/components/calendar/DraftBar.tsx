interface Props {
  /** "27 changes (12 people)" */
  summary: string;
  /** "Fill gaps only", "Replace from Tue Dec 15", "Replace the whole month" */
  modeText: string;
  edits: number;
  onlyChanged: boolean;
  updating: boolean;
  accepting: boolean;
  onToggleOnlyChanged: (v: boolean) => void;
  onUndo: () => void;
  onDiscard: () => void;
  onAccept: () => void;
}

/** Sticky bar while a draft is shown on the month view. */
export default function DraftBar(p: Props) {
  return (
    <section
      aria-label="Draft"
      className="sticky top-0 z-30 mb-3 rounded-xl border-2 px-4 py-2.5 shadow-sm"
      style={{ backgroundColor: '#eef2fd', borderColor: '#1f4fd6' }}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="m-0 text-[16px] font-bold text-[#0f2a7a]" aria-live="polite">
          Draft · {p.summary}
          <span className="ml-2 text-[13px] font-semibold text-[#163aa3]">{p.modeText}{p.edits ? ` · ${p.edits} decided by you` : ''}{p.updating ? ' · updating…' : ''}</span>
        </h2>
        <label className="flex items-center gap-2 min-h-[44px] text-[14px] font-semibold text-gray-900 cursor-pointer">
          <input
            type="checkbox"
            role="switch"
            checked={p.onlyChanged}
            onChange={e => p.onToggleOnlyChanged(e.target.checked)}
            className="w-[20px] h-[20px] accent-[#1f4fd6]"
          />
          Show only changed rows
        </label>
        <div className="ml-auto flex items-center gap-2">
          {p.edits > 0 && (
            <button type="button" onClick={p.onUndo} disabled={p.accepting} className="min-h-[44px] px-3 rounded-lg text-[14px] font-semibold text-[#1f4fd6] hover:underline disabled:opacity-50">
              Undo last
            </button>
          )}
          <button type="button" onClick={p.onDiscard} disabled={p.accepting} className="min-h-[44px] px-4 rounded-lg border border-gray-300 bg-white text-[14px] font-semibold hover:bg-gray-50 disabled:opacity-50">
            Discard
          </button>
          <button
            type="button"
            onClick={p.onAccept}
            disabled={p.updating || p.accepting}
            title={p.updating ? 'Wait for the draft to finish updating' : undefined}
            className="min-h-[44px] px-5 rounded-lg text-[14px] font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: '#1f4fd6' }}
          >
            {p.accepting ? 'Saving…' : 'Accept'}
          </button>
        </div>
      </div>
      <p className="m-0 mt-0.5 text-[13px] text-gray-800">
        Nothing is saved until you accept. Click a changed cell to keep what's there now, or move people as usual.
      </p>
    </section>
  );
}
