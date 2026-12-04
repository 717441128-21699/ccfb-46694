'use strict';

const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const path = require('path');
const { Store } = require('./src/store');

let store = null;
const windows = { editor: null, prompt: null, log: null };
let broadcastTimer = null;

const PRELOAD = path.join(__dirname, 'preload.js');

function createEditorWindow() {
  const win = new BrowserWindow({
    width: 1340,
    height: 860,
    minWidth: 1080,
    minHeight: 640,
    title: '直播串联单 · 导播台',
    backgroundColor: '#0d1118',
    autoHideMenuBar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'editor.html'));
  win.on('closed', () => { windows.editor = null; });
  return win;
}

function promptBounds() {
  const displays = screen.getAllDisplays();
  // 优先放在非主屏（主持人的提词屏）
  const primary = screen.getPrimaryDisplay();
  const target = displays.find((d) => d.id !== primary.id) || primary;
  const b = target.workArea;
  return { x: b.x, y: b.y, width: b.width, height: b.height };
}

function createPromptWindow(showFullscreen) {
  if (windows.prompt) {
    windows.prompt.focus();
    return windows.prompt;
  }
  const b = promptBounds();
  const multiScreen = screen.getAllDisplays().length > 1;
  const wantFull = !!showFullscreen && multiScreen;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    title: '提词器 · 主持人',
    backgroundColor: '#05070a',
    autoHideMenuBar: true,
    fullscreenable: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'prompt.html'));
  win.on('closed', () => { windows.prompt = null; });
  if (wantFull) {
    win.once('ready-to-show', () => win.setFullScreen(true));
  }
  return win;
}

function createLogWindow() {
  if (windows.log) {
    windows.log.focus();
    return windows.log;
  }
  const win = new BrowserWindow({
    width: 1180, height: 800,
    title: '播出日志',
    backgroundColor: '#0d1118',
    autoHideMenuBar: true,
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'log.html'));
  win.on('closed', () => { windows.log = null; });
  return win;
}

function snapshot() {
  return store.snapshot(Date.now());
}

function pushState() {
  const state = snapshot();
  for (const key of Object.keys(windows)) {
    const win = windows[key];
    if (win && !win.isDestroyed()) win.webContents.send('state:update', state);
  }
}

let lastRevisionPushed = -1;
let lastPushAt = 0;
function pushIfChanged(force) {
  const rev = store.state.revision || 0;
  const live = store.activeShow().status === 'live';
  const nowMs = Date.now();
  // 直播时每秒推一次让“预计结束”跟着真实时钟走；其余只在数据变化时推
  if (rev !== lastRevisionPushed || (live && (force || nowMs - lastPushAt > 1000))) {
    lastRevisionPushed = rev;
    lastPushAt = nowMs;
    pushState();
  }
}

function afterChange(force) {
  pushIfChanged(force);
}

function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
    try {
      const res = fn(...args, event.sender) || { ok: true };
      if (res.ok === false) return res;
      afterChange(true);
      return res;
    } catch (err) {
      console.error('[ipc]', channel, err);
      return { ok: false, error: `操作失败：${err.message}` };
    }
  });

  handle('state:get', () => ({ ok: true, state: snapshot() }));

  handle('show:select', (id) => store.selectShow(id));
  handle('show:add', (payload) => store.addShow(payload));
  handle('show:duplicate', (id) => store.duplicateShow(id));
  handle('show:delete', (id) => store.deleteShow(id));
  handle('show:update', (patch) => store.updateShowInfo(patch));
  handle('show:resetTemplate', () => store.resetTemplate());

  handle('entry:update', (id, patch) => store.updateEntry(id, patch));
  handle('entry:insert', (draft, atIndex) => store.insertEntry(draft, atIndex));
  handle('entry:move', (id, toIndex) => store.moveEntry(id, toIndex));
  handle('entry:cut', (id, reason) => store.cutEntry(id, reason));
  handle('entry:restore', (id) => store.restoreEntry(id));
  handle('entry:remove', (id) => store.removeEntry(id));
  handle('entry:adjustBuffer', (delta) => store.adjustBuffer(delta));

  handle('live:start', (opts) => store.startShow(Date.now(), opts));
  handle('live:next', () => store.nextEntry(Date.now()));
  handle('live:jump', (id, cutBetween) => store.jumpTo(id, Date.now(), cutBetween));
  handle('live:end', () => store.endShow(Date.now()));

  handle('log:export', () => store.exportLog(Date.now()));
  handle('log:reveal', (filePath) => { shell.showItemInFolder(filePath); return { ok: true }; });
  handle('app:info', () => ({ ok: true, dataDir: store.dir, exportDir: store.exportDir, version: app.getVersion() }));

  handle('window:prompt', (fullscreen) => { createPromptWindow(!!fullscreen); return { ok: true }; });
  handle('window:log', () => { createLogWindow(); return { ok: true }; });
  handle('window:setFullscreen', (on, sender) => {
    const win = sender ? BrowserWindow.fromWebContents(sender) : null;
    const target = win || windows.prompt;
    if (target && !target.isDestroyed()) target.setFullScreen(!!on);
    return { ok: true };
  });
  handle('window:displays', () => ({
    ok: true,
    displays: screen.getAllDisplays().map((d) => ({ id: d.id, primary: d.id === screen.getPrimaryDisplay().id, workArea: d.workArea })),
  }));
  handle('window:promptToDisplay', (displayId) => {
    const d = screen.getAllDisplays().find((x) => x.id === displayId);
    if (!d) return { ok: false, error: '显示器不存在' };
    const win = createPromptWindow(false);
    win.setBounds(d.workArea);
    win.setFullScreen(true);
    return { ok: true };
  });
}

app.whenReady().then(() => {
  store = new Store(app.getPath('userData'));
  if (!store.state.revision) store.commit();
  registerIpc();
  windows.editor = createEditorWindow();
  // 双屏（主持人提词屏）时自动打开提词窗口；单屏不打扰导播台
  if (screen.getAllDisplays().length > 1) createPromptWindow(true);
  broadcastTimer = setInterval(() => pushIfChanged(false), 500);
  lastRevisionPushed = store.state.revision;
  setTimeout(pushState, 150);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.editor = createEditorWindow();
  });
});

app.on('window-all-closed', () => {
  if (broadcastTimer) clearInterval(broadcastTimer);
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (broadcastTimer) clearInterval(broadcastTimer);
  try { store.save(); } catch (e) { /* ignore */ }
});
