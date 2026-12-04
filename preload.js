'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('live', {
  getState: () => invoke('state:get'),
  onState: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on('state:update', listener);
    return () => ipcRenderer.removeListener('state:update', listener);
  },

  selectShow: (id) => invoke('show:select', id),
  addShow: (payload) => invoke('show:add', payload),
  duplicateShow: (id) => invoke('show:duplicate', id),
  deleteShow: (id) => invoke('show:delete', id),
  updateShow: (patch) => invoke('show:update', patch),
  resetTemplate: () => invoke('show:resetTemplate'),

  updateEntry: (id, patch) => invoke('entry:update', id, patch),
  insertEntry: (draft, atIndex) => invoke('entry:insert', draft, atIndex),
  moveEntry: (id, toIndex) => invoke('entry:move', id, toIndex),
  cutEntry: (id, reason) => invoke('entry:cut', id, reason),
  restoreEntry: (id) => invoke('entry:restore', id),
  removeEntry: (id) => invoke('entry:remove', id),
  adjustBuffer: (delta) => invoke('entry:adjustBuffer', delta),

  startLive: (opts) => invoke('live:start', opts),
  nextEntry: () => invoke('live:next'),
  jumpTo: (id, cutBetween) => invoke('live:jump', id, cutBetween),
  endLive: () => invoke('live:end'),

  exportLog: () => invoke('log:export'),
  revealLog: (p) => invoke('log:reveal', p),
  appInfo: () => invoke('app:info'),

  openPrompt: (fullscreen) => invoke('window:prompt', fullscreen),
  openLog: () => invoke('window:log'),
  setFullscreen: (on) => invoke('window:setFullscreen', on),
  listDisplays: () => invoke('window:displays'),
  promptToDisplay: (id) => invoke('window:promptToDisplay', id),
});
