const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('butterElectron', {
  isDesktop: true,
  platform: process.platform,
  listPrinters: () => ipcRenderer.invoke('butterpos:list-printers'),
  silentPrint: (payload) => ipcRenderer.invoke('butterpos:silent-print', payload),
});
