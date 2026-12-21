import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSaveSetting, useSettings } from '../../hooks/usePolicy';
import { useEmployees } from '../../hooks/useEmployees';
import { isNotFound } from '../../api/http';
import {
  ATTEST_WEEKENDS, HOLIDAY_TOKENS, MONTH_NAMES, daysInHolidayMonth, holidayName, holidayValue,
  normaliseHolidays, rotationHelper,
} from '../../utils/policy';
import type { PolicyKey, PolicySettings } from '../../types';
import { btnGhost, btnSecondary, critBox, h2, infoBox, input, label, muted, okText, sectionCard, seg, segGroup, warnBox } from '../layout/styles';

type SaveStatus = 'idle' | 'saving' | 'saved' | { error: string; value: unknown };
type Slot = PolicyKey;

/**
 * Settings saver shared by both cards: each change saves at once, the control shows the new
 * value immediately, and the status ("Saving…", "Saved", an error) shows next to that setting.
 */
function useSettingSaver() {
  const settings = useSettings();
  const save = useSaveSetting();
  const [draft, setDraft] = useState<Partial<PolicySettings>>({});
  const [status, setStatus] = useState<Partial<Record<Slot, SaveStatus>>>({});
  const timers = useRef<Partial<Record<Slot, ReturnType<typeof setTimeout>>>>({});
  useEffect(() => () => { Object.values(timers.current).forEach(t => t && clearTimeout(t)); }, []);

  const put = <K extends PolicyKey>(key: K, value: PolicySettings[K], after?: () => void) => {
    const t = timers.current[key]; if (t) clearTimeout(t);
    setDraft(d => ({ ...d, [key]: value }));
    setStatus(s => ({ ...s, [key]: 'saving' }));
    save.mutate({ key, value }, {
      onSuccess: () => {
        setDraft(d => { const n = { ...d }; delete n[key]; return n; });
        setStatus(s => ({ ...s, [key]: 'saved' }));
        after?.();
        timers.current[key] = setTimeout(() => setStatus(s => (s[key] === 'saved' ? { ...s, [key]: 'idle' } : s)), 3000);
      },
      onError: (e: Error) => {
        setDraft(d => { const n = { ...d }; delete n[key]; return n; });
        setStatus(s => ({ ...s, [key]: { error: e.message, value } }));
      },
    });
  };
  const shown = <K extends PolicyKey>(key: K): PolicySettings[K] | undefined =>
    (key in draft ? draft[key] : settings.data?.[key]) as PolicySettings[K] | undefined;
  /** Re-send the value whose save failed. */
  const retry = (key: PolicyKey) => { const st = status[key]; if (st && typeof st === 'object') put(key, st.value as never); };
  return { settings, put, shown, status, retry };
}

function StatusSlot({ status, savedText = 'Saved' }: { status?: SaveStatus; savedText?: string }) {
  return (
    <span className="min-h-[20px] text-[13px] font-semibold" aria-live="polite" role="status">
      {status === 'saving' && <span className={muted}>Saving…</span>}
      {status === 'saved' && <span className={okText}>{savedText}</span>}
    </span>
  );
}

function SaveError({ status, retry }: { status?: SaveStatus; retry: () => void }) {
  if (!status || typeof status !== 'object') return null;
  return (
    <p role="alert" className={`m-0 ${critBox}`}>
      Couldn’t save. Your earlier choice is still in place.{' '}
      <button type="button" className="underline font-semibold" onClick={retry}>Try again</button>
    </p>
  );
}

function CardHeader({ id, title, tag, tagTone, sub }: { id: string; title: string; tag: string; tagTone: 'blue' | 'gray'; sub: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 id={id} className={h2}>{title}</h2>
        <span className={`inline-flex items-center h-6 px-2.5 rounded-full text-xs font-bold ${tagTone === 'blue' ? 'bg-[#eef2fd] text-[#163aa3]' : 'bg-[#eceff3] text-[#3b4450]'}`}>{tag}</span>
      </div>
      <p className={`m-0 text-[13px] ${muted}`}>{sub}</p>
    </div>
  );
}

function LoadState({ settings }: { settings: ReturnType<typeof useSettings> }): ReactNode {
  if (settings.isLoading) return <p className={`m-0 ${muted}`}>Loading…</p>;
  if (isNotFound(settings.error)) return <div className={warnBox}>This server doesn’t support lab settings yet.</div>;
  return (
    <div className={warnBox}>
      Couldn’t load these settings.{' '}
      <button type="button" className="underline font-semibold" onClick={() => settings.refetch()}>Try again</button>
    </div>
  );
}

const Divider = () => <div className="h-px bg-[#e3e6ea]" aria-hidden />;

function OptionTile({ name, value, on, title, helper, onPick }: { name: string; value: string; on: boolean; title: string; helper: string; onPick: () => void }) {
  return (
    <label className={`flex items-start gap-3 min-h-[44px] rounded-lg cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#1f4fd6] has-[:focus-visible]:ring-offset-1 ${
      on ? 'border-2 border-[#1f4fd6] bg-[#eef2fd] px-[13px] py-[11px]' : 'border border-[#d5d9df] bg-white px-3.5 py-3 hover:bg-gray-50'}`}>
      <input type="radio" name={name} value={value} checked={on} onChange={onPick} className="shrink-0 w-[18px] h-[18px] mt-0.5 accent-[#1f4fd6]" />
      <span className="flex flex-col gap-0.5">
        <span className={`text-[15px] ${on ? 'font-semibold' : 'font-medium'} text-[#111418]`}>{title}</span>
        <span className={`text-[13px] ${muted}`}>{helper}</span>
      </span>
    </label>
  );
}

function Question<K extends 'mlt_alone_weekend_hema_chem' | 'supervisor_weekend_rotation'>({ k, question, options, saver }: {
  k: K;
  question: string;
  options: { value: PolicySettings[K]; title: string; helper: string }[];
  saver: ReturnType<typeof useSettingSaver>;
}) {
  const value = saver.shown(k);
  const st = saver.status[k];
  return (
    <fieldset className="m-0 p-0 border-0 min-w-0 flex flex-col gap-2" disabled={st === 'saving'}>
      <legend className="p-0 mb-2 w-full text-[15px] font-semibold text-[#111418]">
        <span className="flex flex-wrap justify-between items-baseline gap-x-3">
          <span>{question}</span>
          <StatusSlot status={st} />
        </span>
      </legend>
      {options.map(o => (
        <OptionTile key={String(o.value)} name={k} value={String(o.value)} on={value === o.value} title={o.title} helper={o.helper}
          onPick={() => { if (value !== o.value) saver.put(k, o.value); }} />
      ))}
      <SaveError status={st} retry={() => saver.retry(k)} />
    </fieldset>
  );
}

/** Left card: the two choices Auto-Generate follows. */
export function WeekendStaffingCard({ className = '' }: { className?: string }) {
  const saver = useSettingSaver();
  const employees = useEmployees();
  const supervisors = useMemo(() => (employees.data ?? []).filter(e => e.role === 'admin' && e.is_active !== 0).length, [employees.data]);
  return (
    <section id="weekend-staffing" aria-labelledby="ws-heading" className={`${sectionCard} gap-[18px] scroll-mt-4 ${className}`}>
      <CardHeader id="ws-heading" title="Weekend staffing" tag="Auto-Generate follows these" tagTone="blue"
        sub="Used the next time you generate a month. Months already made stay as they are until you regenerate them." />
      {!saver.settings.data ? <LoadState settings={saver.settings} /> : (
        <>
          <Question k="mlt_alone_weekend_hema_chem" saver={saver}
            question="Can an MLT work Hematology/UA or Chemistry alone on a weekend?"
            options={[
              { value: 'allowed', title: 'Yes, an MLT can work it alone', helper: 'A CLS is still on site elsewhere in the lab.' },
              { value: 'not_allowed', title: 'No, always pair the MLT with a CLS', helper: 'Needs more CLS weekend shifts.' },
            ]} />
          <Divider />
          <Question k="supervisor_weekend_rotation" saver={saver}
            question="How should supervisors cover weekends?"
            options={[
              { value: 'every_nth', title: 'Take turns, one supervisor every weekend', helper: rotationHelper(employees.data ? supervisors : NaN) },
              { value: 'once_per_month', title: 'Each works at most one weekend a month', helper: 'Some weekends may have no supervisor.' },
            ]} />
        </>
      )}
    </section>
  );
}

/** Right card: holidays and the ATTEST band (labels only). */
export function HolidaysCard({ className = '' }: { className?: string }) {
  const saver = useSettingSaver();
  const [month, setMonth] = useState(() => new Date().getMonth() + 1);
  const [day, setDay] = useState(1);
  const [note, setNote] = useState<{ text: string; undo?: string[] } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);

  const holidays = normaliseHolidays((saver.shown('holidays') as string[] | undefined) ?? []);
  const pending = holidayValue(month, day);
  const duplicate = holidays.includes(pending);
  const missingFloating = HOLIDAY_TOKENS.filter(t => !holidays.includes(t.token));
  const hs = saver.status.holidays;
  const attest = saver.shown('attest_pattern');
  const as = saver.status.attest_pattern;

  const changeHolidays = (next: string[], text: string, undo?: string[]) => {
    setNote(null);
    saver.put('holidays', normaliseHolidays(next), () => {
      setNote({ text, undo });
      clearTimeout(noteTimer.current);
      noteTimer.current = setTimeout(() => setNote(null), 6000);
    });
  };

  return (
    <section aria-labelledby="hl-heading" className={`${sectionCard} gap-[18px] ${className}`}>
      <CardHeader id="hl-heading" title="Holidays and sheet labels" tag="Labels only" tagTone="gray"
        sub="These add marks to the schedule, printout and emails. They don’t change who works." />
      {!saver.settings.data ? <LoadState settings={saver.settings} /> : (
        <>
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h3 className="m-0 text-[15px] font-semibold text-[#111418]">Holidays</h3>
              <span className="min-h-[20px] text-[13px] font-semibold inline-flex items-center gap-1" aria-live="polite" role="status">
                {hs === 'saving' && <span className={muted}>Saving…</span>}
                {hs !== 'saving' && note && <span className={okText}>{note.text}</span>}
                {hs !== 'saving' && note?.undo && (
                  <button type="button" className={`${btnGhost} min-h-[32px] px-2`} onClick={() => { const u = note.undo!; changeHolidays(u, 'Put back.'); }}>Undo</button>
                )}
              </span>
            </div>
            <p className={`m-0 text-[13px] ${muted}`}>Shown as <span aria-hidden>✱</span><span className="sr-only">a star</span> over the date. Stations still need their usual staff that day.</p>
            {holidays.length === 0 ? (
              <p className={`m-0 ${infoBox}`}>No holidays yet. Add a date below; it repeats every year.</p>
            ) : (
              <ul aria-label="Holidays" className="m-0 p-0 list-none">
                {holidays.map(h => {
                  const { name, sub } = holidayName(h);
                  return (
                    <li key={h} className="flex items-center gap-2.5 min-h-[44px] border-b border-[#f0f1f3] last:border-b-0">
                      <span aria-hidden className="w-3.5 font-bold text-[#1d2a7a]">✱</span>
                      <span className="flex-1 min-w-0"><span className="font-semibold">{name}</span>{sub && <span className={`text-[13px] ${muted}`}> · {sub}</span>}</span>
                      <button type="button" disabled={hs === 'saving'}
                        className={`${btnGhost} text-[#4a525d] hover:text-[#b42318] hover:bg-transparent`}
                        onClick={() => changeHolidays(holidays.filter(x => x !== h), `Removed ${name}.`, holidays)}>
                        Remove<span className="sr-only"> {name}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
              e.preventDefault();
              if (duplicate) return;
              changeHolidays([...holidays, pending], `Added ${holidayName(pending).name}.`);
            }}>
              <label className={label}>Month
                <select className={`${input} w-[132px]`} value={month} onChange={e => { const m = Number(e.target.value); setMonth(m); setDay(d => Math.min(d, daysInHolidayMonth(m))); }}>
                  {MONTH_NAMES.map((n, i) => <option key={n} value={i + 1}>{n}</option>)}
                </select>
              </label>
              <label className={label}>Day
                <select className={`${input} w-[76px]`} value={day} onChange={e => setDay(Number(e.target.value))}>
                  {Array.from({ length: daysInHolidayMonth(month) }, (_, i) => i + 1).map(d => <option key={d} value={d}>{d}</option>)}
                </select>
              </label>
              <button type="submit" className={btnSecondary} disabled={duplicate || hs === 'saving'}>Add holiday</button>
            </form>
            <p className={`m-0 text-[13px] ${muted}`} role="status">
              {duplicate ? `${holidayName(pending).name} is already on the list.` : 'Each date repeats every year.'}
            </p>
            {missingFloating.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className={`text-[13px] ${muted}`}>Holidays that move each year:</span>
                {missingFloating.map(t => (
                  <button key={t.token} type="button" className={btnSecondary} disabled={hs === 'saving'}
                    onClick={() => changeHolidays([...holidays, t.token], `Added ${t.name}.`)}>Add {t.name}</button>
                ))}
              </div>
            )}
            <SaveError status={hs} retry={() => saver.retry('holidays')} />
          </div>

          <Divider />

          <fieldset className="m-0 p-0 border-0 min-w-0 flex flex-col gap-2" disabled={as === 'saving'}>
            <legend className="p-0 mb-2 w-full text-[15px] font-semibold text-[#111418]">
              <span className="flex flex-wrap justify-between items-baseline gap-x-3">
                <span>ATTEST band on weekends</span>
                <StatusSlot status={as} />
              </span>
            </legend>
            <div role="group" aria-label="ATTEST band" className={segGroup}>
              {ATTEST_WEEKENDS.options.map(o => (
                <button key={o.value} type="button" aria-pressed={attest === o.value} className={seg(attest === o.value)}
                  onClick={() => { if (attest !== o.value) saver.put('attest_pattern', o.value); }}>
                  {o.value === 'none' ? 'Off' : 'Every other weekend'}
                </button>
              ))}
            </div>
            <p className={`m-0 text-[13px] ${muted}`}>
              Prints “ATTEST” over every other Sat–Sun, like the paper sheet. To change one weekend, use{' '}
              <a href="#markers-heading" className="font-semibold text-[#1f4fd6] underline">Calendar markers</a>.
            </p>
            <SaveError status={as} retry={() => saver.retry('attest_pattern')} />
          </fieldset>
        </>
      )}
    </section>
  );
}
