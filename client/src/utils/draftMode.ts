/**
 * Draft mode on the month view: the generator's preview (POST /generate { dryRun: true })
 * shown in the grid, compared with the saved month, and edited with pins / exclusions.
 *
 *   - draftRowsAsAssignments: the draft as month-view rows (kept rows keep their saved
 *     lock / source / activity; new rows are 'generated', pinned ones 'manual')
 *   - draftMarks: which cells change (added / removed / changed) and how to label them
 *     ("+C", "OFF←C", "H←C")
 *   - overrides: the manager's edits to the draft. A pin keeps a person at a station on a
 *     day; an "off" keeps them off. They go to the server as { pins, exclusions } and the
 *     draft is re-previewed around them.
 *   - filterChangedRows: "Show only changed rows"
 *   - compareDraftToSaved: after Accept, the saved month must equal the preview
 *
 * Pure: no React / DOM imports, so the server test suite can import it.
 */

export const draftKey = (employeeId: number, date: string) => `${employeeId}|${date}`;

// ─── Inputs ───

export interface DraftRowIn {
  employee_id: number;
  shift_id: number;
  date: string;
  station_id: number | null;
  kept?: boolean;
  pinned?: boolean;
}

export interface SavedRowIn {
  id: number;
  employee_id: number;
  shift_id: number;
  date: string;
  station_id?: number | null;
  locked?: number | boolean | null;
  source?: string | null;
  activity?: string | null;
}

// ─── Draft rows as month-view assignments ───

export interface DraftLookups {
  shiftName: (shiftId: number) => string;
  stationName: (stationId: number) => string | null;
  employeeName: (employeeId: number) => string;
  employmentType: (employeeId: number) => string;
}

export interface DraftAssignmentView {
  id: number;
  employee_id: number;
  shift_id: number;
  date: string;
  station_id: number | null;
  shift_name: string;
  station_name: string | null;
  employee_name: string;
  employment_type: string;
  locked: 0 | 1;
  source: 'generated' | 'manual';
  activity: 'work' | 'training' | 'orientation';
}

/**
 * The draft as rows the month view can render. A row the generator kept takes the saved
 * row's id, lock, source and activity; a new row gets a negative id (it isn't saved yet).
 */
export function draftRowsAsAssignments(draft: DraftRowIn[], saved: SavedRowIn[], look: DraftLookups): DraftAssignmentView[] {
  const savedBy = new Map(saved.map(r => [draftKey(r.employee_id, r.date), r]));
  return draft.map((d, i) => {
    const s = savedBy.get(draftKey(d.employee_id, d.date));
    const same = !!s && s.shift_id === d.shift_id && (s.station_id ?? null) === (d.station_id ?? null);
    const keptRow = d.kept && same ? s : undefined;
    const act = keptRow?.activity;
    return {
      id: keptRow ? keptRow.id : -(i + 1),
      employee_id: d.employee_id,
      shift_id: d.shift_id,
      date: d.date,
      station_id: d.station_id ?? null,
      shift_name: look.shiftName(d.shift_id),
      station_name: d.station_id != null ? look.stationName(d.station_id) : null,
      employee_name: look.employeeName(d.employee_id),
      employment_type: look.employmentType(d.employee_id),
      locked: keptRow && (keptRow.locked === 1 || keptRow.locked === true) ? 1 : 0,
      source: d.pinned ? 'manual' : keptRow?.source === 'manual' ? 'manual' : 'generated',
      activity: act === 'training' || act === 'orientation' ? act : 'work',
    };
  });
}

// ─── What changes ───

export type DraftChange = 'added' | 'removed' | 'changed';

export interface DraftMark {
  change: DraftChange;
  /** Code shown big in the cell: the draft's code, or OFF when the shift is removed. */
  main: string;
  /** The saved code, shown small and struck through (null when nothing was saved). */
  was: string | null;
  /** Short label: "+C", "OFF←C", "H←C". */
  text: string;
  /** Sentence for tooltips / screen readers. */
  sentence: string;
}

/** Label a changed cell. Codes are grid codes ("C", "H", "PM"). */
export function draftCellLabel(change: DraftChange, before: string | null, after: string | null): DraftMark {
  if (change === 'added') {
    return { change, main: `+${after}`, was: null, text: `+${after}`, sentence: `Draft adds ${after} (off now)` };
  }
  if (change === 'removed') {
    return { change, main: 'OFF', was: before, text: `OFF←${before}`, sentence: `Draft makes this a day off (now ${before})` };
  }
  return { change, main: after ?? '', was: before, text: `${after}←${before}`, sentence: `Draft changes ${before} to ${after}` };
}

export interface DraftMarks {
  /** Keyed by draftKey(employee, date). Only changed cells. */
  marks: Map<string, DraftMark>;
  /** Number of changed cells. */
  changes: number;
  /** People with at least one changed cell. */
  people: Set<number>;
}

/**
 * Compare the draft with the saved month, cell by cell (one row per person per day).
 * `codeOf` gives the grid code of a row ("C"; "PM" for a shift with no station).
 */
export function draftMarks(
  saved: { employee_id: number; shift_id: number; date: string; station_id?: number | null }[],
  draft: { employee_id: number; shift_id: number; date: string; station_id?: number | null }[],
  codeOf: (row: { shift_id: number; station_id?: number | null }) => string,
  month?: string,
): DraftMarks {
  const inMonth = (r: { date: string }) => month === undefined || r.date.startsWith(month);
  const before = new Map(saved.filter(inMonth).map(r => [draftKey(r.employee_id, r.date), r]));
  const after = new Map(draft.filter(inMonth).map(r => [draftKey(r.employee_id, r.date), r]));
  const marks = new Map<string, DraftMark>();
  const people = new Set<number>();
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(k);
    const a = after.get(k);
    let change: DraftChange | null = null;
    if (a && !b) change = 'added';
    else if (b && !a) change = 'removed';
    else if (a && b && (a.shift_id !== b.shift_id || (a.station_id ?? null) !== (b.station_id ?? null))) change = 'changed';
    if (!change) continue;
    marks.set(k, draftCellLabel(change, b ? codeOf(b) : null, a ? codeOf(a) : null));
    people.add((a ?? b)!.employee_id);
  }
  return { marks, changes: marks.size, people };
}

/** "27 changes (12 people)" */
export function draftSummaryText(m: { changes: number; people: Set<number> | number }): string {
  const p = typeof m.people === 'number' ? m.people : m.people.size;
  if (m.changes === 0) return 'No changes';
  return `${m.changes} change${m.changes === 1 ? '' : 's'} (${p} ${p === 1 ? 'person' : 'people'})`;
}

// ─── The manager's edits: pins and days off ───

export type DraftOverride =
  | { kind: 'pin'; employee_id: number; date: string; station_id: number; shift_id: number }
  | { kind: 'off'; employee_id: number; date: string };

export interface DraftEditsRequest {
  pins: { employee_id: number; date: string; station_id: number; shift_id: number }[];
  exclusions: { employee_id: number; date: string }[];
}

/** Add or replace the edit for that person and day (one edit per cell). */
export function setOverride(list: DraftOverride[], o: DraftOverride): DraftOverride[] {
  return [...list.filter(x => !(x.employee_id === o.employee_id && x.date === o.date)), o];
}

export function removeOverride(list: DraftOverride[], employeeId: number, date: string): DraftOverride[] {
  return list.filter(x => !(x.employee_id === employeeId && x.date === date));
}

export function overrideAt(list: DraftOverride[], employeeId: number, date: string): DraftOverride | undefined {
  return list.find(x => x.employee_id === employeeId && x.date === date);
}

/**
 * Keeps an edit local: every day of the current preview EXCEPT the edited days is frozen as it is
 * (working cells become pins, days off become exclusions), so the generator only re-plans the
 * day the manager touched. Rows the server already keeps (locked / hand edits / before `from`)
 * and cells the manager edited themselves are left out.
 */
export function freezeOtherDays(
  preview: { employee_id: number; date: string; shift_id: number; station_id: number | null; kept?: boolean }[],
  employeeIds: number[],
  dates: string[],
  editDates: string[],
  userOverrides: DraftOverride[],
): DraftOverride[] {
  const editing = new Set(editDates);
  const touched = new Set(userOverrides.map(o => `${o.employee_id}|${o.date}`));
  const working = new Set<string>();
  const out: DraftOverride[] = [];
  for (const r of preview) {
    const key = `${r.employee_id}|${r.date}`;
    working.add(key);
    if (editing.has(r.date) || touched.has(key) || r.kept || r.station_id == null) continue;
    out.push({ kind: 'pin', employee_id: r.employee_id, date: r.date, station_id: r.station_id, shift_id: r.shift_id });
  }
  for (const date of dates) {
    if (editing.has(date)) continue;
    for (const id of employeeIds) {
      const key = `${id}|${date}`;
      if (!working.has(key) && !touched.has(key)) out.push({ kind: 'off', employee_id: id, date });
    }
  }
  return out;
}

/** The manager's own edits win over frozen cells for the same person and day. */
export function mergeFrozen(frozen: DraftOverride[], userOverrides: DraftOverride[]): DraftOverride[] {
  const touched = new Set(userOverrides.map(o => `${o.employee_id}|${o.date}`));
  return [...frozen.filter(f => !touched.has(`${f.employee_id}|${f.date}`)), ...userOverrides];
}

/** Pins and exclusions for POST /generate, in a stable order (same edits → same request). */
export function overridesToRequest(list: DraftOverride[]): DraftEditsRequest {
  const order = (a: { date: string; employee_id: number }, b: { date: string; employee_id: number }) =>
    a.date.localeCompare(b.date) || a.employee_id - b.employee_id;
  const pins = list.filter((o): o is Extract<DraftOverride, { kind: 'pin' }> => o.kind === 'pin')
    .map(o => ({ employee_id: o.employee_id, date: o.date, station_id: o.station_id, shift_id: o.shift_id })).sort(order);
  const exclusions = list.filter(o => o.kind === 'off').map(o => ({ employee_id: o.employee_id, date: o.date })).sort(order);
  return { pins, exclusions };
}

/** "Kept by you at C" / "Kept off by you" */
export function overrideText(o: DraftOverride, codeOfStation: (id: number) => string): string {
  return o.kind === 'pin' ? `Kept by you at ${codeOfStation(o.station_id)}` : 'Kept off by you';
}

// ─── The cell menu in draft mode ───

export interface DraftCellInput {
  /** Saved row for this person and day. */
  saved?: { shift_id: number; station_id?: number | null; locked?: number | boolean | null };
  /** Draft row for this person and day. */
  draft?: { shift_id: number; station_id?: number | null };
  /** Code of the saved row ("C"). */
  savedCode?: string;
  /** Full-day leave that day. */
  onLeave?: boolean;
  /** The manager's edit on this cell, if any. */
  override?: DraftOverride;
}

export interface DraftCellOptions {
  /** Locked cells and leave can't be edited in a draft. */
  blocked: null | 'locked' | 'leave';
  /** "Keep current (C)" / "Keep current (off)" for a changed cell. */
  keepCurrent: { label: string; override: DraftOverride['kind'] } | null;
  /** Working in the draft: offer "Move to …" and "Day off". */
  move: boolean;
  dayOff: boolean;
  /** Off in the draft: offer "Assign to …". */
  assign: boolean;
  /** An edit exists: offer "Remove pin". */
  removePin: boolean;
}

/** Which choices the draft cell menu offers. */
export function draftCellOptions(c: DraftCellInput): DraftCellOptions {
  const none: DraftCellOptions = { blocked: null, keepCurrent: null, move: false, dayOff: false, assign: false, removePin: !!c.override };
  if (c.saved && (c.saved.locked === 1 || c.saved.locked === true)) return { ...none, blocked: 'locked', removePin: false };
  if (c.onLeave && !c.draft) return { ...none, blocked: 'leave', removePin: !!c.override };
  const changed = !!c.saved !== !!c.draft || (!!c.saved && !!c.draft
    && (c.saved.shift_id !== c.draft.shift_id || (c.saved.station_id ?? null) !== (c.draft.station_id ?? null)));
  let keepCurrent: DraftCellOptions['keepCurrent'] = null;
  if (changed) {
    if (c.saved && c.saved.station_id != null) keepCurrent = { label: `Keep current (${c.savedCode ?? '?'})`, override: 'pin' };
    else if (!c.saved) keepCurrent = { label: 'Keep current (off)', override: 'off' };
  }
  return { ...none, keepCurrent, move: !!c.draft, dayOff: !!c.draft, assign: !c.draft };
}

// ─── Show only changed rows ───

/** Keep the rows of people with a change or an edit; drop bands left empty. */
export function filterChangedRows<R extends { employee: { id: number } }, B extends { rows: R[] }>(
  bands: B[], changed: Set<number>, edited: Set<number> = new Set(),
): B[] {
  return bands
    .map(b => ({ ...b, rows: b.rows.filter(r => changed.has(r.employee.id) || edited.has(r.employee.id)) }))
    .filter(b => b.rows.length > 0);
}

// ─── After Accept ───

export interface DraftCheck {
  ok: boolean;
  /** In the preview, not saved. */
  missing: number;
  /** Saved, not in the preview. */
  extra: number;
  /** Saved with a different shift or station. */
  differ: number;
}

/** Does the saved month equal the previewed draft (same person, day, shift and station)? */
export function compareDraftToSaved(
  draft: { employee_id: number; shift_id: number; date: string; station_id?: number | null }[],
  saved: { employee_id: number; shift_id: number; date: string; station_id?: number | null }[],
  month?: string,
): DraftCheck {
  const inMonth = (r: { date: string }) => month === undefined || r.date.startsWith(month);
  const d = new Map(draft.filter(inMonth).map(r => [draftKey(r.employee_id, r.date), r]));
  const s = new Map(saved.filter(inMonth).map(r => [draftKey(r.employee_id, r.date), r]));
  let missing = 0, extra = 0, differ = 0;
  for (const [k, a] of d) {
    const b = s.get(k);
    if (!b) missing++;
    else if (a.shift_id !== b.shift_id || (a.station_id ?? null) !== (b.station_id ?? null)) differ++;
  }
  for (const k of s.keys()) if (!d.has(k)) extra++;
  return { ok: missing + extra + differ === 0, missing, extra, differ };
}
