/**
 * Silky WYSIWYG Markdown Editor + Overleaf-style `/cite` & `@` Citation Autocomplete
 * + Unified Floating Bubble Format Toolbar + Auto-Grow Textarea Utility.
 *
 * Inspired by Typora / Notion / Tiptap input rules, implemented cleanly in zero-dep ES modules.
 */
import { api } from './api.js';
import { state } from './state.js';
import { escHtml, showToast } from './utils.js';
import { formatCitation, getVenueLabel } from './bibtex.js';
import { mdToHtml } from './markdown.js';
import {
  createHighlightFromSelection,
  getActiveAnnoColor,
  renderColorSwatchesHtml,
} from './annotations.js';
import { openCitePopover } from './citations.js';

const CITE_AUTO_ID = 'citeAutoPopover';
const BUBBLE_ID = 'wysiwygBubble';

let activeCiteCtx = null; // { editorEl, cardId, range, tokenStart, tokenLen, items, activeIdx }
let globalWysiwygBound = false;

export function bindAutoGrow(ta, minH = 44, maxH = 240) {
  if (!ta) return;
  const resize = () => {
    ta.style.height = 'auto';
    const next = Math.min(maxH, Math.max(minH, ta.scrollHeight));
    ta.style.height = `${next}px`;
    ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
  };
  ta.addEventListener('input', resize);
  resize();
  return resize;
}

export function extractCleanProseHtml(el) {
  if (!el) return '';
  const clone = el.cloneNode(true);
  // Remove placeholder elements
  clone.querySelectorAll('.wysiwyg-empty-hint').forEach(n => n.remove());
  // Unwrap transient inline annotation highlights
  clone.querySelectorAll('mark.anno-mark').forEach(mk => {
    const p = mk.parentNode;
    while (mk.firstChild) p.insertBefore(mk.firstChild, mk);
    p.removeChild(mk);
  });
  // Unwrap transient decorated citation links (citations.js re-decorates view DOM)
  clone.querySelectorAll('a.cite-ref').forEach(a => {
    const p = a.parentNode;
    while (a.firstChild) p.insertBefore(a.firstChild, a);
    p.removeChild(a);
  });
  const html = clone.innerHTML.replace(/\u200B/g, '').trim();
  if (!html || html === '<br>' || html === '<p><br></p>') return '';
  return html;
}

export function closeCiteAutocomplete() {
  document.getElementById(CITE_AUTO_ID)?.remove();
  activeCiteCtx = null;
}

export function closeWysiwygBubble() {
  const b = document.getElementById(BUBBLE_ID);
  if (b) {
    b.style.display = 'none';
    b.querySelector('#wbColorMenu')?.classList.add('hidden');
  }
}

function getFilteredLibraryMatches(query) {
  const entries = state.library?.entries || [];
  const q = String(query || '').trim().toLowerCase();
  const scored = [];
  for (const e of entries) {
    const title = (e.fields?.title || '').replace(/[{}]/g, '');
    const author = e.fields?.author || '';
    const year = e.fields?.year || '';
    const venue = getVenueLabel(e);
    const key = e.key || '';
    const hay = `${key} ${author} ${title} ${year} ${venue}`.toLowerCase();
    if (!q) {
      scored.push({ entry: e, score: 1 });
    } else if (hay.includes(q)) {
      const starts = key.toLowerCase().startsWith(q) || author.toLowerCase().startsWith(q) ? 3 : 2;
      scored.push({ entry: e, score: starts });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.entry.key.localeCompare(b.entry.key));
  return scored.slice(0, 8).map(s => s.entry);
}

function getCaretRect() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0).cloneRange();
  r.collapse(true);
  let rect = r.getBoundingClientRect();
  if (rect && (rect.width || rect.height || rect.left || rect.top)) return rect;
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  r.insertNode(marker);
  rect = marker.getBoundingClientRect();
  marker.remove();
  return rect;
}

async function bindCitationToCard(cardId, key) {
  if (!cardId || !key) return;
  const card = state.cards.find(c => c.id === cardId);
  if (!card) return;
  const cur = Array.isArray(card.citations) ? card.citations : [];
  if (cur.includes(key)) return;
  const next = [...cur, key];
  card.citations = next;
  try {
    await api.updateCard(state.paperId, cardId, { citations: next });
    window.dispatchEvent(new CustomEvent('pluto:card-citations-updated', { detail: { cardId, key } }));
  } catch {}
}

function insertAutocompleteCitation(entry) {
  if (!activeCiteCtx || !entry) return;
  const { editorEl, cardId, textNode, tokenStart, tokenLen } = activeCiteCtx;
  const sel = window.getSelection();
  const prevChar = tokenStart > 0 ? textNode.nodeValue[tokenStart - 1] : '';
  const alreadyParen = prevChar === '(' || prevChar === '（';
  const inlineText = alreadyParen ? formatCitation(entry, 'inline') : `(${formatCitation(entry, 'inline')})`;

  try {
    const r = document.createRange();
    r.setStart(textNode, tokenStart);
    r.setEnd(textNode, tokenStart + tokenLen);
    r.deleteContents();

    const link = document.createElement('a');
    link.href = `#library/${entry.key}`;
    link.className = 'cite-ref';
    link.dataset.citeRef = entry.key;
    link.textContent = inlineText;
    link.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      openCitePopover(link, entry.key);
    });

    const space = document.createTextNode(' ');
    r.insertNode(space);
    r.insertNode(link);

    const after = document.createRange();
    after.setStartAfter(space);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  } catch {
    closeCiteAutocomplete();
    return;
  }

  closeCiteAutocomplete();
  editorEl.dispatchEvent(new Event('input', { bubbles: true }));
  bindCitationToCard(cardId, entry.key);
  showToast(`已插入引用 ${entry.key}`);
}

function renderCiteAutocomplete() {
  if (!activeCiteCtx) return;
  let pop = document.getElementById(CITE_AUTO_ID);
  if (!pop) {
    pop = document.createElement('div');
    pop.id = CITE_AUTO_ID;
    pop.className = 'cite-auto-popover';
    document.body.appendChild(pop);
  }

  const { items, activeIdx } = activeCiteCtx;
  if (!items.length) {
    pop.innerHTML = `<div class="cite-auto-empty">文献库中无匹配条目</div>`;
  } else {
    pop.innerHTML = `
      <div class="cite-auto-hdr">插入文献引用 (回车确认)</div>
      <div class="cite-auto-list">
        ${items
          .map((e, idx) => {
            const title = (e.fields?.title || '').replace(/[{}]/g, '').trim();
            const meta = state.library.meta?.[e.key] || {};
            return `<button type="button" class="cite-auto-item ${idx === activeIdx ? 'active' : ''}" data-cite-auto-idx="${idx}">
              <div class="cite-auto-row1">
                <span class="cite-auto-short">${escHtml(formatCitation(e, 'inline'))}</span>
                <code class="cite-auto-key">${escHtml(e.key)}</code>
                ${meta.verified ? `<span class="verified-pill">已核验</span>` : `<span class="unverified-pill">待核验</span>`}
              </div>
              <div class="cite-auto-title">${escHtml(title)}</div>
            </button>`;
          })
          .join('')}
      </div>
    `;
    pop.querySelectorAll('[data-cite-auto-idx]').forEach(btn => {
      btn.addEventListener('mousedown', e => {
        e.preventDefault();
        const picked = items[Number(btn.dataset.citeAutoIdx)];
        insertAutocompleteCitation(picked);
      });
    });
  }

  const rect = getCaretRect();
  if (rect) {
    const pr = pop.getBoundingClientRect();
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - pr.width - 12));
    const fitsBelow = rect.bottom + 8 + pr.height <= window.innerHeight - 12;
    const top = fitsBelow ? rect.bottom + 8 : Math.max(12, rect.top - pr.height - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }
}

function checkCitationTrigger(editorEl, cardId) {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.rangeCount) {
    closeCiteAutocomplete();
    return;
  }
  const range = sel.getRangeAt(0);
  const node = range.startContainer;
  if (!node || node.nodeType !== 3 || !editorEl.contains(node)) {
    closeCiteAutocomplete();
    return;
  }
  const textBefore = node.nodeValue.slice(0, range.startOffset);
  // Trigger on `@` or `/cite` after start, whitespace, brackets, punctuation, or CJK (avoid email addresses like foo@bar)
  const m = textBefore.match(/(?:^|[^A-Za-z0-9._-])((?:\/cite\s*|@)([^\s@\/，。；,;:()[\]{}]*))$/i);
  if (!m) {
    closeCiteAutocomplete();
    return;
  }
  const fullToken = m[1];
  const query = m[2] || '';
  const tokenStart = textBefore.length - fullToken.length;
  const items = getFilteredLibraryMatches(query);
  activeCiteCtx = {
    editorEl,
    cardId,
    textNode: node,
    tokenStart,
    tokenLen: fullToken.length,
    items,
    activeIdx: 0,
  };
  renderCiteAutocomplete();
}

function findDirectBlockChild(editorEl, node) {
  let cur = node?.nodeType === 1 ? node : node?.parentElement;
  while (cur && cur !== editorEl) {
    if (cur.parentElement === editorEl) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function applyMarkdownInputRules(editorEl) {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.rangeCount) return false;
  const range = sel.getRangeAt(0);
  const node = range.startContainer;
  if (!node || node.nodeType !== 3 || !editorEl.contains(node)) return false;

  const textBefore = node.nodeValue.slice(0, range.startOffset);

  // 1. Inline rules: **bold**, *italic*, `code`
  const inlineRules = [
    { re: /\*\*([^*\n]+)\*\*$/, tag: 'strong' },
    { re: /(?<!\*)\*([^*\n]+)\*$/, tag: 'em' },
    { re: /`([^`\n]+)`$/, tag: 'code' },
  ];
  for (const rule of inlineRules) {
    const m = textBefore.match(rule.re);
    if (!m) continue;
    const matchStart = textBefore.length - m[0].length;
    const inner = m[1];
    const r = document.createRange();
    r.setStart(node, matchStart);
    r.setEnd(node, range.startOffset);
    r.deleteContents();

    const el = document.createElement(rule.tag);
    el.textContent = inner;
    const afterText = document.createTextNode('\u200B');
    r.insertNode(afterText);
    r.insertNode(el);

    const nextR = document.createRange();
    nextR.setStart(afterText, 1);
    nextR.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nextR);
    return true;
  }

  // 2. Block-level rules when typing space at start of a block
  const blockEl = findDirectBlockChild(editorEl, node);
  const blockText = blockEl ? blockEl.textContent : textBefore;
  const isAtBlockPrefix = blockEl
    ? blockText === textBefore && (blockEl.tagName === 'P' || blockEl.tagName === 'DIV')
    : true;

  if (!isAtBlockPrefix) return false;

  const replaceBlockInPlace = newEl => {
    if (blockEl) {
      blockEl.replaceWith(newEl);
    } else if (node.parentNode) {
      node.parentNode.replaceChild(newEl, node);
    } else {
      editorEl.appendChild(newEl);
    }
  };

  if (/^#{1,4}\s$/.test(textBefore)) {
    const h3 = document.createElement('h3');
    h3.className = 'paper-serif';
    h3.innerHTML = '<br>';
    replaceBlockInPlace(h3);
    const r = document.createRange();
    r.setStart(h3, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  if (/^[-*+]\s$/.test(textBefore)) {
    const ul = document.createElement('ul');
    const li = document.createElement('li');
    li.innerHTML = '<br>';
    ul.appendChild(li);
    replaceBlockInPlace(ul);
    const r = document.createRange();
    r.setStart(li, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  if (/^1\.\s$/.test(textBefore)) {
    const ol = document.createElement('ol');
    const li = document.createElement('li');
    li.innerHTML = '<br>';
    ol.appendChild(li);
    replaceBlockInPlace(ol);
    const r = document.createRange();
    r.setStart(li, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  if (/^>\s$/.test(textBefore)) {
    const bq = document.createElement('blockquote');
    bq.innerHTML = '<br>';
    replaceBlockInPlace(bq);
    const r = document.createRange();
    r.setStart(bq, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  if (/^\$\$\s$/.test(textBefore)) {
    const mb = document.createElement('div');
    mb.className = 'math-block';
    mb.innerHTML = '<br>';
    replaceBlockInPlace(mb);
    const r = document.createRange();
    r.setStart(mb, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  return false;
}

function findAncestorTag(node, tagName, stopEl) {
  const target = tagName.toUpperCase();
  let cur = node?.nodeType === 1 ? node : node?.parentElement;
  let match = null;
  while (cur && cur !== stopEl) {
    if (cur.tagName === target) match = cur;
    cur = cur.parentElement;
  }
  return match;
}

function isSelectionWrappedInCode(sel, proseEl) {
  if (!sel || !sel.rangeCount) return false;
  const range = sel.getRangeAt(0);
  if (findAncestorTag(range.commonAncestorContainer, 'CODE', proseEl)) return true;
  if (
    findAncestorTag(range.startContainer, 'CODE', proseEl) &&
    findAncestorTag(range.endContainer, 'CODE', proseEl)
  ) {
    return true;
  }
  const frag = range.cloneContents();
  const nonEmptyChildren = Array.from(frag.childNodes).filter(
    n => n.nodeType === 1 || (n.nodeType === 3 && n.nodeValue.trim())
  );
  return nonEmptyChildren.length > 0 && nonEmptyChildren.every(n => n.nodeType === 1 && n.tagName === 'CODE');
}

function toggleCodeInline(proseEl) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  const selectedText = range.toString();
  if (!selectedText) return;

  const enclosingCode = findAncestorTag(range.commonAncestorContainer, 'CODE', proseEl);
  if (enclosingCode) {
    // Unwrap cleanly (split if only a substring inside <code> was selected)
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(enclosingCode);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    const beforeText = beforeRange.toString();

    const afterRange = document.createRange();
    afterRange.selectNodeContents(enclosingCode);
    afterRange.setStart(range.endContainer, range.endOffset);
    const afterText = afterRange.toString();

    const frag = document.createDocumentFragment();
    if (beforeText) {
      const pre = document.createElement('code');
      pre.textContent = beforeText;
      frag.appendChild(pre);
    }
    const plainNode = document.createTextNode(selectedText);
    frag.appendChild(plainNode);
    if (afterText) {
      const post = document.createElement('code');
      post.textContent = afterText;
      frag.appendChild(post);
    }
    enclosingCode.replaceWith(frag);

    const nextR = document.createRange();
    nextR.selectNodeContents(plainNode);
    sel.removeAllRanges();
    sel.addRange(nextR);
    return;
  }

  if (isSelectionWrappedInCode(sel, proseEl)) {
    // Selection spans one or more <code> elements -> unwrap to plain text
    const plainNode = document.createTextNode(selectedText);
    range.deleteContents();
    range.insertNode(plainNode);
    const nextR = document.createRange();
    nextR.selectNodeContents(plainNode);
    sel.removeAllRanges();
    sel.addRange(nextR);
    return;
  }

  // Wrap cleanly in a single <code> (no nested <code>)
  const codeEl = document.createElement('code');
  codeEl.textContent = selectedText;
  range.deleteContents();
  range.insertNode(codeEl);

  const nextR = document.createRange();
  nextR.selectNodeContents(codeEl);
  sel.removeAllRanges();
  sel.addRange(nextR);
}

function wrapSelectionInline(tagName, proseEl) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return;
  if (tagName === 'strong') {
    document.execCommand('bold');
    return;
  }
  if (tagName === 'em') {
    document.execCommand('italic');
    return;
  }
  if (tagName === 'code') {
    toggleCodeInline(proseEl);
  }
}

function syncBubbleActiveStates(b, proseEl) {
  const sel = window.getSelection();
  let isBold = false;
  let isItalic = false;
  try {
    isBold = document.queryCommandState('bold');
    isItalic = document.queryCommandState('italic');
  } catch {}
  const isCode = isSelectionWrappedInCode(sel, proseEl);
  b.querySelector('[data-wb="bold"]')?.classList.toggle('is-active', isBold);
  b.querySelector('[data-wb="italic"]')?.classList.toggle('is-active', isItalic);
  b.querySelector('[data-wb="code"]')?.classList.toggle('is-active', isCode);
  const dot = b.querySelector('#wbColorDot');
  if (dot) dot.className = `hl-dot-circle hl-c-${getActiveAnnoColor()}`;
}

function ensureBubbleElement() {
  let b = document.getElementById(BUBBLE_ID);
  if (b) return b;
  b = document.createElement('div');
  b.id = BUBBLE_ID;
  b.className = 'wysiwyg-bubble';
  b.setAttribute('role', 'toolbar');
  b.innerHTML = `
    <button type="button" class="wb-btn" data-wb="bold" title="加粗 / 取消加粗 (⌘B)"><strong>B</strong></button>
    <button type="button" class="wb-btn" data-wb="italic" title="斜体 / 取消斜体 (⌘I)"><em>I</em></button>
    <button type="button" class="wb-btn" data-wb="code" title="行内代码 / 恢复样式"><code>&lt;/&gt;</code></button>
    <span class="wb-sep"></span>
    <span class="wb-hl-group">
      <button type="button" class="wb-btn wb-hl-dot-btn" data-wb="anno" title="高亮标注">
        <span class="hl-dot-circle hl-c-${getActiveAnnoColor()}" id="wbColorDot"></span>
      </button>
      <button type="button" class="wb-btn wb-hl-caret-btn" data-wb="anno-colors" title="选择高亮颜色">▾</button>
      <div id="wbColorMenu" class="hl-color-menu hidden" role="menu"></div>
    </span>
  `;
  document.body.appendChild(b);

  b.addEventListener('mousedown', e => {
    e.preventDefault();
  });

  const triggerHighlight = colorId => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
    const proseEl = anchorEl?.closest('.prose-body[data-wysiwyg-card]');
    if (!proseEl) return;
    const quote = sel.toString().replace(/\s+/g, ' ').trim();
    if (!quote) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    closeWysiwygBubble();
    if (state.workspace === 'typeset') {
      createHighlightFromSelection({ isTypeset: true, quote, rect }, colorId);
    } else {
      createHighlightFromSelection(
        {
          secId: proseEl.dataset.secId,
          cardId: proseEl.dataset.cardId || null,
          lang: proseEl.dataset.lang || 'zh',
          quote,
          rect,
        },
        colorId
      );
    }
  };

  const rebuildColorMenu = () => {
    const menu = b.querySelector('#wbColorMenu');
    if (!menu) return;
    menu.innerHTML = renderColorSwatchesHtml(getActiveAnnoColor(), 'data-wb-pick-color');
    menu.querySelectorAll('[data-wb-pick-color]').forEach(sw => {
      sw.addEventListener('click', e => {
        e.stopPropagation();
        triggerHighlight(sw.dataset.wbPickColor);
      });
    });
  };

  b.querySelectorAll('[data-wb]').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.wb;
      if (action === 'anno') {
        triggerHighlight(getActiveAnnoColor());
        return;
      }
      if (action === 'anno-colors') {
        rebuildColorMenu();
        b.querySelector('#wbColorMenu')?.classList.toggle('hidden');
        return;
      }

      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return;
      const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
      const proseEl = anchorEl?.closest('.prose-body[data-wysiwyg-card]');

      if (action === 'bold') wrapSelectionInline('strong', proseEl);
      else if (action === 'italic') wrapSelectionInline('em', proseEl);
      else if (action === 'code') wrapSelectionInline('code', proseEl);

      if (proseEl) {
        proseEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      // Keep bubble open & refresh active style states so clicking again cleanly toggles off
      b.querySelector('#wbColorMenu')?.classList.add('hidden');
      syncBubbleActiveStates(b, proseEl);
    });
  });

  return b;
}

function ensureGlobalWysiwygListeners() {
  if (globalWysiwygBound) return;
  globalWysiwygBound = true;

  document.addEventListener('mousedown', e => {
    if (!e.target.closest(`#${CITE_AUTO_ID}`)) closeCiteAutocomplete();
    if (!e.target.closest(`#${BUBBLE_ID}`)) closeWysiwygBubble();
  });

  document.addEventListener('mouseup', e => {
    if (state.devMode) return;
    if (state.workspace !== 'paper' && state.workspace !== 'typeset') return;
    if (e.target.closest(`#${BUBBLE_ID}, #${CITE_AUTO_ID}, #annoPopover, #citeRefPopover, button, input, textarea`)) {
      return;
    }
    setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        closeWysiwygBubble();
        return;
      }
      const quote = sel.toString().replace(/\s+/g, ' ').trim();
      if (quote.length < 1) {
        closeWysiwygBubble();
        return;
      }
      const anchorEl = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
      const proseEl = anchorEl?.closest('.prose-body[data-wysiwyg-card][contenteditable="true"]');
      if (!proseEl) {
        closeWysiwygBubble();
        return;
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      const b = ensureBubbleElement();
      const showAnno =
        (state.workspace === 'paper' && state.review.annoMode === 'full' && !proseEl.dataset.wysiwygCompose) ||
        state.workspace === 'typeset';
      b.querySelector('.wb-hl-group')?.classList.toggle('hidden', !showAnno);
      b.querySelector('.wb-sep')?.classList.toggle('hidden', !showAnno);
      b.querySelector('#wbColorMenu')?.classList.add('hidden');
      syncBubbleActiveStates(b, proseEl);
      b.style.display = 'flex';
      const br = b.getBoundingClientRect();
      const left = Math.max(12, Math.min(rect.left + rect.width / 2 - br.width / 2, window.innerWidth - br.width - 12));
      const top = Math.max(12, rect.top - br.height - 8);
      b.style.left = `${left}px`;
      b.style.top = `${top}px`;
    }, 10);
  });
}

function looksLikeMarkdown(text) {
  return /(^#{1,4}\s|\*\*[^*\n]+\*\*|`[^`\n]+`|^\s*[-*+]\s|^\s*\d+\.\s|\$\$|\|\s*---)/m.test(text);
}

/**
 * Attach silky WYSIWYG Markdown behavior + auto-save to a single contenteditable prose node.
 */
export function attachWysiwygEditor(el, { cardId, lang, onDirty, onCommitSave, isCompose = false }) {
  if (!el || el.dataset.wysiwygBound === '1') return;
  el.dataset.wysiwygBound = '1';
  ensureGlobalWysiwygListeners();

  let dirty = false;
  let saveTimer = null;

  const scheduleSave = () => {
    dirty = true;
    onDirty?.(true);
    if (isCompose) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (dirty) {
        dirty = false;
        onCommitSave?.(extractCleanProseHtml(el), () => onDirty?.(false));
      }
    }, 900);
  };

  el.addEventListener('input', () => {
    applyMarkdownInputRules(el);
    checkCitationTrigger(el, cardId);
    scheduleSave();
  });

  el.addEventListener('keyup', e => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && !activeCiteCtx) {
      checkCitationTrigger(el, cardId);
    }
  });

  el.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (activeCiteCtx && activeCiteCtx.editorEl === el) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeCiteCtx.activeIdx = (activeCiteCtx.activeIdx + 1) % Math.max(1, activeCiteCtx.items.length);
        renderCiteAutocomplete();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        const len = Math.max(1, activeCiteCtx.items.length);
        activeCiteCtx.activeIdx = (activeCiteCtx.activeIdx - 1 + len) % len;
        renderCiteAutocomplete();
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && activeCiteCtx.items.length) {
        e.preventDefault();
        insertAutocompleteCitation(activeCiteCtx.items[activeCiteCtx.activeIdx]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeCiteAutocomplete();
        return;
      }
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      document.execCommand('bold');
      scheduleSave();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      document.execCommand('italic');
      scheduleSave();
    } else if ((e.metaKey || e.ctrlKey) && e.key === '`') {
      e.preventDefault();
      wrapSelectionInline('code', el);
      scheduleSave();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      clearTimeout(saveTimer);
      if (dirty) {
        dirty = false;
        onCommitSave?.(extractCleanProseHtml(el), () => onDirty?.(false), true);
      }
    } else if (e.key === 'Escape') {
      el.blur();
    }
  });

  el.addEventListener('paste', e => {
    const plain = e.clipboardData?.getData('text/plain') || '';
    if (!plain) return;
    e.preventDefault();
    if (looksLikeMarkdown(plain)) {
      const html = mdToHtml(plain);
      document.execCommand('insertHTML', false, html);
    } else {
      document.execCommand('insertText', false, plain);
    }
    scheduleSave();
  });

  el.addEventListener('blur', () => {
    setTimeout(() => {
      if (activeCiteCtx && activeCiteCtx.editorEl === el) closeCiteAutocomplete();
    }, 120);
    if (isCompose) return;
    clearTimeout(saveTimer);
    if (dirty) {
      dirty = false;
      onCommitSave?.(extractCleanProseHtml(el), () => onDirty?.(false));
    }
  });
}
