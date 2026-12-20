import type { AssignmentActivity, DraftResult, GenerateRequest, ScheduleAssignment, ScheduleSettings } from '../types';

const BASE = '/api/schedule';

export async function fetchSchedule(month: string): Promise<ScheduleAssignment[]> {
  const res = await fetch(`${BASE}?month=${month}`);
  if (!res.ok) throw new Error('Failed to fetch schedule');
  return res.json();
}

export async function createAssignment(data: {
  employee_id: number;
  shift_id: number;
  date: string;
  station_id?: number | null;
  force?: boolean;
}): Promise<ScheduleAssignment> {
  const res = await fetch(BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const message = typeof err?.error === 'string' ? err.error : 'Failed to create assignment';
    throw new ApiError(message, res.status);
  }
  return res.json();
}

/** An error response from the API, keeping the HTTP status (409 = can override, 400 = hard rule). */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function fetchWarnings(month: string): Promise<{ warnings: string[] }> {
  const res = await fetch(`${BASE}/warnings?month=${month}`);
  if (!res.ok) throw new Error('Failed to fetch warnings');
  return res.json();
}

export async function deleteAssignment(id: number): Promise<void> {
  const res = await fetch(`${BASE}/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete assignment');
}

/**
 * Delete many assignments (a few requests at a time). An id that is already gone (404)
 * counts as done. Returns how many were removed; throws on the first other failure.
 */
export async function deleteAssignments(ids: number[], concurrency = 6): Promise<number> {
  let next = 0;
  let removed = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const res = await fetch(`${BASE}/${id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`Failed to delete assignment ${id}`);
      if (res.ok) removed++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return removed;
}

export interface AssignmentPatch {
  station_id?: number | null;
  locked?: boolean;
  activity?: AssignmentActivity;
}

/** PATCH /api/schedule/:id — station, lock and/or activity. Errors keep the HTTP status. */
export async function updateAssignment(id: number, data: AssignmentPatch): Promise<ScheduleAssignment> {
  const res = await fetch(`${BASE}/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const message = typeof err?.error === 'string' ? err.error : 'Failed to update assignment';
    throw new ApiError(message, res.status);
  }
  return res.json();
}

export async function swapAssignments(assignment_a: number, assignment_b: number): Promise<void> {
  const res = await fetch(`${BASE}/swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ assignment_a, assignment_b }),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || 'Failed to swap assignments');
  }
}

export interface PTOImpact {
  employee_name: string;
  dates_checked: number;
  issues: { date: string; severity: 'critical' | 'warning'; message: string }[];
  has_critical: boolean;
}

export async function checkPTOImpact(employee_id: number, dates: string[]): Promise<PTOImpact> {
  const res = await fetch(`${BASE}/pto-impact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ employee_id, dates }),
  });
  if (!res.ok) throw new Error('Failed to check PTO impact');
  return res.json();
}

export interface GenerateResult {
  generated: number;
  inserted: number;
  skipped: number;
  /** Assignments that already existed and were kept (clear: false). */
  kept: number;
  warnings: string[];
}

export async function generateSchedule(month: string, clear: boolean): Promise<GenerateResult> {
  const res = await fetch(`${BASE}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ month, clear }),
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error || 'Failed to generate schedule');
  }
  return res.json();
}

// ─── Auto-Generate drafts (month view draft mode) ───

export type DraftRequest = Omit<GenerateRequest, 'dryRun'>;

/**
 * POST /api/schedule/generate with dryRun: true. Writes nothing; returns the draft the
 * generator would produce. Generation is deterministic, so accepting the draft means
 * sending the same request again with dryRun: false (acceptDraft).
 */
export async function generateDraft(req: DraftRequest): Promise<DraftResult> {
  const res = await fetch(`${BASE}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...req, dryRun: true }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(typeof body?.error === 'string' ? body.error : 'Failed to build the draft', res.status);
  if (body?.dryRun !== true || !Array.isArray(body.assignments)) {
    throw new ApiError('This server cannot preview drafts (no dryRun support).', 501);
  }
  return body as DraftResult;
}

/** Accept a draft: the same request as generateDraft, with dryRun: false (writes the month). */
export async function acceptDraft(req: DraftRequest): Promise<GenerateResult> {
  const res = await fetch(`${BASE}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...req, dryRun: false }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(typeof body?.error === 'string' ? body.error : 'Failed to generate schedule', res.status);
  return body as GenerateResult;
}

/** Used when GET /api/settings is missing (older server) or leaves a key out. */
export const DEFAULT_SETTINGS: ScheduleSettings = {
  mlt_alone_weekend_hema_chem: 'allowed',
  supervisor_weekend_rotation: 'every_nth',
  attest_pattern: 'every_other_first_full',
  holidays: ['01-01', '07-04', '12-25', 'memorial', 'labor', 'thanksgiving'],
  week_start: 'sun',
};

/**
 * GET /api/settings. `supported` is false on a server without the endpoint (404, or the
 * SPA fallback's HTML) — the month view then won't send a dryRun request that an older
 * server would treat as a real generate.
 */
export async function fetchSettings(): Promise<{ settings: ScheduleSettings; supported: boolean }> {
  const res = await fetch('/api/settings');
  if (res.status === 404) return { settings: DEFAULT_SETTINGS, supported: false };
  if (!res.ok) throw new Error('Failed to load settings');
  const body = await res.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { settings: DEFAULT_SETTINGS, supported: false };
  return { settings: { ...DEFAULT_SETTINGS, ...body }, supported: true };
}
