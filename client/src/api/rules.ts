import type { RulesResponse } from '../types';
import { getJson } from './http';

/** GET /api/rules?month= — every scheduling rule with its status for the month. */
export const fetchRules = (month: string) =>
  getJson<RulesResponse>(`/api/rules?month=${encodeURIComponent(month)}`, 'Failed to load rules');
