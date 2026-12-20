const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { setupUpdater } = require('./updater.cjs');

let mainWindow;
let server;

const PORT = 3001;

async function startServer() {
  const isPacked = app.isPackaged;

  // Set environment so the server knows it's inside Electron
  process.env.ELECTRON = '1';
  process.env.PORT = String(PORT);
  const dbPath = path.join(app.getPath('userData'), 'scheduler.db');
  process.env.SCHEDULER_DB_PATH = dbPath;

  // On first launch, copy the bundled seed DB so the app starts pre-populated
  if (!fs.existsSync(dbPath)) {
    const seedPath = isPacked
      ? path.join(process.resourcesPath, 'app-resources', 'seed', 'scheduler.db')
      : path.join(__dirname, '..', 'server', 'seed', 'scheduler.db');
    if (fs.existsSync(seedPath)) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      fs.copyFileSync(seedPath, dbPath);
      console.log('Copied seed database to', dbPath);
    }
  }

  if (isPacked) {
    // In packaged app, everything is in resources/app-resources/
    const resDir = path.join(process.resourcesPath, 'app-resources');
    process.env.SCHEDULER_MIGRATIONS_PATH = path.join(resDir, 'migrations');
    process.env.SCHEDULER_CLIENT_PATH = path.join(resDir, 'client', 'dist');

    // Add the bundled node_modules to the module search path so better-sqlite3 can be found
    const Module = require('module');
    const originalResolveFilename = Module._resolveFilename;
    const bundledNodeModules = path.join(resDir, 'node_modules');
    Module._resolveFilename = function (request, parent, isMain, options) {
      if (request === 'better-sqlite3' || request === 'bindings' || request === 'file-uri-to-path') {
        return originalResolveFilename.call(this, request, parent, isMain, {
          ...options,
          paths: [bundledNodeModules, ...(options?.paths || [])],
        });
      }
      return originalResolveFilename.call(this, request, parent, isMain, options);
    };

    const serverEntry = path.join(resDir, 'server', 'index.cjs');
    const serverModule = require(serverEntry);
    server = serverModule.startServer();
  } else {
    // Dev mode — import compiled server directly
    process.env.SCHEDULER_MIGRATIONS_PATH = path.join(__dirname, '..', 'server', 'src', 'db', 'migrations');
    const serverEntry = path.join(__dirname, '..', 'server', 'dist', 'index.js');
    const serverModule = await import(`file://${serverEntry.replace(/\\/g, '/')}`);
    server = serverModule.startServer();
  }

  // Wait for the server to bind
  return new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'Lab Scheduler',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Only exposes window.labUpdates (check / install updates)
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  // 127.0.0.1, not localhost: the server binds IPv4 loopback only and localhost may resolve to ::1
  mainWindow.loadURL(`http://127.0.0.1:${PORT}`);

  // The page blocks unload while a schedule draft is open; ask instead of silently refusing
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      buttons: ['Discard draft and close', 'Keep working'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved draft',
      message: 'You have a schedule draft that is not saved.',
      detail: 'Close anyway and discard it? Accept the draft first to keep it.',
    });
    if (choice === 0) event.preventDefault(); // preventDefault here lets the window close
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('ready', async () => {
  try {
    await startServer();
    createWindow();
    setupUpdater({
      app,
      // Packaged: electron-updater is bundled into app-resources/updater by scripts/prepare-electron.cjs
      loadAutoUpdater: () => require(path.join(process.resourcesPath, 'app-resources', 'updater', 'index.cjs')).autoUpdater,
      beforeInstall: () => { if (server) server.close(); },
    });
  } catch (err) {
    console.error('Failed to start:', err);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (server) server.close();
  app.quit();
});
