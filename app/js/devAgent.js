/**
 * Pluto Dev Agent Frontend Controller:
 * - Persistent across view switches, page reloads, and full Pluto server restarts
 * - Read-only content lock when Dev Mode is ON (blocks editing while preserving all clicks/triggers)
 * - Press `D` in Dev Mode -> Screen Lock + Self-Drawn Box Selection Annotation with DOM/CSS X-ray capture
 * - Floating Dev Pill + Collapsible Right Drawer with live detached worker logs, 1-click Rollback & Restart
 */
import { api } from './api.js';
import { state, triggerRender } from './state.js';
import { escHtml, showToast } from './utils.js';
import { icon } from './icons.js';
import { mdToHtml } from './markdown.js';
import { closeSelToolbar, closeAnnoPopover } from './annotations.js';
import { closeWysiwygBubble, closeCiteAutocomplete, bindAutoGrow } from './wysiwyg.js';
import { closeFigPopover } from './figureAnnotator.js';
import { openSettingsModal } from './settingsModal.js';

let devData = {
  serverPid: null,
  config: null,
  messages: [],
  pendingAnnotations: [],
  activeTaskId: null,
  activeTask: null,
};

let devReconnecting = false;
let expandedLogIds = new Set();
let pollTimer = null;
let reconnectTimer = null;
let draftInputText = '';
let globalGuardsBound = false;

// Screen-lock capture local state
let captureDraftBox = null; // { rect, target, context }

function persistDevUiFlags() {
  try {
    localStorage.setItem('pluto_dev_mode', state.devMode ? '1' : '0');
    localStorage.setItem('pluto_dev_drawer', state.devDrawerOpen ? '1' : '0');
  } catch {}
}

function isInsideSettingsModal(el) {
  return Boolean(el && el.closest('#modalOverlay .settings-modal-root'));
}

/**
 * Lock all manuscript/content editors while Dev Mode is active,
 * while keeping every button, tab, link, modal, dropdown, and click trigger 100% usable.
 */
export function applyDevReadOnlyLock() {
  document.documentElement.classList.toggle('pluto-dev-mode', Boolean(state.devMode));
  const appRoot = document.getElementById('appRoot');
  if (!appRoot) return;

  if (state.devMode) {
    appRoot.querySelectorAll('[contenteditable="true"]').forEach(el => {
      el.dataset.devWasEditable = '1';
      el.setAttribute('contenteditable', 'false');
    });
    appRoot.querySelectorAll('textarea, input').forEach(el => {
      const t = (el.type || '').toLowerCase();
      if (['checkbox', 'radio', 'file', 'button', 'submit', 'range', 'color'].includes(t)) return;
      if (!el.readOnly) {
        el.dataset.devWasRo = '1';
        el.readOnly = true;
      }
    });
  } else {
    appRoot.querySelectorAll('[data-dev-was-editable="1"]').forEach(el => {
      el.setAttribute('contenteditable', 'true');
      delete el.dataset.devWasEditable;
    });
    appRoot.querySelectorAll('[data-dev-was-ro="1"]').forEach(el => {
      el.readOnly = false;
      delete el.dataset.devWasRo;
    });
  }
}

function syncDevTriggerButtons() {
  const sbBtn = document.getElementById('btnSbDev');
  const modBtn = document.getElementById('btnModDev');
  const sbDot = document.getElementById('sbDevDot');
  const isRunning = Boolean(devData.activeTaskId || devData.activeTask?.status === 'running');
  const pendingCount = (devData.pendingAnnotations || []).length;

  sbBtn?.classList.toggle('is-dev-on', Boolean(state.devMode));
  modBtn?.classList.toggle('is-dev-on', Boolean(state.devMode));
  if (sbDot) {
    sbDot.classList.toggle('hidden', !isRunning && !devReconnecting && !pendingCount);
    sbDot.classList.toggle('is-running', isRunning || devReconnecting);
  }
}

export function setDevMode(nextOn, { openDrawer = true, silent = false } = {}) {
  const next = Boolean(nextOn);
  state.devMode = next;
  if (next && openDrawer) state.devDrawerOpen = true;
  if (!next) {
    closeDevCapture();
  }
  persistDevUiFlags();

  if (next) {
    closeSelToolbar();
    closeAnnoPopover({ autoSave: true });
    closeWysiwygBubble();
    closeCiteAutocomplete();
    closeFigPopover();
    applyDevReadOnlyLock();
    refreshDevState();
    if (!silent) {
      showToast('已进入 Dev 模式（禁止内容编辑，保留点击触发，按 D 键锁屏框选）');
    }
  } else {
    applyDevReadOnlyLock();
    triggerRender();
    if (!silent) showToast('已退出 Dev 模式，恢复正常编辑');
  }

  syncDevTriggerButtons();
  renderDevUi();
}

export function toggleDevMode() {
  setDevMode(!state.devMode);
}

// ---------------------------------------------------------------------------
// DOM X-Ray Inspector for Screen-Lock Box Selection
// ---------------------------------------------------------------------------
function buildCssSelector(el) {
  if (!el || el.nodeType !== 1) return '';
  const parts = [];
  let cur = el;
  let depth = 0;
  while (cur && cur.nodeType === 1 && cur !== document.body && depth < 4) {
    let seg = cur.tagName.toLowerCase();
    if (cur.id) {
      seg += `#${cur.id}`;
      parts.unshift(seg);
      break;
    }
    const cls = Array.from(cur.classList || [])
      .filter(c => c && !/^deck-enter|^is-active$|^hidden$/.test(c))
      .slice(0, 2);
    if (cls.length) seg += `.${cls.join('.')}`;
    parts.unshift(seg);
    cur = cur.parentElement;
    depth++;
  }
  return parts.join(' > ');
}

function sanitizeHtmlSnippet(el) {
  if (!el) return '';
  try {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('svg path, script, style').forEach(n => n.remove());
    clone.querySelectorAll('img[src^="data:"]').forEach(img => img.setAttribute('src', '[data-uri]'));
    const raw = clone.outerHTML.replace(/\s+/g, ' ').trim();
    return raw.length > 680 ? `${raw.slice(0, 680)}...` : raw;
  } catch {
    return '';
  }
}

function inspectDomAtRect(rect) {
  const overlay = document.getElementById('devCaptureOverlay');
  const prevVis = overlay ? overlay.style.visibility : '';
  if (overlay) overlay.style.visibility = 'hidden';

  let bestEl = null;
  try {
    const cx = Math.max(1, Math.min(window.innerWidth - 2, rect.x + rect.w / 2));
    const cy = Math.max(1, Math.min(window.innerHeight - 2, rect.y + rect.h / 2));
    const stack = document.elementsFromPoint(cx, cy).filter(
      el =>
        el !== document.documentElement &&
        el !== document.body &&
        !el.closest('#devAgentRoot')
    );

    if (stack.length) {
      // Pick the tightest element whose bounding rect best covers the boxed area
      bestEl = stack[0];
      const boxArea = Math.max(1, rect.w * rect.h);
      for (const cand of stack.slice(0, 6)) {
        const cr = cand.getBoundingClientRect();
        const coverW = Math.max(0, Math.min(cr.right, rect.x + rect.w) - Math.max(cr.left, rect.x));
        const coverH = Math.max(0, Math.min(cr.bottom, rect.y + rect.h) - Math.max(cr.top, rect.y));
        const coverRatio = (coverW * coverH) / boxArea;
        if (coverRatio >= 0.65) {
          bestEl = cand;
          break;
        }
      }
    }
  } finally {
    if (overlay) overlay.style.visibility = prevVis;
  }

  if (!bestEl) {
    return {
      selector: 'body',
      tag: 'body',
      id: '',
      classes: '',
      text: '',
      htmlSnippet: '',
      styles: {},
    };
  }

  const cs = window.getComputedStyle(bestEl);
  const styles = {
    display: cs.display,
    position: cs.position,
    fontSize: cs.fontSize,
    padding: cs.padding,
    margin: cs.margin,
    gap: cs.gap,
    color: cs.color,
    backgroundColor: cs.backgroundColor,
    borderRadius: cs.borderRadius,
  };

  return {
    selector: buildCssSelector(bestEl),
    tag: bestEl.tagName.toLowerCase(),
    id: bestEl.id || '',
    classes: Array.from(bestEl.classList || []).slice(0, 6).join(' '),
    text: String(bestEl.innerText || bestEl.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180),
    htmlSnippet: sanitizeHtmlSnippet(bestEl),
    styles,
  };
}

function captureCurrentAppContext() {
  return {
    workspace: state.workspace,
    paperMode: state.paperMode,
    langMode: state.langMode,
    activeSectionId: state.activeSectionId,
    activeCardId: state.activeCardId,
    rightRailOpen: state.rightRailOpen,
    urlHash: window.location.hash || '',
    viewportW: window.innerWidth,
    viewportH: window.innerHeight,
  };
}

// ---------------------------------------------------------------------------
// Screen-Lock + Box Selection Mode (Triggered by pressing `D`)
// ---------------------------------------------------------------------------
export function openDevCapture() {
  if (!state.devMode) {
    setDevMode(true, { openDrawer: false, silent: true });
  }
  state.devCaptureActive = true;
  captureDraftBox = null;
  renderDevUi();
}

export function closeDevCapture() {
  if (!state.devCaptureActive && !captureDraftBox) return;
  state.devCaptureActive = false;
  captureDraftBox = null;
  renderDevUi();
}

export function toggleDevCapture() {
  if (state.devCaptureActive) closeDevCapture();
  else openDevCapture();
}

function bindCaptureOverlayEvents() {
  const overlay = document.getElementById('devCaptureOverlay');
  if (!overlay) return;

  // Freeze page scrolling while locked
  overlay.addEventListener(
    'wheel',
    e => {
      if (!e.target.closest('#devAnnoComposer')) e.preventDefault();
    },
    { passive: false }
  );
  overlay.addEventListener(
    'touchmove',
    e => {
      if (!e.target.closest('#devAnnoComposer')) e.preventDefault();
    },
    { passive: false }
  );

  document.getElementById('btnDevExitCapture')?.addEventListener('click', e => {
    e.stopPropagation();
    closeDevCapture();
  });

  document.getElementById('btnDevCaptureFinish')?.addEventListener('click', e => {
    e.stopPropagation();
    closeDevCapture();
    state.devDrawerOpen = true;
    persistDevUiFlags();
    renderDevUi();
    setTimeout(() => document.getElementById('devChatInput')?.focus(), 30);
  });

  // Delete staged annotation from overlay pin
  overlay.querySelectorAll('[data-cap-del-anno]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        const res = await api.deleteDevAnnotation(btn.dataset.capDelAnno);
        devData.pendingAnnotations = res.pendingAnnotations || [];
        syncDevTriggerButtons();
        renderDevUi();
      } catch (err) {
        showToast(`删除失败：${err.message}`);
      }
    });
  });

  // Composer actions (when a draft box is drawn)
  const composer = document.getElementById('devAnnoComposer');
  if (composer && captureDraftBox) {
    const ta = document.getElementById('devAnnoInput');
    bindAutoGrow(ta, 58, 180);
    setTimeout(() => ta?.focus(), 20);

    const commitDraft = async ({ runImmediately = false } = {}) => {
      const comment = (ta?.value || '').trim();
      const payload = {
        rect: captureDraftBox.rect,
        target: captureDraftBox.target,
        context: captureDraftBox.context,
        comment,
      };
      try {
        const res = await api.addDevAnnotation(payload);
        devData.pendingAnnotations = res.pendingAnnotations || [];
        captureDraftBox = null;
        syncDevTriggerButtons();
        if (runImmediately) {
          state.devCaptureActive = false;
          state.devDrawerOpen = true;
          persistDevUiFlags();
          renderDevUi();
          await startDevExecution({ instruction: comment || '' });
        } else {
          renderDevUi();
          showToast(`已暂存标注 #${res.annotation?.number || devData.pendingAnnotations.length}，可继续框选或按 Esc 退出`);
        }
      } catch (err) {
        showToast(`保存标注失败：${err.message}`);
      }
    };

    document.getElementById('btnDevAnnoCancel')?.addEventListener('click', e => {
      e.stopPropagation();
      captureDraftBox = null;
      renderDevUi();
    });
    document.getElementById('btnDevAnnoStage')?.addEventListener('click', e => {
      e.stopPropagation();
      commitDraft({ runImmediately: false });
    });
    document.getElementById('btnDevAnnoSend')?.addEventListener('click', e => {
      e.stopPropagation();
      commitDraft({ runImmediately: true });
    });
    ta?.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        commitDraft({ runImmediately: true });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        captureDraftBox = null;
        renderDevUi();
      }
    });
  }

  // Drag-to-box OR click-to-snap element selection on overlay canvas
  let dragging = false;
  let sx = 0;
  let sy = 0;
  let marqueeEl = null;
  let sizeBadge = null;

  overlay.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    if (e.target.closest('.dev-capture-banner, #devAnnoComposer, .dev-cap-pin')) return;
    e.preventDefault();

    // Clear previous un-staged draft if drawing a fresh box
    if (captureDraftBox) {
      captureDraftBox = null;
      document.getElementById('devAnnoComposer')?.remove();
      document.getElementById('devDraftBoxEl')?.remove();
    }

    dragging = true;
    sx = e.clientX;
    sy = e.clientY;

    marqueeEl = document.createElement('div');
    marqueeEl.className = 'dev-capture-marquee';
    sizeBadge = document.createElement('span');
    sizeBadge.className = 'dev-marquee-size';
    marqueeEl.appendChild(sizeBadge);
    overlay.appendChild(marqueeEl);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  const onMove = e => {
    if (!dragging || !marqueeEl) return;
    const x = Math.min(sx, e.clientX);
    const y = Math.min(sy, e.clientY);
    const w = Math.abs(e.clientX - sx);
    const h = Math.abs(e.clientY - sy);
    marqueeEl.style.left = `${x}px`;
    marqueeEl.style.top = `${y}px`;
    marqueeEl.style.width = `${w}px`;
    marqueeEl.style.height = `${h}px`;
    if (sizeBadge) sizeBadge.textContent = `${Math.round(w)} x ${Math.round(h)}`;
  };

  const onUp = e => {
    if (!dragging) return;
    dragging = false;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    marqueeEl?.remove();
    marqueeEl = null;

    let x = Math.min(sx, e.clientX);
    let y = Math.min(sy, e.clientY);
    let w = Math.abs(e.clientX - sx);
    let h = Math.abs(e.clientY - sy);

    // Single click (< 8px): smart-snap to the clicked DOM element!
    if (w < 8 && h < 8) {
      overlay.style.visibility = 'hidden';
      const hit = document.elementsFromPoint(e.clientX, e.clientY).find(
        el => el !== document.documentElement && el !== document.body && !el.closest('#devAgentRoot')
      );
      overlay.style.visibility = '';
      if (!hit) return;
      const hr = hit.getBoundingClientRect();
      if (hr.width < 4 || hr.height < 4) return;
      x = Math.max(0, hr.left);
      y = Math.max(0, hr.top);
      w = Math.min(window.innerWidth - x, hr.width);
      h = Math.min(window.innerHeight - y, hr.height);
    }

    const rect = {
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: Math.round(h),
      vw: window.innerWidth,
      vh: window.innerHeight,
    };
    const target = inspectDomAtRect(rect);
    captureDraftBox = {
      rect,
      target,
      context: captureCurrentAppContext(),
    };
    renderDevUi();
  };
}

// ---------------------------------------------------------------------------
// Server Polling, Reconnection & Task Execution
// ---------------------------------------------------------------------------
function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function stopReconnectLoop() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function beginReconnectLoop({ expectedRestart = false } = {}) {
  stopPolling();
  if (reconnectTimer) return;
  devReconnecting = true;
  syncDevTriggerButtons();
  renderDevUi();

  const prevPid = devData.serverPid;
  const startedAt = Date.now();

  const probe = async () => {
    reconnectTimer = null;
    try {
      const st = await api.getDevState();
      // If we manually initiated restart, wait briefly for PID change unless > 4s elapsed
      if (expectedRestart && prevPid && st.serverPid === prevPid && Date.now() - startedAt < 4000) {
        reconnectTimer = setTimeout(probe, 450);
        return;
      }
      devReconnecting = false;
      devData = st;
      syncDevTriggerButtons();
      renderDevUi();
      showToast('Pluto 服务已重启并恢复连接');
      if (devData.activeTaskId) scheduleActiveTaskPoll();
      return;
    } catch {
      reconnectTimer = setTimeout(probe, 650);
    }
  };

  reconnectTimer = setTimeout(probe, expectedRestart ? 450 : 650);
}

function scheduleActiveTaskPoll() {
  stopPolling();
  if (!devData.activeTaskId) return;

  pollTimer = setTimeout(async () => {
    pollTimer = null;
    const taskId = devData.activeTaskId;
    if (!taskId) return;
    try {
      const task = await api.getDevTask(taskId);
      devData.activeTask = task;
      if (task.status !== 'running') {
        const fresh = await api.getDevState();
        devData = fresh;
        syncDevTriggerButtons();
        renderDevUi();
        if (task.status === 'completed') {
          if (task.backendChanged && devData.config?.autoRestart) {
            showToast('Dev Agent 已修改后端代码，Pluto 正在自动重启...');
            beginReconnectLoop({ expectedRestart: true });
          } else if (task.frontendChanged) {
            showToast(`Dev Agent 已修改 ${task.changedFiles.length} 个前端文件，点击「刷新页面」即可生效`);
          } else {
            showToast('Dev Agent 任务已完成');
          }
        } else {
          showToast(`Dev Agent 任务结束：${task.error || '请查看日志'}`);
        }
        return;
      }
      // Still running -> update live log without nuking typed draft text
      updateRunningLogInPlace(task);
      scheduleActiveTaskPoll();
    } catch {
      // Server may have restarted mid-task!
      beginReconnectLoop({ expectedRestart: false });
    }
  }, 1100);
}

function updateRunningLogInPlace(task) {
  const pre = document.querySelector(`[data-dev-live-log="${task.id}"]`);
  if (pre) {
    pre.textContent = task.logTail || '正在启动 Dev Agent...';
    pre.scrollTop = pre.scrollHeight;
  } else {
    renderDevUi();
  }
}

export async function refreshDevState({ silent = true } = {}) {
  try {
    const st = await api.getDevState();
    const hadPrevPid = devData.serverPid && st.serverPid && devData.serverPid !== st.serverPid;
    devData = st;
    devReconnecting = false;
    stopReconnectLoop();
    syncDevTriggerButtons();
    renderDevUi();
    if (devData.activeTaskId) {
      scheduleActiveTaskPoll();
    }
    if (hadPrevPid && !silent) {
      showToast('已同步重启后的 Dev Agent 状态');
    }
  } catch {
    if (state.devMode || devData.activeTaskId) {
      beginReconnectLoop({ expectedRestart: false });
    }
  }
}

async function startDevExecution({ instruction = '' } = {}) {
  const text = String(instruction || '').trim();
  const staged = devData.pendingAnnotations || [];
  if (!text && !staged.length) {
    showToast('请输入改造需求，或按 D 键锁屏框选需要改进的区域');
    return;
  }

  draftInputText = '';
  try {
    const res = await api.runDevTask({
      instruction: text,
      appContext: captureCurrentAppContext(),
    });
    if (!res.ok) {
      showToast(res.error || '启动 Dev Agent 失败');
      if (res.unconfigured) openSettingsModal('dev');
      return;
    }
    devData = res.state || devData;
    devData.activeTask = res.task || devData.activeTask;
    syncDevTriggerButtons();
    renderDevUi();
    scheduleActiveTaskPoll();
    setTimeout(() => {
      const box = document.getElementById('devChatScroll');
      if (box) box.scrollTop = box.scrollHeight;
    }, 30);
  } catch (err) {
    showToast(`启动失败：${err.message}`);
  }
}

async function triggerManualRestart() {
  try {
    showToast('正在重启 Pluto 服务...');
    await api.restartPlutoServer();
    beginReconnectLoop({ expectedRestart: true });
  } catch {
    beginReconnectLoop({ expectedRestart: true });
  }
}

// ---------------------------------------------------------------------------
// Rendering: Screen-Lock Overlay + Floating Pill + Persistent Dev Drawer
// ---------------------------------------------------------------------------
function renderCaptureOverlayHtml() {
  const staged = devData.pendingAnnotations || [];
  const pinsHtml = staged
    .map(a => {
      const r = a.rect || {};
      return `
        <div class="dev-cap-pin" style="left:${r.x || 0}px;top:${r.y || 0}px;width:${Math.max(18, r.w || 24)}px;height:${Math.max(18, r.h || 24)}px;">
          <span class="dev-cap-badge">#${a.number}</span>
          <button type="button" class="dev-cap-rm" data-cap-del-anno="${escHtml(a.id)}" title="移除此标注">×</button>
        </div>
      `;
    })
    .join('');

  let draftHtml = '';
  if (captureDraftBox) {
    const r = captureDraftBox.rect;
    const nextNum = staged.reduce((m, item) => Math.max(m, Number(item.number) || 0), 0) + 1;
    const popW = Math.min(360, window.innerWidth - 24);
    const left = Math.max(12, Math.min(r.x, window.innerWidth - popW - 12));
    const fitsBelow = r.y + r.h + 215 < window.innerHeight;
    const top = fitsBelow ? r.y + r.h + 10 : Math.max(58, r.y - 210);

    draftHtml = `
      <div id="devDraftBoxEl" class="dev-cap-draft-box" style="left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;">
        <span class="dev-cap-badge is-draft">#${nextNum}</span>
      </div>
      <div id="devAnnoComposer" class="dev-anno-composer" style="left:${left}px;top:${top}px;width:${popW}px;">
        <div class="dev-anno-comp-hdr">
          <span class="dev-anno-comp-title">${icon('wrench', 13)} <span>标注 #${nextNum}</span></span>
          <code class="dev-anno-sel" title="${escHtml(captureDraftBox.target?.selector || '')}">${escHtml(
      captureDraftBox.target?.selector || '页面区域'
    )}</code>
        </div>
        <textarea id="devAnnoInput" rows="2" placeholder="告诉 Dev Agent 这里怎么改（⌘/Ctrl + Enter 立即改造，或点击暂存继续框选）..."></textarea>
        <div class="dev-anno-comp-acts">
          <button type="button" class="btn-subtle btn-xs" id="btnDevAnnoCancel">取消</button>
          <div style="display:flex;gap:0.4rem;margin-left:auto;">
            <button type="button" class="btn-subtle btn-xs" id="btnDevAnnoStage">暂存标注</button>
            <button type="button" class="btn-primary-sm btn-dev-send" id="btnDevAnnoSend">${icon('wrench', 12)} <span>立即改造</span></button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div id="devCaptureOverlay" class="dev-capture-overlay" role="dialog" aria-label="Dev Agent Screen Lock Capture">
      <div class="dev-capture-banner">
        <span class="dev-cap-banner-dot"></span>
        <span>已锁屏 | 拖拽框选或单击元素标注给 Dev Agent（已暂存 ${staged.length} 处）</span>
        <div class="dev-cap-banner-acts">
          ${
            staged.length
              ? `<button type="button" class="btn-primary-sm btn-xs" id="btnDevCaptureFinish">去 Dev 发送 (${staged.length})</button>`
              : ''
          }
          <button type="button" class="btn-subtle btn-xs" id="btnDevExitCapture">退出锁屏 (Esc)</button>
        </div>
      </div>
      ${pinsHtml}
      ${draftHtml}
    </div>
  `;
}

function renderMessageHtml(m) {
  if (m.role === 'user') {
    const annosHtml =
      Array.isArray(m.annotations) && m.annotations.length
        ? `<div class="dev-msg-annos">${m.annotations
            .map(
              a => `<div class="dev-msg-anno-chip">
                <span class="dev-anno-num">#${a.number || 1}</span>
                <code>${escHtml(a.selector || '框选区域')}</code>
                ${a.comment ? `<span>${escHtml(a.comment)}</span>` : ''}
              </div>`
            )
            .join('')}</div>`
        : '';
    return `
      <div class="dev-msg is-user">
        <div class="dev-msg-bubble">
          ${annosHtml}
          <div class="dev-msg-text">${escHtml(m.content || '')}</div>
        </div>
      </div>
    `;
  }

  const isRunning = m.status === 'running' || (devData.activeTaskId && devData.activeTaskId === m.taskId);
  const isErr = m.status === 'failed';
  const changed = Array.isArray(m.changedFiles) ? m.changedFiles : [];
  const liveLog =
    isRunning && devData.activeTask?.id === m.taskId
      ? devData.activeTask.logTail || '正在启动 Dev Agent...'
      : '';
  const showExpandedLog = expandedLogIds.has(m.taskId);

  const filesHtml = changed.length
    ? `<div class="dev-files-row">
        ${changed.map(f => `<span class="dev-file-chip">${escHtml(f)}</span>`).join('')}
        ${m.syntaxOk !== false ? `<span class="dev-ok-chip">语法通过 ✓</span>` : `<span class="dev-err-chip">语法异常</span>`}
        ${m.rolledBack ? `<span class="dev-warn-chip">已回滚</span>` : ''}
      </div>`
    : '';

  const bodyContent = isRunning
    ? `<div class="dev-running-row">
        <span class="dev-spinner"></span>
        <span>${escHtml(m.content || 'Dev Agent 正在读取并修改 Pluto 源码...')}</span>
        <button type="button" class="mini-link-btn btn-danger-text" data-dev-cancel="${escHtml(m.taskId)}" style="margin-left:auto;">${icon('square', 11)} 终止</button>
      </div>
      <pre class="dev-log-pre" data-dev-live-log="${escHtml(m.taskId)}">${escHtml(liveLog)}</pre>`
    : `<div class="prose-body dev-md-body">${mdToHtml(m.content || '') || `<p>${escHtml(m.content || '')}</p>`}</div>
       ${isErr && m.error ? `<div class="dev-err-note">${escHtml(m.error)}</div>` : ''}
       ${filesHtml}
       ${
         showExpandedLog
           ? `<pre class="dev-log-pre" data-dev-loaded-log="${escHtml(m.taskId)}">加载日志中...</pre>`
           : ''
       }
       <div class="dev-msg-acts">
         ${
           m.frontendChanged && !m.rolledBack
             ? `<button type="button" class="btn-primary-sm btn-xs" data-dev-reload-page="1">${icon('refresh', 11)} 刷新页面生效</button>`
             : ''
         }
         ${
           m.backendChanged && !m.rolledBack
             ? `<button type="button" class="btn-subtle btn-xs" data-dev-restart-srv="1">${icon('refresh', 11)} 重启服务</button>`
             : ''
         }
         ${
           m.taskId
             ? `<button type="button" class="mini-link-btn" data-dev-toggle-log="${escHtml(m.taskId)}">${icon('terminal', 11)} ${
                 showExpandedLog ? '收起日志' : '日志'
               }</button>`
             : ''
         }
         ${
           m.backupReady && !m.rolledBack
             ? `<button type="button" class="mini-link-btn btn-danger-text" data-dev-rollback="${escHtml(m.taskId)}">${icon('rotateCcw', 11)} 回滚此改动</button>`
             : ''
         }
       </div>`;

  return `
    <div class="dev-msg is-assistant ${isErr ? 'is-err' : ''}">
      <div class="dev-msg-bubble">
        ${bodyContent}
      </div>
    </div>
  `;
}

function renderDevUi() {
  const root = document.getElementById('devAgentRoot');
  if (!root) return;

  if (!state.devMode) {
    root.innerHTML = '';
    return;
  }

  // When screen-lock capture is active, show full-screen capture overlay on top (hiding drawer so entire viewport is boxable)
  if (state.devCaptureActive) {
    root.innerHTML = renderCaptureOverlayHtml();
    bindCaptureOverlayEvents();
    return;
  }

  const isRunning = Boolean(devData.activeTaskId);
  const staged = devData.pendingAnnotations || [];
  const cfg = devData.config || {};
  const engineLabel = cfg.activeSummary || '自动选择 CLI';

  if (!state.devDrawerOpen) {
    root.innerHTML = `
      <div class="dev-float-pill ${isRunning ? 'is-running' : ''}" role="region" aria-label="Pluto Dev Agent bar">
        <span class="dev-pill-brand">${icon('wrench', 14)} <span>Dev</span></span>
        ${devReconnecting ? `<span class="dev-pill-status is-warn">重启重连中...</span>` : isRunning ? `<span class="dev-pill-status is-run">改造中...</span>` : `<span class="dev-pill-hint">已禁止内容编辑</span>`}
        <button type="button" class="btn-subtle btn-xs" id="btnDevPillCapture">${icon('boxSelect', 12)} <span>框选 (D)</span></button>
        <button type="button" class="btn-primary-sm btn-xs" id="btnDevPillExpand">展开${staged.length ? ` (${staged.length})` : ''}</button>
        <button type="button" class="icon-close" id="btnDevPillExit" title="退出 Dev 模式">${icon('x', 14)}</button>
      </div>
    `;
    document.getElementById('btnDevPillCapture')?.addEventListener('click', openDevCapture);
    document.getElementById('btnDevPillExpand')?.addEventListener('click', () => {
      state.devDrawerOpen = true;
      persistDevUiFlags();
      renderDevUi();
    });
    document.getElementById('btnDevPillExit')?.addEventListener('click', () => setDevMode(false));
    return;
  }

  const stagedHtml = staged.length
    ? `<div class="dev-staged-strip">
        <div class="dev-staged-hdr">
          <span>已框选 ${staged.length} 处界面标注</span>
          <button type="button" class="mini-link-btn" id="btnDevClearStaged">清空</button>
        </div>
        <div class="dev-staged-list">
          ${staged
            .map(
              a => `<div class="dev-staged-item">
                <span class="dev-anno-num">#${a.number}</span>
                <div class="dev-staged-main">
                  <code class="dev-staged-sel">${escHtml(a.target?.selector || '框选区域')}</code>
                  <div class="dev-staged-comment">${a.comment ? escHtml(a.comment) : '<span class="subtitle-meta">仅标记位置</span>'}</div>
                </div>
                <button type="button" class="icon-close" data-dev-rm-staged="${escHtml(a.id)}" title="移除">${icon('x', 12)}</button>
              </div>`
            )
            .join('')}
        </div>
      </div>`
    : '';

  const messages = devData.messages || [];
  const messagesHtml = messages.length
    ? messages.map(renderMessageHtml).join('')
    : `<div class="dev-empty-state">
        <div class="dev-empty-icon">${icon('wrench', 20)}</div>
        <div class="dev-empty-title">Pluto Dev Agent 就绪</div>
        <div class="subtitle-meta">当前已停止正文编辑，可自由点击触发任何页面状态。按 <strong>D</strong> 键锁屏框选需要改进的区域，或直接输入需求让我修改 Pluto 本身。</div>
        <div class="dev-empty-chips">
          <button type="button" class="ai-quick-chip" id="btnDevEmptyCapture">按 D 键锁屏框选界面</button>
          <button type="button" class="ai-quick-chip" data-dev-quick="帮我检查当前页面有没有布局或样式上的小瑕疵，并给出优化建议">检查当前页面体验</button>
        </div>
      </div>`;

  root.innerHTML = `
    <aside id="devDrawer" class="dev-drawer" role="dialog" aria-label="Pluto Dev Agent">
      <div class="dev-drawer-hdr">
        <div class="dev-drawer-title">
          <span class="dev-brand-icon">${icon('wrench', 15)}</span>
          <div>
            <div class="dev-title-text">Pluto Dev Agent</div>
            <div class="dev-engine-sub">${escHtml(engineLabel)}</div>
          </div>
        </div>
        <div class="dev-drawer-tools">
          <button type="button" class="icon-tool-btn" id="btnDevCapture" title="锁屏框选界面标注 (D)">${icon('boxSelect', 14)}</button>
          <button type="button" class="icon-tool-btn" id="btnDevRestart" title="重启 Pluto 服务">${icon('refresh', 14)}</button>
          <button type="button" class="icon-tool-btn" id="btnDevSettings" title="Dev Agent 设置">${icon('settings', 14)}</button>
          <button type="button" class="icon-tool-btn" id="btnDevMinimize" title="收起为悬浮条">${icon('minus', 14)}</button>
          <button type="button" class="icon-tool-btn is-danger-hover" id="btnDevExit" title="退出 Dev 模式">${icon('x', 14)}</button>
        </div>
      </div>

      <div class="dev-mode-strip">
        <span>已禁止正文编辑，保留点击交互</span>
        <span class="dev-kbd-hint">按 <kbd>D</kbd> 锁屏框选</span>
      </div>

      ${
        devReconnecting
          ? `<div class="dev-reconnect-banner">
              <span class="dev-spinner"></span>
              <span>Pluto 服务正在重启，Dev Agent 状态已持久化，正在自动重连...</span>
            </div>`
          : ''
      }

      ${stagedHtml}

      <div id="devChatScroll" class="dev-chat-scroll">
        ${messagesHtml}
      </div>

      <div class="dev-composer-wrap">
        <div class="dev-composer-box">
          <textarea id="devChatInput" class="dev-chat-input" rows="1" placeholder="${
            staged.length
              ? `结合以上 ${staged.length} 处框选补充需求（Enter 发送）...`
              : '告诉 Dev Agent 你想改进 Pluto 的哪里（Enter 发送，按 D 键框选）...'
          }">${escHtml(draftInputText)}</textarea>
          <button type="button" class="btn-primary-sm ai-send-btn" id="btnDevSend" title="发送给 Dev Agent" ${isRunning || devReconnecting ? 'disabled' : ''}>
            ${icon('send', 13)}
          </button>
        </div>
        <div class="dev-composer-foot">
          <span class="subtitle-meta">${cfg.autoSnapshot !== false ? '改前自动备份，随时可回滚' : '自动备份已关闭'}</span>
          ${messages.length ? `<button type="button" class="mini-link-btn" id="btnDevClearChat">清空记录</button>` : ''}
        </div>
      </div>
    </aside>
  `;

  bindDrawerEvents();
}

function bindDrawerEvents() {
  const input = document.getElementById('devChatInput');
  if (input) {
    bindAutoGrow(input, 36, 150);
    input.addEventListener('input', () => {
      draftInputText = input.value;
    });
    input.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        startDevExecution({ instruction: input.value });
      }
    });
  }

  document.getElementById('btnDevSend')?.addEventListener('click', () => {
    startDevExecution({ instruction: input?.value || '' });
  });
  document.getElementById('btnDevCapture')?.addEventListener('click', openDevCapture);
  document.getElementById('btnDevEmptyCapture')?.addEventListener('click', openDevCapture);
  document.getElementById('btnDevRestart')?.addEventListener('click', triggerManualRestart);
  document.getElementById('btnDevSettings')?.addEventListener('click', () => openSettingsModal('dev'));
  document.getElementById('btnDevMinimize')?.addEventListener('click', () => {
    state.devDrawerOpen = false;
    persistDevUiFlags();
    renderDevUi();
  });
  document.getElementById('btnDevExit')?.addEventListener('click', () => setDevMode(false));

  document.getElementById('btnDevClearStaged')?.addEventListener('click', async () => {
    try {
      await api.clearDevAnnotations();
      devData.pendingAnnotations = [];
      syncDevTriggerButtons();
      renderDevUi();
    } catch (err) {
      showToast(`清空失败：${err.message}`);
    }
  });

  document.querySelectorAll('[data-dev-rm-staged]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api.deleteDevAnnotation(btn.dataset.devRmStaged);
        devData.pendingAnnotations = res.pendingAnnotations || [];
        syncDevTriggerButtons();
        renderDevUi();
      } catch (err) {
        showToast(`移除失败：${err.message}`);
      }
    });
  });

  document.getElementById('btnDevClearChat')?.addEventListener('click', async () => {
    try {
      await api.clearDevHistory();
      devData.messages = [];
      expandedLogIds.clear();
      renderDevUi();
    } catch (err) {
      showToast(`清空失败：${err.message}`);
    }
  });

  document.querySelectorAll('[data-dev-quick]').forEach(chip => {
    chip.addEventListener('click', () => startDevExecution({ instruction: chip.dataset.devQuick }));
  });

  document.querySelectorAll('[data-dev-cancel]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        const res = await api.cancelDevTask(btn.dataset.devCancel);
        if (res.state) devData = res.state;
        stopPolling();
        syncDevTriggerButtons();
        renderDevUi();
        showToast('已终止 Dev Agent 任务');
      } catch (err) {
        showToast(`终止失败：${err.message}`);
      }
    });
  });

  document.querySelectorAll('[data-dev-reload-page]').forEach(btn => {
    btn.addEventListener('click', () => {
      persistDevUiFlags();
      window.location.reload();
    });
  });

  document.querySelectorAll('[data-dev-restart-srv]').forEach(btn => {
    btn.addEventListener('click', triggerManualRestart);
  });

  document.querySelectorAll('[data-dev-rollback]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const taskId = btn.dataset.devRollback;
      if (!confirm('确认回滚此次 Dev Agent 修改的所有源码文件？')) return;
      try {
        const res = await api.rollbackDevTask(taskId);
        if (res.state) devData = res.state;
        renderDevUi();
        if (res.backendChanged) {
          showToast(`已回滚 ${res.restoredFiles.length} 个文件（含后端代码），正在重启服务...`);
          await triggerManualRestart();
        } else {
          showToast(`已回滚 ${res.restoredFiles.length} 个文件，点击刷新即可恢复界面`);
        }
      } catch (err) {
        showToast(`回滚失败：${err.message}`);
      }
    });
  });

  document.querySelectorAll('[data-dev-toggle-log]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const taskId = btn.dataset.devToggleLog;
      if (expandedLogIds.has(taskId)) {
        expandedLogIds.delete(taskId);
        renderDevUi();
        return;
      }
      expandedLogIds.add(taskId);
      renderDevUi();
      try {
        const detail = await api.getDevTask(taskId);
        const pre = document.querySelector(`[data-dev-loaded-log="${taskId}"]`);
        if (pre) pre.textContent = detail.logTail || '（无日志输出）';
      } catch (err) {
        const pre = document.querySelector(`[data-dev-loaded-log="${taskId}"]`);
        if (pre) pre.textContent = `日志读取失败：${err.message}`;
      }
    });
  });

  // Load any already-expanded logs
  expandedLogIds.forEach(async taskId => {
    const pre = document.querySelector(`[data-dev-loaded-log="${taskId}"]`);
    if (pre && pre.textContent === '加载日志中...') {
      try {
        const detail = await api.getDevTask(taskId);
        pre.textContent = detail.logTail || '（无日志输出）';
      } catch {}
    }
  });

  const scrollBox = document.getElementById('devChatScroll');
  if (scrollBox) scrollBox.scrollTop = scrollBox.scrollHeight;
}

// ---------------------------------------------------------------------------
// Global Keydown (`D` -> Screen Lock + Box Annotation) & Input Protection
// ---------------------------------------------------------------------------
export function handleDevKeydown(e) {
  if (!state.devMode) return false;
  if (e.isComposing || e.keyCode === 229) return false;

  const active = document.activeElement;
  const typingInDevOrSettings = Boolean(
    active &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable) &&
      (active.closest('#devAgentRoot') || isInsideSettingsModal(active))
  );

  if (e.key === 'Escape') {
    if (captureDraftBox) {
      e.preventDefault();
      captureDraftBox = null;
      renderDevUi();
      return true;
    }
    if (state.devCaptureActive) {
      e.preventDefault();
      closeDevCapture();
      return true;
    }
    return false;
  }

  if (typingInDevOrSettings) return false;

  if ((e.key === 'd' || e.key === 'D') && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    toggleDevCapture();
    return true;
  }

  return false;
}

function bindGlobalDevGuards() {
  if (globalGuardsBound) return;
  globalGuardsBound = true;

  // Hard guard against stray content edits inside app while Dev Mode is ON
  document.addEventListener(
    'beforeinput',
    e => {
      if (!state.devMode) return;
      const t = e.target;
      if (!t || t.closest?.('#devAgentRoot') || isInsideSettingsModal(t)) return;
      e.preventDefault();
    },
    true
  );

  // Also catch any dynamically created contenteditable / text input focused inside #appRoot
  document.addEventListener(
    'focusin',
    e => {
      if (!state.devMode) return;
      const t = e.target;
      if (!t || t.nodeType !== 1) return;
      if (t.closest('#devAgentRoot') || isInsideSettingsModal(t)) return;
      if (!t.closest('#appRoot')) return;
      if (t.getAttribute('contenteditable') === 'true') {
        t.dataset.devWasEditable = '1';
        t.setAttribute('contenteditable', 'false');
        t.blur?.();
      } else if (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'button', 'submit', 'range', 'color'].includes((t.type || '').toLowerCase()))) {
        if (!t.readOnly) {
          t.dataset.devWasRo = '1';
          t.readOnly = true;
        }
      }
    },
    true
  );

  window.addEventListener('pluto:dev-config-updated', e => {
    if (e.detail) {
      devData.config = e.detail;
      renderDevUi();
    }
  });
}

export async function initDevAgent() {
  bindGlobalDevGuards();
  syncDevTriggerButtons();
  applyDevReadOnlyLock();

  await refreshDevState({ silent: true });

  // If a detached Dev Agent task is already running after a Pluto restart, make sure user sees it
  if (devData.activeTaskId && !state.devMode) {
    syncDevTriggerButtons();
  }
  if (state.devMode) {
    renderDevUi();
  }
}
