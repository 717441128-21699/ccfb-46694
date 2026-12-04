'use strict';

const c = require('./constants');
const timing = require('./timing');
const clock = require('./clock');
const util = require('./util');

/* =========================================================
 * 时间轴
 * ========================================================= */

function baseEntry(type, over) {
  const info = c.typeInfo(type);
  const e = {
    id: util.uid('e'),
    type,
    title: info.label,
    body: '',
    manualSec: null,
    hardAt: null,
    adClient: '',
    cuttable: undefined,
    locked: false,
    buffer: false,
    notes: '',
    status: 'pending',
    actualStart: null,
    actualEnd: null,
    ...over,
  };
  if (!e.title) e.title = info.label;
  return e;
}

function makeSpeech(over) {
  return timing.normalizeSpeech({ name: '', charsPerMinute: 240, rateMultiplier: 1, ...(over || {}) });
}

function makeSettings(over) {
  return { ...c.DEFAULT_SETTINGS, ...(over || {}) };
}

function createShow(over) {
  const show = {
    id: util.uid('show'),
    name: over.name || '未命名节目',
    date: over.date || util.dateKey(),
    startClock: over.startClock || '18:00:00',
    endClock: over.endClock || '19:00:00',
    speech: makeSpeech(over.speech),
    settings: makeSettings(over.settings),
    entries: [],
    status: 'draft',
    startedAt: null,
    endedAt: null,
    log: [],
    createdAt: Date.now(),
  };
  return show;
}

/** 节目开播（计划）时刻：节目日期 + startClock；没有日期时取离参考时刻最近的一次 */
function showStartMs(show, refMs) {
  const ref = refMs == null ? Date.now() : refMs;
  const p = clock.hmsToSec(show.startClock);
  const sec = p == null ? 0 : p;
  const day = new Date(ref);
  day.setHours(0, 0, 0, 0);
  let t = day.getTime() + sec * 1000;
  if (show.date && /^\d{4}-\d{2}-\d{2}$/.test(show.date)) {
    const d = new Date(show.date + 'T00:00:00');
    if (!Number.isNaN(d.getTime())) {
      d.setHours(0, 0, 0, 0);
      return d.getTime() + sec * 1000;
    }
  }
  while (t < ref - 12 * 3600 * 1000) t += 24 * 3600 * 1000;
  while (t > ref + 12 * 3600 * 1000) t -= 24 * 3600 * 1000;
  return t;
}

/** 整点报时的绝对时刻（硬点，按日期 + 报时时分，不随开播时刻漂移） */
function signalMs(show, refMs) {
  const sig = show.entries.find((e) => e.type === 'timeSignal');
  if (!sig || !sig.hardAt) return null;
  const ref = refMs == null ? Date.now() : refMs;
  let d;
  if (show.date && /^\d{4}-\d{2}-\d{2}$/.test(show.date)) {
    d = new Date(show.date + 'T00:00:00');
    if (Number.isNaN(d.getTime())) d = new Date(ref);
  } else {
    d = new Date(ref);
  }
  const p = clock.parseHms(sig.hardAt);
  if (!p) return null;
  let t = d.setHours(p.h, p.m, p.s, 0);
  // 开播跨零点的节目：报时落在开播之后的那天
  if (show.startedAt && t < show.startedAt && t + 24 * 3600 * 1000 - show.startedAt < 12 * 3600 * 1000) {
    t += 24 * 3600 * 1000;
  }
  return t;
}

/** 下一个整点（墙钟）时间戳 */
function nextHourBoundary(nowMs) {
  return clock.hourCeil(nowMs);
}

function entrySec(show, e) {
  return timing.plannedSecOf(e, show.speech, show.settings);
}

/**
 * 生成每一行的计划时间。
 * - done/live 用实际时刻；
 * - 整点报时固定在它的硬点时刻；
 * - 其余 pending 条目顺着游标排。
 * 返回 rows（index 与 entries 对齐）
 */
function buildRows(show, nowMs) {
  const now = nowMs == null ? Date.now() : nowMs;
  const fixedSignal = signalMs(show, now);
  const live = show.status === 'live';
  let cursor = show.startedAt || showStartMs(show, now);
  const rows = [];
  for (let i = 0; i < show.entries.length; i += 1) {
    const e = show.entries[i];
    const sec = entrySec(show, e);
    let start;
    let end;
    if (e.status === 'cut') {
      start = cursor;
      end = cursor;
    } else if (e.type === 'timeSignal' && fixedSignal != null && e.status !== 'done') {
      start = fixedSignal;
      end = start + sec * 1000;
      cursor = Math.max(cursor, end);
    } else if (e.status === 'done') {
      start = e.actualStart != null ? e.actualStart : cursor;
      end = e.actualEnd != null ? e.actualEnd : start + sec * 1000;
      cursor = live ? Math.max(cursor, end, now) : Math.max(cursor, end);
    } else if (e.status === 'live') {
      start = e.actualStart != null ? e.actualStart : now;
      // 直播中的条目：如果已经超时，预计结束就是“此刻”（假设立即切走）
      end = Math.max(start + sec * 1000, now);
      cursor = Math.max(end, now);
    } else {
      start = cursor;
      end = cursor + sec * 1000;
      cursor = end;
    }
    rows.push({
      index: i,
      id: e.id,
      type: e.type,
      title: e.title,
      body: e.body,
      plannedSec: sec,
      plannedStart: start,
      plannedEnd: end,
      status: e.status,
      hardAt: e.hardAt,
      adClient: e.adClient,
      locked: e.locked,
      buffer: e.buffer === true,
      manualSec: e.manualSec,
      cuttable: e.cuttable,
      actualStart: e.actualStart,
      actualEnd: e.actualEnd,
      notes: e.notes,
    });
  }
  return rows;
}

/* =========================================================
 * 播出态势
 * ========================================================= */

/**
 * liveStatus: 当前条目、拖了几秒、离整点几秒、广告余量、内容余量。
 */
function liveStatus(show, nowMs) {
  const now = nowMs == null ? Date.now() : nowMs;
  const rows = buildRows(show, now);
  const liveRow = rows.find((r) => r.status === 'live') || null;
  const liveIndex = liveRow ? liveRow.index : -1;
  const hourMs = nextHourBoundary(now);
  const sigRow = rows.find((r) => r.type === 'timeSignal' && r.status !== 'done' && r.status !== 'cut') || null;
  const deadlineMs = sigRow ? sigRow.plannedStart : hourMs - 10 * 1000;
  const signalSec = sigRow ? sigRow.plannedSec : 10;

  let elapsedSec = null;
  let remainSec = null;
  let overshootSec = 0;
  if (liveRow) {
    elapsedSec = Math.max(0, Math.floor((now - liveRow.plannedStart) / 1000));
    remainSec = liveRow.plannedSec - elapsedSec;
    overshootSec = elapsedSec - liveRow.plannedSec;
  }

  // 广告块：报时前最后一条广告的计划结束（按单内顺序取报时前的广告，避免被顺推后的时间误导）
  const sigIdx0 = sigRow ? sigRow.index : rows.length;
  let lastAdRow = null;
  for (const r of rows) {
    if (r.type !== 'ad') continue;
    if (r.status === 'done' || r.status === 'cut') continue;
    if (r.index >= sigIdx0) continue;
    lastAdRow = r;
  }
  const adMarginSec = lastAdRow ? Math.floor((deadlineMs - lastAdRow.plannedEnd) / 1000) : null;

  // 报时前最后一条内容（含配平垫乐、广告）的计划结束
  let contentEndMs = null;
  const sigIdx = sigRow ? sigRow.index : rows.length;
  for (const r of rows) {
    if (r.index >= sigIdx) break;
    if (r.status === 'cut') continue;
    const endMs = r.status === 'live' ? Math.max(r.plannedEnd, r.plannedStart + (r.plannedSec * 1000)) : r.plannedEnd;
    contentEndMs = contentEndMs == null ? endMs : Math.max(contentEndMs, endMs);
  }
  const contentMarginSec = contentEndMs == null ? null : Math.floor((deadlineMs - contentEndMs) / 1000);

  const toNextHourSec = Math.floor((hourMs - now) / 1000);
  const toSignalSec = Math.floor((deadlineMs - now) / 1000);

  return {
    now,
    rows,
    liveRow,
    liveIndex,
    hourMs,
    signalMs: deadlineMs,
    signalSec,
    toNextHourSec,
    toSignalSec,
    elapsedSec,
    remainSec,
    overshootSec,
    adMarginSec,
    lastAd: lastAdRow ? { id: lastAdRow.id, title: lastAdRow.title, endMs: lastAdRow.plannedEnd } : null,
    contentMarginSec,
    sigGapSec: contentMarginSec == null ? null : Math.max(0, contentMarginSec),
    driftSec: contentMarginSec == null ? null : -contentMarginSec,
  };
}

/**
 * 前面拖了以后，建议怎么补：
 * 1) 优先压缩报时前的配平垫乐（不撤稿就能救回来）；
 * 2) 不够再建议撤稿，按优先级从低到高。
 */
function cutSuggestions(show, nowMs) {
  const st = liveStatus(show, nowMs);
  const deficit = Math.max(0, -(st.contentMarginSec || 0));
  if (deficit <= 0) return { deficitSec: 0, buffer: null, cuts: [], accumulatedSec: 0 };

  const sigIdx = st.rows.find((r) => r.type === 'timeSignal' && r.status !== 'done' && r.status !== 'cut');
  const limit = sigIdx ? sigIdx.index : st.rows.length;

  // 可压缩的配平垫乐
  let buffer = null;
  for (const r of st.rows) {
    if (r.index >= limit) break;
    if (r.buffer && r.status === 'pending' && r.type === 'filler') {
      buffer = { id: r.id, index: r.index, title: r.title, sec: r.plannedSec, absorbSec: Math.min(r.plannedSec, deficit) };
    }
  }

  const needAfterBuffer = buffer ? deficit - buffer.absorbSec : deficit;
  const candidates = st.rows
    .filter((r) => r.index < limit)
    .filter((r) => r.status === 'pending')
    .filter((r) => !r.buffer && r.type !== 'timeSignal' && r.type !== 'ad')
    .filter((r) => c.isCuttable(r))
    .map((r) => ({
      id: r.id,
      index: r.index,
      title: r.title,
      type: r.type,
      typeLabel: c.typeInfo(r.type).label,
      sec: r.plannedSec,
      priority: c.typeInfo(r.type).priority,
      score: (5 - c.typeInfo(r.type).priority) * 100 + r.plannedSec * 0.1,
    }))
    .sort((a, b) => b.score - a.score);

  const cuts = [];
  let sum = 0;
  for (const cand of candidates) {
    if (sum >= needAfterBuffer) break;
    cuts.push(cand);
    sum += cand.sec;
    if (cuts.length >= (show.settings.maxCutSuggestions || 4)) break;
  }

  return {
    deficitSec: deficit,
    buffer,
    cuts,
    accumulatedSec: (buffer ? buffer.absorbSec : 0) + sum,
    needAfterBuffer,
  };
}

/* =========================================================
 * 规则校验
 * ========================================================= */

function checkRundown(show) {
  const issues = [];
  const entries = show.entries;
  const minSep = show.settings.minAdSeparatorSec;
  const ref = show.startedAt || Date.now();
  const rows = buildRows(show, ref);

  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i];
    if (e.type === 'ad' && e.adClient) {
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = entries[j];
        if (prev.type === 'ad' && prev.adClient === e.adClient) {
          let programSec = 0;
          for (let k = j + 1; k < i; k += 1) {
            if (c.PROGRAM_TYPES.has(entries[k].type)) programSec += entrySec(show, entries[k]);
          }
          if (programSec < minSep) {
            issues.push({
              code: 'AD_SEPARATION', level: 'error', index: i, entryId: e.id,
              message: `同一客户「${e.adClient}」两条广告之间只有 ${programSec} 秒节目，至少需 ${minSep} 秒`,
            });
          }
          break;
        }
      }
    }
  }
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i - 1].type === 'music' && entries[i].type === 'ad') {
      issues.push({ code: 'MUSIC_NEEDS_FILLER', level: 'warn', index: i, entryId: entries[i].id, message: '歌曲后直接接广告，需要垫一段垫乐' });
    }
  }

  // 整点报时：报时前内容的落点
  const sigPos = rows.find((r) => r.type === 'timeSignal' && r.status !== 'done' && r.status !== 'cut');
  if (sigPos) {
    let prevEnd = null;
    for (const r of rows) {
      if (r.index >= sigPos.index) break;
      if (r.status === 'cut') continue;
      prevEnd = r.plannedEnd;
    }
    if (prevEnd != null) {
      const gap = Math.round((sigPos.plannedStart - prevEnd) / 1000);
      if (gap < -2) {
        issues.push({
          code: 'PAST_SIGNAL', level: 'error', index: sigPos.index, entryId: sigPos.id,
          message: `报时前内容超出 ${-gap} 秒，会压整点；需缩短垫乐或撤稿`,
        });
      } else if (gap > 0) {
        issues.push({
          code: 'GAP_BEFORE_SIGNAL', level: 'warn', index: sigPos.index, entryId: sigPos.id,
          message: `报时前有 ${gap} 秒空档，建议用垫乐填满`,
        });
      }
    }
    // 广告必须在报时开始前结束（且不晚于报时）
    let lastAdEnd = null;
    for (const r of rows) {
      if (r.index >= sigPos.index) break;
      if (r.type === 'ad' && r.status !== 'cut' && r.status !== 'done') lastAdEnd = r.plannedEnd;
    }
    if (lastAdEnd != null && lastAdEnd > sigPos.plannedStart + 2000) {
      issues.push({ code: 'AD_OVER_SIGNAL', level: 'error', index: sigPos.index, entryId: sigPos.id, message: '广告块会压过整点报时，必须缩短前面的内容' });
    }
  }

  // 同一客户广告两条之间至少隔一段节目（也检查插入后的近邻）
  return issues;
}

/* =========================================================
 * 草稿态的“垫乐配平”
 * ========================================================= */

/**
 * 保证“报时前内容总和 = 报时硬点偏移”。
 * 富余 → 拉长配平垫乐；不足 → 报 error（不自动删稿）。
 */
function rebalance(show) {
  if (show.status === 'ended') return { ok: true };
  const sig = show.entries.find((e) => e.type === 'timeSignal');
  if (!sig || !sig.hardAt) return { ok: true };
  if (sig.status === 'done' || sig.status === 'cut') return { ok: true };
  const sigIdx = show.entries.indexOf(sig);
  let offset = clock.hmsToSec(sig.hardAt) - clock.hmsToSec(show.startClock);
  if (offset < 0) offset += 24 * 3600;

  let buffer = show.entries.find((e) => e.buffer === true);
  if (!buffer) {
    // 放在最后一组广告之前；没有广告就贴在报时之前
    let at = sigIdx;
    while (at > 0 && show.entries[at - 1].type === 'ad') at -= 1;
    buffer = baseEntry('filler', { title: '垫乐（配平）', manualSec: 0, buffer: true });
    show.entries.splice(at, 0, buffer);
  }
  // 报时之后还有条目时，只配平报时之前的部分
  const before = show.entries.slice(0, show.entries.indexOf(sig))
    .filter((e) => e !== buffer && e.type !== 'timeSignal')
    .reduce((s, e) => s + entrySec(show, e), 0);
  const need = offset - before;
  if (show.status === 'draft') {
    // 草稿：垫乐跟随编排自动伸缩，总长始终顶到报时
    buffer.manualSec = Math.max(0, Math.round(need));
    return { ok: need >= 0, need, deficitSec: need < 0 ? Math.round(-need) : 0, bufferId: buffer.id };
  }
  // 直播中：不自动替导播做决定，只提示“富余/赤字”，由导播点按钮调整
  return { ok: need >= 0, need, deficitSec: need < 0 ? Math.round(-need) : 0, bufferId: buffer.id, live: true };
}

function autoFixRundown(show) {
  let changed = false;
  const live = show.status === 'live';
  for (let i = 1; i < show.entries.length; i += 1) {
    const prev = show.entries[i - 1];
    const e = show.entries[i];
    if (prev.type === 'music' && e.type === 'ad') {
      const existing = show.entries[i - 1];
      void existing;
      const filler = baseEntry('filler', { title: '垫乐（歌曲转广告）', manualSec: show.settings.fillerSec });
      if (live) {
        logEvent(show, 'warn', '歌曲后直接接了广告，建议垫一段垫乐（直播中未自动插入）');
      } else {
        show.entries.splice(i, 0, filler);
        logEvent(show, 'autofix', '歌曲后接广告，自动插入一段垫乐');
        changed = true;
        i += 1;
      }
    }
  }
  if (changed) rebalance(show);
  return changed;
}

/* =========================================================
 * 编辑操作
 * ========================================================= */

/** 把报时前的配平垫乐延长/缩短若干秒：消除空档或吸收拖时 */
function adjustBuffer(show, deltaSec) {
  const buffer = show.entries.find((e) => e.buffer === true);
  if (!buffer) return fail('这张单没有配平垫乐，无法自动调整');
  const sigIdx = show.entries.findIndex((e) => e.type === 'timeSignal');
  if (sigIdx < 0) return fail('这张单没有整点报时');
  if (show.entries.indexOf(buffer) >= sigIdx) return fail('配平垫乐在整点报时之后，无法调整');
  if (buffer.status !== 'pending') return fail('配平垫乐已经开始播，无法调整');
  const cur = entrySec(show, buffer);
  const delta = Number(deltaSec);
  if (!Number.isFinite(delta)) return fail('调整秒数无效');
  buffer.manualSec = Math.max(0, Math.round(cur + delta));
  logEvent(show, 'adjust', `配平垫乐由 ${cur} 秒调整为 ${buffer.manualSec} 秒`);
  return { ok: true, entry: buffer, sec: buffer.manualSec };
}

function logEvent(show, type, text, extra) {
  show.log.push({ t: util.nowHms(), at: Date.now(), type, text, ...(extra || {}) });
  if (show.log.length > 3000) show.log.splice(0, show.log.length - 3000);
}

function fail(msg, code) {
  return { ok: false, error: msg, code: code || 'RULE' };
}

function findEntry(show, id) {
  return show.entries.find((e) => e.id === id);
}

function updateEntry(show, id, patch) {
  const e = findEntry(show, id);
  if (!e) return fail('找不到条目');
  if (e.status === 'done') return fail('已播出的条目不能修改');
  if (e.type === 'timeSignal') {
    if (patch.title || patch.title === '') { /* 允许改称呼 */ }
  }
  const allowed = ['title', 'body', 'manualSec', 'notes', 'adClient', 'cuttable'];
  for (const k of allowed) {
    if (patch[k] !== undefined) e[k] = patch[k];
  }
  // 改类型：普通条目之间可以改；硬条目（广告/整点报时）的类型不可改
  if (patch.type !== undefined && patch.type !== e.type) {
    if (c.isHardItem(e) || c.HARD_TYPES.has(patch.type)) return fail('广告和整点报时的类型不能改');
    if (!c.TYPES[patch.type]) return fail('未知的条目类型');
    if (e.status === 'live') return fail('正在播的条目不能改类型');
    e.type = patch.type;
    if (e.type === 'timeSignal') e.hardAt = e.hardAt || show.endClock;
    if (!c.isTextType(e.type)) e.body = '';
  }
  if (e.type === 'timeSignal' && patch.hardAt !== undefined) {
    const t = String(patch.hardAt || '').trim();
    if (clock.parseHms(t)) e.hardAt = t;
  }
  if (patch.manualSec === null || patch.manualSec === '') e.manualSec = null;
  else if (patch.manualSec !== undefined) {
    const n = Number(patch.manualSec);
    e.manualSec = Number.isFinite(n) && n >= 0 ? Math.round(n) : e.manualSec;
  }
  if (e.buffer && e.status === 'pending') {
    // 配平垫乐由导播手改后，不再自动配平，避免来回打架
    rebalance(show);
  } else if (show.status === 'draft') {
    rebalance(show);
  }
  return { ok: true, entry: e };
}

function insertEntry(show, draft, atIndex) {
  const type = draft && draft.type;
  if (!type || !c.TYPES[type]) return fail('未知的条目类型');
  const e = baseEntry(type, draft);
  if (type === 'timeSignal') {
    if (show.entries.some((x) => x.type === 'timeSignal')) return fail('一份串联单只能有一个整点报时', 'DUP_SIGNAL');
    if (!e.hardAt) e.hardAt = show.endClock;
  }
  let idx = atIndex;
  if (idx == null || idx < 0 || idx > show.entries.length) idx = show.entries.length;
  if (type === 'ad' && e.adClient) {
    const err = adInsertError(show, idx, e.adClient);
    if (err) return fail(err, 'AD_SEPARATION');
  }
  show.entries.splice(idx, 0, e);
  autoFixRundown(show);
  if (show.status === 'draft') rebalance(show);
  logEvent(show, 'insert', `插入「${e.title}」`, { entryId: e.id });
  return { ok: true, entry: e, index: show.entries.indexOf(e) };
}

function adInsertError(show, at, adClient) {
  const minSep = show.settings.minAdSeparatorSec;
  // 找插入点之前最近的一条广告
  for (let i = at - 1; i >= 0; i -= 1) {
    const prev = show.entries[i];
    if (prev.type !== 'ad') continue;
    if (prev.adClient !== adClient) break;
    let programSec = 0;
    for (let k = i + 1; k < at; k += 1) {
      if (c.PROGRAM_TYPES.has(show.entries[k].type)) programSec += entrySec(show, show.entries[k]);
    }
    if (programSec < minSep) {
      return `与前面同客户广告「${prev.title}」之间只有 ${programSec} 秒节目，至少需 ${minSep} 秒；请先插入节目`;
    }
    break;
  }
  // 找插入点之后最近的一条广告（插入后也会相邻）
  for (let i = at; i < show.entries.length; i += 1) {
    const next = show.entries[i];
    if (next.type !== 'ad') continue;
    if (next.adClient !== adClient) break;
    let programSec = 0;
    for (let k = at; k < i; k += 1) {
      if (c.PROGRAM_TYPES.has(show.entries[k].type)) programSec += entrySec(show, show.entries[k]);
    }
    if (programSec < minSep) {
      return `与后面同客户广告「${next.title}」之间只有 ${programSec} 秒节目，至少需 ${minSep} 秒`;
    }
    break;
  }
  return null;
}

function moveEntry(show, id, toIndex) {
  const from = show.entries.findIndex((e) => e.id === id);
  if (from < 0) return fail('找不到条目');
  const e = show.entries[from];
  if (c.isHardItem(e)) return fail('整点报时和广告是硬时间点，不能挪动', 'HARD');
  if (e.status === 'live' || e.status === 'done') return fail('正在播或已播的条目不能挪动');
  if (e.status === 'cut') return fail('已撤的条目不能挪动，请先恢复');
  const to = Math.max(0, Math.min(show.entries.length - 1, Number(toIndex)));
  if (to === from) return { ok: true, index: from };
  for (let i = Math.min(from, to); i <= Math.max(from, to); i += 1) {
    if (i === from) continue;
    if (c.isHardItem(show.entries[i])) {
      return fail(`不能跨过硬时间点「${show.entries[i].title}」挪动`, 'HARD_CROSS');
    }
  }
  const backup = util.deepClone(show.entries);
  show.entries.splice(from, 1);
  show.entries.splice(to, 0, e);
  autoFixRundown(show);
  if (show.status === 'draft') rebalance(show);
  const errs = checkRundown(show).filter((x) => x.level === 'error');
  if (errs.length) {
    show.entries = backup;
    if (show.status === 'draft') rebalance(show);
    return fail(`移动会违反规则：${errs[0].message}`, errs[0].code);
  }
  logEvent(show, 'move', `调整「${e.title}」到第 ${to + 1} 位`, { entryId: e.id });
  return { ok: true, index: to };
}

function cutEntry(show, id, reason) {
  const e = findEntry(show, id);
  if (!e) return fail('找不到条目');
  if (c.isHardItem(e)) return fail('整点报时和广告是硬时间点，不能撤稿', 'HARD');
  if (e.status === 'done') return fail('已播出的条目不能撤');
  if (e.status === 'live') return fail('正在播的条目不能撤，请先“下一条”');
  if (!c.isCuttable(e)) return fail('这条设置了不可撤稿');
  e.status = 'cut';
  if (reason) e.notes = reason;
  logEvent(show, 'cut', `撤稿「${e.title}」${reason ? '：' + reason : ''}`, { entryId: e.id });
  if (show.status === 'draft') rebalance(show);
  return { ok: true };
}

function restoreEntry(show, id) {
  const e = findEntry(show, id);
  if (!e) return fail('找不到条目');
  if (e.status !== 'cut') return fail('这条没有撤稿');
  e.status = 'pending';
  logEvent(show, 'restore', `恢复「${e.title}」`, { entryId: e.id });
  if (show.status === 'draft') rebalance(show);
  return { ok: true };
}

function removeEntry(show, id) {
  const idx = show.entries.findIndex((e) => e.id === id);
  if (idx < 0) return fail('找不到条目');
  const e = show.entries[idx];
  if (c.isHardItem(e)) return fail('硬时间条目不能删除，只能撤稿或保留');
  if (e.status === 'live' || e.status === 'done') return fail('已开播的条目不能从单里删除');
  show.entries.splice(idx, 1);
  logEvent(show, 'remove', `删除「${e.title}」`, { entryId: e.id });
  autoFixRundown(show);
  if (show.status === 'draft') rebalance(show);
  return { ok: true };
}

/* =========================================================
 * 播出控制
 * ========================================================= */

function startShow(show, nowMs, opts) {
  if (show.status === 'live') return fail('节目已经在直播中');
  if (show.status === 'ended') return fail('节目已经结束');
  // 对齐到整秒，避免毫秒误差让硬点校验出现 1 秒偏差
  const now = Math.floor((nowMs == null ? Date.now() : nowMs) / 1000) * 1000;

  // 离计划时段太远时有两种做法，由导播显式选择：
  //   mode='shift'：整档节目平移到现在的钟点，报时改到下一个整点前 10 秒；
  //   mode='keep'（默认）：保持计划时段和硬点，一开播就显示赤字，由导播处理。
  const mode = (opts && opts.mode) || 'keep';
  const scheduled = showStartMs(show, now);
  const offSlot = Math.abs(now - scheduled) > 30 * 60 * 1000;
  if (mode === 'shift') {
    const shifted = shiftSlotToNow(show, now);
    if (shifted.ok) logEvent(show, 'slot', shifted.text, { at: now });
  } else if (offSlot) {
    const late = Math.floor((now - scheduled) / 1000);
    logEvent(show, 'slot', `开播时刻不在计划时段（计划 ${show.startClock}，实际${late >= 0 ? '晚' : '早'} ${clock.secToHms(Math.abs(late))}），硬点保持不动，请关注报时前余量`, { at: now });
  }
  if (show.status === 'draft') rebalance(show);
  const first = show.entries.find((e) => e.status === 'pending' && e.type !== 'timeSignal');
  show.status = 'live';
  show.startedAt = now;
  if (first) {
    first.status = 'live';
    first.actualStart = now;
    logEvent(show, 'start', `开播：${show.name}`, { entryId: first.id, at: now });
    logEvent(show, 'item', `开始播「${first.title}」`, { entryId: first.id, at: now });
  } else {
    logEvent(show, 'start', `开播：${show.name}`, { at: now });
  }
  return { ok: true };
}

/**
 * 把节目时段平移到 now：保持原计划总长，结束时刻落在“能装下原节目 + 至少 1 分钟机动”的下一个整点，
 * 整点报时 = 该整点前 10 秒，配平垫乐吸收多出来的时间。
 */
function shiftSlotToNow(show, nowMs) {
  const now = nowMs;
  let plannedSec = clock.hmsToSec(show.endClock) - clock.hmsToSec(show.startClock);
  if (!Number.isFinite(plannedSec) || plannedSec <= 0) plannedSec = 3600;
  if (plannedSec > 24 * 3600) plannedSec = 3600;

  let endMs = clock.hourCeil(now);
  // 至少要能装下原节目 + 60 秒机动，否则再顺延一个整点
  while (endMs - now < (plannedSec + 60) * 1000) endMs += 3600 * 1000;

  const d = new Date(now);
  const startClock = clock.secToHms(d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds());
  const endSec = new Date(endMs).getHours() * 3600;
  const endClock = clock.secToHms(endSec === 0 ? 24 * 3600 : endSec);
  const oldStart = show.startClock;
  const oldEnd = show.endClock;
  const oldDate = show.date;
  show.startClock = startClock;
  show.endClock = endClock;
  show.date = util.dateKey(now);

  const sig = show.entries.find((e) => e.type === 'timeSignal');
  const sigEndSec = endSec === 0 ? 24 * 3600 : endSec;
  if (sig) sig.hardAt = clock.secToHms(sigEndSec - 10);
  rebalance(show);

  const issues = checkRundown(show).filter((x) => x.level === 'error');
  return {
    ok: true,
    text: `开播时刻不在计划时段内，已按现在的钟点顺延：${oldDate} ${oldStart}–${oldEnd} → ${show.date} ${startClock}–${endClock}${sig ? `，整点报时 ${sig.hardAt}` : ''}，多余时间由配平垫乐吸收${issues.length ? `（仍有 ${issues.length} 处校验问题）` : ''}`,
  };
}

function nextEntry(show, nowMs) {
  if (show.status !== 'live') return fail('未开播或已结束');
  const now = nowMs == null ? Date.now() : nowMs;
  const live = show.entries.find((e) => e.status === 'live');
  if (live) {
    live.status = 'done';
    live.actualEnd = now;
    logEvent(show, 'item', `播完「${live.title}」`, { entryId: live.id, at: now, actualStart: live.actualStart, actualEnd: now });
  }
  let next = null;
  for (const e of show.entries) {
    if (e.status === 'pending') { next = e; break; }
  }
  if (!next) {
    show.status = 'ended';
    show.endedAt = now;
    logEvent(show, 'end', `节目结束：${show.name}（无待播条目）`, { at: now });
    return { ok: true, ended: true };
  }
  next.status = 'live';
  next.actualStart = now;
  logEvent(show, 'item', `开始播「${next.title}」`, { entryId: next.id, at: now });
  return { ok: true, ended: false };
}

function jumpTo(show, id, nowMs, cutBetween) {
  if (show.status !== 'live') return fail('未开播或已结束');
  const now = nowMs == null ? Date.now() : nowMs;
  const target = show.entries.find((e) => e.id === id);
  if (!target || target.status !== 'pending') return fail('只能跳到未播的条目');
  const live = show.entries.find((e) => e.status === 'live');
  const pos = show.entries.indexOf(target);
  if (live && show.entries.indexOf(live) > pos) return fail('不能跳回已播位置之前');

  if (cutBetween) {
    // 跳播只能跳过“软”稿件；中间的广告/整点报时是硬点，不能跳过去
    const startAfter = live ? show.entries.indexOf(live) + 1 : 0;
    const hardBetween = show.entries
      .slice(startAfter, pos)
      .find((e) => c.isHardItem(e) && e.status !== 'done' && e.status !== 'cut');
    if (hardBetween) {
      return fail(`不能跳过硬时间点「${hardBetween.title}」跳播，请顺序播到它`, 'HARD_CROSS');
    }
  }

  if (live) {
    live.status = 'done';
    live.actualEnd = now;
    logEvent(show, 'item', `播完「${live.title}」（跳转）`, { entryId: live.id, at: now });
  }
  if (cutBetween) {
    const startAfter = live ? show.entries.indexOf(live) + 1 : 0;
    for (let i = startAfter; i < pos; i += 1) {
      const e = show.entries[i];
      if (e.status === 'pending' && !c.isHardItem(e)) {
        e.status = 'cut';
        logEvent(show, 'cut', `跳转撤稿「${e.title}」`, { entryId: e.id });
      }
    }
  }
  target.status = 'live';
  target.actualStart = now;
  logEvent(show, 'jump', `跳到「${target.title}」`, { entryId: target.id, at: now });
  logEvent(show, 'item', `开始播「${target.title}」`, { entryId: target.id, at: now });
  return { ok: true };
}

function endShow(show, nowMs) {
  if (show.status !== 'live') return fail('未开播或已结束');
  const now = nowMs == null ? Date.now() : nowMs;
  const live = show.entries.find((e) => e.status === 'live');
  if (live) {
    live.status = 'done';
    live.actualEnd = now;
    logEvent(show, 'item', `播完「${live.title}」（节目结束）`, { entryId: live.id, at: now });
  }
  show.status = 'ended';
  show.endedAt = now;
  logEvent(show, 'end', `手动结束节目：${show.name}`, { at: now });
  return { ok: true };
}

/* =========================================================
 * 导出与统计
 * ========================================================= */

function showStats(show) {
  const rows = buildRows(show, Date.now());
  const played = rows.filter((r) => r.status === 'done' && r.actualStart != null && r.actualEnd != null);
  const plannedSec = rows.reduce((s, r) => s + r.plannedSec, 0);
  let actualSec = 0;
  let devSum = 0;
  for (const r of played) {
    const a = Math.round((r.actualEnd - r.actualStart) / 1000);
    actualSec += a;
    devSum += a - r.plannedSec;
  }
  return { totalItems: rows.length, played: played.length, plannedSec, actualSec, avgDeviationSec: played.length ? Math.round(devSum / played.length) : 0 };
}

/** 播出日志 CSV：每条稿件的计划/实际开始结束与偏差 */
function logCsv(show) {
  const rows = buildRows(show, Date.now());
  const base = showStartMs(show, Date.now());
  const hh = (ms) => {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  const esc = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
  const header = ['顺序', '稿件', '类型', '广告客户', '计划开始', '计划结束', '实际开始', '实际结束', '实际时长(秒)', '偏差(秒)', '状态'];
  const lines = [header.map(esc).join(',')];
  rows.forEach((r) => {
    const actSec = r.actualStart != null && r.actualEnd != null ? Math.round((r.actualEnd - r.actualStart) / 1000) : '';
    const dev = actSec !== '' ? actSec - r.plannedSec : '';
    const st = { pending: '未播', live: '直播中', done: '已播', cut: '已撤' }[r.status] || r.status;
    lines.push([
      r.index + 1, r.title, c.typeInfo(r.type).label, r.adClient || '',
      hh(r.plannedStart), hh(r.plannedEnd),
      r.actualStart != null ? hh(r.actualStart) : '', r.actualEnd != null ? hh(r.actualEnd) : '',
      actSec, dev, st,
    ].map(esc).join(','));
  });
  void base;
  return lines.join('\r\n');
}

module.exports = {
  baseEntry, makeSpeech, makeSettings, createShow,
  showStartMs, signalMs, nextHourBoundary, entrySec, buildRows,
  liveStatus, cutSuggestions, checkRundown,
  rebalance, autoFixRundown, adjustBuffer,
  updateEntry, insertEntry, moveEntry, cutEntry, restoreEntry, removeEntry,
  startShow, nextEntry, jumpTo, endShow,
  logEvent, findEntry, showStats, logCsv,
};
