const { app, BrowserWindow, Menu, shell, powerMonitor, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

// Tela preta/travada em alguns notebooks: o app não precisa de aceleração de vídeo (GPU).
app.disableHardwareAcceleration();

// Só uma cópia aberta: abrir o atalho de novo traz a janela que já está aberta para a frente.
// (Duas cópias disputam os mesmos dados e as duas travam.)
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

// ---------- Impressora térmica (Bluetooth/USB via porta COM, comandos ESC/POS) ----------
// Lista as portas COM do Windows. Portas Bluetooth "de entrada" (MAC 000000000000) não servem para imprimir.
ipcMain.handle('termica-portas', () => new Promise(resolve => {
  if (process.platform !== 'win32') return resolve([]);
  const ps = "Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM[0-9]+\\)' } | " +
             "ForEach-Object { $_.Name + '|' + $_.PNPDeviceID }";
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 15000 }, (err, out) => {
    const portas = String(out || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
      const [nome, id = ''] = l.split('|');
      const porta = (nome.match(/\((COM\d+)\)/) || [])[1];
      const bt = /^BTHENUM/i.test(id);
      const entrada = bt && /_000000000000_/i.test(id);
      return { porta, nome: nome.replace(/\s*\(COM\d+\)/, ''), bluetooth: bt, entrada };
    }).filter(p => p.porta);
    portas.sort((a, b) => (a.entrada - b.entrada) || (b.bluetooth - a.bluetooth) || a.porta.localeCompare(b.porta, undefined, { numeric: true }));
    resolve(portas);
  });
}));

// Envia os bytes ESC/POS direto para a porta (ex.: COM7). Não precisa de driver de impressora.
ipcMain.handle('termica-imprimir', async (e, { porta, dados }) => {
  if (!/^COM\d+$/i.test(String(porta || ''))) return { ok: false, error: 'Porta inválida' };
  const buf = Buffer.from(dados, 'base64');
  const tarefa = (async () => {
    const fh = await fs.promises.open('\\\\.\\' + porta.toUpperCase(), 'r+');
    try { await fh.write(buf, 0, buf.length); } finally { await fh.close(); }
    return { ok: true };
  })();
  const limite = new Promise(r => setTimeout(() => r({ ok: false, error: 'A impressora não respondeu. Veja se ela está ligada e perto do computador.' }), 12000));
  try { return await Promise.race([tarefa, limite]); }
  catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

// Mostra o arquivo selecionado na pasta (para arrastar para o WhatsApp).
ipcMain.handle('mostrar-na-pasta', (e, caminho) => {
  try { if (caminho && fs.existsSync(caminho)) shell.showItemInFolder(caminho); } catch (err) {}
  return true;
});

// Gera o PDF do orçamento usando o próprio Electron (offline, sem internet).
ipcMain.handle('gerar-pdf', async (e, { html, filename, opcoes }) => {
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
    if (!opcoes || opcoes.abrir !== false) shell.openPath(out);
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

  // Se a tela travar ou fechar sozinha, recarrega em vez de ficar preta.
  win.webContents.on('render-process-gone', () => {
    setTimeout(() => { try { if (win && !win.isDestroyed()) win.reload(); } catch (e) {} }, 800);
  });
  let travada = null;
  win.on('unresponsive', () => {
    travada = setTimeout(() => { try { if (win && !win.isDestroyed()) win.webContents.forcefullyCrashRenderer(); } catch (e) {} }, 15000);
  });
  win.on('responsive', () => { if (travada) { clearTimeout(travada); travada = null; } });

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
  if (!app.hasSingleInstanceLock()) return;
  createWindow();
  setupAutoUpdate();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
