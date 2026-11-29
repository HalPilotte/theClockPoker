'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theclockpoker', {
  'pin:set'(entry, confirm) {
    return ipcRenderer.invoke('pin:set', entry, confirm);
  },
});
