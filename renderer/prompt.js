'use strict';

(() => {
  const UI = window.UI;
  const api = window.live;

  let state = null;
  let clockOffset = 0;
  let currentEntryId = null;
  let currentBodyShown = '';
  let lastCutIds = new Set();
  let toastTimer = null;
  const el = (id) => document.getElementById(id);

  const now = () => Date.now() + clockOffset;

  function showToast(msg, ms) {
    const t = el('pToast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 3000);
  }

  /* ---------------- 撤稿检测 ---------------- */

  function checkCuts(s) {
    const cutNow = new Set(s.show.entries.filter((e) => e.status === 'cut').map((e) => e.id));
    const fresh = [];
    cutNow.forEach((id) => {
      if (!lastCutIds.has(id)) {
        const e = s.show.entries.find((x) => x.id === id);
        if (e) fresh.push(e);
      }
    });
    lastCutIds = cutNow;
    if (!fresh.length) return;
    // 当前稿件被撤 → 大字提示，导播会马上跳下一条
    const live = s.status.liveRow;
    const notice = el('pCutNotice');
    const cur = fresh.find((e) => e.id === currentEntryId);
    const msg = fresh.map((e) => `「${e.title}」`).join('、');
    if (cur || (live && fresh.every((e) => e.id !== live.id))) {
      notice.classList.add('show');
      el('pCutText').textContent = `${msg} 已撤稿${cur ? '（正在播的这条已被撤，请等导播跳转）' : ''}`;
      setTimeout(() => notice.classList.remove('show'), 6000);
    }
    if (cur) showToast('当前稿件已被导播撤下，请听导播口令', 5000);
  }

  /* ---------------- 渲染 ---------------- */

  function renderHeader(t) {
    const s = state;
    el('pShowName').textContent = s.show.name;
    el('pShowSub').textContent = `${s.show.startClock.slice(0, 5)}–${s.show.endClock.slice(0, 5)} · ${s.show.speech.name || '主持人'}`;

    const pill = el('pLivePill');
    const isLive = s.show.status === 'live';
    pill.className = 'p-live-pill' + (isLive ? '' : ' idle');
    pill.querySelector('.txt').textContent = isLive ? '直播中' : s.show.status === 'ended' ? '已结束' : '未开播';

    el('pClock').textContent = UI.hms(t);
    const toHour = Math.floor((s.status.hourMs - t) / 1000);
    const toSig = Math.floor((s.status.signalMs - t) / 1000);
    const hourEl = el('pHour');
    hourEl.textContent = UI.mmss(toHour);
    hourEl.className = 'v num' + (toHour < 300 ? ' warn' : '');
    const sigEl = el('pSignal');
    sigEl.textContent = UI.mmss(toSig);
    sigEl.className = 'v num' + (toSig < 30 ? ' bad' : toSig < 90 ? ' warn' : '');
  }

  function renderCurrent(t) {
    const s = state;
    const live = s.status.liveRow;

    if (!live) {
      const idle = s.show.status === 'ended' ? '节目已结束' : '等待开播';
      el('pTitle').textContent = idle;
      el('pType').textContent = '—';
      el('pType').style.color = '';
      el('pNo').textContent = '';
      el('pEmpty').style.display = 'flex';
      el('pEmptyBig').textContent = s.show.status === 'ended' ? '本档节目已结束' : '等待开播';
      el('pEmptySmall').textContent = s.show.status === 'ended' ? '感谢收听' : '导播开播后，这里显示当前稿件正文';
      el('pBody').innerHTML = '';
      currentBodyShown = '';
      el('pNote').style.display = 'none';
      el('pRemain').textContent = '--';
      setRing(0, 'idle');
      el('pPlanned').textContent = '—';
      el('pElapsed').textContent = '—';
      renderNext();
      renderFooter(t);
      return;
    }

    el('pEmpty').style.display = 'none';
    el('pType').textContent = UI.typeLabel(live.type);
    el('pType').style.color = UI.typeColor(live.type);
    el('pNo').textContent = `第 ${String(live.index + 1).padStart(2, '0')} / ${String(s.show.entries.length).padStart(2, '0')} 条`;
    el('pTitle').textContent = live.title;

    if (live.body && live.body !== currentBodyShown) {
      currentBodyShown = live.body;
      renderBody(live);
    } else if (!live.body) {
      currentBodyShown = '';
      el('pBody').innerHTML = `<span class="lead">${UI.esc(UI.typeLabel(live.type))}</span><span class="p-none-text">本条无需念稿</span>`;
    }

    el('pNote').style.display = live.notes ? 'block' : 'none';
    el('pNote').textContent = live.notes ? `导播备注：${live.notes}` : '';

    const elapsed = Math.max(0, Math.floor((t - live.plannedStart) / 1000));
    const remain = live.plannedSec - elapsed;
    const ring = el('pRing');
    ring.classList.toggle('over', remain < 0);
    ring.classList.toggle('warn', remain >= 0 && remain <= 10);
    el('pRemain').textContent = remain < 0 ? UI.mmss(remain) : String(Math.floor(remain));
    el('pRemainLab').textContent = remain < 0 ? '已超时' : '剩余秒';
    const pct = live.plannedSec > 0 ? Math.min(1, elapsed / live.plannedSec) : 1;
    setRing(pct, remain < 0 ? 'over' : remain <= 10 ? 'warn' : 'normal');

    el('pPlanned').textContent = UI.dur(live.plannedSec);
    el('pElapsed').textContent = UI.dur(elapsed);
    const nextRow = s.rows.find((r) => r.index > live.index && r.status === 'pending' && r.type !== 'cut');
    el('pNextSec').textContent = nextRow ? UI.dur(nextRow.plannedSec) : '—';

    renderNext();
    renderFooter(t);
  }

  function renderBody(live) {
    const wrap = el('pBody');
    const lead = `<span class="lead">${UI.esc(UI.typeLabel(live.type))}${live.adClient ? ' · ' + UI.esc(live.adClient) : ''}</span>`;
    const text = UI.esc(live.body).replace(/\n+/g, '<br/>');
    wrap.innerHTML = lead + text;
    const script = el('pScript');
    script.scrollTop = 0;
    script.classList.remove('scroll-flash');
    void script.offsetWidth;
    script.classList.add('scroll-flash');
  }

  const ARC_LEN = 276.46;
  function setRing(pct, mode) {
    const arc = el('pRingArc');
    arc.style.strokeDashoffset = String(ARC_LEN * (1 - Math.max(0, Math.min(1, pct))));
    arc.style.stroke = mode === 'over' ? '#ff5d6c' : mode === 'warn' ? '#ffca7a' : mode === 'idle' ? '#22303f' : '#45c2ff';
  }

  function renderNext() {
    const s = state;
    const live = s.status.liveRow;
    let startIdx = live ? live.index + 1 : s.rows.findIndex((r) => r.status === 'pending');
    const upcoming = [];
    for (let i = startIdx; i < s.rows.length; i += 1) {
      const r = s.rows[i];
      if (r.status === 'cut') continue;
      upcoming.push(r);
      if (upcoming.length >= 4) break;
    }
    if (!upcoming.length) {
      el('pNextTitle').textContent = '— 节目即将结束 —';
      el('pNextDur').textContent = '—';
      el('pUpcoming').innerHTML = '';
      return;
    }
    const first = upcoming[0];
    el('pNextTitle').textContent = `${UI.typeLabel(first.type)} · ${first.title}`;
    el('pNextDur').textContent = `计划 ${UI.dur(first.plannedSec)}`;
    el('pUpcoming').innerHTML = upcoming.slice(1).map((r) =>
      `<span class="up-item">${UI.esc(r.title)}</span>`
    ).join('');
  }

  function renderFooter(t) {
    const s = state;
    const live = s.status.liveRow;
    if (!live) {
      el('pProgBar').style.width = '0%';
      el('pBottomPlanned').textContent = '—';
      el('pBottomRest').textContent = '—';
      el('pBottomIdx').textContent = '—';
    } else {
      const elapsed = Math.max(0, (t - live.plannedStart) / 1000);
      const pct = live.plannedSec > 0 ? Math.min(100, (elapsed / live.plannedSec) * 100) : 100;
      const bar = el('pProgBar');
      bar.style.width = pct + '%';
      bar.classList.toggle('over', elapsed > live.plannedSec);
      el('pBottomPlanned').textContent = UI.dur(live.plannedSec);
      const restRows = s.rows.filter((r) => r.index > live.index && r.status !== 'cut');
      el('pBottomRest').textContent = UI.dur(restRows.reduce((a, r) => a + r.plannedSec, 0));
      el('pBottomIdx').textContent = `${live.index + 1} / ${s.show.entries.length}`;
    }
    const adMargin = s.status.adMarginSec;
    el('pAdMargin').textContent = adMargin == null ? '—' : UI.mmss(adMargin);
    el('pAdMargin').style.color = adMargin == null ? '' : adMargin < 0 ? '#ff7a88' : '#7fd8b8';
  }

  /* ---------------- 主循环 ---------------- */

  function tick() {
    if (!state) return;
    const t = now();
    renderHeader(t);
    renderCurrent(t);
  }

  function renderAll() {
    if (!state) return;
    clockOffset = state.serverNow - Date.now();
    renderHeader(now());
    renderCurrent(now());
    checkCuts(state);
  }

  async function init() {
    const res = await api.getState();
    if (res && res.ok) state = res.state;
    lastCutIds = new Set((state ? state.show.entries : []).filter((e) => e.status === 'cut').map((e) => e.id));
    renderAll();
    api.onState((s) => { state = s; renderAll(); });
    setInterval(tick, 200);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'f' || e.key === 'F') {
      api.setFullscreen(true);
    }
    if (e.key === 'Escape') {
      api.setFullscreen(false);
    }
  });

  init();
})();
