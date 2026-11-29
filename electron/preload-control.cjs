'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theclockpoker', {
  getTunnelStatus() {
    return ipcRenderer.invoke('tunnel:status');
  },
  openPinDialog() {
    return ipcRenderer.invoke('pin-dialog:open');
  },
});
