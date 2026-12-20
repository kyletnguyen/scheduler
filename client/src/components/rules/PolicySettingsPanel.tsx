import { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useSaveSetting, useSettings } from '../../hooks/usePolicy';
import { isNotFound } from '../../api/http';
import { POLICY_CHOICES, HOLIDAY_CONSEQUENCE, HOLIDAY_TOKENS, holidayLabel, normaliseHolidays, toHolidayValue, type PolicyOption } from '../../utils/policy';
import type { PolicyKey, PolicySettings } from '../../types';
import { btnSecondary, card, h2, input, muted, seg, segGroup, warnBox } from '../layout/styles';

/** Lab-wide policy (GET/PUT /api/settings). Each change saves at once and asks for a regenerate. */
export default function PolicySettingsPanel({ month }: { month: string }) {
  const settings = useSettings();
  const save = useSaveSetting();
  const [savedKey, setSavedKey] = useState<PolicyKey | null>(null);
  const [newHoliday, setNewHoliday] = useState('');

  const put = <K extends PolicyKey>(key: K, value: PolicySettings[K]) => {
    save.mutate({ key, value }, {
      onSuccess: () => { setSavedKey(key); toast.success('Saved · regenerate to apply'); },
      onError: (e: Error) => toast.error(e.message),
    });
  };

  if (settings.isLoading) return <section className={`${card} p-5`}><p className={muted}>Loading policy settings…</p></section>;
  if (settings.isError || !settings.data) {
    return (
      <section className={`${card} p-5`} aria-labelledby="policy-heading">
        <h2 id="policy-heading" className={h2}>Policy settings</h2>
        <p className={`${warnBox} mt-3`}>
          {isNotFound(settings.error)
            ? 'This server doesn’t have policy settings yet (GET /api/settings). Update the server to change them here.'
            : `Couldn’t load policy settings: ${(settings.error as Error)?.message ?? 'unknown error'}`}
        </p>
      </section>
    );
  }

  const data = settings.data;
  const holidays = normaliseHolidays(data.holidays ?? []);

  return (
    <section className={`${card} p-5 flex flex-col gap-5`} aria-labelledby="policy-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="policy-heading" className={h2}>Policy settings</h2>
        <span className={`text-[13px] ${muted}`}>Lab-wide. Changes apply the next time you generate a month.</span>
      </div>

      {savedKey && (
        <div className={`${warnBox} flex flex-wrap items-center gap-3`} role="status">
          <span><strong>Saved.</strong> Regenerate to apply — months already generated keep their current assignments.</span>
          <Link to={`/?month=${month}`} className="font-semibold underline min-h-[44px] inline-flex items-center">Open the month to regenerate</Link>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        {POLICY_CHOICES.map(choice => {
          const value = data[choice.key] as string | undefined;
          const options = choice.options as PolicyOption<string>[];
          const current = options.find(o => o.value === value);
          return (
            <div key={choice.key} className="flex flex-col gap-2.5">
              <h3 id={`pol-${choice.key}`} className="m-0 text-[15px] font-semibold">{choice.title}</h3>
              <div role="group" aria-labelledby={`pol-${choice.key}`} className={segGroup}>
                {options.map(o => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={value === o.value}
                    disabled={save.isPending}
                    className={seg(value === o.value)}
                    onClick={() => value !== o.value && put(choice.key, o.value as never)}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <p className={`m-0 text-[13px] leading-snug ${muted}`}>{current?.consequence ?? 'Not set — the server default applies.'}</p>
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-2.5">
        <h3 className="m-0 text-[15px] font-semibold">Holidays</h3>
        <p className={`m-0 text-[13px] leading-snug ${muted}`}>{HOLIDAY_CONSEQUENCE}</p>
        <ul className="flex flex-wrap gap-2 m-0 p-0 list-none">
          {holidays.length === 0 && <li className={`text-sm ${muted}`}>No holidays set.</li>}
          {holidays.map(d => (
            <li key={d} className="inline-flex items-center gap-1 pl-3 rounded-full border border-[#e3e6ea] bg-[#f6f7f9]">
              <span className="text-sm font-semibold">✱ {holidayLabel(d)}</span>
              <button
                type="button"
                className="min-h-[44px] min-w-[44px] rounded-full text-[#4a525d] hover:text-[#b42318]"
                aria-label={`Remove holiday ${holidayLabel(d)}`}
                disabled={save.isPending}
                onClick={() => put('holidays', holidays.filter(x => x !== d))}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={e => {
            e.preventDefault();
            const v = toHolidayValue(newHoliday);
            if (!v) return;
            put('holidays', normaliseHolidays([...holidays, v]));
            setNewHoliday('');
          }}
        >
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
            Add a fixed-date holiday (repeats every year)
            <input type="date" className={input} value={newHoliday} onChange={e => setNewHoliday(e.target.value)} />
          </label>
          <button type="submit" className={btnSecondary} disabled={!newHoliday || save.isPending}>Add holiday</button>
          {HOLIDAY_TOKENS.filter(t => !holidays.includes(t.token)).map(t => (
            <button key={t.token} type="button" className={btnSecondary} disabled={save.isPending}
              onClick={() => put('holidays', normaliseHolidays([...holidays, t.token]))}>Add {t.label.split(' (')[0]}</button>
          ))}
        </form>
      </div>
    </section>
  );
}
