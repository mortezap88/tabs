const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('benchElectron', {
  isElectron: true,
  popOutSlot: (slotId) => ipcRenderer.invoke('slot:pop-out', slotId),
});
