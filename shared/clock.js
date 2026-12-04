'use strict';

/**
 * 播出时钟与“缺多少秒”计算。
 * 时间一律用“毫秒时间戳”接口，方便测试注入假时钟。
 */

const HOUR_MS = 3600 * 1000;

function parseHms(text) {
  if (!text) return null;
  const m = String(text).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  const s = Number(m[3] || 0);
  if (h > 23 || mi > 59 || s > 59) {
    if (h === 24 && mi === 0 && s === 0) return { h: 24, m: 0, s: 0 };
    return null;
  }
  return { h, m: mi, s };
}

function hmsToSec(text) {
  const p = parseHms(text);
  return p ? p.h * 3600 + p.m * 60 + p.s : null;
}

function secToHms(sec, withSec = true) {
  if (sec == null || !Number.isFinite(sec)) return '--:--';
  const neg = sec < 0;
  let t = Math.round(Math.abs(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = (n) => String(n).padStart(2, '0');
  const body = withSec ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}`;
  return (neg ? '-' : '') + body;
}

function durToLabel(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const t = Math.abs(Math.round(sec));
  if (t < 60) return `${t}秒`;
  const m = Math.floor(t / 60);
  const s = t % 60;
  if (m < 60) return s ? `${m}分${s}秒` : `${m}分`;
  return `${Math.floor(m / 60)}小时${m % 60}分`;
}

// 某天的某个时刻（本地时间）对应的毫秒时间戳
function atClock(baseMs, h, m, s) {
  const d = new Date(baseMs);
  d.setHours(h, m || 0, s || 0, 0);
  return d.getTime();
}

function addSeconds(ms, sec) {
  return ms + Math.round(sec * 1000);
}

// 把“墙钟 HH:MM(:SS)”落到离 anchorMs 最近、且不早于 anchorMs 的时刻
function resolveWallClock(wallClockMs, anchorMs) {
  const dayMs = 24 * HOUR_MS;
  let t = wallClockMs;
  while (t < anchorMs - dayMs) t += dayMs;
  return t;
}

/**
 * 计算整点：给定时刻前（含）最近的整点时间戳。
 */
function hourFloor(ms) {
  const d = new Date(ms);
  return d.getTime() - (d.getMinutes() * 60 + d.getSeconds()) * 1000 - d.getMilliseconds();
}

function hourCeil(ms) {
  const f = hourFloor(ms);
  return f + HOUR_MS;
}

/**
 * 距下一个整点的剩余秒数（服务端/本地统一使用，带毫秒小数）。
 */
function secondsToNextHour(nowMs) {
  const next = hourCeil(nowMs);
  return (next - nowMs) / 1000;
}

/**
 * 给一条“现在正在播/即将播”的条目，算预计结束时间。
 */
function previewSchedule(entries, startMs) {
  let cursor = startMs;
  return entries.map((e, idx) => {
    const durMs = Math.max(0, Math.round((e.plannedSec || 0) * 1000));
    const row = { ...e, index: idx, plannedStart: cursor, plannedEnd: cursor + durMs, plannedEndSec: Math.round(durMs / 1000) };
    cursor += durMs;
    return row;
  });
}

module.exports = {
  HOUR_MS,
  parseHms,
  hmsToSec,
  secToHms,
  durToLabel,
  atClock,
  addSeconds,
  resolveWallClock,
  hourFloor,
  hourCeil,
  secondsToNextHour,
  previewSchedule,
};
