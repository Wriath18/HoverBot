const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 70,
    height: 70,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    hasShadow: false, // We use CSS filters/shadows for better custom styling
    webPreferences: {
      nodeIntegration: true, // Allow node APIs directly
      contextIsolation: false // Simpler for local apps combined with nodeIntegration
    }
  });

  mainWindow.loadFile('index.html');

  // Keep window always visible on all virtual desktops (workspaces) and over fullscreen apps
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setAlwaysOnTop(true, 'screen-saver');

  mainWindow.on('closed', function () {
    mainWindow = null;
  });
}

// IPC listener for manual bubble dragging (click-vs-drag is decided in the renderer;
// this just applies the resulting position). Using -webkit-app-region: drag on the
// bubble caused the OS to swallow single clicks on the frameless always-on-top window.
ipcMain.on('move-window-by', (event, { dx, dy }) => {
  if (!mainWindow) return;
  const [x, y] = mainWindow.getPosition();
  mainWindow.setPosition(Math.round(x + dx), Math.round(y + dy));
});

// IPC listener to change window size dynamically
ipcMain.on('resize-window', (event, { width, height }) => {
  if (!mainWindow) return;

  const bounds = mainWindow.getBounds();
  const currentScreen = screen.getDisplayMatching(bounds);
  const screenBounds = currentScreen.bounds;

  // Let's determine how to expand the window without overflowing the screen.
  // We align transition expansions from the current position.
  // If the window is on the right half of the screen, we expand it to the left.
  // If it's on the left half, we expand it to the right.
  // Similarly for top/bottom.
  let newX = bounds.x;
  let newY = bounds.y;

  const goingToLarge = width > 100;

  if (goingToLarge) {
    // If expanding, shift window position so it stays on screen
    if (bounds.x + width > screenBounds.x + screenBounds.width) {
      newX = screenBounds.x + screenBounds.width - width - 20;
    }
    if (bounds.y + height > screenBounds.y + screenBounds.height) {
      newY = screenBounds.y + screenBounds.height - height - 20;
    }
  } else {
    // If collapsing back to bubble, we can keep it where it is
  }

  mainWindow.setBounds({
    x: Math.round(newX),
    y: Math.round(newY),
    width: Math.round(width),
    height: Math.round(height)
  });
});

app.whenReady().then(() => {
  createWindow();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') app.quit();
});
