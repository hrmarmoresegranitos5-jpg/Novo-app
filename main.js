const { app, BrowserWindow, Menu, shell, powerMonitor, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

// Aceleração de vídeo (GPU) ligada para a navegação ficar rápida.
// Se a GPU der problema neste PC, o app grava um aviso e reabre sem ela (modo seguro).
const marcaSemGpu = () => path.join(app.getPath('userData'), 'sem-gpu.flag');
let semGpu = false;
try { semGpu = fs.existsSync(marcaSemGpu()); } catch (e) {}
if (semGpu) app.disableHardwareAcceleration();
app.on('child-process-gone', (e, d) => {
  if (semGpu || !d || d.type !== 'GPU' || d.reason === 'clean-exit') return;
  try { fs.writeFileSync(marcaSemGpu(), new Date().toISOString() + ' ' + d.reason); } catch (err) {}
  app.relaunch(); app.exit(0);
});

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
      const entrada = bt && /[&_\\]0{12}_/i.test(id); // porta de ENTRADA: endereço Bluetooth zerado
      return { porta, nome: nome.replace(/\s*\(COM\d+\)/, ''), bluetooth: bt, entrada };
    }).filter(p => p.porta);
    portas.sort((a, b) => (a.entrada - b.entrada) || (b.bluetooth - a.bluetooth) || a.porta.localeCompare(b.porta, undefined, { numeric: true }));
    resolve(portas);
  });
}));

// Envia os bytes ESC/POS direto para a porta (ex.: COM7). Não precisa de driver de impressora.
// 1º tenta abrir a porta direto; se falhar, usa a SerialPort do próprio Windows (PowerShell),
// que lida melhor com portas Bluetooth e devolve o motivo real do erro.
function explicarErroPorta(msg, porta) {
  const m = String(msg || '');
  if (/semaphore|sem.foro|timeout|tempo limite|121/i.test(m)) return 'A impressora não respondeu na ' + porta + '. Veja se ela está ligada, perto do computador e desconectada do celular.';
  if (/access|acesso|denied|negado|in use|em uso|busy/i.test(m)) return 'A ' + porta + ' está em uso por outro programa (ou pelo celular). Feche outros apps de impressão e tente de novo.';
  if (/does not exist|não existe|not found|no such|cannot find/i.test(m)) return 'A porta ' + porta + ' não existe mais. Clique em Detectar nas Configurações.';
  return 'Não consegui imprimir na ' + porta + '. Veja se a impressora está ligada e desconectada do celular. (' + m.slice(0, 120) + ')';
}
function imprimirPowerShell(porta, buf, baud) {
  return new Promise(resolve => {
    const tmp = path.join(app.getPath('temp'), 'conectcell-termica-' + Date.now() + '.bin');
    try { fs.writeFileSync(tmp, buf); } catch (e) { return resolve({ ok: false, error: String(e) }); }
    // DTR/RTS ligados: muitas impressoras USB/Bluetooth ignoram os dados sem esse sinal.
    const ps = "$ErrorActionPreference='Stop';try{$p=New-Object System.IO.Ports.SerialPort '" + porta + "'," + (parseInt(baud) || 9600) + ";" +
      "$p.DtrEnable=$true;$p.RtsEnable=$true;$p.Handshake='None';$p.WriteTimeout=10000;$p.Open();" +
      "$b=[IO.File]::ReadAllBytes('" + tmp.replace(/'/g, "''") + "');$p.Write($b,0,$b.Length);" +
      "$t=[Math]::Max(800,[int]($b.Length*10*1000/" + (parseInt(baud) || 9600) + ")+500);Start-Sleep -Milliseconds $t;$p.Close();'OK'}catch{Write-Output ('ERRO:'+$_.Exception.Message)}";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 60000 }, (err, out) => {
      try { fs.unlinkSync(tmp); } catch (e) {}
      const o = String(out || '').trim();
      if (/OK\s*$/.test(o)) return resolve({ ok: true });
      resolve({ ok: false, error: o.replace(/^ERRO:/, '') || String(err && err.message || err || 'falhou') });
    });
  });
}
ipcMain.handle('termica-imprimir', async (e, { porta, dados, baud }) => {
  if (!/^COM\d+$/i.test(String(porta || ''))) return { ok: false, error: 'Porta inválida' };
  porta = porta.toUpperCase();
  const buf = Buffer.from(dados, 'base64');
  // 1º: porta serial do Windows (configura velocidade e sinal DTR)
  const r1 = await imprimirPowerShell(porta, buf, baud);
  if (r1.ok) return r1;
  // 2º: escrita direta na porta
  const direto = (async () => {
    const fh = await fs.promises.open('\\\\.\\' + porta, 'r+');
    try { await fh.write(buf, 0, buf.length); } finally { await fh.close(); }
    return { ok: true };
  })();
  const limite = new Promise(r => setTimeout(() => r({ ok: false, error: 'timeout' }), 12000));
  let r2;
  try { r2 = await Promise.race([direto, limite]); } catch (err) { r2 = { ok: false, error: String(err && err.message || err) }; }
  if (r2.ok) return r2;
  return { ok: false, error: explicarErroPorta(r1.error || r2.error, porta) };
});

// ---------- Backup automático (Documentos\Conect Cell Backups) ----------
function pastaBackup() { return path.join(app.getPath('documents'), 'Conect Cell Backups'); }
ipcMain.handle('backup-salvar', async (e, { json }) => {
  try {
    const dir = pastaBackup();
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), dia = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const arq = path.join(dir, 'backup-' + dia + '.json');
    fs.writeFileSync(arq + '.tmp', json);
    fs.renameSync(arq + '.tmp', arq);
    // guarda os 30 dias mais recentes
    const velhos = fs.readdirSync(dir).filter(n => /^backup-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse().slice(30);
    velhos.forEach(n => { try { fs.unlinkSync(path.join(dir, n)); } catch (err) {} });
    return { ok: true, path: arq, ts: Date.now() };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});
ipcMain.handle('backup-abrir-pasta', () => { try { const dir = pastaBackup(); fs.mkdirSync(dir, { recursive: true }); shell.openPath(dir); } catch (e) {} return true; });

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

// ---------- Atualização automática (sem instalador) ----------
// O Windows (Controle Inteligente de Aplicativos) bloqueia instaladores .exe sem assinatura.
// Por isso o app se atualiza trocando só o arquivo de código (resources\app.asar), que não é
// um programa: baixa a versão nova do GitHub, confere, e troca ao fechar/reiniciar o app.
const REPO = 'hrmarmoresegranitos5-jpg/Novo-app';
const CHECK_EVERY = 30 * 60 * 1000;
const ofs = require('original-fs'); // fs "puro" (o fs do Electron trata .asar como pasta)
const crypto = require('crypto');
const { spawn } = require('child_process');
let estadoAtualizacao = { status: 'nenhuma', versao: '', progresso: 0, erro: '' };
let trocaAgendada = false;

function logAtualizacao(msg) {
  try {
    const arq = path.join(app.getPath('userData'), 'atualizacao.log');
    try { if (ofs.statSync(arq).size > 200 * 1024) ofs.writeFileSync(arq, ''); } catch (e) {}
    ofs.appendFileSync(arq, new Date().toISOString() + '  v' + app.getVersion() + '  ' + msg + '\n');
  } catch (e) {}
}
function avisarTela() { try { if (win && !win.isDestroyed()) win.webContents.send('atualizacao', estadoAtualizacao); } catch (e) {} }
function setEstado(p) { estadoAtualizacao = { ...estadoAtualizacao, ...p }; avisarTela(); }
const asarAtual = () => path.join(process.resourcesPath, 'app.asar');
const asarNovo = () => path.join(process.resourcesPath, 'app.asar.novo');
const infoNovo = () => path.join(process.resourcesPath, 'app.asar.novo.json');
function maior(a, b) { // a > b ?
  const pa = String(a).split('.').map(n => parseInt(n) || 0), pb = String(b).split('.').map(n => parseInt(n) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
async function baixarJson(url) {
  const { net } = require('electron');
  const r = await net.fetch(url, { headers: { 'User-Agent': 'ConectCell-Updater' }, cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' em ' + url);
  return r.json();
}
async function baixarArquivo(url, destino, tamanho) {
  const { net } = require('electron');
  const r = await net.fetch(url, { headers: { 'User-Agent': 'ConectCell-Updater' }, cache: 'no-store' });
  if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
  const tmp = destino + '.parcial';
  const fd = ofs.openSync(tmp, 'w');
  const hash = crypto.createHash('sha512');
  let lidos = 0, ultimo = -1;
  try {
    const leitor = r.body.getReader();
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      const buf = Buffer.from(value);
      ofs.writeSync(fd, buf); hash.update(buf); lidos += buf.length;
      const pct = tamanho ? Math.floor(lidos * 100 / tamanho) : 0;
      if (pct !== ultimo) { ultimo = pct; setEstado({ status: 'baixando', progresso: pct }); }
    }
  } finally { ofs.closeSync(fd); }
  return { tmp, sha512: hash.digest('base64'), tamanho: lidos };
}
let verificando = false;
async function verificarAtualizacao() {
  if (!app.isPackaged || verificando || estadoAtualizacao.status === 'pronta') return;
  verificando = true;
  try {
    setEstado({ status: 'verificando' });
    // link público de download (sem a API do GitHub, que tem limite de acessos)
    const base = 'https://github.com/' + REPO + '/releases/latest/download/';
    const info = await baixarJson(base + 'app-update.json?t=' + Date.now());
    if (!maior(info.version, app.getVersion())) { setEstado({ status: 'nenhuma' }); return; }
    // já baixada antes?
    try {
      const j = JSON.parse(ofs.readFileSync(infoNovo(), 'utf8'));
      if (j.version === info.version && ofs.existsSync(asarNovo())) { setEstado({ status: 'pronta', versao: info.version, progresso: 100 }); return; }
    } catch (e) {}
    logAtualizacao('baixando ' + info.version);
    setEstado({ status: 'baixando', versao: info.version, progresso: 0 });
    const d = await baixarArquivo(base + 'app.asar', asarNovo(), info.size);
    if (info.sha512 && d.sha512 !== info.sha512) { try { ofs.unlinkSync(d.tmp); } catch (e) {} throw new Error('arquivo baixado não confere (sha512)'); }
    try { ofs.unlinkSync(asarNovo()); } catch (e) {}
    ofs.renameSync(d.tmp, asarNovo());
    ofs.writeFileSync(infoNovo(), JSON.stringify({ version: info.version }));
    logAtualizacao('pronta ' + info.version);
    setEstado({ status: 'pronta', versao: info.version, progresso: 100 });
  } catch (e) {
    logAtualizacao('erro ' + (e && e.message || e));
    if (estadoAtualizacao.status !== 'pronta') setEstado({ status: 'erro', erro: String(e && e.message || e) });
  } finally { verificando = false; }
}
// Troca o app.asar depois que o app fecha (usa o cmd do próprio Windows) e, se pedido, reabre.
function agendarTroca(reabrir) {
  if (trocaAgendada || !ofs.existsSync(asarNovo())) return false;
  trocaAgendada = true;
  const novo = asarNovo(), atual = asarAtual(), exe = process.execPath, info = infoNovo();
  const espera = 'ping -n 3 127.0.0.1 >nul';
  const mover = `move /y "${novo}" "${atual}" >nul`;
  let cmd = `${espera} & (${mover} || (${espera} & ${mover}) || (${espera} & ${espera} & ${mover})) & del /q "${info}" >nul 2>&1`;
  if (reabrir) cmd += ` & start "" "${exe}"`;
  logAtualizacao('trocando para ' + estadoAtualizacao.versao + (reabrir ? ' (reabrir)' : ' (ao fechar)'));
  try {
    spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmd}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
  } catch (e) { logAtualizacao('erro ao agendar troca: ' + e); trocaAgendada = false; return false; }
  return true;
}

ipcMain.handle('app-versao', () => app.getVersion());
ipcMain.handle('atualizacao-estado', () => estadoAtualizacao);
ipcMain.handle('atualizacao-verificar', async () => { await verificarAtualizacao(); return estadoAtualizacao; });
ipcMain.handle('atualizacao-instalar', () => {
  if (estadoAtualizacao.status !== 'pronta') return { ok: false };
  if (!agendarTroca(true)) return { ok: false };
  setTimeout(() => app.quit(), 300);
  return { ok: true };
});
// Ao fechar o app com atualização pronta, troca sozinho (na próxima abertura já está atualizado).
app.on('will-quit', () => { if (estadoAtualizacao.status === 'pronta') agendarTroca(false); });

function setupAutoUpdate() {
  if (!app.isPackaged) return;
  // limpa sobras de downloads interrompidos
  try { ofs.unlinkSync(asarNovo() + '.parcial'); } catch (e) {}
  setTimeout(verificarAtualizacao, 8000);
  setInterval(verificarAtualizacao, CHECK_EVERY);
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
