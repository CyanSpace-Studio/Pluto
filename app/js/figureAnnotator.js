/**
 * Interactive Box-Select Figure Annotator.
 * Drag anywhere on a figure SVG to draw a rectangle and attach a comment.
 * Saved annotations use normalized coordinates [0..1] so they scale cleanly.
 */
import { api } from './api.js';
import {
  state,
  persistReviewNow,
  triggerRender,
} from './state.js';
import { escHtml, showToast } from './utils.js';
import { icon, PLUTO_MINI_SVG } from './icons.js';
import { renderTagPickerHtml, bindTagPickers } from './tagPicker.js';

let pendingFigBox = null;
let popoverReady = false;

function ensureFigPopover() {
  let pop = document.getElementById('figAnnoPopover');
  if (pop) return pop;
  pop = document.createElement('div');
  pop.id = 'figAnnoPopover';
  pop.className = 'fig-anno-popover hidden';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Add figure box comment');
  pop.innerHTML = `
    <div class="popover-hdr">
      <span>图片框选标注</span>
      <button type="button" id="btnCloseFigPop" class="icon-close">${icon('x', 14)}</button>
    </div>
    <textarea id="figAnnoInput" rows="2" placeholder="输入修改意见（可留空仅框选标记，⌘/Ctrl + Enter 暂存）..."></textarea>
    <div class="popover-actions">
      <button type="button" id="btnCancelFigAnno" class="btn-subtle">取消</button>
      <button type="button" id="btnSaveFigAnno" class="btn-subtle">暂存</button>
      <button type="button" id="btnFixFigAnno" class="btn-primary btn-pluto-fix"><span>修改</span>${PLUTO_MINI_SVG}</button>
    </div>
  `;
  document.body.appendChild(pop);

  if (!popoverReady) {
    popoverReady = true;
    document.getElementById('btnCloseFigPop').addEventListener('click', closeFigPopover);
    document.getElementById('btnCancelFigAnno').addEventListener('click', closeFigPopover);
    document.getElementById('btnSaveFigAnno').addEventListener('click', () => saveFigAnno({ triggerAiFix: false }));
    document.getElementById('btnFixFigAnno').addEventListener('click', () => saveFigAnno({ triggerAiFix: true }));
    const figInp = document.getElementById('figAnnoInput');
    const resizeFigInp = () => {
      figInp.style.height = 'auto';
      figInp.style.height = `${Math.min(200, Math.max(68, figInp.scrollHeight))}px`;
    };
    figInp.addEventListener('input', resizeFigInp);
    figInp.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        saveFigAnno();
      } else if (e.key === 'Escape') {
        closeFigPopover();
      }
    });
  }
  return pop;
}

export function closeFigPopover() {
  const pop = document.getElementById('figAnnoPopover');
  if (pop) pop.classList.add('hidden');
  document.querySelectorAll('.fig-draw-rect').forEach(el => el.classList.add('hidden'));
  pendingFigBox = null;
}

function openFigPopover(clientX, clientY) {
  const pop = ensureFigPopover();
  const inp = document.getElementById('figAnnoInput');
  inp.value = '';
  const popW = Math.min(340, window.innerWidth * 0.9);
  const left = Math.max(12, Math.min(clientX, window.innerWidth - popW - 12));
  const top = clientY + 185 < window.innerHeight ? clientY + 10 : Math.max(12, clientY - 175);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.classList.remove('hidden');
  setTimeout(() => inp.focus(), 10);
}

async function saveFigAnno({ triggerAiFix = false } = {}) {
  if (!pendingFigBox) return;
  const comment = document.getElementById('figAnnoInput').value.trim();
  const box = { ...pendingFigBox };
  if (!Array.isArray(state.review.figureAnnos)) state.review.figureAnnos = [];
  const figAnno = {
    id: 'fa_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    figureId: box.figureId,
    cardId: box.cardId || null,
    x: Number(box.x.toFixed(4)),
    y: Number(box.y.toFixed(4)),
    w: Number(box.w.toFixed(4)),
    h: Number(box.h.toFixed(4)),
    comment,
    createdAt: new Date().toISOString(),
  };
  state.review.figureAnnos.push(figAnno);
  closeFigPopover();
  await persistReviewNow();
  triggerRender();

  if (triggerAiFix) {
    const targetCardId = figAnno.cardId || state.activeCardId;
    const scope = state.paperMode === 'cards' && targetCardId ? 'card' : 'section';
    const targetId = scope === 'card' ? targetCardId : state.activeSectionId;
    window.dispatchEvent(
      new CustomEvent('pluto:ai-fix-anno', {
        detail: { scope, targetId, annotation: figAnno },
      })
    );
  } else {
    showToast(comment ? '已暂存图片框选批注' : '已添加图片框选标记');
  }
}

function cleanFigText(s) {
  return String(s || '').replace(/[\u00b7\u2014]/g, ' ');
}

function renderFigureTagDropdownHtml(fig) {
  return renderTagPickerHtml({
    scope: 'figure',
    targetId: fig.id,
    currentTags: fig.tags || [],
    isOpen: state.tagPopoverFigureId === fig.id,
  });
}

export function renderInteractiveFigureHtml(fig, isEn, contextCardId = null) {
  if (!fig) return '';
  const showComments = state.review.annoMode === 'full';
  const isDrawOn = showComments && state.activeFigureDrawId === fig.id;
  const title = cleanFigText(isEn ? fig.titleEn : fig.titleZh);
  const caption = cleanFigText(isEn ? fig.captionEn : fig.captionZh);

  const annos = (state.review.figureAnnos || []).filter(a => a.figureId === fig.id);
  const isBoxAnno = a =>
    typeof a.x === 'number' && typeof a.y === 'number' && typeof a.w === 'number' && typeof a.h === 'number';
  const noteAnnos = annos.filter(a => a.kind === 'note' || !isBoxAnno(a));
  const boxAnnos = annos.filter(a => a.kind !== 'note' && isBoxAnno(a));

  const boxesHtml = showComments
    ? boxAnnos
        .map(
          (a, idx) => `
        <div class="fig-anno-box"
             data-fig-box-id="${escHtml(a.id)}"
             title="${escHtml(a.comment)}"
             style="left:${(a.x * 100).toFixed(2)}%;top:${(a.y * 100).toFixed(2)}%;width:${(a.w * 100).toFixed(2)}%;height:${(a.h * 100).toFixed(2)}%;">
          <span class="fig-anno-num">${idx + 1}</span>
        </div>`
        )
        .join('')
    : '';

  const listItems = [
    ...noteAnnos.map(
      a => `
        <div class="fig-anno-item is-note-item" data-fig-item-id="${escHtml(a.id)}">
          <span class="fig-anno-note-badge">注</span>
          <span class="fig-anno-comment">${escHtml(a.comment)}</span>
          <button type="button" class="icon-close" data-del-fig-anno="${escHtml(a.id)}" title="删除">${icon('x', 12)}</button>
        </div>`
    ),
    ...boxAnnos.map(
      (a, idx) => `
        <div class="fig-anno-item" data-fig-item-id="${escHtml(a.id)}">
          <span class="fig-anno-num-inline">${idx + 1}</span>
          <span class="fig-anno-comment">${a.comment ? escHtml(a.comment) : '<span class="subtitle-meta">仅框选标记</span>'}</span>
          <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-fix-fig-anno="${escHtml(a.id)}" title="让 Pluto AI 修复此标注">${PLUTO_MINI_SVG}</button>
          <button type="button" class="icon-close" data-del-fig-anno="${escHtml(a.id)}" title="删除">${icon('x', 12)}</button>
        </div>`
    ),
  ];

  const listHtml =
    showComments && listItems.length
      ? `<div class="fig-anno-list">${listItems.join('')}</div>`
      : '';

  return `
    <figure class="fig-card" id="fig-${fig.number}" data-fig-card="${escHtml(fig.id)}">
      <div class="fig-hdr">
        <span style="font-weight:700;">${title}</span>
        <div class="fig-hdr-actions">
          ${renderFigureTagDropdownHtml(fig)}
          ${
            showComments
              ? `<button type="button" class="icon-tool-btn fig-draw-toggle ${isDrawOn ? 'active' : ''}" data-toggle-fig-draw="${escHtml(fig.id)}" title="框选批注" aria-pressed="${isDrawOn}">${icon('boxSelect', 14)}</button>`
              : ''
          }
        </div>
      </div>
      <div class="fig-svg-wrap">
        <div class="fig-canvas-wrap ${isDrawOn ? 'is-annotatable' : ''}" data-fig-canvas="${escHtml(fig.id)}" data-fig-context-card="${escHtml(contextCardId || '')}">
          <div class="fig-svg-box">${cleanFigText(fig.svgHtml)}</div>
          <div class="fig-anno-overlay">
            ${boxesHtml}
            <div class="fig-draw-rect hidden"></div>
          </div>
        </div>
      </div>
      ${listHtml}
      <figcaption class="fig-caption">${caption}</figcaption>
    </figure>
  `;
}

let activeDrag = null;
let globalDragBound = false;

function ensureGlobalDragListeners() {
  if (globalDragBound) return;
  globalDragBound = true;

  window.addEventListener('mousemove', e => {
    if (!activeDrag) return;
    const { drawRect, rectSnap, startX, startY } = activeDrag;
    const curX = Math.max(0, Math.min(e.clientX - rectSnap.left, rectSnap.width));
    const curY = Math.max(0, Math.min(e.clientY - rectSnap.top, rectSnap.height));
    drawRect.style.left = `${Math.min(startX, curX)}px`;
    drawRect.style.top = `${Math.min(startY, curY)}px`;
    drawRect.style.width = `${Math.abs(curX - startX)}px`;
    drawRect.style.height = `${Math.abs(curY - startY)}px`;
  });

  window.addEventListener('mouseup', e => {
    if (!activeDrag) return;
    const { canvas, drawRect, rectSnap, startX, startY } = activeDrag;
    activeDrag = null;
    const curX = Math.max(0, Math.min(e.clientX - rectSnap.left, rectSnap.width));
    const curY = Math.max(0, Math.min(e.clientY - rectSnap.top, rectSnap.height));
    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);
    const cw = rectSnap.width || 1;
    const ch = rectSnap.height || 1;

    if (width < 16 || height < 16) {
      drawRect.classList.add('hidden');
      return;
    }

    pendingFigBox = {
      figureId: canvas.dataset.figCanvas,
      cardId: canvas.dataset.figContextCard || null,
      x: left / cw,
      y: top / ch,
      w: width / cw,
      h: height / ch,
    };
    openFigPopover(e.clientX, e.clientY);
  });
}

const figTagSeq = new Map();

async function saveFigureTags(figureId, nextTags) {
  const fig = (state.figures || []).find(f => f.id === figureId);
  if (!fig) return;
  const seq = (figTagSeq.get(figureId) || 0) + 1;
  figTagSeq.set(figureId, seq);
  try {
    const updated = await api.updateFigure(state.paperId, figureId, { tags: nextTags });
    if (figTagSeq.get(figureId) !== seq) return;
    fig.tags = Array.isArray(updated.tags) ? updated.tags : nextTags;
    triggerRender();
  } catch (err) {
    if (figTagSeq.get(figureId) === seq) showToast(`标签保存失败：${err.message}`);
  }
}

export function bindFigureAnnotators(root) {
  if (!root) return;
  const showComments = state.review.annoMode === 'full';
  ensureGlobalDragListeners();

  // Figure tag menu bindings via shared tagPicker
  bindTagPickers(root, {
    scope: 'figure',
    onToggleOpen: fid => {
      state.tagPopoverFigureId = state.tagPopoverFigureId === fid ? null : fid;
      state.tagPopoverCardId = null;
      triggerRender();
    },
    onChangeTags: (fid, updater) => {
      const fig = (state.figures || []).find(f => f.id === fid);
      if (!fig) return;
      const next = updater(Array.isArray(fig.tags) ? fig.tags : []);
      fig.tags = next;
      triggerRender();
      saveFigureTags(fid, next);
    },
  });

  // Icon-only box-select toggle (default OFF)
  root.querySelectorAll('[data-toggle-fig-draw]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const fid = btn.dataset.toggleFigDraw;
      state.activeFigureDrawId = state.activeFigureDrawId === fid ? null : fid;
      triggerRender();
    });
  });

  // Sync clicks between box overlays and list items
  root.querySelectorAll('[data-fig-box-id]').forEach(box => {
    box.addEventListener('click', e => {
      e.stopPropagation();
      const id = box.dataset.figBoxId;
      const item = root.querySelector(`[data-fig-item-id="${id}"]`);
      if (item) {
        item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        item.classList.add('fig-pulse');
        setTimeout(() => item.classList.remove('fig-pulse'), 1100);
      }
    });
  });

  root.querySelectorAll('[data-fig-item-id]').forEach(item => {
    item.addEventListener('click', e => {
      if (e.target.closest('[data-del-fig-anno], [data-fix-fig-anno]')) return;
      const id = item.dataset.figItemId;
      const box = root.querySelector(`[data-fig-box-id="${id}"]`);
      if (box) {
        box.scrollIntoView({ behavior: 'smooth', block: 'center' });
        box.classList.add('fig-pulse');
        setTimeout(() => box.classList.remove('fig-pulse'), 1100);
      }
    });
  });

  root.querySelectorAll('[data-fix-fig-anno]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.fixFigAnno;
      const fa = (state.review.figureAnnos || []).find(a => a.id === id);
      if (!fa) return;
      const targetCardId = fa.cardId || state.activeCardId;
      const scope = state.paperMode === 'cards' && targetCardId ? 'card' : 'section';
      const targetId = scope === 'card' ? targetCardId : state.activeSectionId;
      window.dispatchEvent(new CustomEvent('pluto:ai-fix-anno', { detail: { scope, targetId, annotation: fa } }));
    });
  });

  root.querySelectorAll('[data-del-fig-anno]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const id = btn.dataset.delFigAnno;
      state.review.figureAnnos = (state.review.figureAnnos || []).filter(a => a.id !== id);
      await persistReviewNow();
      triggerRender();
      showToast('已删除图片批注');
    });
  });

  if (!showComments) return;

  root.querySelectorAll('.fig-canvas-wrap.is-annotatable').forEach(canvas => {
    const drawRect = canvas.querySelector('.fig-draw-rect');
    if (!drawRect) return;
    canvas.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      if (e.target.closest('.fig-anno-box, button')) return;
      e.preventDefault();
      e.stopPropagation();
      const rectSnap = canvas.getBoundingClientRect();
      const startX = Math.max(0, Math.min(e.clientX - rectSnap.left, rectSnap.width));
      const startY = Math.max(0, Math.min(e.clientY - rectSnap.top, rectSnap.height));
      activeDrag = { canvas, drawRect, rectSnap, startX, startY };
      drawRect.style.left = `${startX}px`;
      drawRect.style.top = `${startY}px`;
      drawRect.style.width = '0px';
      drawRect.style.height = '0px';
      drawRect.classList.remove('hidden');
    });
  });
}
