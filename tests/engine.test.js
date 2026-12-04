'use strict';

const assert = require('assert');
const engine = require('../shared/engine');
const timing = require('../shared/timing');
const clock = require('../shared/clock');
const templates = require('../shared/templates');
const constants = require('../shared/constants');

let pass = 0;
const cases = [];
function test(name, fn) { cases.push({ name, fn }); }
const T = (s) => new Date(s).getTime();

/* ---------- 字数与时长估算 ---------- */
test('countChars 中文/数字/标点', () => {
  assert.strictEqual(timing.countChars('中国'), 2);
  assert.strictEqual(timing.countChars('2026年12月5日'), 6);
  assert.strictEqual(timing.countChars('ABC'), 1);
  assert.strictEqual(timing.countChars(' 你好，世界！ '), 6); // 4 个汉字 + 2 个标点
});

test('读稿时长 = 字数/语速 + 缓冲', () => {
  const show = engine.createShow({ speech: { charsPerMinute: 240, rateMultiplier: 1 } });
  const e = engine.baseEntry('news', { body: '甲'.repeat(480) });
  assert.strictEqual(engine.entrySec(show, e), 121);
  const slow = engine.createShow({ speech: { charsPerMinute: 160, rateMultiplier: 1 } });
  assert.strictEqual(engine.entrySec(slow, e), 181);
});

test('语速系数参与估算', () => {
  const show = engine.createShow({ speech: { charsPerMinute: 240, rateMultiplier: 0.5 } });
  const e = engine.baseEntry('news', { body: '甲'.repeat(240) });
  assert.strictEqual(engine.entrySec(show, e), 121);
});

test('手动时长优先于估算', () => {
  const show = engine.createShow({ speech: { charsPerMinute: 240 } });
  const e = engine.baseEntry('news', { body: '甲'.repeat(480), manualSec: 30 });
  assert.strictEqual(engine.entrySec(show, e), 30);
});

/* ---------- 模板 ---------- */
test('三档示例单均无 error，报时卡在整点前 10 秒', () => {
  const shows = templates.buildTemplates('2026-12-05');
  assert.strictEqual(shows.length, 3);
  shows.forEach((s) => {
    const errs = engine.checkRundown(s).filter((x) => x.level === 'error');
    assert.strictEqual(errs.length, 0, `${s.name}: ${errs.map((e) => e.message).join('|')}`);
    const base = engine.showStartMs(s, Date.now());
    const rows = engine.buildRows(s, base);
    const sig = rows.find((r) => r.type === 'timeSignal');
    const offset = Math.round((sig.plannedStart - base) / 1000);
    const expect = clock.hmsToSec(sig.hardAt) - clock.hmsToSec(s.startClock);
    assert.strictEqual(offset, expect, s.name);
  });
});

test('模板总量正好一小时', () => {
  templates.buildTemplates('2026-12-05').forEach((s) => {
    const total = s.entries.reduce((a, e) => a + engine.entrySec(s, e), 0);
    assert.strictEqual(total, 3600, `${s.name} 总长 ${total}`);
  });
});

/* ---------- 硬点不可动 ---------- */
test('广告和整点报时不可撤稿/删除/挪动', () => {
  const show = templates.buildTemplates()[2];
  const ad = show.entries.find((e) => e.type === 'ad');
  const sig = show.entries.find((e) => e.type === 'timeSignal');
  assert.strictEqual(engine.cutEntry(show, ad.id).ok, false);
  assert.strictEqual(engine.removeEntry(show, ad.id).ok, false);
  assert.strictEqual(engine.moveEntry(show, ad.id, 0).ok, false);
  assert.strictEqual(engine.cutEntry(show, sig.id).ok, false);
  assert.strictEqual(engine.moveEntry(show, sig.id, 0).ok, false);
});

test('普通稿件跨过硬点挪动被拒绝', () => {
  const show = templates.buildTemplates()[2];
  const ad = show.entries.find((e) => e.type === 'ad');
  const adIdx = show.entries.indexOf(ad);
  const after = show.entries.find((e, i) => i > adIdx && !constants.isHardItem(e) && e.status === 'pending');
  const res = engine.moveEntry(show, after.id, adIdx - 1);
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /硬时间点/);
});

test('普通稿件之间可以正常挪动', () => {
  const show = templates.buildTemplates()[2];
  const news = show.entries.filter((e) => e.type === 'news');
  const a = news[0];
  const ai = show.entries.indexOf(a);
  const res = engine.moveEntry(show, a.id, ai + 1);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(show.entries.indexOf(a), ai + 1);
});

/* ---------- 同一广告客户间隔 ---------- */
test('插入同客户广告过近会被拒绝', () => {
  const show = engine.createShow({ startClock: '18:00:00', endClock: '19:00:00' });
  show.entries = [];
  const ad1 = engine.insertEntry(show, { type: 'ad', title: 'A1', adClient: '甲', manualSec: 15 }, 0);
  const ad2 = engine.insertEntry(show, { type: 'ad', title: 'A2', adClient: '甲', manualSec: 15 }, 1);
  assert.strictEqual(ad1.ok, true);
  assert.strictEqual(ad2.ok, false);
  assert.match(ad2.error, /至少需/);
});

test('中间有足够节目再插同客户广告可以', () => {
  const show = engine.createShow({ startClock: '18:00:00', endClock: '19:00:00' });
  show.entries = [];
  engine.insertEntry(show, { type: 'ad', title: 'A1', adClient: '甲', manualSec: 15 }, 0);
  engine.insertEntry(show, { type: 'news', title: '稿', body: '甲'.repeat(240) }, 1);
  const ok = engine.insertEntry(show, { type: 'ad', title: 'A2', adClient: '甲', manualSec: 15 }, 2);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(engine.checkRundown(show).filter((x) => x.level === 'error').length, 0);
});

/* ---------- 歌曲后垫乐 ---------- */
test('歌曲后直接接广告会自动插入垫乐', () => {
  const show = engine.createShow({ startClock: '18:00:00', endClock: '19:00:00' });
  show.entries = [];
  engine.insertEntry(show, { type: 'music', title: '歌', manualSec: 120 }, 0);
  engine.insertEntry(show, { type: 'ad', title: '广告', adClient: '甲', manualSec: 15 }, 1);
  const iMusic = show.entries.findIndex((e) => e.type === 'music');
  const iAd = show.entries.findIndex((e) => e.type === 'ad');
  assert.ok(iAd > iMusic);
  const filler = show.entries.slice(iMusic, iAd).filter((e) => e.type === 'filler');
  assert.ok(filler.length >= 1, '应自动插入垫乐');
  assert.strictEqual(engine.checkRundown(show).filter((x) => x.level === 'error').length, 0);
});

/* ---------- 直播时钟 ---------- */
test('开播后按实际时间走，实际起止记入条目', () => {
  const show = templates.buildTemplates()[2];
  const base = T('2026-12-05T18:00:00');
  engine.startShow(show, base);
  engine.nextEntry(show, base + 35000);
  const st = engine.liveStatus(show, base + 36000);
  assert.ok(st.liveRow);
  assert.strictEqual(st.liveRow.title, '开场白');
  const first = st.rows[0];
  assert.strictEqual(first.status, 'done');
  assert.strictEqual(Math.round((first.actualEnd - first.actualStart) / 1000), 35);
});

test('拖时后建议先压缩垫乐再撤稿', () => {
  const show = templates.buildTemplates()[2];
  const base = T('2026-12-05T18:00:00');
  engine.startShow(show, base);
  let t = base;
  for (let i = 0; i < 3; i += 1) {
    engine.nextEntry(show, t + 60 * 1000);
    t += 60 * 1000;
  }
  const sugs = engine.cutSuggestions(show, t);
  assert.ok(sugs.deficitSec > 0, '应有赤字');
  assert.ok(Array.isArray(sugs.cuts));
});

test('正常速度不报赤字', () => {
  const show = templates.buildTemplates()[2];
  const base = T('2026-12-05T18:00:00');
  engine.startShow(show, base);
  engine.nextEntry(show, base + 15 * 1000);
  const sugs = engine.cutSuggestions(show, base + 20 * 1000);
  assert.strictEqual(sugs.deficitSec, 0);
});

test('nextEntry 记录实际开始/结束到日志与条目', () => {
  const show = templates.buildTemplates()[0];
  const base = T('2026-12-05T07:00:00');
  engine.startShow(show, base);
  engine.nextEntry(show, base + 20000);
  const first = show.entries[0];
  assert.strictEqual(first.status, 'done');
  assert.strictEqual(first.actualStart, base);
  assert.strictEqual(first.actualEnd, base + 20000);
  const itemLogs = show.log.filter((l) => l.type === 'item');
  assert.ok(itemLogs.length >= 2);
});

/* ---------- 编辑即时同步（数据层） ---------- */
test('撤稿与恢复', () => {
  const show = templates.buildTemplates()[1];
  const e = show.entries.find((x) => x.type === 'news' && x.status === 'pending');
  assert.strictEqual(engine.cutEntry(show, e.id, '时长超了').ok, true);
  assert.strictEqual(e.status, 'cut');
  assert.strictEqual(e.notes, '时长超了');
  assert.strictEqual(engine.restoreEntry(show, e.id).ok, true);
  assert.strictEqual(e.status, 'pending');
});

test('插入稿件后时间轴立即反映', () => {
  const show = templates.buildTemplates()[1];
  const base = engine.showStartMs(show, Date.now());
  const before = engine.buildRows(show, base).length;
  const res = engine.insertEntry(show, { type: 'talk', title: '插播口播', body: '丙'.repeat(120) }, 2);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(engine.buildRows(show, base).length, before + 1);
});

test('整点报时条目的硬点必须等于整点时分', () => {
  const show = templates.buildTemplates()[0];
  const sig = show.entries.find((e) => e.type === 'timeSignal');
  assert.strictEqual(sig.hardAt, '07:59:50');
  assert.strictEqual(clock.hmsToSec(sig.hardAt) % 3600, 3590 % 3600);
});

/* ---------- 时钟工具 ---------- */
test('整点与倒计时', () => {
  const t = T('2026-12-05T18:37:22');
  const ceil = clock.hourCeil(t);
  assert.strictEqual(new Date(ceil).getHours(), 19);
  assert.strictEqual(Math.floor((ceil - t) / 1000), 22 * 60 + 38);
});

test('CSV 日志包含计划与实际时刻', () => {
  const show = templates.buildTemplates()[0];
  const base = T('2026-12-05T07:00:00');
  engine.startShow(show, base);
  engine.nextEntry(show, base + 20000);
  const csv = engine.logCsv(show);
  assert.ok(csv.includes('计划开始'));
  assert.ok(csv.includes('实际开始'));
  assert.ok(csv.includes('片头'));
  assert.ok(csv.split('\r\n').length >= show.entries.length + 1);
});

/* ---------- 运行 ---------- */
(async () => {
  for (const c of cases) {
    try {
      await c.fn();
      pass += 1;
      console.log(`  ok  ${c.name}`);
    } catch (err) {
      console.error(`  FAIL ${c.name}`);
      console.error(`       ${err.message}`);
      process.exitCode = 1;
    }
  }
  console.log(`\n${pass} passed, ${cases.length - pass} failed, ${cases.length} total`);
})();
