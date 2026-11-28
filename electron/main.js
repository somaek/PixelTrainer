import { app, BrowserWindow, dialog } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from 'electron-updater';

const { autoUpdater } = pkg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.argv.includes('--dev')) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupAutoUpdater() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;

  autoUpdater.on('error', () => {
    // Silently ignore update check/download errors so the app runs cleanly offline.
  });

  autoUpdater.on('update-downloaded', async () => {
    try {
      const { response } = await dialog.showMessageBox(mainWindow ?? undefined, {
        type: 'info',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update Ready',
        message: 'A new version has been downloaded.',
        detail: 'Restart the application now to install the update.',
      });
      if (response === 0) {
        autoUpdater.quitAndInstall();
      }
    } catch {
      // Ignore dialog errors if window was already closed.
    }
  });

  try {
    autoUpdater.checkForUpdates().catch(() => {
      // Silently catch offline/network errors.
    });
  } catch {
    // Silently catch synchronous updater errors.
  }
}

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdater();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
