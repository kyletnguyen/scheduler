import { useCallback, useEffect, useState } from 'react';

/** Shape sent by the desktop app's main process (electron/updateState.cjs). */
export interface UpdateState {
  status: 'unsupported' | 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  percent: number | null;
  error: string | null;
  canAutoInstall: boolean;
  checkedAt: number | null;
  title: string;
  detail: string;
  action: 'check' | 'install' | 'download-page' | null;
}

interface LabUpdatesApi {
  getState(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  install(): Promise<boolean>;
  openDownloadPage(): Promise<void>;
  onState(cb: (s: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    /** Present only in the desktop app (electron/preload.cjs). */
    labUpdates?: LabUpdatesApi;
  }
}

/**
 * The desktop app's update status, or null in a plain browser (no updater there).
 * Actions: check (manual "Check for updates"), install (restart into the downloaded
 * update), openDownloadPage (macOS, where the unsigned app can't self-install).
 */
export function useUpdates() {
  const api = typeof window !== 'undefined' ? window.labUpdates : undefined;
  const [state, setState] = useState<UpdateState | null>(null);

  useEffect(() => {
    if (!api) return;
    let alive = true;
    api.getState().then(s => { if (alive) setState(s); }).catch(() => {});
    const off = api.onState(s => setState(s));
    return () => { alive = false; off(); };
  }, [api]);

  const run = useCallback(async () => {
    if (!api || !state?.action) return;
    if (state.action === 'check') setState(await api.check());
    else if (state.action === 'install') await api.install();
    else if (state.action === 'download-page') await api.openDownloadPage();
  }, [api, state]);

  return { state, run, available: !!api };
}

export const UPDATE_ACTION_LABEL: Record<NonNullable<UpdateState['action']>, string> = {
  check: 'Check for updates',
  install: 'Restart to update',
  'download-page': 'Download update',
};
