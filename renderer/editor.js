'use strict';

(() => {
  const UI = window.UI;
  const api = window.live;

  let state = null;
  let clockOffset = 0;          // serverNow - performance-ish Date.now()
  let selectedId = null;
  let dragId = null;
  let drawerDirty = false;
  let localTickTimer = null;
  let lastLiveId = null;
  let lastLiveTitle = null;

  const el = (id) => document.getElementById(id);

  /* ================= 时钟 ================= */

  function now() { return Date.now() + clockOffset; }

  function applyClockOffset(serverNow) {
    clockOffset = serverNow - Date.now();
  }

  function tickClocks() {
    if (!state) return;
    const t = now();
    el('clockNow').textContent = UI.hms(t);
    const st = state.status;
    const toHour = Math.max(0, Math.floor((st.hourMs - t) / 1000));
    el('clockHour').textContent = UI.mmss(toHour);
    const toSig = Math.floor((st.signalMs - t) / 1000);
    const sigEl = el('clockSignal');
    sigEl.textContent = UI.mmss(toSig);
    sigEl.style.color = toSig < 60 ? 'var(--live)' : toSig < 180 ? 'var(--warn)' : '';
    tickStatusStrip(t);
  }

  function tickStatusStrip(t) {
    const st = state.status;
    const live = st.liveRow;
    if (!live) {
      el('stCurrent').textContent = state.show.status === 'draft' ? '未开播' : '已结束';
      el('stCurrentSub').textContent = state.show.status === 'draft' ? '按“开播”开始计时' : '本档节目已结束';
      el('stRemain').textContent = '--:--';
      el('stRemainSub').textContent = '计划 —';
    } else {
      el('stCurrent').textContent = live.title;
      el('stCurrentSub').textContent = `${UI.typeLabel(live.type)} · 计划 ${UI.dur(live.plannedSec)}`;
      const remain = live.plannedSec - (t - live.plannedStart) / 1000;
      const remainEl = el('stRemain');
      remainEl.textContent = UI.mmss(remain);
      remainEl.className = 'st-value num ' + (remain < 0 ? 'bad' : remain < 10 ? 'warn' : '');
      el('stRemainSub').textContent = remain < 0
        ? `已超时 ${UI.dur(-remain)}`
        : `计划 ${UI.dur(live.plannedSec)} · 已播 ${UI.dur(Math.max(0, (t - live.plannedStart) / 1000))}`;
    }

    const margin = st.contentMarginSec;
    const marginEl = el('stMargin');
    if (margin == null) {
      marginEl.textContent = '--:--';
      marginEl.className = 'st-value num';
    } else {
      marginEl.textContent = UI.mmss(margin);
      marginEl.className = 'st-value num ' + (margin < 0 ? 'bad' : margin < 30 ? 'warn' : 'ok');
    }
    const sigGap = st.sigGapSec;
    el('stMarginSub').textContent = st.adMarginSec == null
      ? (sigGap != null ? `报时前空档 ${UI.mmss(sigGap)}` : '广告余量 —')
      : `广告余量 ${UI.mmss(st.adMarginSec)}${st.adMarginSec < 0 ? '（会压报时）' : ''}`;

    const banner = el('overshootBanner');
    const def = state.suggestions.deficitSec || 0;
    if (def > 0) {
      banner.classList.add('show');
      const parts = [];
      parts.push(`按现在的进度，报时前会超出 ${UI.dur(def)}`);
      if (state.suggestions.buffer) parts.push(`压缩配平垫乐可救回 ${UI.dur(state.suggestions.buffer.absorbSec)}`);
      if (state.suggestions.cuts.length) parts.push(`还需撤 ${state.suggestions.cuts.length} 条（合计 ${UI.dur(state.suggestions.cuts.reduce((a, c) => a + c.sec, 0))}）`);
      el('overshootText').textContent = parts.join('；');
      el('overshootFix').style.display = '';
    } else {
      banner.classList.remove('show');
    }
  }

  /* ================= 渲染：顶部 ================= */

  function statusPill() {
    const pill = el('showStatus');
    const s = state.show.status;
    pill.className = 'show-status-pill' + (s === 'live' ? ' live' : s === 'ended' ? ' ended' : '');
    pill.querySelector('.dot').style.background = s === 'live' ? 'var(--live)' : s === 'ended' ? 'var(--text-faint)' : 'var(--accent)';
    pill.querySelector('.txt').textContent = s === 'live' ? '直播中' : s === 'ended' ? '已结束' : '草稿';
  }

  function renderTop() {
    const sel = el('showSelect');
    sel.innerHTML = state.shows.map((s) => {
      const tag = s.status === 'live' ? ' [直播中]' : s.status === 'ended' ? ' [已结束]' : '';
      return `<option value="${UI.esc(s.id)}" ${s.id === state.activeShowId ? 'selected' : ''}>${UI.esc(s.name)} ${UI.esc(s.startClock.slice(0, 5))}-${UI.esc(s.endClock.slice(0, 5))}${tag}</option>`;
    }).join('');
    statusPill();

    const live = state.show.status === 'live';
    el('startBtn').style.display = live ? 'none' : '';
    el('startBtn').disabled = state.show.status === 'ended';
    el('startBtn').textContent = state.show.status === 'ended' ? '已结束' : '开播';
    el('nextBtn').disabled = !live;
    el('endBtn').style.display = live ? '' : 'none';
  }

  /* ================= 渲染：表格 ================= */

  function rowPlanTime(r) {
    if (r.status === 'done' && r.actualStart != null) {
      return `${UI.hms(r.actualStart)}<span class="t-dur">实际 ${r.actualEnd ? UI.hms(r.actualEnd) : '…'}</span>`;
    }
    if (r.status === 'live') {
      return `${UI.hms(r.plannedStart)}<span class="t-dur">实际开始</span>`;
    }
    if (r.status === 'cut') return `<span class="t-dur">已撤</span>`;
    return `${UI.hms(r.plannedStart)}<span class="t-dur">→ ${UI.hms(r.plannedEnd)}</span>`;
  }

  function rowDeviation(r) {
    if (r.actualStart == null) return { text: '—', cls: '' };
    const end = r.actualEnd != null ? r.actualEnd : now();
    const actual = Math.round((end - r.actualStart) / 1000);
    const dev = actual - r.plannedSec;
    return {
      text: `${UI.dur(actual)} (${dev > 0 ? '+' : ''}${dev}s)`,
      cls: dev > 10 ? 'dev-bad' : dev > 3 ? 'dev-warn' : '',
    };
  }

  function renderRows() {
    const rows = state.rows;
    const container = el('rows');
    el('rowsEmpty').style.display = rows.length ? 'none' : 'block';
    el('entryCount').textContent = `${rows.length} 条`;
    const total = rows.reduce((a, r) => a + (r.status === 'cut' ? 0 : r.plannedSec), 0);
    el('totalDur').textContent = `总长 ${UI.dur(total)}`;
    const sig = rows.find((r) => r.type === 'timeSignal' && r.status !== 'cut');
    if (sig) {
      const prevEnds = rows
        .filter((x) => x.index < sig.index && x.status !== 'cut')
        .map((x) => x.plannedEnd);
      const lastEnd = prevEnds.length ? Math.max(...prevEnds) : sig.plannedStart;
      const gap = Math.round((sig.plannedStart - lastEnd) / 1000);
      el('totalDur').textContent += gap ? ` · 报时前空档 ${UI.dur(gap)}` : ' · 报时前正好';
    }

    container.innerHTML = rows.map((r) => {
      const selected = r.id === selectedId;
      const hard = UI.isHard(r);
      const canMove = !hard && r.status === 'pending';
      const canCut = r.type !== 'ad' && r.type !== 'timeSignal' && r.status === 'pending';
      const dev = rowDeviation(r);
      const statusText = { pending: '未播', live: '直播中', done: '已播', cut: '已撤' }[r.status];
      const meta = [];
      meta.push(UI.typeChip(r.type));
      if (r.adClient) meta.push(`<span class="badge" style="background:rgba(255,180,84,.12);color:#ffb454">客户 ${UI.esc(r.adClient)}</span>`);
      if (r.buffer) meta.push('<span class="badge">自动配平</span>');
      if (r.hardAt && r.type === 'timeSignal') meta.push(`<span class="badge" style="background:rgba(255,93,108,.14);color:#ff8d99">硬点 ${UI.esc(r.hardAt)}</span>`);
      if (r.body) meta.push(`<span>${UI.countChars(r.body)} 字</span>`);
      if (r.notes) meta.push(`<span class="note">备注：${UI.esc(r.notes)}</span>`);

      const ops = [];
      if (canCut) ops.push(`<button class="btn" data-op="cut" data-id="${r.id}" title="撤稿">撤稿</button>`);
      if (r.status === 'cut') ops.push(`<button class="btn" data-op="restore" data-id="${r.id}">恢复</button>`);
      if (canMove) ops.push(`<button class="btn icon" data-op="up" data-id="${r.id}" title="上移">↑</button>`);
      if (canMove) ops.push(`<button class="btn icon" data-op="down" data-id="${r.id}" title="下移">↓</button>`);
      if (r.status === 'pending' && state.show.status === 'live') ops.push(`<button class="btn" data-op="jump" data-id="${r.id}" title="跳到这条">跳播</button>`);

      return `
      <div class="row grid-cols ${r.status} ${selected ? 'selected' : ''}" data-id="${r.id}" data-index="${r.index}" draggable="${canMove}">
        <div class="r-idx">
          ${r.status === 'live' ? '<span class="live-mark">播</span>' : r.status === 'done' ? '<span class="done-mark">✓</span>' : r.status === 'cut' ? '<span class="cut-mark">✕</span>' : `<span class="num">${String(r.index + 1).padStart(2, '0')}</span>`}
          ${canMove ? '<span class="drag-handle" title="拖动排序">⋮⋮</span>' : ''}
        </div>
        <div class="r-time num">${rowPlanTime(r)}</div>
        <div class="r-hard">${hard ? `<span class="lock" title="硬时间点，不可移动">${r.type === 'timeSignal' ? '⏱' : '🔒'}</span>` : ''}</div>
        <div class="r-main">
          <div class="r-title">${UI.esc(r.title)}</div>
          <div class="r-meta">${meta.join('')}</div>
        </div>
        <div class="r-sec num">${UI.dur(r.plannedSec)}</div>
        <div class="r-sec num ${dev.cls}">${dev.text}</div>
        <div class="r-num num">${r.status === 'cut' ? '—' : UI.hms(r.plannedEnd)}</div>
        <div class="r-status"><span class="status-chip ${r.status}">${statusText}</span></div>
        <div class="r-ops">${ops.join('')}</div>
        <div class="row-insert-hint">松开以插入到此位置</div>
      </div>`;
    }).join('');

    bindRowEvents();
  }

  function bindRowEvents() {
    const rows = el('rows');
    rows.querySelectorAll('.row').forEach((rowEl) => {
      rowEl.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        selectEntry(rowEl.dataset.id);
      });
      rowEl.querySelectorAll('button[data-op]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          handleRowOp(btn.dataset.op, btn.dataset.id);
        });
      });

      rowEl.addEventListener('dragstart', (e) => {
        if (rowEl.getAttribute('draggable') !== 'true') { e.preventDefault(); return; }
        dragId = rowEl.dataset.id;
        rowEl.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', dragId); } catch (err) { /* ignore */ }
      });
      rowEl.addEventListener('dragend', () => {
        rowEl.classList.remove('dragging');
        dragId = null;
        rows.querySelectorAll('.row').forEach((x) => x.classList.remove('drag-over-top', 'drag-over-bottom'));
      });
      rowEl.addEventListener('dragover', (e) => {
        if (!dragId || dragId === rowEl.dataset.id) return;
        e.preventDefault();
        const rect = rowEl.getBoundingClientRect();
        const after = e.clientY - rect.top > rect.height / 2;
        rows.querySelectorAll('.row').forEach((x) => x.classList.remove('drag-over-top', 'drag-over-bottom'));
        rowEl.classList.add(after ? 'drag-over-bottom' : 'drag-over-top');
        e.dataTransfer.dropEffect = 'move';
      });
      rowEl.addEventListener('dragleave', () => rowEl.classList.remove('drag-over-top', 'drag-over-bottom'));
      rowEl.addEventListener('drop', async (e) => {
        e.preventDefault();
        if (!dragId || dragId === rowEl.dataset.id) return;
        const rect = rowEl.getBoundingClientRect();
        const after = e.clientY - rect.top > rect.height / 2;
        const targetIndex = Number(rowEl.dataset.index) + (after ? 1 : 0);
        await doMove(dragId, targetIndex);
      });
    });
  }

  async function handleRowOp(op, id) {
    const row = state.rows.find((r) => r.id === id);
    if (!row) return;
    if (op === 'cut') {
      openCutModal(row);
    } else if (op === 'restore') {
      await api.restoreEntry(id);
    } else if (op === 'up') {
      await doMove(id, row.index - 1);
    } else if (op === 'down') {
      await doMove(id, row.index + 1);
    } else if (op === 'jump') {
      const res = await api.jumpTo(id, true);
      if (!res.ok) UI.toast(res.error, 'err');
      else UI.toast(`已跳到「${row.title}」`);
    }
  }

  async function doMove(id, toIndex) {
    const res = await api.moveEntry(id, toIndex);
    if (!res.ok) UI.toast(res.error, 'err');
    else selectEntry(id, false);
  }

  async function startLive(opts) {
    const res = await api.startLive(opts);
    if (!res.ok) { UI.toast(res.error, 'err'); return; }
    UI.toast('已开播，按真实时间往下走', 'ok');
    renderAll();
  }

  /* ================= 编辑抽屉 ================= */

  function selectEntry(id, scrollTo) {
    selectedId = id;
    drawerDirty = false;
    renderRows();
    renderDrawer();
    if (scrollTo) {
      const rowEl = el('rows').querySelector(`.row[data-id="${id}"]`);
      if (rowEl) rowEl.scrollIntoView({ block: 'nearest' });
    }
  }

  function selectedEntry() {
    if (!state) return null;
    return state.show.entries.find((e) => e.id === selectedId) || null;
  }

  function renderDrawer() {
    const drawer = el('drawer');
    const entry = selectedEntry();
    if (!entry) { drawer.classList.remove('open'); return; }
    drawer.classList.add('open');

    el('typeChips').innerHTML = UI.TEMPLATE_TYPES.map((t) =>
      `<button class="chip-btn ${entry.type === t ? 'active' : ''}" data-type="${t}">${UI.typeDot(t)}${UI.typeLabel(t)}</button>`
    ).join('');
    el('typeChips').querySelectorAll('.chip-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const t = btn.dataset.type;
        if (t === entry.type) return;
        const res = await api.updateEntry(entry.id, { type: t });
        if (!res.ok) { UI.toast(res.error, 'err'); return; }
        UI.toast('已更改条目类型', 'ok');
        renderDrawer();
      });
    });

    el('edTitle').value = entry.title || '';
    el('edBody').value = entry.body || '';
    el('edSec').value = entry.manualSec == null ? '' : entry.manualSec;
    el('edAdClient').value = entry.adClient || '';
    el('edHardAt').value = entry.hardAt || '';
    el('edNotes').value = entry.notes || '';
    el('edSecLabel').textContent = entry.type === 'timeSignal' || !UI.isText(entry.type)
      ? '计划时长（秒，留空 = 按类型默认）'
      : '计划时长（秒，留空 = 按语速自动计算）';

    const hard = UI.isHard(entry);
    el('edAdClient').disabled = entry.type !== 'ad';
    el('edHardAt').disabled = entry.type !== 'timeSignal';
    el('edCut').style.display = entry.status === 'cut' ? 'none' : '';
    el('edRestore').style.display = entry.status === 'cut' ? '' : 'none';
    el('edCut').disabled = hard || entry.status !== 'pending';
    el('edDelete').disabled = hard || entry.status === 'live' || entry.status === 'done';
    el('edHint').textContent = hard
      ? '整点报时和广告是硬时间点：可以改标题/正文，但不能挪动、撤稿或删除，报时/广告块必须准时开始。'
      : entry.status === 'live' ? '正在播出：可以临时改正文，提词屏会立刻更新。' : '';

    updateEstimate();
  }

  function updateEstimate() {
    const entry = selectedEntry();
    if (!entry) return;
    const speech = state.show.speech;
    const chars = UI.countChars(entry.body);
    const manual = Number(el('edSec').value);
    let sec;
    let calc;
    if (el('edSec').value !== '' && Number.isFinite(manual) && manual >= 0) {
      sec = Math.round(manual);
      calc = `手动指定 <b>${sec}</b> 秒（不再是自动估算）`;
    } else if (UI.isText(entry.type)) {
      const eff = speech.charsPerMinute * speech.rateMultiplier;
      sec = chars ? Math.max(1, Math.ceil((chars / eff) * 60 + 1)) : 0;
      calc = `正文 <b>${chars}</b> 字 ÷ 语速 <b>${Math.round(eff)}</b> 字/分 + 1 秒缓冲 = <b>${sec}</b> 秒（${UI.dur(sec)}）`;
    } else {
      sec = entry.type === 'timeSignal' ? 10 : 0;
      sec = sec || 0;
      calc = '非读稿条目按固定时长；可在左侧填写秒数';
    }
    if (sec === 0 && !UI.isText(entry.type)) {
      calc += '（当前为 0 秒，请填写或选择类型默认）';
    }
    el('estSec').textContent = `${sec}s`;
    el('estCalc').innerHTML = calc;
  }

  async function saveDrawer() {
    const entry = selectedEntry();
    if (!entry) return;
    const manualRaw = el('edSec').value.trim();
    const patch = {
      title: el('edTitle').value.trim() || entry.title,
      body: el('edBody').value,
      notes: el('edNotes').value,
      adClient: entry.type === 'ad' ? el('edAdClient').value.trim() : entry.adClient,
      manualSec: manualRaw === '' ? null : Number(manualRaw),
    };
    if (entry.type === 'timeSignal') patch.hardAt = el('edHardAt').value.trim() || entry.hardAt;
    const res = await api.updateEntry(entry.id, patch);
    if (!res.ok) UI.toast(res.error, 'err');
    else {
      drawerDirty = false;
      UI.toast('已保存，提词屏同步更新', 'ok');
    }
    renderDrawer();
  }

  /* ================= 右侧：校验 / 建议 / 广告 ================= */

  function renderIssues() {
    const issues = state.issues || [];
    el('issueCount').textContent = issues.length ? `${issues.length} 条` : '通过';
    el('issueCount').style.color = issues.some((i) => i.level === 'error') ? 'var(--live)' : issues.length ? 'var(--warn)' : 'var(--ok)';
    if (!issues.length) {
      el('issues').innerHTML = '<div class="issue ok-quiet">✓ 串联单符合硬点、广告间隔与垫乐规则</div>';
      return;
    }
    el('issues').innerHTML = issues.map((i) => `
      <div class="issue ${i.level}">
        <span class="i-tag">${i.level === 'error' ? '必须' : '建议'}</span>
        <div class="i-body">
          <div class="msg">${UI.esc(i.message)}</div>
          ${i.entryId ? `<button class="btn sm ghost" data-focus="${i.entryId}">定位到这条</button>` : ''}
        </div>
      </div>`).join('');
    el('issues').querySelectorAll('[data-focus]').forEach((b) => {
      b.addEventListener('click', () => selectEntry(b.dataset.focus, true));
    });
  }

  function renderSuggest() {
    const s = state.suggestions;
    const badge = el('suggestBadge');
    const gap = state.status.contentMarginSec;
    if (!s.deficitSec) {
      badge.textContent = '无赤字';
      badge.style.color = 'var(--ok)';
      let html = '<div class="issue ok-quiet">按当前进度，能在报时前播完全部内容</div>';
      // 有富余空档时给出“拉长垫乐填满”的操作（否则报时前会空场）
      if (gap != null && gap > 0 && state.show.status !== 'ended') {
        html += `
          <div class="suggest-row buffer-row">
            <div class="s-main">
              <div class="s-title">报时前还有 ${UI.dur(gap)} 空档</div>
              <div class="s-sub">把配平垫乐拉长，正好接到整点报时</div>
            </div>
            <div class="s-sec num">${UI.dur(gap)}</div>
            <button class="btn sm primary" data-buffer-delta="${gap}">填满</button>
          </div>`;
      }
      el('suggest').innerHTML = html;
      bindBufferButtons();
      return;
    }
    badge.textContent = `超出 ${UI.dur(s.deficitSec)}`;
    badge.style.color = 'var(--live)';
    const parts = [];
    if (s.buffer) {
      parts.push(`
        <div class="suggest-row buffer-row">
          <div class="s-main">
            <div class="s-title">压缩「${UI.esc(s.buffer.title)}」</div>
            <div class="s-sub">不动稿件，直接把配平垫乐缩短 ${UI.dur(s.buffer.absorbSec)}</div>
          </div>
          <div class="s-sec num">${UI.dur(s.buffer.absorbSec)}</div>
          <button class="btn sm primary" data-buffer-delta="${-s.buffer.absorbSec}">执行</button>
        </div>`);
    }
    if (s.cuts.length) {
      parts.push(`<div class="suggest-head"><span class="num deficit">${UI.dur(s.needAfterBuffer)}</span><span class="desc">${s.buffer ? '压缩垫乐后仍需' : '仍需'}撤稿补足（合计 ${UI.dur(s.cuts.reduce((a, c) => a + c.sec, 0))}）</span></div>`);
      parts.push(s.cuts.map((c) => `
        <div class="suggest-row">
          <div class="s-main">
            <div class="s-title">${UI.esc(c.title)}</div>
            <div class="s-sub">${UI.typeLabel(c.type)} · 优先级 ${c.priority}（数字越大越该留）</div>
          </div>
          <div class="s-sec num">${UI.dur(c.sec)}</div>
          <button class="btn sm danger" data-cut="${c.id}">撤稿</button>
        </div>`).join(''));
    }
    el('suggest').innerHTML = parts.join('');
    bindBufferButtons();
    el('suggest').querySelectorAll('[data-cut]').forEach((b) => {
      b.addEventListener('click', async () => {
        const row = state.rows.find((r) => r.id === b.dataset.cut);
        openCutModal(row, true);
      });
    });
  }

  function bindBufferButtons() {
    el('suggest').querySelectorAll('[data-buffer-delta]').forEach((b) => {
      b.addEventListener('click', async () => {
        const delta = Number(b.dataset.bufferDelta);
        const res = await api.adjustBuffer(delta);
        if (!res.ok) UI.toast(res.error, 'err');
        else UI.toast(delta > 0 ? `已把垫乐拉长 ${UI.dur(delta)}` : `已把垫乐缩短 ${UI.dur(-delta)}`, 'ok');
      });
    });
  }

  function renderAds() {
    const rows = state.rows.filter((r) => r.type === 'ad' && r.status !== 'cut');
    const badge = el('adBadge');
    if (!rows.length) {
      badge.textContent = '无广告';
      el('ads').innerHTML = '<div class="issue ok-quiet">本档节目没有广告条目</div>';
      return;
    }
    const sig = state.rows.find((r) => r.type === 'timeSignal' && r.status !== 'cut');
    const margin = state.status.adMarginSec;
    badge.textContent = margin == null ? '—' : margin < 0 ? `压报时 ${UI.dur(-margin)}` : `余量 ${UI.dur(margin)}`;
    badge.style.color = margin == null ? '' : margin < 0 ? 'var(--live)' : 'var(--ok)';

    const lines = [];
    let prev = null;
    rows.forEach((r) => {
      if (prev && prev.adClient === r.adClient) {
        lines.push(`<div class="ad-sep" style="color:var(--live)">⚠ 同一客户「${UI.esc(r.adClient)}」紧接两条广告</div>`);
      }
      const durSec = r.plannedSec;
      lines.push(`<div class="ad-row">
        <span class="a-time num">${UI.hms(r.plannedStart)}</span>
        <span class="a-client">${UI.esc(r.adClient || '未标客户')}</span>
        <span class="a-title">${UI.esc(r.title)}</span>
        <span class="a-time num">${durSec}s</span>
      </div>`);
      prev = r;
    });
    // 各广告块结束时间与报时
    if (sig) {
      const lastEnd = Math.max(...rows.map((r) => (r.status === 'live' ? Math.max(r.plannedEnd, now()) : r.plannedEnd)));
      lines.push(`<div class="ad-sep">广告块结束 ${UI.hms(lastEnd)} · 报时 ${UI.hms(sig.plannedStart)} ${lastEnd <= sig.plannedStart ? '✓ 卡在报时前' : '✕ 会压报时'}</div>`);
    }
    el('ads').innerHTML = lines.join('');
  }

  function renderSpeech() {
    const sp = state.show.speech;
    el('speechCpm').value = sp.charsPerMinute;
    el('speechRate').value = sp.rateMultiplier;
    el('speechPreview').innerHTML = `主持人 <b style="color:var(--text)">${UI.esc(sp.name || '未署名')}</b> · 有效语速 <b style="color:var(--text)">${Math.round(sp.charsPerMinute * sp.rateMultiplier)}</b> 字/分钟`;
  }

  function renderQuickAdd() {
    const disabledTypes = new Set();
    if (state.show.entries.some((e) => e.type === 'timeSignal')) disabledTypes.add('timeSignal');
    el('quickAdd').innerHTML = UI.TEMPLATE_TYPES.map((t) =>
      `<button class="qa-btn" data-add="${t}" ${disabledTypes.has(t) ? 'disabled' : ''}>${UI.typeDot(t)}${UI.typeLabel(t)}</button>`
    ).join('');
    el('quickAdd').querySelectorAll('[data-add]').forEach((b) => {
      b.addEventListener('click', () => openInsertModal(b.dataset.add));
    });
  }

  /* ================= 模态框 ================= */

  function openModal(html, onReady) {
    const root = el('modalRoot');
    root.innerHTML = `<div class="modal-backdrop"><div class="modal">${html}</div></div>`;
    const backdrop = root.querySelector('.modal-backdrop');
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });
    onReady && onReady(root.querySelector('.modal'));
  }
  function closeModal() { el('modalRoot').innerHTML = ''; }

  function insertIndexFor(type) {
    const entry = selectedEntry();
    if (!entry) return state.show.entries.length;
    const idx = state.show.entries.indexOf(entry);
    if (type === 'ad' || type === 'timeSignal') {
      // 硬条目插在选中条目之前/广告块前，避免把广告挪走
      return idx;
    }
    return idx + 1;
  }

  function openInsertModal(type) {
    const label = UI.typeLabel(type);
    const isText = UI.isText(type);
    openModal(`
      <div class="modal-head">插入「${label}」</div>
      <div class="modal-body">
        <div class="field">
          <label class="field-label">标题</label>
          <input class="input" id="mTitle" value="${UI.esc(label)}" />
        </div>
        ${isText ? `<div class="field"><label class="field-label">正文（用于自动估时）</label><textarea class="textarea" id="mBody" rows="4"></textarea></div>` : ''}
        <div class="field-row">
          <div class="field">
            <label class="field-label">${isText ? '手动时长（秒，留空 = 按语速估算）' : '时长（秒）'}</label>
            <input class="input num" id="mSec" type="number" min="0" step="1" value="${type === 'timeSignal' ? 10 : isText ? '' : { intro: 15, jingle: 10, music: 120, feature: 300, filler: 15, outro: 20 }[type] || 20}" />
          </div>
          ${type === 'ad' ? `<div class="field"><label class="field-label">广告客户</label><input class="input" id="mClient" placeholder="例：蓝天乳业" /></div>` : ''}
          ${type === 'timeSignal' ? `<div class="field"><label class="field-label">报时时刻</label><input class="input num" id="mHard" value="${UI.esc(state.show.endClock || '')}" /></div>` : ''}
        </div>
        <div class="hint">插入位置：${selectedEntry() ? `「${UI.esc(selectedEntry().title)}」之后` : '串联单末尾'}（硬条目会插在选中条目前）</div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="mCancel">取消</button>
        <button class="btn primary" id="mOk">插入</button>
      </div>`, (modal) => {
      modal.querySelector('#mCancel').addEventListener('click', closeModal);
      modal.querySelector('#mOk').addEventListener('click', async () => {
        const draft = {
          type,
          title: modal.querySelector('#mTitle').value.trim() || label,
          body: isText ? modal.querySelector('#mBody').value : '',
          manualSec: modal.querySelector('#mSec').value === '' ? null : Number(modal.querySelector('#mSec').value),
        };
        if (type === 'ad') draft.adClient = modal.querySelector('#mClient').value.trim();
        if (type === 'timeSignal') draft.hardAt = modal.querySelector('#mHard').value.trim() || state.show.endClock;
        const res = await api.insertEntry(draft, insertIndexFor(type));
        if (!res.ok) { UI.toast(res.error, 'err'); return; }
        closeModal();
        selectEntry(res.entry.id);
        UI.toast(`已插入「${res.entry.title}」`, 'ok');
        el('drawer').scrollIntoView({ block: 'nearest' });
      });
    });
  }

  function openCutModal(row, fromSuggestion) {
    if (!row) return;
    openModal(`
      <div class="modal-head">撤稿「${UI.esc(row.title)}」</div>
      <div class="modal-body">
        <div class="hint">撤稿后提词屏会立即跳过这条；稿件仍留在单里，可随时恢复。广告和整点报时不可撤。</div>
        <div class="field">
          <label class="field-label">撤稿原因（写入播出日志）</label>
          <div class="field-row" style="flex-wrap:wrap;gap:8px">
            ${['时长超了', '稿件撤换', '领导临时要求', '内容重复'].map((r) => `<button class="chip-btn" data-reason="${r}">${r}</button>`).join('')}
          </div>
          <input class="input" id="cmReason" placeholder="可不填" style="margin-top:8px" />
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="cmCancel">取消</button>
        <button class="btn danger" id="cmOk">确认撤稿</button>
      </div>`, (modal) => {
      modal.querySelectorAll('[data-reason]').forEach((b) => b.addEventListener('click', () => { modal.querySelector('#cmReason').value = b.dataset.reason; }));
      modal.querySelector('#cmCancel').addEventListener('click', closeModal);
      modal.querySelector('#cmOk').addEventListener('click', async () => {
        const reason = modal.querySelector('#cmReason').value.trim();
        const res = await api.cutEntry(row.id, reason);
        if (!res.ok) UI.toast(res.error, 'err');
        else {
          closeModal();
          UI.toast(`已撤「${row.title}」${fromSuggestion ? '，提词屏已同步' : ''}`, 'ok');
          selectEntry(row.id);
        }
      });
    });
  }

  function openNewShowModal() {
    const blank = () => `
        <div class="field"><label class="field-label">节目名称</label><input class="input" id="nsName" placeholder="例：晚间新闻" /></div>
        <div class="field-row">
          <div class="field"><label class="field-label">日期</label><input class="input" id="nsDate" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          <div class="field"><label class="field-label">开播</label><input class="input num" id="nsStart" value="18:00:00" /></div>
          <div class="field"><label class="field-label">结束</label><input class="input num" id="nsEnd" value="19:00:00" /></div>
        </div>`;
    openModal(`
      <div class="modal-head">新建节目</div>
      <div class="modal-body">
        <div class="field">
          <label class="field-label">从示例串联单开始（推荐）</label>
          <select class="select" id="nsTpl">
            <option value="morning">早间新闻 07:00-08:00（李敏 · 250 字/分）</option>
            <option value="noon">午间新闻 12:00-13:00（王芳 · 230 字/分）</option>
            <option value="evening" selected>晚间新闻 18:00-19:00（张磊 · 245 字/分）</option>
            <option value="blank">空白串联单（自己填）</option>
          </select>
        </div>
        ${blank()}
        <div class="hint">示例单已按规则排好：广告卡在报时前、同客户广告分开、歌曲后垫乐、整点报时固定在整点前 10 秒。</div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="nsCancel">取消</button>
        <button class="btn primary" id="nsOk">创建</button>
      </div>`, (modal) => {
      const tpl = modal.querySelector('#nsTpl');
      modal.querySelector('#nsCancel').addEventListener('click', closeModal);
      modal.querySelector('#nsOk').addEventListener('click', async () => {
        const name = modal.querySelector('#nsName').value.trim();
        const date = modal.querySelector('#nsDate').value;
        const t = tpl.value;
        const payload = t === 'blank'
          ? { name: name || '新建节目', date, startClock: modal.querySelector('#nsStart').value, endClock: modal.querySelector('#nsEnd').value }
          : { template: t, name: name || undefined, date };
        const res = await api.addShow(payload);
        if (!res.ok) { UI.toast(res.error, 'err'); return; }
        closeModal();
        selectedId = null;
        UI.toast('已创建节目', 'ok');
      });
    });
  }

  function openSettingsModal() {
    const show = state.show;
    openModal(`
      <div class="modal-head">节目设置 · ${UI.esc(show.name)}</div>
      <div class="modal-body">
        <div class="field-row">
          <div class="field"><label class="field-label">节目名称</label><input class="input" id="ssName" value="${UI.esc(show.name)}" /></div>
          <div class="field"><label class="field-label">日期</label><input class="input" id="ssDate" type="date" value="${UI.esc(show.date)}" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label class="field-label">开播</label><input class="input num" id="ssStart" value="${UI.esc(show.startClock)}" /></div>
          <div class="field"><label class="field-label">结束（整点）</label><input class="input num" id="ssEnd" value="${UI.esc(show.endClock)}" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label class="field-label">主持人姓名</label><input class="input" id="ssHost" value="${UI.esc(show.speech.name)}" /></div>
          <div class="field"><label class="field-label">语速（字/分钟）</label><input class="input num" id="ssCpm" type="number" min="60" max="400" value="${show.speech.charsPerMinute}" /></div>
          <div class="field"><label class="field-label">语速系数</label><input class="input num" id="ssRate" type="number" min="0.5" max="2" step="0.05" value="${show.speech.rateMultiplier}" /></div>
        </div>
        <div class="field-row">
          <div class="field"><label class="field-label">每条读稿缓冲（秒）</label><input class="input num" id="ssPad" type="number" min="0" max="30" value="${show.settings.readPadSec}" /></div>
          <div class="field"><label class="field-label">同客户广告最小间隔（秒）</label><input class="input num" id="ssSep" type="number" min="0" max="600" value="${show.settings.minAdSeparatorSec}" /></div>
        </div>
        <div class="hint">修改语速会立刻重算所有读稿时长，整张单的时间轴随之变化。</div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="ssDelete" style="margin-right:auto;color:#ff9aa5">删除本档节目</button>
        <button class="btn ghost" id="ssCancel">取消</button>
        <button class="btn primary" id="ssOk">保存</button>
      </div>`, (modal) => {
      modal.querySelector('#ssCancel').addEventListener('click', closeModal);
      modal.querySelector('#ssDelete').addEventListener('click', async () => {
        const res = await api.deleteShow(state.activeShowId);
        if (!res.ok) UI.toast(res.error, 'err');
        else { closeModal(); UI.toast('已删除节目', 'ok'); }
      });
      modal.querySelector('#ssOk').addEventListener('click', async () => {
        const patch = {
          name: modal.querySelector('#ssName').value.trim(),
          date: modal.querySelector('#ssDate').value,
          startClock: modal.querySelector('#ssStart').value.trim(),
          endClock: modal.querySelector('#ssEnd').value.trim(),
          speech: {
            name: modal.querySelector('#ssHost').value.trim(),
            charsPerMinute: Number(modal.querySelector('#ssCpm').value),
            rateMultiplier: Number(modal.querySelector('#ssRate').value),
          },
          settings: {
            readPadSec: Number(modal.querySelector('#ssPad').value),
            minAdSeparatorSec: Number(modal.querySelector('#ssSep').value),
          },
        };
        const res = await api.updateShow(patch);
        if (!res.ok) UI.toast(res.error, 'err');
        else { closeModal(); UI.toast('节目设置已保存', 'ok'); }
      });
    });
  }

  function openAddMenu() {
    // 直接复用快速插入面板：把焦点移到右侧
    el('quickAdd').scrollIntoView({ block: 'nearest' });
    el('quickAdd').querySelector('.qa-btn').focus();
  }

  // 快捷键：空格=下一条，Enter=开播确认，Ctrl+Z 之外的常用操作尽量留给鼠标
  function bindShortcuts() {
    document.addEventListener('keydown', (e) => {
      const tag = e.target && e.target.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!state) return;
      if (e.key === ' ' && state.show.status === 'live') {
        e.preventDefault();
        el('nextBtn').click();
      } else if (e.key === 'Escape') {
        if (el('modalRoot').innerHTML) closeModal();
        else if (el('drawer').classList.contains('open')) {
          selectedId = null;
          el('drawer').classList.remove('open');
          renderRows();
        }
      }
    });
  }

  /* ================= 渲染总入口 ================= */

  function renderAll() {
    if (!state) return;
    applyClockOffset(state.serverNow);
    renderTop();
    renderRows();
    // 导播正在抽屉里打字时不要用服务端数据覆盖输入框，避免每帧重置光标
    if (!drawerDirty) renderDrawer();
    renderIssues();
    renderSuggest();
    renderAds();
    renderSpeech();
    renderQuickAdd();
    tickClocks();

    if (state.status.liveRow) {
      if (lastLiveId !== state.status.liveRow.id) {
        lastLiveId = state.status.liveRow.id;
        const rowEl = el('rows').querySelector(`.row[data-id="${lastLiveId}"]`);
        if (rowEl) rowEl.scrollIntoView({ block: 'nearest' });
      }
      lastLiveTitle = state.status.liveRow.title;
    } else {
      lastLiveId = null;
    }
  }

  /* ================= 事件绑定 ================= */

  function bindStatic() {
    el('showSelect').addEventListener('change', async (e) => {
      const res = await api.selectShow(e.target.value);
      if (!res.ok) { UI.toast(res.error, 'err'); return; }
      selectedId = null;
    });
    el('newShowBtn').addEventListener('click', openNewShowModal);
    el('dupShowBtn').addEventListener('click', async () => {
      const res = await api.duplicateShow(state.activeShowId);
      if (!res.ok) UI.toast(res.error, 'err'); else UI.toast('已复制当前节目', 'ok');
    });
    el('openPromptBtn').addEventListener('click', async () => {
      await api.openPrompt(true);
      UI.toast('提词屏已打开（全屏），可在节目设置里指定显示器');
    });
    el('openLogBtn').addEventListener('click', () => api.openLog());
    el('showSettingsBtn').addEventListener('click', openSettingsModal);
    el('addEntryBtn').addEventListener('click', openAddMenu);

    el('startBtn').addEventListener('click', async () => {
      // 计划时段与现在的钟点相差较大时（临时换档、演练），让导播显式选择
      const show = state.show;
      const nowMs = now();
      const day = new Date(nowMs);
      day.setHours(0, 0, 0, 0);
      const toSec = (t) => {
        const p = String(t || '').split(':').map(Number);
        return (p[0] || 0) * 3600 + (p[1] || 0) * 60 + (p[2] || 0);
      };
      const scheduled = day.getTime() + toSec(show.startClock) * 1000;
      const offMin = Math.abs(nowMs - scheduled) / 60000;
      if (offMin < 30) {
        await startLive({ mode: 'keep' });
        return;
      }
      openModal(`
        <div class="modal-head">开播确认</div>
        <div class="modal-body">
          <div class="hint">现在的钟点是 ${UI.hms(nowMs)}，而本档计划在 ${UI.esc(show.startClock)} 开播（相差约 ${Math.round(offMin)} 分钟）。整点报时是硬时间点，请选择处理方式：</div>
          <div class="issue warn">
            <span class="i-tag">计划</span>
            <div class="i-body">保持原计划时段和整点报时 ${UI.esc((show.entries.find(e => e.type === 'timeSignal') || {}).hardAt || '—')} 不动。适合实际时段没变、只是提前演练。</div>
          </div>
          <div class="issue">
            <span class="i-tag">顺延</span>
            <div class="i-body">把整档节目平移到现在的钟点，整点报时改到下一个整点前 10 秒，配平垫乐自动重算。适合临时换档、节目确实现在开播。</div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn ghost" id="smCancel">取消</button>
          <button class="btn" id="smKeep">按计划开播</button>
          <button class="btn primary" id="smShift">顺延到当前钟点</button>
        </div>`, (modal) => {
        modal.querySelector('#smCancel').addEventListener('click', closeModal);
        modal.querySelector('#smKeep').addEventListener('click', async () => { closeModal(); await startLive({ mode: 'keep' }); });
        modal.querySelector('#smShift').addEventListener('click', async () => { closeModal(); await startLive({ mode: 'shift' }); });
      });
    });
    el('nextBtn').addEventListener('click', async () => {
      const res = await api.nextEntry();
      if (!res.ok) UI.toast(res.error, 'err');
      else if (res.ended) UI.toast('节目已结束', 'ok');
    });
    el('endBtn').addEventListener('click', async () => {
      if (!window.confirm('确认结束直播？')) return;
      const res = await api.endLive();
      if (!res.ok) UI.toast(res.error, 'err');
    });
    el('overshootFix').addEventListener('click', async () => {
      if (state.suggestions.buffer) {
        const res = await api.adjustBuffer(-state.suggestions.buffer.absorbSec);
        if (!res.ok) UI.toast(res.error, 'err');
        else UI.toast(`已把配平垫乐缩短 ${UI.dur(state.suggestions.buffer.absorbSec)}`, 'ok');
      } else {
        UI.toast('垫乐已经压到 0，请在右侧“砍稿建议”里撤稿', '');
      }
    });

    el('drawerClose').addEventListener('click', () => {
      selectedId = null;
      el('drawer').classList.remove('open');
      renderRows();
    });
    el('edSave').addEventListener('click', saveDrawer);
    el('edCut').addEventListener('click', () => openCutModal(selectedEntry()));
    el('edRestore').addEventListener('click', async () => {
      const entry = selectedEntry();
      if (!entry) return;
      const res = await api.restoreEntry(entry.id);
      if (!res.ok) UI.toast(res.error, 'err');
    });
    el('edDelete').addEventListener('click', async () => {
      const entry = selectedEntry();
      if (!entry) return;
      if (!window.confirm(`删除「${entry.title}」？该条目会从单里移除（与撤稿不同）`)) return;
      const res = await api.removeEntry(entry.id);
      if (!res.ok) UI.toast(res.error, 'err');
      else { selectedId = null; renderDrawer(); UI.toast('已删除', 'ok'); }
    });
    el('edPrev').addEventListener('click', async () => {
      const entry = selectedEntry();
      if (!entry) return;
      await doMove(entry.id, state.show.entries.indexOf(entry) - 1);
    });
    el('edNext').addEventListener('click', async () => {
      const entry = selectedEntry();
      if (!entry) return;
      await doMove(entry.id, state.show.entries.indexOf(entry) + 1);
    });

    ['edTitle', 'edBody', 'edSec', 'edNotes'].forEach((id) => {
      el(id).addEventListener('input', () => { drawerDirty = true; updateEstimate(); });
    });
    el('edBody').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); saveDrawer(); }
    });

    el('speechCpm').addEventListener('change', async (e) => {
      const res = await api.updateShow({ speech: { charsPerMinute: Number(e.target.value), rateMultiplier: Number(el('speechRate').value) } });
      if (!res.ok) UI.toast(res.error, 'err'); else UI.toast('语速已更新，时长全部重算', 'ok');
    });
    el('speechRate').addEventListener('change', async (e) => {
      const res = await api.updateShow({ speech: { charsPerMinute: Number(el('speechCpm').value), rateMultiplier: Number(e.target.value) } });
      if (!res.ok) UI.toast(res.error, 'err'); else UI.toast('语速已更新', 'ok');
    });
    el('resetTplBtn').addEventListener('click', async () => {
      if (!window.confirm('用示例串联单覆盖当前节目？当前编辑内容会丢失。')) return;
      const res = await api.resetTemplate();
      if (!res.ok) UI.toast(res.error, 'err'); else { selectedId = null; UI.toast('已载入示例串联单', 'ok'); }
    });

    document.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveDrawer(); }
      if (e.key === 'F5') { e.preventDefault(); tickClocks(); }
    });

    window.addEventListener('beforeunload', () => { /* 主进程负责保存 */ });
  }

  /* ================= 启动 ================= */

  async function init() {
    const res = await api.getState();
    if (res && res.ok) state = res.state;
    bindStatic();
    bindShortcuts();
    renderAll();
    api.onState((s) => {
      state = s;
      renderAll();
    });
    localTickTimer = setInterval(tickClocks, 200);
    tickClocks();
  }

  init();
})();
