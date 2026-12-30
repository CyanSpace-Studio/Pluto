/**
 * Inline Highlight & Comment engine + Color Swatches + Click-to-Edit Popover.
 * Works identically across Cards View, Doc View, and Typeset View.
 */
import {
  state,
  getCardById,
  getFiguresForCard,
  persistReviewNow,
  triggerRender,
} from './state.js';
import { copyText, showToast } from './utils.js';
import { PLUTO_MINI_SVG } from './icons.js';

export const ANNO_COLORS = [
  { id: 'amber', label: '暖黄' },
  { id: 'blue', label: '晴蓝' },
  { id: 'green', label: '青绿' },
  { id: 'pink', label: '浅粉' },
  { id: 'purple', label: '淡紫' },
];

const COLOR_STORAGE_KEY = 'pluto_anno_color';

let activeAnnoColor = (() => {
  try {
    const saved = localStorage.getItem(COLOR_STORAGE_KEY);
    if (ANNO_COLORS.some(c => c.id === saved)) return saved;
  } catch {}
  return 'amber';
})();

let pendingSelection = null; // For typeset or pre-creation selection
let editingAnnoId = null; // Active paper annotation currently open in #annoPopover

export function getActiveAnnoColor() {
  return activeAnnoColor;
}

export function setActiveAnnoColor(colorId) {
  if (!ANNO_COLORS.some(c => c.id === colorId)) return;
  activeAnnoColor = colorId;
  try {
    localStorage.setItem(COLOR_STORAGE_KEY, colorId);
  } catch {}
  syncColorDotsInToolbars();
}

function syncColorDotsInToolbars() {
  const cls = `hl-dot-circle hl-c-${activeAnnoColor}`;
  const selDot = document.getElementById('selToolbarColorDot');
  if (selDot) selDot.className = cls;
  const wbDot = document.getElementById('wbColorDot');
  if (wbDot) wbDot.className = cls;
}

export function renderColorSwatchesHtml(currentColor, dataAttr = 'data-pick-hl-color') {
  return ANNO_COLORS.map(
    c =>
      `<button type="button" class="hl-swatch-btn ${c.id === currentColor ? 'active' : ''}" ${dataAttr}="${c.id}" title="${c.label}" aria-label="${c.label}">
        <span class="hl-dot-circle hl-c-${c.id}"></span>
      </button>`
  ).join('');
}

export function closeSelToolbar() {
  const tb = document.getElementById('selToolbar');
  if (tb) tb.style.display = 'none';
  const menu = document.getElementById('selColorMenu');
  if (menu) menu.classList.add('hidden');
}

function hideAnnoPopoverDom() {
  const pop = document.getElementById('annoPopover');
  if (pop) pop.style.display = 'none';
  pendingSelection = null;
  editingAnnoId = null;
}

export function isAnnoPopoverOpen() {
  const pop = document.getElementById('annoPopover');
  return Boolean(pop && pop.style.display === 'block');
}

/**
 * Commit any typed comment and close the popover.
 * Clicking outside the popover calls this so empty or typed highlights are auto-saved!
 */
export async function closeAnnoPopover({ autoSave = true } = {}) {
  if (!isAnnoPopoverOpen()) {
    pendingSelection = null;
    editingAnnoId = null;
    return;
  }

  const inp = document.getElementById('annoInput');
  const draftComment = (inp?.value || '').trim();

  if (autoSave && editingAnnoId) {
    const anno = (state.review.inlineAnnos || []).find(a => a.id === editingAnnoId);
    const changed = anno && draftComment !== (anno.comment || '');
    hideAnnoPopoverDom();
    if (changed) {
      anno.comment = draftComment;
      await persistReviewNow();
      triggerRender();
    }
    return;
  }

  if (autoSave && pendingSelection?.isTypeset) {
    const selSnap = { ...pendingSelection };
    hideAnnoPopoverDom();
    window.dispatchEvent(
      new CustomEvent('pluto:typeset-add-anno', {
        detail: { kind: 'highlight', quote: selSnap.quote, comment: draftComment, color: activeAnnoColor, triggerAiFix: false },
      })
    );
    return;
  }

  hideAnnoPopoverDom();
}

function positionAnnoPopover(rect) {
  const pop = document.getElementById('annoPopover');
  if (!pop || !rect) return;
  const popW = Math.min(370, window.innerWidth * 0.92);
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - popW - 12));
  const top = rect.bottom + 215 < window.innerHeight ? rect.bottom + 8 : Math.max(12, rect.top - 215);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.display = 'block';
}

function renderPopoverColorRow(currentColor) {
  const box = document.getElementById('annoPopoverColors');
  if (!box) return;
  box.innerHTML = renderColorSwatchesHtml(currentColor, 'data-pop-hl-color');
  box.querySelectorAll('[data-pop-hl-color]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const nextColor = btn.dataset.popHlColor;
      setActiveAnnoColor(nextColor);
      renderPopoverColorRow(nextColor);
      if (editingAnnoId) {
        const anno = (state.review.inlineAnnos || []).find(a => a.id === editingAnnoId);
        if (anno && anno.color !== nextColor) {
          anno.color = nextColor;
          await persistReviewNow();
          // Live update highlight class in DOM without closing popover
          document.querySelectorAll(`mark.anno-mark[data-anno-id="${anno.id}"]`).forEach(mk => {
            ANNO_COLORS.forEach(c => mk.classList.remove(`anno-color-${c.id}`));
            mk.classList.add(`anno-color-${nextColor}`);
          });
          document.querySelectorAll(`[data-rail-focus-anno="${anno.id}"]`).forEach(item => {
            ANNO_COLORS.forEach(c => item.classList.remove(`anno-color-${c.id}`));
            item.classList.add(`anno-color-${nextColor}`);
          });
        }
      }
    });
  });
}

function autoSizeAnnoInput() {
  const inp = document.getElementById('annoInput');
  if (!inp) return;
  inp.style.height = 'auto';
  inp.style.height = `${Math.min(200, Math.max(64, inp.scrollHeight))}px`;
}

/**
 * Open the comment editor popover for an existing inline highlight annotation.
 */
export function openAnnoEditorForExisting(annoId, anchorRect = null) {
  const anno = (state.review.inlineAnnos || []).find(a => a.id === annoId);
  if (!anno) return;
  closeSelToolbar();
  pendingSelection = null;
  editingAnnoId = anno.id;

  const titleEl = document.getElementById('annoPopoverTitle');
  const prev = document.getElementById('annoQuotePreview');
  const inp = document.getElementById('annoInput');
  const delBtn = document.getElementById('btnDeleteAnnoPop');
  if (titleEl) titleEl.textContent = '编辑划词标注';
  if (prev) prev.textContent = `“${anno.quote}”`;
  if (inp) {
    inp.value = anno.comment || '';
    autoSizeAnnoInput();
  }
  if (delBtn) delBtn.classList.remove('hidden');

  renderPopoverColorRow(anno.color || 'amber');

  const mk = document.querySelector(`mark.anno-mark[data-anno-id="${anno.id}"]`);
  const rect = anchorRect || mk?.getBoundingClientRect() || { left: window.innerWidth / 2 - 180, top: 180, bottom: 200 };
  positionAnnoPopover(rect);
  setTimeout(() => {
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }, 15);
}

/**
 * Immediately create a colored highlight for the selected text, persist & render it,
 * and open the optional comment popover (clicking outside keeps it saved).
 */
export async function createHighlightFromSelection(selData, colorId = null) {
  if (!selData || !selData.quote) return;
  const chosenColor = colorId && ANNO_COLORS.some(c => c.id === colorId) ? colorId : activeAnnoColor;
  setActiveAnnoColor(chosenColor);
  closeSelToolbar();

  if (selData.isTypeset) {
    pendingSelection = { ...selData, color: chosenColor };
    editingAnnoId = null;
    const titleEl = document.getElementById('annoPopoverTitle');
    const prev = document.getElementById('annoQuotePreview');
    const inp = document.getElementById('annoInput');
    const delBtn = document.getElementById('btnDeleteAnnoPop');
    if (titleEl) titleEl.textContent = '添加排版标注';
    if (prev) prev.textContent = `“${selData.quote}”`;
    if (inp) {
      inp.value = '';
      autoSizeAnnoInput();
    }
    if (delBtn) delBtn.classList.add('hidden');
    renderPopoverColorRow(chosenColor);
    positionAnnoPopover(selData.rect);
    setTimeout(() => inp?.focus(), 15);
    return;
  }

  const anno = {
    id: 'a_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    secId: selData.secId,
    cardId: selData.cardId || null,
    lang: selData.lang || 'zh',
    quote: selData.quote,
    comment: '',
    color: chosenColor,
  };
  if (!Array.isArray(state.review.inlineAnnos)) state.review.inlineAnnos = [];
  state.review.inlineAnnos.push(anno);

  try {
    window.getSelection()?.removeAllRanges();
  } catch {}

  await persistReviewNow();
  triggerRender();

  // Open comment editor right below the freshly created highlight
  const mk = document.querySelector(`mark.anno-mark[data-anno-id="${anno.id}"]`);
  openAnnoEditorForExisting(anno.id, mk?.getBoundingClientRect() || selData.rect);
}

// Backward-compatible export name
export function openAnnoPopoverForSelection(selData, colorId = null) {
  return createHighlightFromSelection(selData, colorId);
}

export async function saveInlineAnno({ triggerAiFix = false } = {}) {
  const comment = (document.getElementById('annoInput')?.value || '').trim();

  if (pendingSelection?.isTypeset) {
    const selSnap = { ...pendingSelection };
    hideAnnoPopoverDom();
    window.dispatchEvent(
      new CustomEvent('pluto:typeset-add-anno', {
        detail: {
          kind: 'highlight',
          quote: selSnap.quote,
          comment,
          color: selSnap.color || activeAnnoColor,
          triggerAiFix,
        },
      })
    );
    return;
  }

  if (!editingAnnoId) {
    hideAnnoPopoverDom();
    return;
  }

  const anno = (state.review.inlineAnnos || []).find(a => a.id === editingAnnoId);
  hideAnnoPopoverDom();
  if (!anno) return;

  anno.comment = comment;
  await persistReviewNow();
  triggerRender();

  if (triggerAiFix) {
    const scope = state.paperMode === 'cards' && anno.cardId ? 'card' : 'section';
    const targetId = scope === 'card' ? anno.cardId : anno.secId;
    window.dispatchEvent(
      new CustomEvent('pluto:ai-fix-anno', {
        detail: { scope, targetId, annotation: anno },
      })
    );
  } else {
    showToast(comment ? '已保存划词批注' : '已暂存高亮标注');
  }
}

export async function deleteInlineAnno(annoId) {
  if (editingAnnoId === annoId) hideAnnoPopoverDom();
  state.review.inlineAnnos = (state.review.inlineAnnos || []).filter(a => a.id !== annoId);
  await persistReviewNow();
  triggerRender();
  showToast('已删除该条批注');
}

export function focusAnnoHighlight(annoId) {
  const mk = document.querySelector(`mark.anno-mark[data-anno-id="${annoId}"]`);
  if (!mk) return;
  mk.scrollIntoView({ behavior: 'smooth', block: 'center' });
  mk.classList.add('anno-pulse');
  setTimeout(() => mk.classList.remove('anno-pulse'), 1200);
}

export function focusAnnoCard(annoId) {
  const card =
    document.querySelector(`[data-rail-focus-anno="${annoId}"]`) ||
    document.querySelector(`.anno-card[data-anno-card="${annoId}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.style.borderColor = 'var(--primary)';
  setTimeout(() => {
    card.style.borderColor = '';
  }, 1200);
}

function createAnnoMarkEl(anno) {
  const color = ANNO_COLORS.some(c => c.id === anno.color) ? anno.color : 'amber';
  const mark = document.createElement('mark');
  mark.className = `anno-mark anno-color-${color}`;
  mark.dataset.annoId = anno.id;
  mark.title = anno.comment ? `${anno.comment}（点击编辑）` : '点击编辑批注评论';
  mark.addEventListener('click', e => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // Don't hijack drag selection
    e.stopPropagation();
    openAnnoEditorForExisting(anno.id, mark.getBoundingClientRect());
  });
  return mark;
}

function highlightTextInRoot(root, quote, anno) {
  if (!root || !quote) return false;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      if (node.parentElement && node.parentElement.closest('mark.anno-mark, script, style, textarea, button')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const textNodes = [];
  let n;
  while ((n = walker.nextNode())) textNodes.push(n);

  // Fast path: match within a single text node
  for (const tn of textNodes) {
    const idx = tn.nodeValue.indexOf(quote);
    if (idx !== -1) {
      const range = document.createRange();
      range.setStart(tn, idx);
      range.setEnd(tn, idx + quote.length);
      try {
        range.surroundContents(createAnnoMarkEl(anno));
        return true;
      } catch {
        return false;
      }
    }
  }

  // Fallback path: match across inline tags (strong, em, code, cite-ref)
  const segments = [];
  let fullText = '';
  for (const tn of textNodes) {
    const start = fullText.length;
    fullText += tn.nodeValue;
    segments.push({ node: tn, start, end: fullText.length });
  }
  const matchStart = fullText.indexOf(quote);
  if (matchStart === -1) return false;
  const matchEnd = matchStart + quote.length;

  let wrappedAny = false;
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i];
    if (seg.end <= matchStart || seg.start >= matchEnd) continue;
    const localStart = Math.max(0, matchStart - seg.start);
    const localEnd = Math.min(seg.node.nodeValue.length, matchEnd - seg.start);
    if (localEnd <= localStart) continue;
    const range = document.createRange();
    range.setStart(seg.node, localStart);
    range.setEnd(seg.node, localEnd);
    try {
      range.surroundContents(createAnnoMarkEl(anno));
      wrappedAny = true;
    } catch {}
  }
  return wrappedAny;
}

export function applyHighlights() {
  if (state.review.annoMode !== 'full') return;
  for (const a of state.review.inlineAnnos || []) {
    let candidates = [];
    if (a.cardId) {
      candidates = Array.from(
        document.querySelectorAll(`.prose-body[data-card-id="${a.cardId}"][data-lang="${a.lang}"]`)
      );
    }
    if (!candidates.length && a.secId) {
      candidates = Array.from(
        document.querySelectorAll(`.prose-body[data-sec-id="${a.secId}"][data-lang="${a.lang}"]`)
      );
    }
    for (const root of candidates) {
      if (root.textContent.includes(a.quote)) {
        if (highlightTextInRoot(root, a.quote, a)) break;
      }
    }
  }
}

export function copyAllNotes() {
  const sections = state.paper?.sections || [];
  const blocks = [];
  let totalCount = 0;

  for (const s of sections) {
    const secCards = state.cards.filter(c => c.sectionId === s.id);
    const secAnnos = (state.review.inlineAnnos || []).filter(a => a.secId === s.id);
    const secNote = (state.review.sectionNotes || {})[s.id];
    const cardNotesLines = [];

    for (const c of secCards) {
      const cn = (state.review.cardNotes || {})[c.id];
      if (cn) {
        totalCount++;
        cardNotesLines.push(`- 卡片 [${c.id} ${c.labelZh}] 笔记：${cn}`);
      }
    }

    if (!secAnnos.length && !secNote && !cardNotesLines.length) continue;

    const lines = [`【${s.titleZh}】`];
    secAnnos.forEach((a, idx) => {
      totalCount++;
      const cardTag = a.cardId ? ` / 卡片 ${a.cardId}` : '';
      lines.push(`${idx + 1}. 原文摘录（${a.lang === 'en' ? 'EN' : 'ZH'}${cardTag}）：`);
      lines.push(`> ${a.quote}`);
      lines.push(`批注：${a.comment || '（仅高亮标记）'}`);
    });
    if (cardNotesLines.length) {
      lines.push(...cardNotesLines);
    }
    if (secNote) {
      totalCount++;
      lines.push(`本节总评：${secNote}`);
    }
    blocks.push(lines.join('\n'));
  }

  const allFigAnnos = state.review.figureAnnos || [];
  if (allFigAnnos.length) {
    const figLines = ['【图片批注】'];
    allFigAnnos.forEach((fa, i) => {
      totalCount++;
      const isBox = typeof fa.x === 'number' && typeof fa.y === 'number' && typeof fa.w === 'number' && typeof fa.h === 'number';
      if (isBox) {
        figLines.push(`${i + 1}. [${fa.figureId}${fa.cardId ? ` / ${fa.cardId}` : ''} 框选] 区域(${Math.round(fa.x * 100)}%,${Math.round(fa.y * 100)}%,${Math.round(fa.w * 100)}%x${Math.round(fa.h * 100)}%)：${fa.comment || '（仅框选标记）'}`);
      } else {
        figLines.push(`${i + 1}. [${fa.figureId} 注释] ${fa.comment}`);
      }
    });
    blocks.push(figLines.join('\n'));
  }

  if (!totalCount) {
    showToast('还没有填写批注（可选中正文任意句子划词批注）');
    return;
  }

  const text = `以下是我对 ${state.paper?.badge || state.paperId} 的审阅批注与修改意见：\n\n` + blocks.join('\n\n');
  copyText(text, `已复制 ${totalCount} 条批注，直接粘贴发给 AI 即可`);
}

export function copySingleCardForAI(cardId) {
  const card = getCardById(cardId);
  if (!card) return;
  const annos = (state.review.inlineAnnos || []).filter(a => a.cardId === cardId);
  const note = (state.review.cardNotes || {})[cardId] || '';
  const citeKeys = (card.citations || []).map(k => `\\cite{${k}}`).join(', ');
  const relList = (card.relatedCards || [])
    .map(r => {
      const target = getCardById(r.cardId);
      return target ? `- ${target.id} (${r.relationZh}): ${target.labelZh}` : null;
    })
    .filter(Boolean);

  const parts = [
    `请帮我审阅/润色下面这张论文卡片（${state.paper?.badge || state.paperId} / ${card.id}）：`,
    `标题：${card.labelZh} / ${card.labelEn}`,
  ];
  if (card.subheadingZh || card.subheadingEn) {
    parts.push(`子节：${card.subheadingZh || card.subheadingEn}`);
  }
  if (citeKeys) parts.push(`关联引用：${citeKeys}`);
  if (relList.length) parts.push(`关联卡片：\n${relList.join('\n')}`);
  if (card.zh) parts.push(`\n【中文稿】\n${card.zh}`);
  if (card.en) parts.push(`\n【English】\n${card.en}`);
  if (annos.length) {
    parts.push(
      `\n【本卡划词批注】\n` +
        annos.map((a, i) => `${i + 1}. (${a.lang.toUpperCase()}) "${a.quote}" -> ${a.comment || '（仅高亮标记）'}`).join('\n')
    );
  }
  const cardFigs = getFiguresForCard(card);
  const figIds = new Set(cardFigs.map(f => f.id));
  const figAnnos = (state.review.figureAnnos || []).filter(fa => figIds.has(fa.figureId));
  if (figAnnos.length) {
    parts.push(
      `\n【相关图片批注】\n` +
        figAnnos
          .map((fa, i) => {
            const isBox = typeof fa.x === 'number' && typeof fa.y === 'number';
            return `${i + 1}. [${fa.figureId} ${isBox ? '框选' : '注释'}] ${fa.comment || '（仅框选标记）'}`;
          })
          .join('\n')
    );
  }
  if (note) {
    parts.push(`\n【本卡审阅笔记】\n${note}`);
  }
  copyText(parts.join('\n'), `已复制卡片 ${card.id}（含批注与关联信息），可粘贴给 AI`);
}

export function initSelectionListeners() {
  syncColorDotsInToolbars();

  const selMenu = document.getElementById('selColorMenu');
  const rebuildSelMenu = () => {
    if (!selMenu) return;
    selMenu.innerHTML = renderColorSwatchesHtml(activeAnnoColor, 'data-sel-hl-color');
    selMenu.querySelectorAll('[data-sel-hl-color]').forEach(btn => {
      btn.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
        const col = btn.dataset.selHlColor;
        const snap = pendingSelection ? { ...pendingSelection } : null;
        if (snap) createHighlightFromSelection(snap, col);
      });
    });
  };
  rebuildSelMenu();

  document.getElementById('btnAddInlineAnno')?.addEventListener('mousedown', e => {
    e.preventDefault();
    const snap = pendingSelection ? { ...pendingSelection } : null;
    if (snap) createHighlightFromSelection(snap, activeAnnoColor);
  });

  document.getElementById('btnSelColorToggle')?.addEventListener('mousedown', e => {
    e.preventDefault();
    e.stopPropagation();
    rebuildSelMenu();
    selMenu?.classList.toggle('hidden');
  });

  document.getElementById('btnCloseAnnoPopover')?.addEventListener('click', () => closeAnnoPopover({ autoSave: true }));
  document.getElementById('btnDeleteAnnoPop')?.addEventListener('click', () => {
    if (editingAnnoId) deleteInlineAnno(editingAnnoId);
    else hideAnnoPopoverDom();
  });
  document.getElementById('btnSaveAnno')?.addEventListener('click', () => saveInlineAnno({ triggerAiFix: false }));
  const fixBtn = document.getElementById('btnFixAnno');
  if (fixBtn) {
    fixBtn.innerHTML = `<span>修改</span>${PLUTO_MINI_SVG}`;
    fixBtn.addEventListener('click', () => saveInlineAnno({ triggerAiFix: true }));
  }

  const annoInp = document.getElementById('annoInput');
  annoInp?.addEventListener('input', autoSizeAnnoInput);
  annoInp?.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      saveInlineAnno({ triggerAiFix: false });
    } else if (e.key === 'Escape') {
      closeAnnoPopover({ autoSave: true });
    }
  });

  document.addEventListener('mouseup', e => {
    if (state.devMode) return;
    const inTypeset = state.workspace === 'typeset';
    if (state.workspace !== 'paper' && !inTypeset) return;
    if (!inTypeset && state.review.annoMode !== 'full') return;
    if (state.composingCardId) return;
    if (
      e.target.closest(
        '#selToolbar, #annoPopover, #wysiwygBubble, #citeAutoPopover, #citeRefPopover, .compose-box, .cards-rail, .doc-card-jump, button, textarea, input, select'
      )
    ) {
      return;
    }
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        closeSelToolbar();
        return;
      }
      const quote = sel.toString().replace(/\s+/g, ' ').trim();
      if (quote.length < 1) {
        closeSelToolbar();
        return;
      }
      const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
      const tsPaperEl = inTypeset ? anchorEl && anchorEl.closest('.ts-paper-page') : null;
      const proseEl = !inTypeset ? anchorEl && anchorEl.closest('.prose-body[data-sec-id]') : null;
      if (!proseEl && !tsPaperEl) {
        closeSelToolbar();
        return;
      }
      // If prose is actively editable WYSIWYG, wysiwygBubble handles both formatting & inline highlight
      const activeEditEl = proseEl || tsPaperEl;
      if (activeEditEl.isContentEditable && activeEditEl.dataset.wysiwygCard) {
        closeSelToolbar();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        closeSelToolbar();
        return;
      }
      pendingSelection = inTypeset
        ? { isTypeset: true, quote, rect }
        : {
            secId: proseEl.dataset.secId,
            cardId: proseEl.dataset.cardId || null,
            lang: proseEl.dataset.lang || (state.langMode === 'en' ? 'en' : 'zh'),
            quote,
            rect,
          };
      syncColorDotsInToolbars();
      const tb = document.getElementById('selToolbar');
      const left = Math.max(12, Math.min(rect.left + rect.width / 2 - 36, window.innerWidth - 96));
      const top = Math.max(12, rect.top - 42);
      tb.style.left = `${left}px`;
      tb.style.top = `${top}px`;
      tb.style.display = 'flex';
    }, 10);
  });

  // Click outside auto-saves comment & closes popover/toolbar
  document.addEventListener('mousedown', e => {
    if (!e.target.closest('#selToolbar')) {
      closeSelToolbar();
    }
    if (isAnnoPopoverOpen() && !e.target.closest('#annoPopover, mark.anno-mark')) {
      closeAnnoPopover({ autoSave: true });
    }
  });
}
