'use strict';

const crypto = require('crypto');

function uid(prefix) {
  return (prefix || 'id') + '_' + crypto.randomBytes(6).toString('hex');
}

function deepClone(v) {
  return JSON.parse(JSON.stringify(v));
}

function nowHms(d) {
  const t = d ? new Date(d) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
}

function dateKey(d) {
  const t = d ? new Date(d) : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

module.exports = { uid, deepClone, nowHms, dateKey };
