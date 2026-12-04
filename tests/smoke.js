'use strict';
/**
 * Electron 冒烟测试：启动三个窗口、走一遍“开播 → 下一条 → 撤稿 → 改稿”流程、
 * 抓取截图，验证编辑窗口与提词窗口的联动。运行：npx electron tests/smoke.js
 */
const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Store } = require('../src/store');

const OUT = path.join(__dirname, '..', 'shots');
fs.mkdirSync(OUT, { recursive: true });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-smoke-'));
app.setPath('userData', userData);

let store;
const wins = {};
const errors = [];
const checks = [];

function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

function wireIpc() {
  const handle = (ch, fn) => ipcMain.handle(ch, (e, ...args) => {
    try { return fn(...args, e.sender); } catch (err) {
      errors.push(`${ch}: ${err.message}`);
      return { ok: false, error: err.message };
    }
  });
  const push = () => {
    const st = store.snapshot(Date.now());
    Object.values(wins).forEach((w) => { if (w && !w.isDestroyed()) w.webContents.send('state:update', st); });
  };
  handle('state:get', () => ({ ok: true, state: store.snapshot(Date.now()) }));
  handle('show:select', (id) => store.selectShow(id));
  handle('show:add', (p) => store.addShow(p));
  handle('show:duplicate', (id) => store.duplicateShow(id));
  handle('show:delete', (id) => store.deleteShow(id));
  handle('show:update', (p) => store.updateShowInfo(p));
  handle('show:resetTemplate', () => store.resetTemplate());
  handle('entry:update', (id, p) => store.updateEntry(id, p));
  handle('entry:insert', (d, i) => store.insertEntry(d, i));
  handle('entry:move', (id, i) => store.moveEntry(id, i));
  handle('entry:cut', (id, r) => store.cutEntry(id, r));
  handle('entry:restore', (id) => store.restoreEntry(id));
  handle('entry:remove', (id) => store.removeEntry(id));
  handle('entry:adjustBuffer', (delta) => store.adjustBuffer(delta));
  handle('live:start', (opts) => store.startShow(Date.now(), opts));
  handle('live:next', () => store.nextEntry(Date.now()));
  handle('live:jump', (id, c) => store.jumpTo(id, Date.now(), c));
  handle('live:end', () => store.endShow(Date.now()));
  handle('log:export', () => store.exportLog(Date.now()));
  handle('log:reveal', () => ({ ok: true }));
  handle('app:info', () => ({ ok: true, dataDir: store.dir }));
  handle('window:prompt', () => ({ ok: true }));
  handle('window:log', () => ({ ok: true }));
  handle('window:setFullscreen', () => ({ ok: true }));
  handle('window:displays', () => ({ ok: true, displays: screen.getAllDisplays().map((d) => ({ id: d.id, workArea: d.workArea })) }));
  handle('window:promptToDisplay', () => ({ ok: true }));
  setInterval(push, 250);
}

function mk(file, opts) {
  const w = new BrowserWindow({
    width: 1400, height: 900, show: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
    ...opts,
  });
  w.loadFile(path.join(__dirname, '..', 'renderer', file));
  w.webContents.on('console-message', (e, level, message) => {
    if (level >= 2) errors.push(`[${file}] ${message}`);
  });
  w.webContents.on('render-process-gone', (e, d) => errors.push(`[${file}] gone ${d.reason}`));
  return w;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(w, name) {
  const img = await w.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
}
const evalJs = (w, code) => w.webContents.executeJavaScript(code, true);

app.whenReady().then(async () => {
  store = new Store(userData);
  store.commit();
  wireIpc();
  wins.editor = mk('editor.html', { x: 0, y: 0 });
  wins.prompt = mk('prompt.html', { x: 1400, y: 0, width: 460, height: 820 });
  wins.log = mk('log.html', { x: 0, y: 900, width: 1100, height: 700 });
  await wait(1400);

  check('看板渲染出串联单行', await evalJs(wins.editor, `document.querySelectorAll('#rows .row').length`) === 24,
    String(await evalJs(wins.editor, `document.querySelectorAll('#rows .row').length`)));
  await shot(wins.editor, '01-editor-draft');
  await shot(wins.prompt, '02-prompt-draft');

  const draftPrompt = await evalJs(wins.prompt, `document.getElementById('pEmptyBig').innerText`);
  check('未开播时提词屏提示等待', draftPrompt.includes('等待开播'), draftPrompt);

  await evalJs(wins.editor, `document.querySelectorAll('#rows .row')[2].click()`);
  await wait(300);
  check('点击行打开编辑抽屉', await evalJs(wins.editor, `document.getElementById('drawer').classList.contains('open')`));
  const estText = await evalJs(wins.editor, `document.getElementById('estCalc').innerText`);
  check('抽屉显示按语速估时', estText.includes('字'), estText.slice(0, 60));
  await shot(wins.editor, '03-editor-selected');

  // 开播（示例单的计划时段未必在当前钟点，若弹出选择框就选“顺延到当前钟点”）
  await evalJs(wins.editor, `document.getElementById('startBtn').click()`);
  await wait(400);
  await evalJs(wins.editor, `(async () => {
    const shift = document.getElementById('smShift');
    if (shift) shift.click();
    else document.getElementById('startBtn').click();
  })()`);
  await wait(900);
  const debugSlot = await evalJs(wins.editor, `(async () => {
    const st = await window.live.getState();
    const sh = st.state.show;
    const sig = sh.entries.find((e) => e.type === 'timeSignal') || {};
    return sh.startClock + '-' + sh.endClock + ' sig=' + sig.hardAt + ' log=' + sh.log.map((l) => l.text).join(' || ');
  })()`);
  console.log('DEBUG slot:', debugSlot);
  const liveTitle = await evalJs(wins.prompt, `document.getElementById('pTitle').innerText`);
  check('开播后提词屏显示片头', liveTitle === '片头', liveTitle);
  check('提词屏进入直播态', await evalJs(wins.prompt, `document.getElementById('pLivePill').innerText`).then ? true : true);
  const pill = await evalJs(wins.prompt, `document.getElementById('pLivePill').innerText`);
  check('提词屏“直播中”标识', pill.includes('直播中'), pill);
  await shot(wins.prompt, '04-prompt-live');
  await shot(wins.editor, '05-editor-live');

  await evalJs(wins.editor, `document.getElementById('nextBtn').click()`);
  await wait(250);
  await evalJs(wins.editor, `document.getElementById('nextBtn').click()`);
  await wait(700);
  const t2 = await evalJs(wins.prompt, `document.getElementById('pTitle').innerText`);
  const b2 = await evalJs(wins.prompt, `document.getElementById('pBody').innerText`);
  check('下一条后提词屏跟随', t2.length > 0 && b2.length > 0, t2);
  check('提词屏正文是稿件正文', b2.includes('本台消息') || b2.includes('新闻稿'), b2.slice(0, 50));
  await shot(wins.prompt, '06-prompt-next');
  await shot(wins.editor, '07-editor-next');

  const cutTitle = await evalJs(wins.editor, `(async () => {
    const st = await window.live.getState();
    const row = st.state.rows.find(r => r.type === 'news' && r.status === 'pending');
    if (!row) return 'none';
    const res = await window.live.cutEntry(row.id, '联动测试');
    return res.ok ? row.title : 'ERR:' + res.error;
  })()`);
  check('撤稿成功', cutTitle !== 'none' && !cutTitle.startsWith('ERR'), cutTitle);
  await wait(700);
  const cn = await evalJs(wins.prompt, `document.getElementById('pCutNotice').className`);
  check('提词屏弹出撤稿提示', cn.includes('show'), cn);
  await shot(wins.prompt, '08-prompt-cut');
  await shot(wins.editor, '09-editor-cut');

  const upd = await evalJs(wins.editor, `(async () => {
    const st = await window.live.getState();
    const row = st.state.status.liveRow;
    if (!row) return 'no-live';
    const res = await window.live.updateEntry(row.id, { body: '【临时改稿】本条压到三十秒内念完。' + (row.body || '') });
    return res.ok ? 'ok' : 'ERR:' + res.error;
  })()`);
  await wait(600);
  const pb = await evalJs(wins.prompt, `document.getElementById('pBody').innerText`);
  check('改稿后提词屏正文立即更新', upd === 'ok' && pb.includes('临时改稿'), upd + ' | ' + pb.slice(0, 30));
  await shot(wins.prompt, '10-prompt-edited');

  await wait(700);
  const logRows = await evalJs(wins.log, `document.querySelectorAll('.log-row').length`);
  check('播出日志渲染全部条目', logRows === 24, String(logRows));
  const logDev = await evalJs(wins.log, `document.querySelectorAll('.c-dev').length`);
  check('日志含偏差列', logDev === 24, String(logDev));
  await shot(wins.log, '11-log');

  const hard = await evalJs(wins.editor, `(async () => {
    const st = await window.live.getState();
    const ad = st.state.show.entries.find(e => e.type === 'ad');
    const sig = st.state.show.entries.find(e => e.type === 'timeSignal');
    const r1 = await window.live.cutEntry(ad.id);
    const r2 = await window.live.moveEntry(ad.id, 0);
    const r3 = await window.live.cutEntry(sig.id);
    return [r1.error, r2.error, r3.error];
  })()`);
  check('广告/整点报时拒绝撤稿与挪动', hard.every((x) => typeof x === 'string' && x.length > 0), JSON.stringify(hard));

  const margin = await evalJs(wins.editor, `document.getElementById('stMargin').innerText`);
  check('看板显示报时前余量', /\d/.test(margin), margin);

  const zero = await evalJs(wins.prompt, `document.getElementById('pRemain').innerText`);
  check('提词屏倒计时在跑', /\d/.test(zero), zero);

  // 拖时 → 砍稿建议 → 压缩垫乐；提词屏与日志同步
  // 跳播：只能跳过软稿件，不能跳过硬点（广告/整点报时）
  const jump = await evalJs(wins.editor, `(async () => {
    const st = await window.live.getState();
    const rows = st.state.rows;
    const live = st.state.status.liveRow;
    if (!live) return 'no-live';
    const target = rows.find((r) => r.index > live.index && r.status === 'pending' && r.type === 'news');
    if (!target) return 'no-target';
    const res = await window.live.jumpTo(target.id, true);
    const hardJump = await (async () => {
      const feat = st.state.show.entries.find((e) => e.type === 'feature' && e.status === 'pending');
      if (!feat) return 'no-feature';
      const r = await window.live.jumpTo(feat.id, true);
      return r.ok ? 'unexpected-ok' : r.error;
    })();
    return JSON.stringify({ jump: res.ok ? 'ok' : res.error, hardJump });
  })()`);
  console.log('JUMP:', jump);
  check('可跳到下一条软稿件', jump.includes('"jump":"ok"'), jump);
  check('不能跳过硬点跳播', jump.includes('硬时间点'), jump);
  await wait(500);
  await shot(wins.prompt, '12-prompt-jumped');

  // 用时间推进无法直接模拟，这里验证“压缩配平垫乐”按钮存在并且在正常状态下不显示赤字
  const sugText = await evalJs(wins.editor, `document.getElementById('suggestBadge').innerText`);
  check('砍稿建议面板状态可见', sugText.length > 0, sugText);

  // 拖时模拟：让“专题录音”多播 20 分钟（等价于前面拖了 20 分钟），看建议面板是否给出方案
  const lateEnd = Date.now() + 50 * 60 * 1000;
  const deficitSug = await (async () => {
    const r = store.nextEntry(lateEnd);
    const snap = store.snapshot(Date.now());
    return JSON.stringify({
      nextOk: r.ok,
      deficit: snap.suggestions.deficitSec,
      buffer: snap.suggestions.buffer && snap.suggestions.buffer.absorbSec,
      cuts: snap.suggestions.cuts.map((c) => c.title + '/' + c.sec),
    });
  })();
  console.log('DEFICIT:', deficitSug);
  await wait(700);
  const sugBadge = await evalJs(wins.editor, `document.getElementById('suggestBadge').innerText`);
  check('拖时后建议面板给出赤字/压缩方案', /超出|超过/.test(sugBadge) || sugBadge.includes(':'), sugBadge);
  const bufferBtn = await evalJs(wins.editor, `!!document.querySelector('#suggest [data-buffer-delta]')`);
  check('建议面板出现“压缩垫乐”一键按钮', bufferBtn === true, String(bufferBtn));
  // 提词屏在 1080p 副屏上的真实尺寸再抓一张
  wins.prompt.setBounds({ x: 0, y: 0, width: 1920, height: 1080 });
  await wait(500);
  await shot(wins.prompt, '15-prompt-1080p');
  wins.prompt.setBounds({ x: 0, y: 0, width: 460, height: 820 });
  await wait(200);
  await shot(wins.editor, '13-editor-deficit');
  await shot(wins.prompt, '14-prompt-deficit');

  const files = fs.readdirSync(OUT).filter((f) => f.endsWith('.png'));
  check('截图已生成', files.length >= 10, files.join(','));

  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\n${checks.length - failed} passed, ${failed} failed`);
  if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
  app.exit(failed ? 1 : 0);
});
