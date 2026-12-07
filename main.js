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
  win.webContents.on('did-finish-load', avisarTela);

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

// ---------- Atualização automática ----------
// Baixa sozinho em segundo plano. Quando a versão nova está pronta:
//  - aparece o botão "Atualizar agora" nas Configurações (instala e reabre o app);
//  - ou instala sozinho quando o PC fica parado 5 min ou quando o app é fechado.
const IDLE_SECONDS = 5 * 60;
const CHECK_EVERY = 30 * 60 * 1000;
let updater = null;
let estadoAtualizacao = { status: 'nenhuma', versao: '', progresso: 0, erro: '' };

function logAtualizacao(msg) {
  try {
    const arq = path.join(app.getPath('userData'), 'atualizacao.log');
    try { if (fs.statSync(arq).size > 200 * 1024) fs.writeFileSync(arq, ''); } catch (e) {}
    fs.appendFileSync(arq, new Date().toISOString() + '  v' + app.getVersion() + '  ' + msg + '\n');
  } catch (e) {}
}
function avisarTela() {
  try { if (win && !win.isDestroyed()) win.webContents.send('atualizacao', estadoAtualizacao); } catch (e) {}
}
function setEstado(parcial) { estadoAtualizacao = { ...estadoAtualizacao, ...parcial }; avisarTela(); }

ipcMain.handle('app-versao', () => app.getVersion());
ipcMain.handle('atualizacao-estado', () => estadoAtualizacao);
ipcMain.handle('atualizacao-verificar', () => { try { if (updater) updater.checkForUpdates(); } catch (e) {} return estadoAtualizacao; });
ipcMain.handle('atualizacao-instalar', () => {
  if (!updater || estadoAtualizacao.status !== 'pronta') return { ok: false };
  logAtualizacao('instalar agora (botão) -> ' + estadoAtualizacao.versao);
  setImmediate(() => { try { updater.quitAndInstall(true, true); } catch (e) { logAtualizacao('erro quitAndInstall: ' + e); } });
  return { ok: true };
});

function setupAutoUpdate() {
  if (!app.isPackaged) return; // só no app instalado
  try { updater = require('electron-updater').autoUpdater; } catch (e) { return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true; // também instala ao fechar o app
  updater.logger = { info: m => logAtualizacao('info ' + m), warn: m => logAtualizacao('aviso ' + m), error: m => logAtualizacao('erro ' + m), debug: () => {} };

  updater.on('checking-for-update', () => { if (estadoAtualizacao.status !== 'pronta') setEstado({ status: 'verificando' }); });
  updater.on('update-not-available', () => { if (estadoAtualizacao.status !== 'pronta') setEstado({ status: 'nenhuma' }); });
  updater.on('update-available', i => { logAtualizacao('disponível ' + (i && i.version)); setEstado({ status: 'baixando', versao: (i && i.version) || '', progresso: 0 }); });
  updater.on('download-progress', p => setEstado({ status: 'baixando', progresso: Math.round((p && p.percent) || 0) }));
  updater.on('update-downloaded', i => { logAtualizacao('baixada ' + (i && i.version)); setEstado({ status: 'pronta', versao: (i && i.version) || estadoAtualizacao.versao, progresso: 100 }); });
  updater.on('error', e => { logAtualizacao('erro ' + (e && e.message || e)); if (estadoAtualizacao.status !== 'pronta') setEstado({ status: 'erro', erro: String(e && e.message || e) }); });

  const check = () => { try { updater.checkForUpdates(); } catch (e) {} };
  setTimeout(check, 5000);
  setInterval(check, CHECK_EVERY);

  // Se o PC ficar parado 5 min com a atualização pronta, instala em silêncio e reabre.
  setInterval(() => {
    try {
      if (estadoAtualizacao.status === 'pronta' && powerMonitor.getSystemIdleTime() >= IDLE_SECONDS) {
        logAtualizacao('instalando (PC ocioso) -> ' + estadoAtualizacao.versao);
        updater.quitAndInstall(true, true);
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
