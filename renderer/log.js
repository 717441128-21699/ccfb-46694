'use strict';

(() => {
  const UI = window.UI;
  const api = window.live;
  let state = null;
  let lastExportPath = '';
  const el = (id) => document.getElementById(id);

  function renderSummary() {
    const s = state.stats;
    el('logShowName').textContent = state.show.name;
    el('logShowTime').textContent = `${state.show.date} · ${state.show.startClock.slice(0, 5)}–${state.show.endClock.slice(0, 5)}`;
    el('sumPlanned').textContent = UI.dur(s.plannedSec);
    el('sumPlayed').textContent = `${s.played} / ${s.totalItems}`;
    el('sumActual').textContent = UI.dur(s.actualSec);
    const devEl = el('sumDev');
    devEl.textContent = (s.avgDeviationSec > 0 ? '+' : '') + s.avgDeviationSec + 's';
    devEl.style.color = s.avgDeviationSec > 5 ? 'var(--warn)' : s.avgDeviationSec < -5 ? 'var(--ok)' : '';
    const hard = state.rows.filter((r) => r.type === 'ad' || r.type === 'timeSignal');
    const hardDone = hard.filter((r) => r.status === 'done');
    const lateHard = hardDone.filter((r) => r.actualStart != null && r.actualStart > r.plannedStart + 2000);
    el('sumHard').textContent = `${hardDone.length} / ${hard.length}${lateHard.length ? ` · ${lateHard.length} 条压点` : ''}`;
    el('sumHard').style.color = lateHard.length ? 'var(--live)' : '';
  }

  function renderRows() {
    const rows = state.rows;
    el('logEmpty').style.display = rows.length ? 'none' : 'block';
    el('logRows').innerHTML = rows.map((r) => {
      const actualSec = r.actualStart != null && r.actualEnd != null ? Math.round((r.actualEnd - r.actualStart) / 1000) : null;
      const dev = actualSec != null ? actualSec - r.plannedSec : null;
      const statusText = { pending: '未播', live: '直播中', done: '已播', cut: '已撤' }[r.status];
      const cls = r.status === 'live' ? 'live' : r.status === 'done' ? 'done' : r.status === 'cut' ? 'cut' : '';
      const devCls = dev == null ? '' : dev > 0 ? 'neg' : dev < 0 ? 'pos' : '';
      const hardLate = (r.type === 'ad' || r.type === 'timeSignal') && r.actualStart != null && r.actualStart > r.plannedStart + 2000;
      return `
      <div class="log-row log-grid-cols">
        <div class="num" style="color:var(--text-faint)">${r.index + 1}</div>
        <div class="c-status"><span class="status-chip ${r.status}">${statusText}</span></div>
        <div class="c-title" title="${UI.esc(r.title)}">${hardLate ? '<span style="color:var(--live)">⚠ </span>' : ''}${UI.esc(r.title)}</div>
        <div>${UI.typeChip(r.type)}</div>
        <div class="num">${UI.hms(r.plannedStart)}</div>
        <div class="num">${r.actualStart != null ? UI.hms(r.actualStart) : '—'}</div>
        <div class="num">${r.actualEnd != null ? UI.hms(r.actualEnd) : r.status === 'live' ? UI.hms(Date.now()) : '—'}</div>
        <div class="num">${actualSec != null ? UI.dur(actualSec) : '—'}</div>
        <div class="num c-dev ${devCls}">${dev != null ? (dev > 0 ? '+' : '') + dev + 's' : '—'}</div>
        <div style="color:var(--hard);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${UI.esc(r.adClient || '')}</div>
        <div style="color:var(--text-faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${UI.esc(r.notes || '')}">${UI.esc(r.notes || '')}</div>
      </div>`;
    }).join('');
  }

  function renderEvents() {
    const log = state.show.log || [];
    const shown = log.slice(-80).reverse();
    if (!shown.length) {
      el('events').innerHTML = '<div class="event-line"><span class="e-t">—</span><span>暂无操作记录</span></div>';
      return;
    }
    el('events').innerHTML = shown.map((l) =>
      `<div class="event-line"><span class="e-t">${UI.esc(l.t || '')}</span><span>${UI.esc(l.text || '')}</span></div>`
    ).join('');
  }

  function renderAll() {
    if (!state) return;
    renderSummary();
    renderRows();
    renderEvents();
  }

  async function init() {
    const res = await api.getState();
    if (res && res.ok) state = res.state;
    renderAll();
    api.onState((s) => { state = s; renderAll(); });

    el('exportBtn').addEventListener('click', async () => {
      const r = await api.exportLog();
      if (!r.ok) { UI.toast(r.error, 'err'); return; }
      lastExportPath = r.path;
      UI.toast(`已导出：${r.fileName}`, 'ok');
    });
    el('revealBtn').addEventListener('click', async () => {
      if (!lastExportPath) {
        const r = await api.exportLog();
        if (!r.ok) { UI.toast(r.error, 'err'); return; }
        lastExportPath = r.path;
      }
      await api.revealLog(lastExportPath);
    });
  }

  init();
})();
