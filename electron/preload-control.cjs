'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theclockpoker', {
  getTunnelStatus() {
    return ipcRenderer.invoke('tunnel:status');
  },
});
