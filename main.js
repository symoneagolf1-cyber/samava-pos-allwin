const { app, BrowserWindow } = require('electron');
const { startServer } = require('./server');

let mainWindow;

app.whenReady().then(() => {
  const dataDir = app.getPath('userData');
  startServer(dataDir, 3001);

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 760,
    title: 'SAMAVA Caisse',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.loadURL('http://127.0.0.1:3001');
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
