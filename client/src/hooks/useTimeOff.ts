import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { fetchTimeOff, createTimeOff, deleteTimeOff, clearTimeOff } from '../api/timeOff';

export function useTimeOff(params?: { employee_id?: number; month?: string }) {
  return useQuery({
    queryKey: ['timeOff', params],
    queryFn: () => fetchTimeOff(params),
  });
}

/** PTO changes the schedule's warnings (e.g. "scheduled but has full-day PTO") and PTO impact. */
function invalidateAfterTimeOff(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ['timeOff'] });
  qc.invalidateQueries({ queryKey: ['warnings'] });
  qc.invalidateQueries({ queryKey: ['pto-impact'] });
}

export function useCreateTimeOff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: createTimeOff,
    onSuccess: () => invalidateAfterTimeOff(qc),
  });
}

export function useDeleteTimeOff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: deleteTimeOff,
    onSuccess: () => invalidateAfterTimeOff(qc),
  });
}

export function useClearTimeOff() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ employeeId, month }: { employeeId: number; month: string }) =>
      clearTimeOff(employeeId, month),
    onSuccess: () => invalidateAfterTimeOff(qc),
  });
}
