const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  version: process.versions.electron,
  platform: process.platform,
  gerarPdf: (html, filename) => ipcRenderer.invoke('gerar-pdf', { html, filename }),
  termicaPortas: () => ipcRenderer.invoke('termica-portas'),
  termicaImprimir: (porta, dados) => ipcRenderer.invoke('termica-imprimir', { porta, dados })
});
