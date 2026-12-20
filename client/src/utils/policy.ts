/**
 * Lab-wide policy settings (GET/PUT /api/settings): the choices the Rules page offers and
 * what each one does to the schedule, in plain words.
 *
 * Pure: no React / DOM imports.
 */
import type { PolicySettings } from '../types';

export interface PolicyOption<V extends string> {
  value: V;
  label: string;
  consequence: string;
}

export interface PolicyChoice<K extends keyof PolicySettings> {
  key: K;
  title: string;
  options: PolicyOption<Extract<PolicySettings[K], string>>[];
}

export const MLT_ALONE: PolicyChoice<'mlt_alone_weekend_hema_chem'> = {
  key: 'mlt_alone_weekend_hema_chem',
  title: 'MLT may work alone at Hematology or Chemistry on weekends',
  options: [
    { value: 'allowed', label: 'Allowed', consequence: 'On Saturdays and Sundays one MLT can cover Hematology/UA or Chemistry without a CLS at the bench. A CLS elsewhere in the lab is still on site.' },
    { value: 'not_allowed', label: 'Not allowed', consequence: 'Every weekend MLT at Hematology/UA or Chemistry is paired with a CLS or supervisor at the same station. Needs more CLS weekend shifts.' },
  ],
};

export const SUPERVISOR_WEEKENDS: PolicyChoice<'supervisor_weekend_rotation'> = {
  key: 'supervisor_weekend_rotation',
  title: 'Supervisor weekends',
  options: [
    { value: 'every_nth', label: 'Rotate every Nth weekend', consequence: 'Supervisors take turns: exactly one works each weekend, each one every Nth weekend (N = number of supervisors). The turn order carries across months.' },
    { value: 'once_per_month', label: 'At most once per month', consequence: 'Each supervisor works no more than one weekend in a month. Some weekends may have no supervisor if there are fewer supervisors than weekends.' },
  ],
};

export const ATTEST_WEEKENDS: PolicyChoice<'attest_pattern'> = {
  key: 'attest_pattern',
  title: 'ATTEST weekends',
  options: [
    { value: 'every_other_first_full', label: 'Every other weekend from the first full one', consequence: 'ATTEST is printed above every other Sat–Sun, starting with the first full weekend of the month. Change single weekends under Stations & codes → Calendar markers.' },
    { value: 'none', label: 'None', consequence: 'No ATTEST markers are added automatically. You can still add them by hand for a month.' },
  ],
};

export const POLICY_CHOICES = [MLT_ALONE, SUPERVISOR_WEEKENDS, ATTEST_WEEKENDS] as const;

export function optionFor<K extends keyof PolicySettings>(choice: PolicyChoice<K>, value: PolicySettings[K] | undefined) {
  return choice.options.find(o => o.value === value);
}

// ─── Holidays ───
// Stored as 'MM-DD' (every year) or a floating-holiday token.

export const HOLIDAY_TOKENS = [
  { token: 'memorial', label: 'Memorial Day (last Monday in May)' },
  { token: 'labor', label: 'Labor Day (first Monday in September)' },
  { token: 'thanksgiving', label: 'Thanksgiving (fourth Thursday in November)' },
] as const;

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isMmdd = (s: string) => /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);
const isToken = (s: string) => HOLIDAY_TOKENS.some(t => t.token === s);

/** A date picked in the form ('2026-12-25') or typed as MM-DD → 'MM-DD'; null if not a date. */
export function toHolidayValue(input: string): string | null {
  const v = input.trim().toLowerCase();
  if (isToken(v) || isMmdd(v)) return v;
  const m = v.match(/^\d{4}-(\d{2}-\d{2})$/);
  return m && isMmdd(m[1]) ? m[1] : null;
}

/** Valid holidays, de-duplicated: fixed dates in calendar order, then the floating ones. */
export function normaliseHolidays(list: string[]): string[] {
  const vals = [...new Set(list.map(toHolidayValue).filter((v): v is string => !!v))];
  const fixed = vals.filter(isMmdd).sort();
  const floating = HOLIDAY_TOKENS.map(t => t.token as string).filter(t => vals.includes(t));
  return [...fixed, ...floating];
}

/** '12-25' → 'Dec 25 (every year)', 'labor' → 'Labor Day (first Monday in September)'. */
export function holidayLabel(value: string): string {
  const t = HOLIDAY_TOKENS.find(x => x.token === value);
  if (t) return t.label;
  if (isMmdd(value)) {
    const [m, d] = value.split('-').map(Number);
    return `${MON[m - 1]} ${d} (every year)`;
  }
  return value;
}

export const HOLIDAY_CONSEQUENCE =
  'Holidays are marked with ✱ on the printed roster and in emails, and the month view flags them so you can plan coverage. Weekday holidays still need normal coverage unless you change the stations’ minimums.';
