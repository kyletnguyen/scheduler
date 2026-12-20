import { useState } from 'react';
import type { IssueCard } from '../../utils/issueCards';
import { fixActionLabel } from '../../utils/issueCards';
import type { FixSuggestion } from '../../utils/coverage';

const TONE = {
  critical: { bg: '#fdecea', line: '#f3b8b2', ink: '#8a1f17', label: 'Critical' },
  review: { bg: '#fff7e6', line: '#f2d29b', ink: '#7a4a00', label: 'Review' },
  info: { bg: '#f6f7f9', line: '#e3e6ea', ink: '#3b4450', label: 'Info' },
} as const;

const COLLAPSED = 8;

interface Props {
  cards: IssueCard[];
  busy: boolean;
  onApplyFix: (card: IssueCard, fix: FixSuggestion) => void;
  onRemoveAssignment: (card: IssueCard) => void;
  onShowDay: (card: IssueCard) => void;
}

/** Issue cards as sentences, criticals first, each with a one-click fix when there is one. */
export default function IssuesStrip({ cards, busy, onApplyFix, onRemoveAssignment, onShowDay }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(false);
  if (cards.length === 0) return null;

  const critical = cards.filter(c => c.severity === 'critical').length;
  const review = cards.filter(c => c.severity === 'review').length;
  const shown = expanded ? cards : cards.slice(0, COLLAPSED);
  const summary = [critical ? `${critical} critical` : '', review ? `${review} to review` : ''].filter(Boolean).join(' · ') || 'notes only';

  return (
    <section aria-labelledby="issues-heading" className="mb-3">
      <div className="flex items-center justify-between gap-3 mb-2">
        <h3 id="issues-heading" className="text-[14px] font-bold text-gray-900">
          Issues <span className="font-semibold" style={{ color: critical ? TONE.critical.ink : TONE.review.ink }}>· {summary}</span>
        </h3>
        <button
          type="button"
          onClick={() => setHidden(h => !h)}
          aria-expanded={!hidden}
          className="min-h-[44px] px-2 text-[13px] font-semibold text-[#1f4fd6] hover:underline"
        >
          {hidden ? 'Show issues' : 'Hide issues'}
        </button>
      </div>
      {!hidden && (
        <>
          <ul className="grid gap-3 list-none p-0 m-0" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
            {shown.map(card => {
              const t = TONE[card.severity];
              const fix = card.fixes[0];
              return (
                <li key={card.id} className="rounded-[10px] border px-3.5 py-3 flex flex-col gap-1.5" style={{ borderColor: t.line, backgroundColor: t.bg }}>
                  <div className="flex justify-between gap-2 text-[12px] font-bold" style={{ color: t.ink }}>
                    <span>{t.label}</span>
                    {card.date ? (
                      <button type="button" onClick={() => onShowDay(card)} className="underline-offset-2 hover:underline" aria-label={`${card.when}: show in the grid`}>
                        {card.when}
                      </button>
                    ) : <span>{card.when}</span>}
                  </div>
                  <div className="font-semibold leading-snug text-[14px] text-gray-900">{card.title}</div>
                  {card.body && <div className="text-[13px] leading-snug text-[#4a525d]">{card.body}</div>}
                  <div className="flex flex-wrap gap-2 mt-auto pt-1">
                    {fix && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onApplyFix(card, fix)}
                        className="min-h-[44px] px-3 rounded-md border border-[#c9ced6] bg-white text-[13px] font-semibold hover:bg-gray-50 disabled:opacity-50"
                      >
                        {fixActionLabel(fix)}
                      </button>
                    )}
                    {card.removeAssignmentId !== undefined && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onRemoveAssignment(card)}
                        className="min-h-[44px] px-3 rounded-md border bg-white text-[13px] font-semibold hover:bg-red-50 disabled:opacity-50"
                        style={{ borderColor: TONE.critical.line, color: TONE.critical.ink }}
                      >
                        Remove assignment
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {cards.length > COLLAPSED && (
            <button type="button" onClick={() => setExpanded(e => !e)} className="mt-2 min-h-[44px] px-2 text-[13px] font-semibold text-[#1f4fd6] hover:underline">
              {expanded ? 'Show fewer' : `Show all ${cards.length} issues`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
