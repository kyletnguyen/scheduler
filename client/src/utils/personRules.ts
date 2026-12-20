/**
 * A person's scheduling rules (employee_constraints) as plain sentences for the profile, plus
 * the weekend-pattern choice and the "N unsaved changes" count.
 *
 * Saving replaces the whole list (PUT /api/employees/:id/constraints), so every rule type is
 * carried through — the profile must never drop a rule it doesn't show an editor for.
 *
 * Pure: no React / DOM imports.
 */

export interface RuleRow { rule_type: string; rule_value: string }

const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SHIFT = { am: 'AM', pm: 'PM', night: 'Night' } as Record<string, string>;

function md(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return m >= 1 && m <= 12 && d ? `${MON[m - 1]} ${d}` : iso;
}

/** Rule types edited by the Weekends section (not listed as sentences). */
export const WEEKEND_TYPES = ['weekend_availability', 'weekend_group', 'weekend_off_pattern'];

/** One rule as a sentence, e.g. "Doesn't work Thursdays", "Blocked Dec 20 – Jan 3". */
export function ruleSentence(r: RuleRow): string {
  switch (r.rule_type) {
    case 'blocked_day': return `Doesn’t work ${DAY_LONG[Number(r.rule_value)] ?? r.rule_value}s`;
    case 'custom_block': {
      try {
        const { start, end } = JSON.parse(r.rule_value) as { start: string; end: string };
        return start === end ? `Blocked ${md(start)}` : `Blocked ${md(start)} – ${md(end)}`;
      } catch { return 'Blocked dates (unreadable rule)'; }
    }
    case 'max_consecutive_days': return `Works at most ${r.rule_value} days in a row`;
    case 'shift_restriction': return `Only works ${SHIFT[r.rule_value.toLowerCase()] ?? r.rule_value} shifts`;
    case 'required_shift': {
      try {
        const { date, shift } = JSON.parse(r.rule_value) as { date: string; shift: string };
        return `Must work ${SHIFT[shift?.toLowerCase()] ?? shift} on ${md(date)}`;
      } catch { return 'Required shift (unreadable rule)'; }
    }
    default: return `${r.rule_type.replace(/_/g, ' ')}: ${r.rule_value}`;
  }
}

/** The rules the "Rules" list shows (weekend rules excluded), in a stable order. */
export function listedRules(rules: RuleRow[]): RuleRow[] {
  const order = ['blocked_day', 'custom_block', 'max_consecutive_days', 'shift_restriction', 'required_shift'];
  return rules
    .filter(r => !WEEKEND_TYPES.includes(r.rule_type))
    .sort((a, b) => (order.indexOf(a.rule_type) + 1 || 99) - (order.indexOf(b.rule_type) + 1 || 99) || a.rule_value.localeCompare(b.rule_value));
}

/** Sentences for what isn't set, e.g. "No fixed days off". */
export function absentRuleSentences(rules: RuleRow[]): string[] {
  const has = (t: string) => rules.some(r => r.rule_type === t);
  const out: string[] = [];
  if (!has('blocked_day')) out.push('No fixed days off');
  if (!has('shift_restriction')) out.push('No shift restrictions');
  if (!has('max_consecutive_days')) out.push('No limit on days in a row beyond the lab default');
  return out;
}

// ─── Weekend pattern ───

export type WeekendChoice = 'alt-A' | 'alt-B' | 'alt-auto' | 'all' | 'once_a_month' | 'none';

export const WEEKEND_CHOICES: { value: WeekendChoice; label: string }[] = [
  { value: 'alt-A', label: 'Every other · group A' },
  { value: 'alt-B', label: 'Every other · group B' },
  { value: 'alt-auto', label: 'Every other · auto' },
  { value: 'all', label: 'Every weekend' },
  { value: 'once_a_month', label: 'Once a month' },
  { value: 'none', label: 'None' },
];

export function weekendChoiceOf(rules: RuleRow[]): WeekendChoice {
  const avail = rules.find(r => r.rule_type === 'weekend_availability')?.rule_value ?? 'alternating';
  if (avail === 'none' || avail === 'all' || avail === 'once_a_month') return avail;
  const g = rules.find(r => r.rule_type === 'weekend_group')?.rule_value;
  return g === 'A' ? 'alt-A' : g === 'B' ? 'alt-B' : 'alt-auto';
}

/** Replace the weekend rows for a new choice; the off-day pattern is kept unless 'none'. */
export function setWeekendChoice(rules: RuleRow[], choice: WeekendChoice): RuleRow[] {
  const rest = rules.filter(r => r.rule_type !== 'weekend_availability' && r.rule_type !== 'weekend_group' && !(choice === 'none' && r.rule_type === 'weekend_off_pattern'));
  if (choice.startsWith('alt-')) {
    return [...rest, { rule_type: 'weekend_availability', rule_value: 'alternating' }, { rule_type: 'weekend_group', rule_value: choice.slice(4) }];
  }
  return [...rest, { rule_type: 'weekend_availability', rule_value: choice }];
}

export function offPatternValue(rules: RuleRow[]): { before: string; after: string } {
  const raw = rules.find(r => r.rule_type === 'weekend_off_pattern')?.rule_value;
  if (!raw || raw === 'auto') return { before: 'auto', after: 'auto' };
  try {
    const v = JSON.parse(raw);
    return { before: v.before ?? 'auto', after: v.after ?? 'auto' };
  } catch { return { before: 'auto', after: 'auto' }; }
}

export function setOffPattern(rules: RuleRow[], p: { before: string; after: string }): RuleRow[] {
  const rest = rules.filter(r => r.rule_type !== 'weekend_off_pattern');
  if (p.before === 'auto' && p.after === 'auto') return rest;
  return [...rest, { rule_type: 'weekend_off_pattern', rule_value: JSON.stringify(p) }];
}

// ─── Diff ───

const key = (r: RuleRow) => `${r.rule_type}=${r.rule_value}`;

/** Rules added + removed between two lists (order ignored). */
export function ruleChangeCount(a: RuleRow[], b: RuleRow[]): number {
  const ca = new Map<string, number>(), cb = new Map<string, number>();
  for (const r of a) ca.set(key(r), (ca.get(key(r)) ?? 0) + 1);
  for (const r of b) cb.set(key(r), (cb.get(key(r)) ?? 0) + 1);
  let n = 0;
  for (const k of new Set([...ca.keys(), ...cb.keys()])) n += Math.abs((ca.get(k) ?? 0) - (cb.get(k) ?? 0));
  // A weekend choice change rewrites two rows; count it once.
  const wa = a.filter(r => r.rule_type === 'weekend_availability' || r.rule_type === 'weekend_group').map(key).sort().join('|');
  const wb = b.filter(r => r.rule_type === 'weekend_availability' || r.rule_type === 'weekend_group').map(key).sort().join('|');
  if (wa !== wb) {
    const rowsChanged = [...new Set([...wa.split('|'), ...wb.split('|')])].filter(k => k && (wa.split('|').includes(k) !== wb.split('|').includes(k))).length;
    n = n - rowsChanged + 1;
  }
  return n;
}

/** Same rows, normalised order — what PUT /constraints receives. */
export function normaliseRules(rules: RuleRow[]): RuleRow[] {
  const seen = new Set<string>();
  return rules.filter(r => { const k = key(r); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.rule_type.localeCompare(b.rule_type) || a.rule_value.localeCompare(b.rule_value));
}
