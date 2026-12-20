/**
 * Assignment edits used by the day board (v2.2 PATCH fields: station_id, locked, activity).
 * Errors are HttpError so the caller can explain them with utils/assignErrors.ts and offer
 * "Assign anyway" for an overridable 409.
 */
import type { AssignmentWithMeta, EmployeeMonthSchedule } from '../types';
import { getJson, sendJson } from './http';

export const patchAssignment = (id: number, data: { station_id?: number | null; locked?: boolean; activity?: string | null }) =>
  sendJson<AssignmentWithMeta>('PATCH', `/api/schedule/${id}`, data, 'Failed to update assignment');

export const placeAssignment = (data: { employee_id: number; shift_id: number; date: string; station_id: number | null; force?: boolean }) =>
  sendJson<AssignmentWithMeta>('POST', '/api/schedule', data, 'Failed to add assignment');

export const removeAssignment = (id: number) =>
  fetch(`/api/schedule/${id}`, { method: 'DELETE' }).then(r => {
    if (!r.ok && r.status !== 404) throw new Error('Failed to remove assignment');
  });

/** GET /api/schedule/employee/:id?month= — one person's month (assignments + time off). */
export const fetchEmployeeMonth = (id: number, month: string) =>
  getJson<EmployeeMonthSchedule>(`/api/schedule/employee/${id}?month=${month}`, 'Failed to load schedule');
