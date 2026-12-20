/**
 * Draft vs current schedule: counts per cell (the server's dryRun summary uses the same definitions).
 *
 * One assignment per person per day, so (employee, date) is the key:
 *   added     in the draft, not scheduled now
 *   removed   scheduled now, not in the draft
 *   changed   both, but a different shift or station
 *   unchanged both, same shift and station
 * `kept` counts draft rows the generator kept as they were (DraftAssignment.kept), the same
 * definitions as the server's dryRun summary ({ total, kept, added, changed, removed }).
 *
 * Pure: no React / DOM imports.
 */

export interface DiffRow {
  employee_id: number;
  shift_id: number;
  date: string;
  station_id?: number | null;
  kept?: boolean;
}

export type ChangeKind = 'added' | 'removed' | 'changed' | 'unchanged';

export interface DiffCell<C extends DiffRow = DiffRow, D extends DiffRow = DiffRow> {
  employee_id: number;
  date: string;
  before?: C;
  after?: D;
  change: ChangeKind;
}

export interface DiffSummary {
  /** Draft rows. */
  total: number;
  /** Draft rows marked kept. */
  kept: number;
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  /** added + changed + removed */
  changes: number;
}

export interface DraftDiff<C extends DiffRow = DiffRow, D extends DiffRow = DiffRow> {
  /** Keyed by `${employee_id}|${date}`. */
  cells: Map<string, DiffCell<C, D>>;
  summary: DiffSummary;
  /** People with at least one added / removed / changed day. */
  changedEmployees: Set<number>;
}

export const diffKey = (employeeId: number, date: string) => `${employeeId}|${date}`;

export interface DiffOptions {
  /** Only rows on this shift (either side). */
  shiftId?: number;
  /** Only dates in this month (yyyy-MM). */
  month?: string;
}

export function diffDraft<C extends DiffRow, D extends DiffRow>(current: C[], draft: D[], opts: DiffOptions = {}): DraftDiff<C, D> {
  const keep = (r: DiffRow) => (opts.month === undefined || r.date.startsWith(opts.month));
  const cur = new Map(current.filter(keep).map(r => [diffKey(r.employee_id, r.date), r]));
  const nxt = new Map(draft.filter(keep).map(r => [diffKey(r.employee_id, r.date), r]));
  const onShift = (r?: DiffRow) => opts.shiftId === undefined || r?.shift_id === opts.shiftId;

  const cells = new Map<string, DiffCell<C, D>>();
  const s: DiffSummary = { total: 0, kept: 0, added: 0, changed: 0, removed: 0, unchanged: 0, changes: 0 };
  const changedEmployees = new Set<number>();

  for (const k of new Set([...cur.keys(), ...nxt.keys()])) {
    const before = cur.get(k);
    const after = nxt.get(k);
    if (!onShift(before) && !onShift(after)) continue;
    let change: ChangeKind;
    if (before && after) {
      change = before.shift_id === after.shift_id && (before.station_id ?? null) === (after.station_id ?? null) ? 'unchanged' : 'changed';
    } else change = after ? 'added' : 'removed';
    const r = (after ?? before)!;
    cells.set(k, { employee_id: r.employee_id, date: r.date, before, after, change });
    if (after && onShift(after)) { s.total++; if (after.kept) s.kept++; }
    s[change]++;
    if (change !== 'unchanged') changedEmployees.add(r.employee_id);
  }
  s.changes = s.added + s.changed + s.removed;
  return { cells, summary: s, changedEmployees };
}

/** Weeks of a month for the diff grid: arrays of yyyy-MM-dd, split on `weekStart` (0 = Sunday). */
export function monthWeeks(dates: string[], weekStart = 0): string[][] {
  const weeks: string[][] = [];
  for (const d of dates) {
    const [y, m, dd] = d.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
    if (weeks.length === 0 || dow === weekStart) weeks.push([]);
    weeks[weeks.length - 1].push(d);
  }
  return weeks;
}
