'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('theclockpoker', {
  getSettings() {
    return ipcRenderer.invoke('tunnel:settings');
  },
  'tunnel:set'(payload) {
    return ipcRenderer.invoke('tunnel:set', payload);
  },
  'tunnel:clear'() {
    return ipcRenderer.invoke('tunnel:clear');
  },
  'display:setPublicBypass'(displayPublic) {
    return ipcRenderer.invoke('display:setPublicBypass', displayPublic);
  },
});
