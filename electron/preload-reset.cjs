'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theclockpoker', {
  'pin:reset'() {
    return ipcRenderer.invoke('pin:reset');
  },
});
