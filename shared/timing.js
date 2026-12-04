'use strict';

const { DEFAULT_SETTINGS, typeInfo } = require('./constants');

// 中文“字数”：汉字、全角标点各算 1；连续的数字/字母串算 1 个单位（播音时按一个词读）。
// “中国”=2；"ABC"=1；“2026年12月5日”=6（3 个汉字 + 3 个数字串）。
function countChars(text) {
  if (!text) return 0;
  const s = String(text).replace(/[\s　]+/g, '');
  const cjk = s.match(/[㐀-鿿豈-﫿]/g);
  const other = s
    .replace(/[㐀-鿿豈-﫿]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return (cjk ? cjk.length : 0) + other.length;
}

function clampNumber(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function normalizeSpeech(speech) {
  const s = speech || {};
  return {
    name: typeof s.name === 'string' && s.name ? s.name : '',
    charsPerMinute: clampNumber(s.charsPerMinute, 60, 400, 240),
    rateMultiplier: clampNumber(s.rateMultiplier, 0.5, 2, 1),
  };
}

/**
 * 按主持人语速估算“读稿”时长；非稿件类返回该类型的默认时长。
 * 返回 { sec, reason: 'text' | 'type-default', chars }
 */
function estimateItemSec(item, speech, settings) {
  if (!item) return { sec: 0, reason: 'type-default', chars: 0 };
  const info = typeInfo(item.type);
  if (!info.text) {
    return { sec: info.defaultSec, reason: 'type-default', chars: 0 };
  }
  const sp = normalizeSpeech(speech);
  const chars = countChars(item.body);
  if (chars === 0) return { sec: 0, reason: 'text', chars: 0 };
  const pad = clampNumber((settings || DEFAULT_SETTINGS).readPadSec, 0, 30, 1);
  const effective = sp.charsPerMinute * sp.rateMultiplier;
  return { sec: Math.max(1, Math.ceil((chars / effective) * 60 + pad)), reason: 'text', chars };
}

/**
 * 条目计划时长（秒）：
 * 导播手填 manualSec 优先，否则读稿类按语速估算，非读稿类用类型默认。
 */
function plannedSecOf(item, speech, settings) {
  if (!item) return 0;
  if (item.manualSec != null && Number.isFinite(Number(item.manualSec))) {
    const n = Math.round(Number(item.manualSec));
    if (n >= 0) return n;
  }
  return estimateItemSec(item, speech, settings).sec;
}

module.exports = { countChars, normalizeSpeech, estimateItemSec, plannedSecOf, clampNumber };
