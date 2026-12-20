/**
 * Update status for "Check for updates" — pure (no Electron imports), so it can be tested
 * from the server test runner (server/test/updater.test.ts).
 *
 * The main process feeds electron-updater events through reduce(); the renderer only
 * renders state.title / state.detail and offers state.action.
 *
 * Windows: updates download in the background and install on restart (no installer to run).
 * macOS: the app isn't code-signed, and macOS only installs signed updates, so on a Mac the
 * app reports the new version and links to the download page instead.
 */

const RELEASES_URL = 'https://github.com/kyletnguyen/scheduler/releases/latest';

/** @typedef {'unsupported'|'idle'|'checking'|'up-to-date'|'available'|'downloading'|'ready'|'error'} UpdateStatus */
/** @typedef {'check'|'install'|'download-page'|null} UpdateAction */

/**
 * @param {{ currentVersion: string, platform: string, packaged: boolean }} env
 */
function initialState(env) {
  const canAutoInstall = env.packaged && env.platform === 'win32';
  return describe({
    status: env.packaged ? 'idle' : 'unsupported',
    currentVersion: env.currentVersion,
    latestVersion: null,
    percent: null,
    error: null,
    canAutoInstall,
    checkedAt: null,
  });
}

/**
 * @param {ReturnType<typeof initialState>} state
 * @param {{ type: 'checking' } | { type: 'available', version: string } | { type: 'not-available', version?: string }
 *   | { type: 'progress', percent: number } | { type: 'downloaded', version: string } | { type: 'error', message: string }} ev
 * @param {number} [now]
 */
function reduce(state, ev, now = Date.now()) {
  if (state.status === 'unsupported') return state;
  // Once an update is downloaded it stays ready until the app restarts; later checks
  // (every few hours) must not hide the "Restart to update" prompt.
  if (state.status === 'ready' && ev.type !== 'downloaded') return state;
  let next = { ...state };
  switch (ev.type) {
    case 'checking':
      next = { ...next, status: 'checking', error: null };
      break;
    case 'available':
      next = { ...next, status: state.canAutoInstall ? 'downloading' : 'available', latestVersion: ev.version, percent: state.canAutoInstall ? 0 : null, checkedAt: now };
      break;
    case 'not-available':
      next = { ...next, status: 'up-to-date', latestVersion: ev.version ?? state.currentVersion, percent: null, checkedAt: now };
      break;
    case 'progress':
      next = { ...next, status: 'downloading', percent: Math.max(0, Math.min(100, Math.round(ev.percent))) };
      break;
    case 'downloaded':
      next = { ...next, status: 'ready', latestVersion: ev.version, percent: 100 };
      break;
    case 'error':
      next = { ...next, status: 'error', error: friendlyError(ev.message), percent: null, checkedAt: now };
      break;
    default:
      return state;
  }
  return describe(next);
}

function friendlyError(message) {
  const m = String(message || '');
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|net::ERR_|getaddrinfo|network/i.test(m)) return 'No internet connection. The app will try again later.';
  if (/latest(-mac)?\.yml|404|Cannot find/i.test(m)) return 'No update information was found for this release yet.';
  return m.length > 160 ? `${m.slice(0, 157)}…` : m || 'Something went wrong while checking for updates.';
}

/** Adds title / detail / action for the renderer. */
function describe(s) {
  const v = s.latestVersion;
  let title, detail = '', action = null;
  switch (s.status) {
    case 'unsupported':
      title = `Version ${s.currentVersion}`;
      detail = 'Updates are checked in the installed desktop app.';
      break;
    case 'idle':
      title = `Version ${s.currentVersion}`;
      action = 'check';
      break;
    case 'checking':
      title = 'Checking for updates…';
      break;
    case 'up-to-date':
      title = `Up to date · ${s.currentVersion}`;
      action = 'check';
      break;
    case 'available':
      title = `Version ${v} is available`;
      detail = s.canAutoInstall ? '' : 'Download it from the releases page. Your schedule data is kept.';
      action = s.canAutoInstall ? null : 'download-page';
      break;
    case 'downloading':
      title = `Downloading ${v}${s.percent != null ? ` · ${s.percent}%` : ''}`;
      detail = 'You can keep working.';
      break;
    case 'ready':
      title = `Update ${v} is ready`;
      detail = 'Restart to finish. Your schedule data is kept. It also installs the next time you quit.';
      action = 'install';
      break;
    case 'error':
      title = 'Couldn\u2019t check for updates';
      detail = s.error || '';
      action = 'check';
      break;
    default:
      title = `Version ${s.currentVersion}`;
  }
  return { ...s, title, detail, action };
}

module.exports = { RELEASES_URL, initialState, reduce, describe, friendlyError };
