/**
 * Small fetch helpers for the v2.2 API modules: JSON in/out, and errors that keep the
 * HTTP status so a page can tell "not built yet" (404), "can override" (409) and
 * "hard rule" (400) apart.
 */

export class HttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

/** True for a 404 — e.g. a v2.2 endpoint the running server doesn't have yet. */
export const isNotFound = (err: unknown): boolean => err instanceof HttpError && err.status === 404;

export async function readJson<T>(res: Response, fallback: string): Promise<T> {
  if (!res.ok) {
    let msg = fallback;
    try {
      const body = await res.json();
      if (typeof body?.error === 'string') msg = body.error;
    } catch { /* not JSON */ }
    throw new HttpError(msg, res.status);
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export const getJson = <T>(url: string, fallback: string) => fetch(url).then(r => readJson<T>(r, fallback));

export const sendJson = <T>(method: string, url: string, body: unknown, fallback: string) =>
  fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(r => readJson<T>(r, fallback));
