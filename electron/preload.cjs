/**
 * Exposes a small, fixed update API to the app page (window.labUpdates).
 * Nothing else from Node or Electron reaches the page (contextIsolation stays on).
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('labUpdates', {
  getState: () => ipcRenderer.invoke('updates:get'),
  check: () => ipcRenderer.invoke('updates:check'),
  install: () => ipcRenderer.invoke('updates:install'),
  openDownloadPage: () => ipcRenderer.invoke('updates:open-download'),
  onState: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('updates:state', handler);
    return () => ipcRenderer.removeListener('updates:state', handler);
  },
});
