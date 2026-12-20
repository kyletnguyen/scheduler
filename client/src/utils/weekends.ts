/**
 * Weekend days worked — one definition shared by the month view's summary ("Wknd days")
 * and the personal PDF ("Weekend days worked"), so the two numbers always agree.
 *
 * Pure (no date-fns / DOM) so the server test runner can import it.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(date: string): { y: number; m: number; d: number; dow: number } {
  const [y, m, d] = date.split('-').map(Number);
  return { y, m, d, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

export const isWeekendDate = (date: string) => {
  const { dow } = parts(date);
  return dow === 0 || dow === 6;
};

export interface WeekendDaysWorked {
  /** Number of distinct Saturdays + Sundays worked. */
  count: number;
  /** The weekend days, sorted (yyyy-MM-dd). */
  dates: string[];
  /** e.g. "Dec 5–6, 19–20" ("" when none). A weekend with only one day worked shows that day. */
  label: string;
}

/** Weekend days among `dates` (duplicates ignored), with a short label grouped by weekend. */
export function weekendDaysWorked(dates: Iterable<string>): WeekendDaysWorked {
  const wk = [...new Set(dates)].filter(isWeekendDate).sort();
  const groups: string[][] = [];
  for (const d of wk) {
    const last = groups[groups.length - 1];
    const prev = last?.[last.length - 1];
    // Sunday right after a Saturday in the same group = same weekend
    if (prev && parts(prev).dow === 6 && parts(d).dow === 0 && dayDiff(prev, d) === 1) last.push(d);
    else groups.push([d]);
  }
  let lastMonth = '';
  const label = groups.map(g => {
    const a = parts(g[0]);
    const b = parts(g[g.length - 1]);
    const monthKey = `${a.y}-${a.m}`;
    const prefix = monthKey !== lastMonth ? `${MONTHS[a.m - 1]} ` : '';
    lastMonth = `${b.y}-${b.m}`;
    if (g.length === 1) return `${prefix}${a.d}`;
    if (a.m !== b.m) return `${prefix}${a.d}–${MONTHS[b.m - 1]} ${b.d}`;
    return `${prefix}${a.d}–${b.d}`;
  }).join(', ');
  return { count: wk.length, dates: wk, label };
}

function dayDiff(a: string, b: string): number {
  const pa = parts(a), pb = parts(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86_400_000);
}
