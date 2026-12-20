/** Station admin for the Stations & codes page (v2.2: inactive stations, any_role, is_active). */
import type { Station } from '../types';
import { getJson, sendJson } from './http';

export type StationRow = Station & { any_role?: number | null; min_mlt?: number | null };

/** GET /api/stations?all=1 — active and inactive (e.g. Point of Care, which ships off). */
export const fetchAllStations = () => getJson<StationRow[]>('/api/stations?all=1', 'Failed to load stations');

/** PUT /api/stations/:id with is_active (name is required by the endpoint). */
export const setStationActive = (s: { id: number; name: string }, active: boolean) =>
  sendJson<StationRow>('PUT', `/api/stations/${s.id}`, { name: s.name, is_active: active ? 1 : 0 }, 'Failed to update station');
