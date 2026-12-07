const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  version: process.versions.electron,
  platform: process.platform,
  gerarPdf: (html, filename, opcoes) => ipcRenderer.invoke('gerar-pdf', { html, filename, opcoes }),
  mostrarNaPasta: (caminho) => ipcRenderer.invoke('mostrar-na-pasta', caminho),
  appVersao: () => ipcRenderer.invoke('app-versao'),
  atualizacaoEstado: () => ipcRenderer.invoke('atualizacao-estado'),
  atualizacaoVerificar: () => ipcRenderer.invoke('atualizacao-verificar'),
  atualizacaoInstalar: () => ipcRenderer.invoke('atualizacao-instalar'),
  onAtualizacao: (fn) => ipcRenderer.on('atualizacao', (e, estado) => fn(estado)),
  backupSalvar: (json) => ipcRenderer.invoke('backup-salvar', { json }),
  backupAbrirPasta: () => ipcRenderer.invoke('backup-abrir-pasta'),
  termicaPortas: () => ipcRenderer.invoke('termica-portas'),
  termicaImprimir: (porta, dados, baud) => ipcRenderer.invoke('termica-imprimir', { porta, dados, baud })
});
