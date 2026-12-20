import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { acceptDraft, fetchSchedule, generateDraft, type DraftRequest } from '../../api/schedules';
import {
  compareDraftToSaved, overridesToRequest, removeOverride, setOverride, type DraftOverride,
} from '../../utils/draftMode';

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
  const history = useRef<DraftOverride[][]>([]);
  const [accepting, setAccepting] = useState(false);

  const request: DraftRequest | null = useMemo(() => {
    if (!base) return null;
    const { pins, exclusions } = overridesToRequest(overrides);
    return { ...base, ...(pins.length ? { pins } : {}), ...(exclusions.length ? { exclusions } : {}) };
  }, [base, overrides]);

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
      setOverrides(prev);
    } else {
      toast.error(`Could not build the draft: ${msg}`);
      setBase(null);
    }
  }, [query.isError, query.error]);

  const active = !!base && base.month === month;
  // Leaving the month (or the page) drops the draft
  useEffect(() => {
    if (base && base.month !== month) { setBase(null); setOverrides([]); history.current = []; }
  }, [base, month]);

  const start = useCallback((b: DraftBase) => {
    history.current = [];
    setOverrides([]);
    setBase(b);
  }, []);
  const discard = useCallback(() => {
    history.current = [];
    setOverrides([]);
    setBase(null);
    qc.removeQueries({ queryKey: ['draft'] });
  }, [qc]);
  const change = useCallback((next: (l: DraftOverride[]) => DraftOverride[]) => {
    setOverrides(cur => { history.current = [...history.current.slice(-49), cur]; return next(cur); });
  }, []);
  const edit = useCallback((o: DraftOverride) => change(l => setOverride(l, o)), [change]);
  const unpin = useCallback((employeeId: number, date: string) => change(l => removeOverride(l, employeeId, date)), [change]);
  const editMany = useCallback((os: DraftOverride[]) => change(l => os.reduce(setOverride, l)), [change]);
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) { toast('Nothing to undo in the draft'); return; }
    setOverrides(prev);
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
    start, discard, edit, editMany, unpin, undo, accept,
  };
}

export type DraftMode = ReturnType<typeof useDraftMode>;
