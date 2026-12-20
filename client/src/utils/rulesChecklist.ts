/**
 * The Rules page: grouping, status wording, the manager's "Confirmed" ticks (kept in the
 * browser, keyed by rule id) and the plain-text "Copy checklist" export.
 *
 * Pure: no React / DOM imports (storage is passed in), so the server test suite can import it.
 */
import type { RuleEnforcement, RuleViolation, RulesResponse, SchedulingRule } from '../types';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON = MONTHS.map(m => m.slice(0, 3));
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS[m - 1] ?? month} ${y}`;
}

/** "2026-12-05" → "Sat Dec 5" */
export function violationDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  return `${DOW[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${MON[m - 1]} ${d}`;
}

// ─── Training / orientation (hidden in the app for now) ───

export const TRAINING_RULE_ID = 'training-not-coverage';
const TRAINING_RE = /training|orientation/i;

/** Drop mentions of training / orientation from a rule's wording. */
export function stripTrainingCopy(text: string): string {
  const t = text.replace(/\s+and training\s*\/\s*orientation shifts/gi, '');
  const sentences = t.match(/[^.!?]+[.!?]+(\s+|$)|[^.!?]+$/g) ?? [t];
  return sentences.filter(s => !TRAINING_RE.test(s)).join('').trim();
}

/**
 * Training and orientation can't be set in the app for now, so the Rules page doesn't list
 * their rule or mention them, unless the month actually has such rows.
 */
export function visibleRules(rules: SchedulingRule[], hasTraining: boolean): SchedulingRule[] {
  if (hasTraining) return rules;
  return rules
    .filter(r => r.id !== TRAINING_RULE_ID)
    .map(r => ({ ...r, title: stripTrainingCopy(r.title) || r.title, description: stripTrainingCopy(r.description), tests: r.tests.filter(t => !TRAINING_RE.test(t)) }));
}

export interface RuleGroup {
  category: string;
  rules: SchedulingRule[];
}

/** Rules grouped by category, categories in first-seen order (the server's order). */
export function groupRules(rules: SchedulingRule[]): RuleGroup[] {
  const groups: RuleGroup[] = [];
  const byCat = new Map<string, RuleGroup>();
  for (const r of rules) {
    let g = byCat.get(r.category);
    if (!g) { g = { category: r.category, rules: [] }; byCat.set(r.category, g); groups.push(g); }
    g.rules.push(r);
  }
  return groups;
}

export const ENFORCEMENT_LABEL: Record<RuleEnforcement, string> = {
  'generator': 'Generator',
  'manual-edit check': 'Manual-edit check',
  'warning': 'Warning',
};

export const ENFORCEMENT_HINT: Record<RuleEnforcement, string> = {
  'generator': 'Auto-Generate follows this rule when it builds the month.',
  'manual-edit check': 'Assigning someone by hand is checked against this rule.',
  'warning': 'Breaking it shows up in the month view’s warnings.',
};

/** A policy value as text: lists joined with commas, underscores as spaces. */
export function policyValueText(v: string | string[] | undefined | null): string {
  if (v == null) return '';
  return (Array.isArray(v) ? v.join(', ') : String(v)).replace(/_/g, ' ');
}

export function violationCount(r: SchedulingRule): number {
  return r.status === 'violated' ? Math.max(1, r.violations.length) : 0;
}

/** "✓ Holds", "✕ 3 violations", "– Not checked" (symbol + words, never colour alone). */
export function statusText(r: SchedulingRule): string {
  if (r.status === 'holds') return '✓ Holds';
  if (r.status === 'violated') {
    const n = violationCount(r);
    return `✕ ${n} violation${n === 1 ? '' : 's'}`;
  }
  return '– Not checked';
}

export interface RulesSummary {
  total: number;
  holds: number;
  violated: number;
  notChecked: number;
  violations: number;
  confirmed: number;
}

export function rulesSummary(rules: SchedulingRule[], confirmed: ReadonlySet<string> = new Set()): RulesSummary {
  return {
    total: rules.length,
    holds: rules.filter(r => r.status === 'holds').length,
    violated: rules.filter(r => r.status === 'violated').length,
    notChecked: rules.filter(r => r.status === 'not-checked').length,
    violations: rules.reduce((a, r) => a + violationCount(r), 0),
    confirmed: rules.filter(r => confirmed.has(r.id)).length,
  };
}

/** Where a violation links: the day board for a dated one, else the month view. */
export function violationHref(month: string, v: RuleViolation): string {
  if (v.date && /^\d{4}-\d{2}-\d{2}$/.test(v.date)) return `/day/${v.date}`;
  return `/?month=${month}`;
}

/** "Sat Dec 5 · Janelle · works back-to-back weekends" */
export function violationLine(v: RuleViolation): string {
  return [v.date ? violationDate(v.date) : null, v.employee ?? null, v.detail].filter(Boolean).join(' · ');
}

// ─── Confirmed ticks (localStorage) ───

export const CONFIRMED_STORAGE_KEY = 'scheduler.rules.confirmed.v1';

export function parseConfirmed(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const v = JSON.parse(raw);
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function serializeConfirmed(ids: Iterable<string>): string {
  return JSON.stringify([...new Set(ids)].sort());
}

export function toggleConfirmed(ids: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(ids);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

// ─── Plain-text export ───

/**
 * The checklist as plain text, for pasting into an email or a document:
 *
 *   Scheduling rules checklist — December 2026
 *   12 rules · 10 hold · 2 violated (3 violations) · 0 not checked · 4 of 12 confirmed
 *
 *   WEEKENDS
 *   [x] Alternating weekends — ✓ Holds
 *       Enforced by: Generator, Warning · Verified by 2 tests
 *   [ ] No back-to-back weekends — ✕ 1 violation
 *       - Sat Dec 12 · Janelle · works back-to-back weekends
 */
export function checklistText(data: RulesResponse, confirmed: ReadonlySet<string>, opts: { generatedOn?: string } = {}): string {
  const s = rulesSummary(data.rules, confirmed);
  const lines: string[] = [];
  lines.push(`Scheduling rules checklist — ${monthTitle(data.month)}`);
  if (opts.generatedOn) lines.push(`Generated ${opts.generatedOn}`);
  lines.push(
    `${s.total} rule${s.total === 1 ? '' : 's'} · ${s.holds} hold · ${s.violated} violated` +
    `${s.violated ? ` (${s.violations} violation${s.violations === 1 ? '' : 's'})` : ''}` +
    ` · ${s.notChecked} not checked · ${s.confirmed} of ${s.total} confirmed`,
  );
  for (const g of groupRules(data.rules)) {
    lines.push('', g.category.toUpperCase());
    for (const r of g.rules) {
      lines.push(`[${confirmed.has(r.id) ? 'x' : ' '}] ${r.title} — ${statusText(r)}`);
      const meta: string[] = [];
      if (r.enforcedBy.length) meta.push(`Enforced by: ${r.enforcedBy.map(e => ENFORCEMENT_LABEL[e] ?? e).join(', ')}`);
      if (r.policyKey) meta.push(`Policy: ${r.policyKey}${policyValueText(r.policyValue) ? ` = ${policyValueText(r.policyValue)}` : ''}`);
      meta.push(`Verified by ${r.tests.length} test${r.tests.length === 1 ? '' : 's'}`);
      lines.push(`    ${meta.join(' · ')}`);
      for (const v of r.violations) lines.push(`    - ${violationLine(v)}`);
    }
  }
  return lines.join('\n') + '\n';
}
