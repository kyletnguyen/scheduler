import type { CreatedPost, DayMarker, DraftsResult, PostPreview, PostRecipient, PostStatus, SchedulePost, SendKind } from '../types';

async function json<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) {
    let msg = fallback;
    try {
      const err = await res.json();
      msg = typeof err.error === 'string' ? err.error : fallback;
    } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return res.json();
}

const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const fetchPosts = (month: string) =>
  fetch(`/api/posts?month=${month}`).then(r => json<SchedulePost[]>(r, 'Failed to load posts'));

export const fetchPostStatus = (month: string) =>
  fetch(`/api/posts/status?month=${month}`).then(r => json<PostStatus>(r, 'Failed to load post status'));

export const createPost = (data: { month: string; initials: string; notes?: string }) =>
  fetch('/api/posts', send('POST', data)).then(r => json<CreatedPost>(r, 'Failed to post schedule'));

export const fetchRecipients = (postId: number) =>
  fetch(`/api/posts/${postId}/recipients`).then(r => json<PostRecipient[]>(r, 'Failed to load recipients'));

export const fetchPreview = (postId: number, employeeId: number, kind: SendKind) =>
  fetch(`/api/posts/${postId}/preview/${employeeId}?kind=${kind}`).then(r => json<PostPreview>(r, 'Failed to load preview'));

export const createDrafts = (postId: number, data: { employeeIds?: number[]; kind: SendKind; outDir?: string }) =>
  fetch(`/api/posts/${postId}/drafts`, send('POST', data)).then(r => json<DraftsResult>(r, 'Failed to create drafts'));

export const logPrinted = (postId: number, employeeIds: number[], kind: SendKind = 'full') =>
  fetch(`/api/posts/${postId}/print-log`, send('POST', { employeeIds, kind })).then(r => json<{ logged: number }>(r, 'Failed to log printing'));

export const printUrl = (postId: number, employeeIds: number[]) =>
  `/api/posts/${postId}/print?employeeIds=${employeeIds.join(',')}`;

export const icsUrl = (postId: number, employeeId: number, kind: SendKind) =>
  `/api/posts/${postId}/ics/${employeeId}?kind=${kind}`;

export const fetchMarkers = (month: string) =>
  fetch(`/api/markers?month=${month}`).then(r => json<DayMarker[]>(r, 'Failed to load markers'));

export const saveMarkers = (month: string, markers: DayMarker[]) =>
  fetch('/api/markers', send('PUT', { month, markers: markers.map(({ date, kind, label }) => ({ date, kind, label: label || null })) }))
    .then(r => json<DayMarker[]>(r, 'Failed to save markers'));
