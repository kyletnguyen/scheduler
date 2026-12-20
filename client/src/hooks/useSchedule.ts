import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  fetchSchedule, fetchWarnings, createAssignment, deleteAssignment, updateAssignment, swapAssignments,
  checkPTOImpact, generateDraft, acceptDraft, fetchSettings,
  type AssignmentPatch, type DraftRequest,
} from '../api/schedules';
import type { PTOImpact } from '../api/schedules';
import { fetchShifts } from '../api/shifts';
import { fetchMarkers, fetchPosts } from '../api/posts';

export function useShifts() {
  return useQuery({ queryKey: ['shifts'], queryFn: fetchShifts });
}

export function useSchedule(month: string) {
  return useQuery({
    queryKey: ['schedule', month],
    queryFn: () => fetchSchedule(month),
    enabled: !!month,
  });
}

export function useWarnings(month: string) {
  return useQuery({
    queryKey: ['warnings', month],
    queryFn: () => fetchWarnings(month).then(r => r.warnings),
    enabled: !!month,
  });
}

/** Refresh everything derived from a month's assignments. */
function useInvalidateMonth(month: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['schedule', month] });
    qc.invalidateQueries({ queryKey: ['warnings', month] });
  };
}

export function useCreateAssignment(month: string) {
  const invalidate = useInvalidateMonth(month);
  return useMutation({ mutationFn: createAssignment, onSuccess: invalidate });
}

export function useDeleteAssignment(month: string) {
  const invalidate = useInvalidateMonth(month);
  return useMutation({ mutationFn: deleteAssignment, onSuccess: invalidate });
}

/** PATCH an assignment: station (move), lock and/or activity. */
export function useUpdateAssignment(month: string) {
  const invalidate = useInvalidateMonth(month);
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: number } & AssignmentPatch) => updateAssignment(id, patch),
    onSuccess: invalidate,
  });
}

export function useSwapAssignments(month: string) {
  const invalidate = useInvalidateMonth(month);
  return useMutation({
    mutationFn: ({ a, b }: { a: number; b: number }) => swapAssignments(a, b),
    onSuccess: invalidate,
  });
}

export function usePTOImpact(employeeId: number, dates: string[]) {
  return useQuery<PTOImpact>({
    queryKey: ['pto-impact', employeeId, dates],
    queryFn: () => checkPTOImpact(employeeId, dates),
    enabled: dates.length > 0,
    staleTime: 30_000,
  });
}

// ─── v2.2: markers, posts, settings, drafts ───

/** ATTEST / flag / holiday markers for the month (the server fills in defaults from settings). */
export function useMarkers(month: string) {
  return useQuery({ queryKey: ['markers', month], queryFn: () => fetchMarkers(month), enabled: !!month });
}

/** Posts for the month, newest first (the footer shows the latest's stamp and notes). */
export function usePosts(month: string) {
  return useQuery({ queryKey: ['posts', month], queryFn: () => fetchPosts(month), enabled: !!month });
}

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: fetchSettings, staleTime: 60_000 });
}

/** Dry-run generate. Keyed by the request, so the same settings reuse the same draft. */
export function useDraft(req: DraftRequest | null, enabled: boolean) {
  return useQuery({
    queryKey: ['draft', req],
    queryFn: () => generateDraft(req!),
    enabled: enabled && !!req,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
}

/** Accept a draft (same request, dryRun: false). Clears cached drafts for the month. */
export function useAcceptDraft(month: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidateMonth(month);
  return useMutation({
    mutationFn: (req: DraftRequest) => acceptDraft(req),
    onSuccess: () => {
      invalidate();
      qc.removeQueries({ queryKey: ['draft'] });
    },
  });
}
