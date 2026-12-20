import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { acceptDraft, fetchSchedule, generateDraft, type DraftRequest } from '../../api/schedules';
import {
  compareDraftToSaved, freezeOtherDays, mergeFrozen, overridesToRequest, removeOverride, setOverride, type DraftOverride,
} from '../../utils/draftMode';
import { monthDates } from '../../utils/monthView';

/** How the draft was asked for (the Auto-Generate dialog). */
export type DraftBase = { month: string; clear?: boolean; from?: string };

/**
 * Draft mode for the month view: preview a generate (dryRun), edit it with pins / days off
 * (each edit re-previews with every edit so far), then Accept (the same request without
 * dryRun) or Discard. Nothing is saved before Accept.
 */
export function useDraftMode(month: string) {
  const qc = useQueryClient();
  const [base, setBase] = useState<DraftBase | null>(null);
  const [overrides, setOverrides] = useState<DraftOverride[]>([]);
  // Cells of the preview held as they are so an edit only re-plans the day it touches
  const [frozen, setFrozen] = useState<DraftOverride[]>([]);
  const history = useRef<{ overrides: DraftOverride[]; frozen: DraftOverride[] }[]>([]);
  const people = useRef<number[]>([]);
  const setPeople = useCallback((ids: number[]) => { people.current = ids; }, []);
  const [accepting, setAccepting] = useState(false);

  const request: DraftRequest | null = useMemo(() => {
    if (!base) return null;
    // Your edits go as pins / exclusions; held cells of other days go as holds (saved as generated)
    const own = overridesToRequest(overrides);
    const held = overridesToRequest(mergeFrozen(frozen, overrides).filter(o => !overrides.includes(o)));
    const pins = own.pins, holds = held.pins;
    const exclusions = [...own.exclusions, ...held.exclusions].sort((a, b) => a.date.localeCompare(b.date) || a.employee_id - b.employee_id);
    return { ...base, ...(pins.length ? { pins } : {}), ...(holds.length ? { holds } : {}), ...(exclusions.length ? { exclusions } : {}) };
  }, [base, overrides, frozen]);

  const query = useQuery({
    queryKey: ['draft', request],
    queryFn: () => generateDraft(request!),
    enabled: !!request,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
    placeholderData: keepPreviousData,
  });

  // An edit the server refuses (e.g. not qualified): say why and go back to the last good draft.
  const lastError = useRef<unknown>(null);
  useEffect(() => {
    if (!query.isError || query.error === lastError.current) return;
    lastError.current = query.error;
    const msg = query.error instanceof Error ? query.error.message : String(query.error);
    const prev = history.current.pop();
    if (prev) {
      toast.error(`That change can't be made: ${msg}`);
      setOverrides(prev.overrides);
      setFrozen(prev.frozen);
    } else {
      toast.error(`Could not build the draft: ${msg}`);
      setBase(null);
    }
  }, [query.isError, query.error]);

  const active = !!base && base.month === month;

  // Closing the window (or reloading) with a draft open asks first; the desktop app turns
  // this into a "Discard the draft?" dialog (electron/main.cjs, will-prevent-unload).
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [active]);
  // Leaving the month (or the page) drops the draft
  useEffect(() => {
    if (base && base.month !== month) { setBase(null); setOverrides([]); setFrozen([]); history.current = []; }
  }, [base, month]);

  const start = useCallback((b: DraftBase) => {
    history.current = [];
    setOverrides([]);
    setFrozen([]);
    setBase(b);
  }, []);
  const discard = useCallback(() => {
    history.current = [];
    setOverrides([]);
    setFrozen([]);
    setBase(null);
    qc.removeQueries({ queryKey: ['draft'] });
  }, [qc]);
  // Each edit freezes the current preview on every other day, then applies the edit
  const preview = query.data?.assignments;
  const change = useCallback((editDates: string[], next: (l: DraftOverride[]) => DraftOverride[]) => {
    const nextOverrides = next(overrides);
    history.current = [...history.current.slice(-49), { overrides, frozen }];
    if (preview && base) setFrozen(freezeOtherDays(preview, people.current, monthDates(base.month), editDates, nextOverrides));
    setOverrides(nextOverrides);
  }, [overrides, frozen, preview, base]);
  const edit = useCallback((o: DraftOverride) => change([o.date], l => setOverride(l, o)), [change]);
  const unpin = useCallback((employeeId: number, date: string) => change([date], l => removeOverride(l, employeeId, date)), [change]);
  const editMany = useCallback((os: DraftOverride[]) => change([...new Set(os.map(o => o.date))], l => os.reduce(setOverride, l)), [change]);
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) { toast('Nothing to undo in the draft'); return; }
    setOverrides(prev.overrides);
    setFrozen(prev.frozen);
  }, []);

  const updating = query.isFetching || query.isPlaceholderData;
  const data = active ? query.data : undefined;

  /** Save the previewed draft (same request, dryRun: false), then check the saved month equals it. */
  const accept = useCallback(async (): Promise<boolean> => {
    if (!request || !query.data || updating) return false;
    const preview = query.data.assignments;
    setAccepting(true);
    try {
      await acceptDraft(request);
      const savedNow = await fetchSchedule(month);
      qc.setQueryData(['schedule', month], savedNow);
      const check = compareDraftToSaved(preview, savedNow, month);
      if (!check.ok) {
        toast.error(`The saved schedule differs from the preview (${check.missing} missing, ${check.extra} extra, ${check.differ} different). Check the month before posting.`, { duration: 12000 });
      }
      qc.invalidateQueries({ queryKey: ['schedule', month] });
      qc.invalidateQueries({ queryKey: ['warnings', month] });
      qc.invalidateQueries({ queryKey: ['rules'] });
      history.current = [];
      setOverrides([]);
      setFrozen([]);
      setBase(null);
      qc.removeQueries({ queryKey: ['draft'] });
      return check.ok;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save the draft');
      return false;
    } finally {
      setAccepting(false);
    }
  }, [request, query.data, updating, month, qc]);

  return {
    active, base: active ? base : null, overrides: active ? overrides : [], data, updating, accepting,
    loading: active && !query.data && query.isFetching,
    start, discard, edit, editMany, unpin, undo, accept, setPeople,
  };
}

export type DraftMode = ReturnType<typeof useDraftMode>;
