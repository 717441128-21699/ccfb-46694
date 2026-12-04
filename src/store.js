'use strict';

const fs = require('fs');
const path = require('path');
const engine = require('../shared/engine');
const templates = require('../shared/templates');

/**
 * 主进程侧的持久化与服务端状态。
 * 所有写操作都在主进程串行执行，渲染进程只发命令。
 */
class Store {
  constructor(userDataDir, opts) {
    this.dir = userDataDir;
    this.file = path.join(this.dir, 'state.json');
    this.exportDir = path.join(this.dir, 'exports');
    this.opts = opts || {};
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(this.exportDir, { recursive: true });
    this.state = this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.shows) && parsed.shows.length) {
        return this.normalize(parsed);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('[store] 读取状态失败，使用示例数据：', err.message);
    }
    return this.fresh();
  }

  fresh() {
    const shows = templates.buildTemplates();
    return this.normalize({
      version: 1,
      shows,
      activeShowId: shows[0].id,
      revisedAt: Date.now(),
      exportSeq: 0,
    });
  }

  normalize(s) {
    s.shows = s.shows.map((show) => {
      show.settings = engine.makeSettings(show.settings);
      show.speech = engine.makeSpeech(show.speech);
      if (!Array.isArray(show.log)) show.log = [];
      if (!Array.isArray(show.entries)) show.entries = [];
      show.entries.forEach((e) => {
        if (e.status === 'live' && show.status !== 'live') e.status = 'pending';
        if (!e.status) e.status = 'pending';
      });
      return show;
    });
    if (!s.shows.some((x) => x.id === s.activeShowId)) s.activeShowId = s.shows[0].id;
    if (!Array.isArray(s.undoStack)) s.undoStack = [];
    if (!Number.isFinite(s.exportSeq)) s.exportSeq = 0;
    return s;
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  /** 每次变更后：写盘、清空重做、返回 revision */
  commit() {
    this.state.revisedAt = Date.now();
    this.state.revision = (this.state.revision || 0) + 1;
    this.save();
    return this.state.revision;
  }

  activeShow() {
    return this.state.shows.find((s) => s.id === this.state.activeShowId);
  }

  showById(id) {
    return this.state.shows.find((s) => s.id === id);
  }

  /* ---------- 查询 ---------- */

  snapshot(nowMs) {
    const now = nowMs == null ? Date.now() : nowMs;
    const show = this.activeShow();
    const rows = engine.buildRows(show, now);
    const status = engine.liveStatus(show, now);
    const suggestions = engine.cutSuggestions(show, now);
    const issues = engine.checkRundown(show);
    return {
      revision: this.state.revision || 0,
      now,
      serverNow: Date.now(),
      activeShowId: show.id,
      shows: this.state.shows.map((s) => ({
        id: s.id, name: s.name, date: s.date, startClock: s.startClock, endClock: s.endClock,
        status: s.status, entries: s.entries.length,
      })),
      show: {
        id: show.id,
        name: show.name,
        date: show.date,
        startClock: show.startClock,
        endClock: show.endClock,
        status: show.status,
        startedAt: show.startedAt,
        endedAt: show.endedAt,
        speech: show.speech,
        settings: show.settings,
        entries: show.entries,
        log: show.log,
      },
      rows,
      status,
      suggestions,
      issues,
      stats: engine.showStats(show),
    };
  }

  /* ---------- 节目级操作 ---------- */

  selectShow(id) {
    if (!this.showById(id)) return { ok: false, error: '节目不存在' };
    this.state.activeShowId = id;
    this.commit();
    return { ok: true };
  }

  addShow(payload) {
    const tpl = templates.SHOW_CONFIGS;
    const base = payload && payload.template && tpl[payload.template];
    let show;
    if (base) {
      show = templates.buildShow({ ...base, date: payload.date || undefined, name: payload.name || base.name });
    } else {
      show = engine.createShow({
        name: (payload && payload.name) || '新建节目',
        date: payload && payload.date,
        startClock: payload && payload.startClock,
        endClock: payload && payload.endClock,
        speech: payload && payload.speech,
      });
      show.entries = [
        engine.baseEntry('intro', { title: '片头', manualSec: 15 }),
        engine.baseEntry('talk', { title: '开场白', body: '' }),
        engine.baseEntry('timeSignal', { title: '整点报时', manualSec: 10, hardAt: show.endClock }),
      ];
    }
    this.state.shows.push(show);
    this.state.activeShowId = show.id;
    this.commit();
    return { ok: true, id: show.id };
  }

  duplicateShow(id) {
    const src = this.showById(id);
    if (!src) return { ok: false, error: '节目不存在' };
    const copy = JSON.parse(JSON.stringify(src));
    copy.id = 'show_' + Math.random().toString(16).slice(2, 14);
    copy.name = src.name + '（副本）';
    copy.status = 'draft';
    copy.startedAt = null;
    copy.endedAt = null;
    copy.log = [];
    // 重建条目 id，避免两档节目共享 id
    copy.entries.forEach((e) => {
      e.id = 'e_' + Math.random().toString(16).slice(2, 14);
      e.status = 'pending';
      e.actualStart = null;
      e.actualEnd = null;
    });
    copy.createdAt = Date.now();
    this.state.shows.push(copy);
    this.state.activeShowId = copy.id;
    this.commit();
    return { ok: true, id: copy.id };
  }

  deleteShow(id) {
    if (this.state.shows.length <= 1) return { ok: false, error: '至少保留一档节目' };
    const idx = this.state.shows.findIndex((s) => s.id === id);
    if (idx < 0) return { ok: false, error: '节目不存在' };
    const show = this.state.shows[idx];
    if (show.status === 'live') return { ok: false, error: '直播中的节目不能删除' };
    this.state.shows.splice(idx, 1);
    if (this.state.activeShowId === id) this.state.activeShowId = this.state.shows[0].id;
    this.commit();
    return { ok: true };
  }

  updateShowInfo(patch) {
    const show = this.activeShow();
    if (show.status === 'ended') return { ok: false, error: '已结束的节目不能再改信息' };
    const allowed = ['name', 'date', 'startClock', 'endClock'];
    for (const k of allowed) {
      if (patch[k] !== undefined) show[k] = patch[k];
    }
    if (patch.speech) {
      show.speech = engine.makeSpeech({ ...show.speech, ...patch.speech });
    }
    if (patch.settings) {
      show.settings = engine.makeSettings({ ...show.settings, ...patch.settings });
    }
    if (show.status === 'draft') engine.rebalance(show);
    this.commit();
    return { ok: true };
  }

  /* ---------- 条目操作 ---------- */

  runEntryOp(fn) {
    const show = this.activeShow();
    const before = JSON.stringify(show);
    const result = fn(show);
    if (!result || !result.ok) return result || { ok: false, error: '操作失败' };
    if (JSON.stringify(show) === before) return result;
    this.commit();
    return result;
  }

  updateEntry(id, patch) {
    return this.runEntryOp((show) => engine.updateEntry(show, id, patch));
  }

  insertEntry(draft, atIndex) {
    return this.runEntryOp((show) => engine.insertEntry(show, draft, atIndex));
  }

  moveEntry(id, toIndex) {
    return this.runEntryOp((show) => engine.moveEntry(show, id, toIndex));
  }

  cutEntry(id, reason) {
    return this.runEntryOp((show) => engine.cutEntry(show, id, reason));
  }

  restoreEntry(id) {
    return this.runEntryOp((show) => engine.restoreEntry(show, id));
  }

  removeEntry(id) {
    return this.runEntryOp((show) => engine.removeEntry(show, id));
  }

  adjustBuffer(deltaSec) {
    return this.runEntryOp((show) => engine.adjustBuffer(show, deltaSec));
  }

  /* ---------- 播出控制 ---------- */

  startShow(nowMs, opts) {
    return this.runEntryOp((show) => engine.startShow(show, nowMs, opts));
  }

  nextEntry(nowMs) {
    return this.runEntryOp((show) => engine.nextEntry(show, nowMs));
  }

  jumpTo(id, nowMs, cutBetween) {
    return this.runEntryOp((show) => engine.jumpTo(show, id, nowMs, cutBetween));
  }

  endShow(nowMs) {
    return this.runEntryOp((show) => engine.endShow(show, nowMs));
  }

  /* ---------- 日志导出 ---------- */

  exportLog(nowMs) {
    const show = this.activeShow();
    const csv = engine.logCsv(show, nowMs);
    this.state.exportSeq = (this.state.exportSeq || 0) + 1;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `播出日志_${show.name}_${show.date}_${stamp}.csv`;
    const full = path.join(this.exportDir, fileName);
    fs.writeFileSync(full, '﻿' + csv, 'utf8');
    this.save();
    return { ok: true, path: full, fileName };
  }

  resetTemplate() {
    const shows = templates.buildTemplates();
    const cur = this.activeShow();
    const replacement = shows.find((s) => s.name === cur.name);
    if (!replacement) return { ok: false, error: '没有匹配的示例节目' };
    const idx = this.state.shows.findIndex((s) => s.id === cur.id);
    replacement.id = cur.id;
    replacement.date = cur.date;
    this.state.shows[idx] = replacement;
    this.commit();
    return { ok: true };
  }
}

module.exports = { Store };
