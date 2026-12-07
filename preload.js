const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  version: process.versions.electron,
  platform: process.platform,
  gerarPdf: (html, filename, opcoes) => ipcRenderer.invoke('gerar-pdf', { html, filename, opcoes }),
  mostrarNaPasta: (caminho) => ipcRenderer.invoke('mostrar-na-pasta', caminho),
  termicaPortas: () => ipcRenderer.invoke('termica-portas'),
  termicaImprimir: (porta, dados) => ipcRenderer.invoke('termica-imprimir', { porta, dados })
});
