import type { PolicyKey, PolicySettings } from '../types';
import { getJson, sendJson } from './http';

/** GET /api/settings — lab-wide scheduling policy. */
export const fetchSettings = () => getJson<PolicySettings>('/api/settings', 'Failed to load settings');

/** PUT /api/settings {key, value} — returns the updated settings. */
export const saveSetting = <K extends PolicyKey>(key: K, value: PolicySettings[K]) =>
  sendJson<PolicySettings>('PUT', '/api/settings', { key, value }, 'Failed to save setting');
