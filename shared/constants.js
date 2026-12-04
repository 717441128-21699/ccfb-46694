'use strict';

const TYPES = {
  intro:      { label: '片头',     tone: 'gray',   text: false, defaultSec: 15, cuttable: true,  priority: 1 },
  talk:       { label: '口播',     tone: 'blue',   text: true,  defaultSec: 30, cuttable: true,  priority: 3 },
  news:       { label: '新闻稿',   tone: 'green',  text: true,  defaultSec: 60, cuttable: true,  priority: 2 },
  weather:    { label: '天气',     tone: 'cyan',   text: true,  defaultSec: 30, cuttable: true,  priority: 2 },
  ad:         { label: '广告',     tone: 'amber',  text: false, defaultSec: 20, cuttable: false, priority: 5 },
  jingle:     { label: '片花',     tone: 'purple', text: false, defaultSec: 10, cuttable: true,  priority: 1 },
  music:      { label: '歌曲',     tone: 'violet', text: false, defaultSec: 120, cuttable: true,  priority: 1 },
  feature:    { label: '专题录音', tone: 'teal',   text: false, defaultSec: 300, cuttable: true,  priority: 2 },
  filler:     { label: '垫乐',     tone: 'slate',  text: false, defaultSec: 15, cuttable: true,  priority: 1 },
  timeSignal: { label: '整点报时', tone: 'red',    text: false, defaultSec: 10, cuttable: false, priority: 5 },
  outro:      { label: '结束语',   tone: 'gray',   text: true,  defaultSec: 20, cuttable: true,  priority: 3 },
};

// 可以作为“一段节目”，用来隔开同一广告客户的两条广告
const PROGRAM_TYPES = new Set(['talk', 'news', 'weather', 'music', 'feature', 'outro']);

// 硬时间条目：整点和广告，不能在编辑中挪动 / 撤稿
const HARD_TYPES = new Set(['timeSignal', 'ad']);

const DEFAULT_SETTINGS = {
  readPadSec: 1,            // 每条口播/新闻开口、收口的固定余量（秒）
  fillerSec: 15,            // 歌曲接广告时垫乐默认时长
  safetySec: 30,            // 距整点安全余量（用于提示）
  minAdSeparatorSec: 30,    // 同一广告客户两条广告之间至少要隔多少秒节目
  maxCutSuggestions: 4,
};

function typeInfo(type) {
  return TYPES[type] || { label: type, tone: 'gray', text: false, defaultSec: 10, cuttable: false, priority: 5 };
}

function isTextType(type) {
  return typeInfo(type).text;
}

function isHardItem(item) {
  return !!item && (HARD_TYPES.has(item.type) || item.locked === true);
}

function isCuttable(item) {
  if (!item || isHardItem(item)) return false;
  return item.cuttable !== false && typeInfo(item.type).cuttable;
}

module.exports = {
  TYPES,
  PROGRAM_TYPES,
  HARD_TYPES,
  DEFAULT_SETTINGS,
  typeInfo,
  isTextType,
  isHardItem,
  isCuttable,
};
