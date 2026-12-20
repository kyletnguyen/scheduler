import { useState } from 'react';
import type { Employee } from '../../../types';
import {
  WEEKEND_CHOICES, absentRuleSentences, listedRules, offPatternValue, ruleSentence, setOffPattern, setWeekendChoice, weekendChoiceOf,
  type RuleRow,
} from '../../../utils/personRules';
import { weekendRuleSentence, type WeekendRule, type WeekendStripItem } from '../../../utils/weekendStrip';
import { btnPrimary, btnSecondary, h2, input, label, muted, seg, segGroup, sectionCard } from '../../layout/styles';

interface Props {
  employee: Employee;
  rules: RuleRow[];
  onChange: (rules: RuleRow[]) => void;
  rule: WeekendRule;
  strip: WeekendStripItem[];
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type NewKind = 'blocked_day' | 'custom_block' | 'max_consecutive_days' | 'shift_restriction' | 'required_shift';

function AddRuleForm({ rules, onAdd, onCancel }: { rules: RuleRow[]; onAdd: (r: RuleRow) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<NewKind>('blocked_day');
  const [day, setDay] = useState('1');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [max, setMax] = useState('5');
  const [shift, setShift] = useState('am');
  const [date, setDate] = useState('');

  const row = (): RuleRow | null => {
    switch (kind) {
      case 'blocked_day': return { rule_type: 'blocked_day', rule_value: day };
      case 'custom_block': return start ? { rule_type: 'custom_block', rule_value: JSON.stringify({ start, end: end && end >= start ? end : start }) } : null;
      case 'max_consecutive_days': return /^\d+$/.test(max) && Number(max) >= 1 ? { rule_type: 'max_consecutive_days', rule_value: String(Number(max)) } : null;
      case 'shift_restriction': return { rule_type: 'shift_restriction', rule_value: shift };
      case 'required_shift': return date ? { rule_type: 'required_shift', rule_value: JSON.stringify({ date, shift }) } : null;
    }
  };
  const r = row();
  const dup = !!r && rules.some(x => x.rule_type === r.rule_type && x.rule_value === r.rule_value);

  return (
    <form
      className="flex flex-wrap items-end gap-3 border border-[#e3e6ea] rounded-lg p-3 bg-[#fafbfc]"
      onSubmit={e => { e.preventDefault(); if (r && !dup) onAdd(r); }}
    >
      <label className={label}>
        Rule
        <select className={input} value={kind} onChange={e => setKind(e.target.value as NewKind)}>
          <option value="blocked_day">Day off every week</option>
          <option value="custom_block">Blocked dates</option>
          <option value="max_consecutive_days">Most days in a row</option>
          <option value="shift_restriction">Only works one shift</option>
          <option value="required_shift">Must work a date</option>
        </select>
      </label>
      {kind === 'blocked_day' && (
        <label className={label}>Day
          <select className={input} value={day} onChange={e => setDay(e.target.value)}>
            {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </label>
      )}
      {kind === 'custom_block' && (
        <>
          <label className={label}>From<input type="date" className={input} value={start} onChange={e => setStart(e.target.value)} /></label>
          <label className={label}>To<input type="date" className={input} value={end} min={start} onChange={e => setEnd(e.target.value)} /></label>
        </>
      )}
      {kind === 'max_consecutive_days' && (
        <label className={label}>Days<input inputMode="numeric" className={`${input} w-24`} value={max} onChange={e => setMax(e.target.value.replace(/\D/g, ''))} /></label>
      )}
      {(kind === 'shift_restriction' || kind === 'required_shift') && (
        <label className={label}>Shift
          <select className={input} value={shift} onChange={e => setShift(e.target.value)}>
            <option value="am">AM</option><option value="pm">PM</option><option value="night">Night</option>
          </select>
        </label>
      )}
      {kind === 'required_shift' && (
        <label className={label}>Date<input type="date" className={input} value={date} onChange={e => setDate(e.target.value)} /></label>
      )}
      <button type="submit" className={btnPrimary} disabled={!r || dup}>{dup ? 'Already a rule' : 'Add rule'}</button>
      <button type="button" className={btnSecondary} onClick={onCancel}>Cancel</button>
      {r && <span className={`basis-full text-[13px] ${muted}`}>Adds: “{ruleSentence(r)}”</span>}
    </form>
  );
}

export default function WeekendsSection({ employee, rules, onChange, rule, strip }: Props) {
  const [adding, setAdding] = useState(false);
  const choice = weekendChoiceOf(rules);
  const pattern = offPatternValue(rules);
  const listed = listedRules(rules);
  const isSupervisor = employee.role === 'admin' && choice !== 'none';

  return (
    <section className={sectionCard} aria-labelledby="wk-heading">
      <h2 id="wk-heading" className={h2}>Weekends</h2>
      <div role="group" aria-label="Weekend pattern" className={segGroup}>
        {WEEKEND_CHOICES.map(c => (
          <button key={c.value} type="button" aria-pressed={choice === c.value} className={seg(choice === c.value)}
            onClick={() => onChange(setWeekendChoice(rules, c.value))}>{c.label}</button>
        ))}
      </div>
      <p className={`m-0 text-[13px] ${muted}`}>
        {weekendRuleSentence(rule)}.
        {isSupervisor && ' Supervisors take turns by the lab’s supervisor-weekend policy; this pattern only matters if they leave the rotation.'}
      </p>

      {strip.length > 0 && (
        <ul className="m-0 p-0 list-none grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(strip.length, 5)}, minmax(0, 1fr))` }}>
          {strip.map(w => {
            const on = w.status === 'working' || (w.status === 'not-scheduled' && w.planned === 'on');
            const word = w.status === 'working' ? 'Working' : w.status === 'off' ? 'Off' : w.planned === 'on' ? 'Planned: working' : w.planned === 'off' ? 'Planned: off' : 'Not scheduled yet';
            return (
              <li key={w.sat} className={`rounded-lg p-2.5 border ${on ? 'bg-[#e8eefc] border-[#b9c8f3]' : 'bg-[#f6f7f9] border-[#e3e6ea]'}`}>
                <div className="font-bold">{w.label}</div>
                <div className="text-xs text-[#3b4450]">{on ? '● ' : '○ '}{word}</div>
                {w.note && <div className="text-xs text-[#4a525d] mt-1">{w.note}</div>}
              </li>
            );
          })}
        </ul>
      )}

      {choice !== 'none' && employee.employment_type !== 'per-diem' && (
        <div className="flex flex-wrap gap-3 items-end">
          <label className={label}>Day off before a worked weekend
            <select className={input} value={pattern.before} onChange={e => onChange(setOffPattern(rules, { ...pattern, before: e.target.value }))}>
              <option value="auto">Alternate Thu / Fri</option><option value="thu">Always Thursday</option><option value="fri">Always Friday</option>
            </select>
          </label>
          <label className={label}>Day off after
            <select className={input} value={pattern.after} onChange={e => onChange(setOffPattern(rules, { ...pattern, after: e.target.value }))}>
              <option value="auto">Alternate Mon / Tue</option><option value="mon">Always Monday</option><option value="tue">Always Tuesday</option>
            </select>
          </label>
        </div>
      )}

      <h3 className="m-0 mt-1.5 text-[15px] font-semibold">Rules</h3>
      <ul className="m-0 pl-0 list-none flex flex-col gap-1">
        {listed.map(r => (
          <li key={`${r.rule_type}=${r.rule_value}`} className="flex items-center gap-2">
            <span className="flex-1">• {ruleSentence(r)}</span>
            <button type="button" className="min-h-[44px] px-3 rounded-lg text-sm font-semibold text-[#b42318] hover:bg-[#fdecea]"
              onClick={() => onChange(rules.filter(x => !(x.rule_type === r.rule_type && x.rule_value === r.rule_value)))}>
              Remove<span className="sr-only"> rule: {ruleSentence(r)}</span>
            </button>
          </li>
        ))}
        {absentRuleSentences(rules).map(s => <li key={s} className={muted}>• {s}</li>)}
      </ul>
      {adding
        ? <AddRuleForm rules={rules} onAdd={r => { onChange([...rules, r]); setAdding(false); }} onCancel={() => setAdding(false)} />
        : <button type="button" className={`${btnSecondary} self-start`} onClick={() => setAdding(true)}>Add a rule</button>}
    </section>
  );
}
