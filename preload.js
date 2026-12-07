const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  version: process.versions.electron,
  platform: process.platform,
  gerarPdf: (html, filename) => ipcRenderer.invoke('gerar-pdf', { html, filename })
});
