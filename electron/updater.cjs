/**
 * Wires electron-updater (GitHub Releases feed) to the renderer.
 *
 * - Checks 5 s after launch and every 6 hours, plus on demand ("Check for updates").
 * - Windows: downloads in the background, then "Restart to update" (also installs on quit).
 * - macOS: unsigned app → reports the new version and opens the releases page.
 * - Not packaged (dev): reports 'unsupported' and never touches the network.
 */
const { ipcMain, shell, BrowserWindow } = require('electron');
const S = require('./updateState.cjs');

const SIX_HOURS = 6 * 60 * 60 * 1000;

/**
 * @param {{ app: import('electron').App, loadAutoUpdater: () => any, beforeInstall?: () => void }} opts
 */
function setupUpdater({ app, loadAutoUpdater, beforeInstall }) {
  let state = S.initialState({ currentVersion: app.getVersion(), platform: process.platform, packaged: app.isPackaged });
  const broadcast = () => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('updates:state', state);
    }
  };
  const dispatch = ev => { state = S.reduce(state, ev); broadcast(); };

  let au = null;
  if (app.isPackaged) {
    try {
      au = loadAutoUpdater();
    } catch (err) {
      console.error('Updater unavailable:', err);
      dispatch({ type: 'error', message: `Updater unavailable: ${err && err.message}` });
    }
  }

  if (au) {
    au.autoDownload = state.canAutoInstall;
    au.autoInstallOnAppQuit = state.canAutoInstall;
    au.allowPrerelease = false;
    au.on('checking-for-update', () => dispatch({ type: 'checking' }));
    au.on('update-available', info => dispatch({ type: 'available', version: info.version }));
    au.on('update-not-available', info => dispatch({ type: 'not-available', version: info && info.version }));
    au.on('download-progress', p => dispatch({ type: 'progress', percent: p.percent }));
    au.on('update-downloaded', info => dispatch({ type: 'downloaded', version: info.version }));
    au.on('error', err => dispatch({ type: 'error', message: (err && err.message) || String(err) }));
  }

  let checking = null;
  const check = async () => {
    if (!au || state.status === 'ready' || state.status === 'downloading') return state;
    if (!checking) {
      checking = au.checkForUpdates()
        .catch(err => dispatch({ type: 'error', message: (err && err.message) || String(err) }))
        .finally(() => { checking = null; });
    }
    await checking;
    return state;
  };

  ipcMain.handle('updates:get', () => state);
  ipcMain.handle('updates:check', () => check());
  ipcMain.handle('updates:install', () => {
    if (!au || state.status !== 'ready') return false;
    if (beforeInstall) beforeInstall();
    // isSilent: no installer UI; isForceRunAfter: reopen the app once installed
    setImmediate(() => au.quitAndInstall(true, true));
    return true;
  });
  ipcMain.handle('updates:open-download', () => shell.openExternal(S.RELEASES_URL));

  if (au) {
    setTimeout(check, 5000);
    setInterval(check, SIX_HOURS);
  }
  return { check, getState: () => state };
}

module.exports = { setupUpdater };
