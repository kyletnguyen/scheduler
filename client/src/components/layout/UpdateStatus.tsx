import { useState } from 'react';
import { useUpdates, UPDATE_ACTION_LABEL } from '../../hooks/useUpdates';
import { APP_VERSION, RELEASES_URL } from '../../appVersion';

/** Sidebar footer: app version, update status and "Check for updates" (desktop app only). */
export function UpdateStatus() {
  const { state, run, available } = useUpdates();
  const [busy, setBusy] = useState(false);
  const heading = <div className="text-[12px] font-bold uppercase tracking-wide text-gray-400 mb-1">About &amp; updates</div>;

  // Browser / dev server, or the desktop app before it reports: version + where to get updates
  if (!available || !state) {
    return (
      <div className="px-3 py-2">
        {heading}
        <div className="text-sm text-gray-300">Version {APP_VERSION}</div>
        <div className="text-xs text-gray-400 mt-0.5">
          {available ? 'Checking for updates…' : 'Automatic updates run in the installed desktop app.'}
        </div>
        {!available && (
          <a href={RELEASES_URL} target="_blank" rel="noreferrer"
            className="mt-2 flex items-center justify-center w-full min-h-[44px] px-3 rounded text-sm font-semibold bg-gray-800 text-gray-100 hover:bg-gray-700">
            Get the latest version
          </a>
        )}
      </div>
    );
  }

  const onClick = async () => {
    setBusy(true);
    try { await run(); } finally { setBusy(false); }
  };
  const highlight = state.status === 'ready' || state.status === 'available';

  return (
    <div className={`px-3 py-2 rounded ${highlight ? 'bg-blue-900/60' : ''}`} aria-live="polite">
      {heading}
      <div className={`text-sm ${highlight ? 'text-white font-semibold' : 'text-gray-300'}`}>{state.title}</div>
      {state.detail && <div className="text-xs text-gray-400 mt-0.5">{state.detail}</div>}
      {state.status === 'downloading' && state.percent != null && (
        <div className="mt-2 h-1.5 rounded bg-gray-700 overflow-hidden" role="progressbar" aria-valuenow={state.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Update download">
          <div className="h-full bg-blue-400" style={{ width: `${state.percent}%` }} />
        </div>
      )}
      {state.action && (
        <button
          type="button"
          onClick={onClick}
          disabled={busy || state.status === 'checking'}
          className={`mt-2 w-full min-h-[44px] px-3 rounded text-sm font-semibold transition-colors disabled:opacity-60 ${
            highlight ? 'bg-white text-blue-900 hover:bg-blue-50' : 'bg-gray-800 text-gray-100 hover:bg-gray-700'
          }`}
        >
          {busy && state.action === 'check' ? 'Checking…' : UPDATE_ACTION_LABEL[state.action]}
        </button>
      )}
    </div>
  );
}

/** Top-of-page banner when an update is ready (Windows) or available to download (macOS). */
export function UpdateBanner() {
  const { state, run } = useUpdates();
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!state || (state.status !== 'ready' && state.status !== 'available') || !state.action) return null;
  if (dismissed === state.latestVersion) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-blue-950">
      <div className="flex-1 min-w-0">
        <div className="font-semibold">{state.title}</div>
        {state.detail && <div className="text-sm text-blue-900">{state.detail}</div>}
      </div>
      <button type="button" onClick={() => { void run(); }} className="min-h-[44px] px-4 rounded-lg bg-blue-700 text-white font-semibold hover:bg-blue-800">
        {UPDATE_ACTION_LABEL[state.action]}
      </button>
      <button type="button" onClick={() => setDismissed(state.latestVersion)} className="min-h-[44px] px-3 rounded-lg text-blue-900 hover:bg-blue-100" aria-label="Hide until next update">
        Later
      </button>
    </div>
  );
}
