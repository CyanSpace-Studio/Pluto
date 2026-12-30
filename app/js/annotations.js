/**
 * Inline Highlight & Comment engine + AI-ready copy helpers.
 * Works seamlessly across both Doc View and Cards View.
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

let pendingSelection = null;

export function closeSelToolbar() {
  const tb = document.getElementById('selToolbar');
  if (tb) tb.style.display = 'none';
}

export function closeAnnoPopover() {
  const pop = document.getElementById('annoPopover');
  if (pop) pop.style.display = 'none';
  pendingSelection = null;
}

export function openAnnoPopoverForSelection(selData) {
  if (!selData || !selData.quote) return;
  pendingSelection = selData;
  openAnnoPopover();
}

export function openAnnoPopover() {
  if (!pendingSelection) return;
  closeSelToolbar();
  const pop = document.getElementById('annoPopover');
  const prev = document.getElementById('annoQuotePreview');
  const inp = document.getElementById('annoInput');
  prev.textContent = `“${pendingSelection.quote}”`;
  inp.value = '';
  const r = pendingSelection.rect;
  const popW = Math.min(370, window.innerWidth * 0.92);
  const left = Math.max(12, Math.min(r.left, window.innerWidth - popW - 12));
  const top = r.bottom + 210 < window.innerHeight ? r.bottom + 8 : Math.max(12, r.top - 210);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.display = 'block';
  setTimeout(() => inp.focus(), 10);
}

export async function saveInlineAnno({ triggerAiFix = false } = {}) {
  if (!pendingSelection) return;
  const comment = document.getElementById('annoInput').value.trim();
  const selSnapshot = { ...pendingSelection };

  // Typeset canvas / preview highlight annotations delegate to typesetView
  if (selSnapshot.isTypeset) {
    closeAnnoPopover();
    window.dispatchEvent(
      new CustomEvent('pluto:typeset-add-anno', {
        detail: {
          kind: 'highlight',
          quote: selSnapshot.quote,
          comment,
          triggerAiFix,
        },
      })
    );
    return;
  }

  const anno = {
    id: 'a_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    secId: selSnapshot.secId,
    cardId: selSnapshot.cardId || null,
    lang: selSnapshot.lang,
    quote: selSnapshot.quote,
    comment,
  };
  state.review.inlineAnnos.push(anno);
  closeAnnoPopover();
  await persistReviewNow();
  triggerRender();

  if (triggerAiFix) {
    const scope = state.paperMode === 'cards' && anno.cardId ? 'card' : anno.cardId ? 'card' : 'section';
    const targetId = scope === 'card' ? anno.cardId : anno.secId;
    window.dispatchEvent(
      new CustomEvent('pluto:ai-fix-anno', {
        detail: { scope, targetId, annotation: anno },
      })
    );
  } else {
    showToast(comment ? '已暂存划词批注' : '已高亮标注');
  }
}

export async function deleteInlineAnno(annoId) {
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
  const card = document.querySelector(`.anno-card[data-anno-card="${annoId}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.style.borderColor = 'var(--primary)';
  setTimeout(() => {
    card.style.borderColor = '';
  }, 1200);
}

function highlightTextInRoot(root, quote, annoId) {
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
  for (const tn of textNodes) {
    const idx = tn.nodeValue.indexOf(quote);
    if (idx !== -1) {
      const range = document.createRange();
      range.setStart(tn, idx);
      range.setEnd(tn, idx + quote.length);
      const mark = document.createElement('mark');
      mark.className = 'anno-mark';
      mark.dataset.annoId = annoId;
      mark.title = '点击定位到对应批注';
      mark.onclick = e => {
        e.stopPropagation();
        focusAnnoCard(annoId);
      };
      try {
        range.surroundContents(mark);
        return true;
      } catch {
        return false;
      }
    }
  }
  return false;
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
        if (highlightTextInRoot(root, a.quote, a.id)) break;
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
      lines.push(`批注：${a.comment}`);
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
        figLines.push(`${i + 1}. [${fa.figureId}${fa.cardId ? ` / ${fa.cardId}` : ''} 框选] 区域(${Math.round(fa.x * 100)}%,${Math.round(fa.y * 100)}%,${Math.round(fa.w * 100)}%x${Math.round(fa.h * 100)}%)：${fa.comment}`);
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
        annos.map((a, i) => `${i + 1}. (${a.lang.toUpperCase()}) "${a.quote}" → ${a.comment}`).join('\n')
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
            return `${i + 1}. [${fa.figureId} ${isBox ? '框选' : '注释'}] ${fa.comment}`;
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
  document.getElementById('btnAddInlineAnno').addEventListener('mousedown', e => {
    e.preventDefault();
    openAnnoPopover();
  });
  document.getElementById('btnCloseAnnoPopover').addEventListener('click', closeAnnoPopover);
  document.getElementById('btnCancelAnno').addEventListener('click', closeAnnoPopover);
  document.getElementById('btnSaveAnno').addEventListener('click', () => saveInlineAnno({ triggerAiFix: false }));
  const fixBtn = document.getElementById('btnFixAnno');
  if (fixBtn) {
    fixBtn.innerHTML = `<span>修改</span>${PLUTO_MINI_SVG}`;
    fixBtn.addEventListener('click', () => saveInlineAnno({ triggerAiFix: true }));
  }
  const annoInp = document.getElementById('annoInput');
  const resizeAnno = () => {
    annoInp.style.height = 'auto';
    annoInp.style.height = `${Math.min(200, Math.max(68, annoInp.scrollHeight))}px`;
  };
  annoInp.addEventListener('input', resizeAnno);
  annoInp.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      saveInlineAnno();
    } else if (e.key === 'Escape') {
      closeAnnoPopover();
    }
  });

  document.addEventListener('mouseup', e => {
    const inTypeset = state.workspace === 'typeset';
    if (state.workspace !== 'paper' && !inTypeset) return;
    if (!inTypeset && state.review.annoMode !== 'full') return;
    if (state.composingCardId) return;
    if (e.target.closest('#selToolbar, #annoPopover, #wysiwygBubble, #citeAutoPopover, #citeRefPopover, .compose-box, .cards-rail, .doc-card-jump, button, textarea, input, select')) {
      return;
    }
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        closeSelToolbar();
        return;
      }
      const quote = sel.toString().replace(/\s+/g, ' ').trim();
      if (quote.length < 2) {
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
      const tb = document.getElementById('selToolbar');
      const left = Math.max(12, Math.min(rect.left + rect.width / 2 - 78, window.innerWidth - 185));
      const top = Math.max(12, rect.top - 42);
      tb.style.left = `${left}px`;
      tb.style.top = `${top}px`;
      tb.style.display = 'flex';
    }, 10);
  });

  document.addEventListener('mousedown', e => {
    if (!e.target.closest('#selToolbar, #annoPopover')) {
      closeSelToolbar();
    }
  });
}
