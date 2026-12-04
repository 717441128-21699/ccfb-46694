'use strict';

/* 渲染进程共用小工具（纯浏览器代码，不依赖 Node） */

window.UI = (() => {
  const TEMPLATE_TYPES = [
    'intro', 'talk', 'news', 'weather', 'ad', 'jingle', 'music', 'feature', 'filler', 'timeSignal', 'outro',
  ];

  const TYPE_LABEL = {
    intro: '片头', talk: '口播', news: '新闻稿', weather: '天气',
    ad: '广告', jingle: '片花', music: '歌曲', feature: '专题录音',
    filler: '垫乐', timeSignal: '整点报时', outro: '结束语',
  };

  const TYPE_VAR = {
    intro: '--t-intro', talk: '--t-talk', news: '--t-news', weather: '--t-weather',
    ad: '--t-ad', jingle: '--t-jingle', music: '--t-music', feature: '--t-feature',
    filler: '--t-filler', timeSignal: '--t-signal', outro: '--t-outro',
  };

  const HARD_TYPES = new Set(['ad', 'timeSignal']);
  const TEXT_TYPES = new Set(['talk', 'news', 'weather', 'outro']);

  function hms(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function hm(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function pad2(n) { return String(n).padStart(2, '0'); }

  // 秒 → 00:00（分:秒），超过一小时显示 1:00:00
  function mmss(sec) {
    if (sec == null || !Number.isFinite(sec)) return '--:--';
    const neg = sec < 0;
    let t = Math.abs(Math.round(sec));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    const body = h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
    return (neg ? '-' : '') + body;
  }

  // 秒 → “分'秒” 中文短标签
  function dur(sec) {
    if (sec == null || !Number.isFinite(sec)) return '—';
    const neg = sec < 0;
    let t = Math.abs(Math.round(sec));
    let str;
    if (t < 60) str = `${t}秒`;
    else if (t < 3600) str = t % 60 ? `${Math.floor(t / 60)}分${t % 60}秒` : `${Math.floor(t / 60)}分`;
    else str = `${Math.floor(t / 3600)}时${Math.floor((t % 3600) / 60)}分`;
    return (neg ? '-' : '') + str;
  }

  function typeLabel(type) { return TYPE_LABEL[type] || type; }
  function typeColor(type) { return `var(${TYPE_VAR[type] || '--t-intro'})`; }
  function isHard(row) { return HARD_TYPES.has(row.type) || row.locked === true; }
  function isText(type) { return TEXT_TYPES.has(type); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function countChars(text) {
    if (!text) return 0;
    const s = String(text).replace(/[\s　]+/g, '');
    const cjk = s.match(/[㐀-鿿豈-﫿]/g);
    const other = s.replace(/[㐀-鿿豈-﫿]/g, ' ').split(/\s+/).filter(Boolean);
    return (cjk ? cjk.length : 0) + other.length;
  }

  function toast(msg, kind) {
    let stack = document.querySelector('.toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity 0.25s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 260);
    }, kind === 'err' ? 4200 : 2600);
  }

  function typeDot(type) {
    return `<span class="type-dot" style="background:${typeColor(type)}"></span>`;
  }

  function typeChip(type) {
    return `<span class="type-chip">${typeDot(type)}${esc(typeLabel(type))}</span>`;
  }

  return {
    TEMPLATE_TYPES, TYPE_LABEL, TYPE_VAR,
    hms, hm, mmss, dur, typeLabel, typeColor, isHard, isText, esc, countChars, toast, typeDot, typeChip,
  };
})();
