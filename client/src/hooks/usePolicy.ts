import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchRules } from '../api/rules';
import { fetchSettings, saveSetting } from '../api/settings';
import type { PolicyKey, PolicySettings } from '../types';

/** GET /api/settings (retry off: a server without it answers 404, and the pages degrade). */
export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: fetchSettings, retry: false, staleTime: 60_000 });
}

export function useSaveSetting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, value }: { key: PolicyKey; value: PolicySettings[PolicyKey] }) => saveSetting(key, value as never),
    onSuccess: (data) => {
      if (data && typeof data === 'object') qc.setQueryData(['settings'], data);
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['rules'] });
      qc.invalidateQueries({ queryKey: ['markers'] });
    },
  });
}

export function useRules(month: string) {
  return useQuery({ queryKey: ['rules', month], queryFn: () => fetchRules(month), retry: false, enabled: !!month });
}
