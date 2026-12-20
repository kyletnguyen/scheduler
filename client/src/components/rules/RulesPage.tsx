import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import toast from 'react-hot-toast';
import { useRules } from '../../hooks/usePolicy';
import { useSchedule } from '../../hooks/useSchedule';
import { isNotFound } from '../../api/http';
import {
  CONFIRMED_STORAGE_KEY, ENFORCEMENT_HINT, policyValueText, ENFORCEMENT_LABEL, checklistText, groupRules, monthTitle, parseConfirmed,
  rulesSummary, serializeConfirmed, statusText, toggleConfirmed, violationDate, violationHref, visibleRules,
} from '../../utils/rulesChecklist';
import type { SchedulingRule } from '../../types';
import PolicySettingsPanel from './PolicySettingsPanel';
import { btnPrimary, btnSecondary, card, h1, h2, input, muted, warnBox } from '../layout/styles';

function loadConfirmed(): Set<string> {
  try { return parseConfirmed(localStorage.getItem(CONFIRMED_STORAGE_KEY)); } catch { return new Set(); }
}

const STATUS_STYLE: Record<SchedulingRule['status'], string> = {
  holds: 'bg-[#e6f4ea] text-[#185c2e]',
  violated: 'bg-[#fdecea] text-[#8a1f17]',
  'not-checked': 'bg-[#f1f3f5] text-[#3b4450]',
};

function RuleRow({ rule, month, confirmed, onToggle }: { rule: SchedulingRule; month: string; confirmed: boolean; onToggle: () => void }) {
  const [open, setOpen] = useState(false);
  const listId = `viol-${rule.id}`;
  return (
    <li className="border-t border-[#e3e6ea] first:border-t-0 px-4 py-3.5 flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <label className="inline-flex items-center gap-2 min-h-[44px] text-[13px] font-semibold cursor-pointer select-none shrink-0">
          <input type="checkbox" className="w-5 h-5 accent-[#1f4fd6]" checked={confirmed} onChange={onToggle} />
          Confirmed
        </label>
        <div className="flex-1 min-w-[240px] pt-2.5">
          <div className="font-semibold text-[15px] text-[#111418]">{rule.title}</div>
          {rule.description && <p className={`m-0 mt-1 text-[13px] leading-snug ${muted}`}>{rule.description}</p>}
          <div className="flex flex-wrap gap-1.5 mt-2" aria-label="How it is enforced">
            {rule.enforcedBy.map(e => (
              <span key={e} title={ENFORCEMENT_HINT[e]} className="text-xs font-semibold px-2 py-0.5 rounded-full border border-[#c9ced6] bg-white text-[#3b4450]">
                {ENFORCEMENT_LABEL[e] ?? e}
              </span>
            ))}
            {rule.policyKey && (
              <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-[#eef2fd] text-[#163aa3]">
                Policy{policyValueText(rule.policyValue) ? `: ${policyValueText(rule.policyValue)}` : ''}
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 pt-1.5">
          {rule.status === 'violated' ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen(!open)}
              className={`min-h-[44px] px-3 rounded-lg text-sm font-bold ${STATUS_STYLE.violated} hover:brightness-95`}
            >
              {statusText(rule)} <span aria-hidden>{open ? '▴' : '▾'}</span>
            </button>
          ) : (
            <span className={`inline-flex items-center min-h-[44px] px-3 rounded-lg text-sm font-bold ${STATUS_STYLE[rule.status]}`}>{statusText(rule)}</span>
          )}
        </div>
      </div>

      {rule.status === 'violated' && open && (
        <ul id={listId} className="m-0 ml-0 sm:ml-[118px] p-0 list-none flex flex-col divide-y divide-[#eef0f3] border border-[#f3c9c4] rounded-lg bg-[#fffafa]">
          {rule.violations.length === 0 && <li className="px-3 py-2 text-sm">The server reported a violation without details.</li>}
          {rule.violations.map((v, i) => (
            <li key={i} className="px-3 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              {v.date && <span className="font-semibold tabular-nums min-w-[92px]">{violationDate(v.date)}</span>}
              {v.employee && <span className="font-semibold">{v.employee}</span>}
              <span className="flex-1 min-w-[200px] text-[#3b4450]">{v.detail}</span>
              {v.date && <Link to={violationHref(month, v)} className="min-h-[44px] inline-flex items-center font-semibold">Open day board</Link>}
              <Link to={`/?month=${v.date ? v.date.slice(0, 7) : month}`} className="min-h-[44px] inline-flex items-center font-semibold">Month view</Link>
            </li>
          ))}
        </ul>
      )}

      <details className="sm:ml-[118px] text-[13px]">
        <summary className="cursor-pointer min-h-[44px] inline-flex items-center font-semibold text-[#3b4450]">
          Verified by {rule.tests.length} test{rule.tests.length === 1 ? '' : 's'}
        </summary>
        {rule.tests.length === 0
          ? <p className={`m-0 mb-1 ${muted}`}>No automated test covers this rule yet.</p>
          : (
            <ul className="m-0 mb-1 pl-5 flex flex-col gap-1 text-[#3b4450]">
              {rule.tests.map(t => <li key={t} className="break-words">{t}</li>)}
            </ul>
          )}
      </details>
    </li>
  );
}

export default function RulesPage() {
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : format(new Date(), 'yyyy-MM');
  const rules = useRules(month);
  const [confirmed, setConfirmed] = useState<Set<string>>(loadConfirmed);

  const toggle = (id: string) => {
    const next = toggleConfirmed(confirmed, id);
    setConfirmed(next);
    try { localStorage.setItem(CONFIRMED_STORAGE_KEY, serializeConfirmed(next)); } catch { /* private mode */ }
  };

  const { data: monthRows = [] } = useSchedule(month);
  const hasTraining = monthRows.some(a => a.activity != null && a.activity !== 'work');
  const data = useMemo(
    () => (rules.data ? { ...rules.data, rules: visibleRules(rules.data.rules, hasTraining) } : undefined),
    [rules.data, hasTraining],
  );
  const groups = useMemo(() => groupRules(data?.rules ?? []), [data]);
  const summary = rulesSummary(data?.rules ?? [], confirmed);

  const copy = () => {
    if (!data) return;
    const text = checklistText(data, confirmed, { generatedOn: format(new Date(), 'yyyy-MM-dd') });
    navigator.clipboard.writeText(text).then(() => toast.success('Checklist copied'), () => toast.error('Copy failed'));
  };

  return (
    <div className="max-w-[1200px] mx-auto flex flex-col gap-5 text-sm text-[#111418]">
      <header className="flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <h1 className={h1}>Rules</h1>
          <p className={`m-0 mt-1 ${muted}`}>Every rule the scheduler follows, how it is enforced, and whether it holds for {monthTitle(month)}.</p>
        </div>
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
          Month
          <input type="month" className={input} value={month} onChange={e => e.target.value && setParams({ month: e.target.value })} />
        </label>
        <button type="button" className={btnPrimary} onClick={copy} disabled={!data}>Copy checklist</button>
      </header>

      <PolicySettingsPanel month={month} />

      {rules.isLoading && <p className={muted}>Loading rules…</p>}
      {rules.isError && (
        <div className={warnBox} role="status">
          {isNotFound(rules.error)
            ? 'This server doesn’t have the rules checklist yet (GET /api/rules). Update the server to see each rule’s status here.'
            : `Couldn’t load the rules: ${(rules.error as Error).message}`}
          <button type="button" className={`${btnSecondary} ml-3`} onClick={() => rules.refetch()}>Try again</button>
        </div>
      )}

      {data && (
        <>
          <div className="flex flex-wrap gap-x-6 gap-y-2 items-center px-4 py-3 rounded-xl bg-[#f6f7f9]" role="status">
            <span className="font-bold">{summary.total} rules</span>
            <span className="text-[#185c2e] font-semibold">✓ {summary.holds} hold</span>
            <span className={summary.violated ? 'text-[#8a1f17] font-semibold' : muted}>✕ {summary.violated} violated{summary.violated ? ` (${summary.violations} violation${summary.violations === 1 ? '' : 's'})` : ''}</span>
            <span className={muted}>– {summary.notChecked} not checked</span>
            <span className="ml-auto font-semibold">{summary.confirmed} of {summary.total} confirmed</span>
          </div>
          {groups.map(g => (
            <section key={g.category} className={card} aria-labelledby={`cat-${g.category}`}>
              <h2 id={`cat-${g.category}`} className={`${h2} px-4 pt-4 pb-2`}>{g.category}</h2>
              <ul className="m-0 p-0 list-none">
                {g.rules.map(r => (
                  <RuleRow key={r.id} rule={r} month={month} confirmed={confirmed.has(r.id)} onToggle={() => toggle(r.id)} />
                ))}
              </ul>
            </section>
          ))}
          <p className={`text-[13px] ${muted}`}>“Confirmed” ticks are saved in this browser only. Use Copy checklist to share them.</p>
        </>
      )}
    </div>
  );
}
