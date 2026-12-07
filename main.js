const { app, BrowserWindow, Menu, shell, powerMonitor, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

// Gera o PDF do orçamento usando o próprio Electron (offline, sem internet).
ipcMain.handle('gerar-pdf', async (e, { html, filename }) => {
  let w;
  try {
    w = new BrowserWindow({ show: false, webPreferences: { offscreen: false, contextIsolation: true } });
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise(r => setTimeout(r, 350)); // deixa logo/estilos carregarem
    const pdf = await w.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, margins: { marginType: 'none' }
    });
    const safe = String(filename || 'orcamento.pdf').replace(/[^\w.\-]+/g, '_');
    const out = path.join(app.getPath('downloads'), safe);
    fs.writeFileSync(out, pdf);
    shell.openPath(out);
    return { ok: true, path: out };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    if (w) { try { w.destroy(); } catch (_) {} }
  }
});

let win;
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 600,
    backgroundColor: '#060a10',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.loadFile(path.join(__dirname, 'app', 'index.html'));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  Menu.setApplicationMenu(null);
}

// Atualização automática: baixa sozinho e SÓ instala quando o PC
// estiver ocioso por pelo menos 5 minutos (nunca interrompe o uso).
const IDLE_SECONDS = 5 * 60;      // 5 minutos sem atividade
const CHECK_EVERY = 30 * 60 * 1000; // procura atualização a cada 30 min

function setupAutoUpdate() {
  if (!app.isPackaged) return; // só no app instalado
  let updater;
  try {
    updater = require('electron-updater').autoUpdater;
  } catch (e) {
    return;
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true; // também instala ao fechar o app
  let ready = false;

  updater.on('update-downloaded', () => { ready = true; });
  updater.on('error', () => { /* silencioso: tenta de novo depois */ });

  const check = () => { try { updater.checkForUpdates(); } catch (e) {} };
  check();
  setInterval(check, CHECK_EVERY);

  // A cada minuto: se há update pronto E o computador está ocioso >= 5 min, instala e reinicia.
  setInterval(() => {
    try {
      if (ready && powerMonitor.getSystemIdleTime() >= IDLE_SECONDS) {
        updater.quitAndInstall(false, true);
      }
    } catch (e) {}
  }, 60 * 1000);
}

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdate();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
