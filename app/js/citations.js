/**
 * Inline bibliography citation renderer & quick preview popover.
 * Decorates view DOM only (never mutates stored cards.json HTML).
 */
import { state, jumpToLibraryEntry } from './state.js';
import { escHtml, copyText } from './utils.js';
import { parseAuthors, formatCitation, getVenueLabel } from './bibtex.js';

const POPOVER_ID = 'citeRefPopover';
let globalListenersBound = false;

function escRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCitationMatchers(entries) {
  const matchers = [];
  const validKeys = new Set();

  for (const entry of entries || []) {
    if (!entry?.key) continue;
    validKeys.add(entry.key);
    const authors = parseAuthors(entry?.fields?.author).filter(a => !a.isOthers);
    const year = String(entry?.fields?.year || '').trim();
    const firstLast = authors[0]?.last || '';
    const secondLast = authors[1]?.last || '';

    if (firstLast && year) {
      const f = escRegExp(firstLast);
      const y = escRegExp(year);

      // Longest forms first
      if (secondLast) {
        const s = escRegExp(secondLast);
        matchers.push({
          key: entry.key,
          pattern: `${f}\\s*(?:&|and)\\s*${s}\\s*,?\\s*\\(?${y}\\)?`,
        });
        matchers.push({
          key: entry.key,
          pattern: `${f}\\s*(?:&|and)\\s*${s}\\s*\\(${y}\\)`,
        });
      }
      matchers.push({
        key: entry.key,
        pattern: `${f}\\s+et\\s+al\\.?\\s*,?\\s*\\(?${y}\\)?`,
      });
      matchers.push({
        key: entry.key,
        pattern: `${f}\\s*,\\s*\\(?${y}\\)?`,
      });
      matchers.push({
        key: entry.key,
        pattern: `${f}\\s*\\(${y}\\)`,
      });
    }
  }

  // Sort longest pattern first to avoid partial shadowing
  matchers.sort((a, b) => b.pattern.length - a.pattern.length);

  // Explicit \cite{key} / \citep{key} / \citet{key} first
  const parts = [];
  if (validKeys.size) {
    parts.push({
      key: null,
      isExplicitCite: true,
      reSrc: `\\\\cite[a-zA-Z]*\\{([^{}]+)\\}`,
    });
  }
  for (const m of matchers) {
    parts.push({
      key: m.key,
      isExplicitCite: false,
      reSrc: `(?<![A-Za-z0-9_])${m.pattern}`,
    });
  }
  if (!parts.length) return null;

  const combined = new RegExp(parts.map(p => `(${p.reSrc})`).join('|'), 'gi');
  return { validKeys, parts, combined };
}

function resolveMatchKey(match, meta) {
  // Check explicit \cite{...} group first (index 1 is full match, index 2 is inner key)
  if (meta.parts[0]?.isExplicitCite && match[1]) {
    const rawKeys = String(match[2] || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const valid = rawKeys.find(k => meta.validKeys.has(k));
    if (valid) return valid;
    return null;
  }

  let groupIdx = meta.parts[0]?.isExplicitCite ? 3 : 1;
  const startIdx = meta.parts[0]?.isExplicitCite ? 1 : 0;
  for (let i = startIdx; i < meta.parts.length; i++) {
    if (match[groupIdx] !== undefined) {
      return meta.parts[i].key;
    }
    groupIdx += 1;
  }
  return null;
}

export function closeCitePopover() {
  const existing = document.getElementById(POPOVER_ID);
  if (existing) existing.remove();
}

function ensureGlobalPopoverListeners() {
  if (globalListenersBound) return;
  globalListenersBound = true;
  document.addEventListener('mousedown', e => {
    const pop = document.getElementById(POPOVER_ID);
    if (!pop) return;
    if (e.target.closest(`#${POPOVER_ID}, .cite-ref`)) return;
    closeCitePopover();
  });
}

export function openCitePopover(anchorEl, key) {
  closeCitePopover();
  ensureGlobalPopoverListeners();

  const entry = (state.library.entries || []).find(e => e.key === key);
  if (!entry) return;
  const meta = state.library.meta?.[key] || {};
  const title = (entry.fields?.title || '').replace(/[{}]/g, '').trim() || key;
  const venue = getVenueLabel(entry);
  const year = entry.fields?.year || '';
  const authors = (entry.fields?.author || '').replace(/\s+and\s+/gi, ', ').trim();

  const pop = document.createElement('div');
  pop.id = POPOVER_ID;
  pop.className = 'cite-ref-popover';
  pop.innerHTML = `
    <div class="cite-pop-top">
      <div style="display:flex;align-items:center;gap:0.35rem;flex-wrap:wrap;">
        ${meta.verified ? `<span class="verified-pill">已核验</span>` : `<span class="unverified-pill">待核验</span>`}
        <code class="cite-pop-key">\\cite{${escHtml(key)}}</code>
      </div>
      <button type="button" class="icon-close" data-cite-pop-close="1" title="关闭">×</button>
    </div>
    <div class="cite-pop-title">${escHtml(title)}</div>
    ${authors ? `<div class="cite-pop-authors">${escHtml(authors)}</div>` : ''}
    <div class="cite-pop-meta">${escHtml([venue, year].filter(Boolean).join(' / '))}</div>
    <div class="cite-pop-actions">
      <button type="button" class="mini-link-btn" data-cite-copy-tex="1">复制 \\cite{}</button>
      <button type="button" class="mini-link-btn" data-cite-copy-apa="1">复制 APA</button>
      <button type="button" class="mini-link-btn cite-pop-open" data-cite-open-lib="1">在文献库中打开</button>
    </div>
  `;

  document.body.appendChild(pop);

  const rect = anchorEl.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - popRect.width - 12));
  const fitsBelow = rect.bottom + 8 + popRect.height <= window.innerHeight - 12;
  const top = fitsBelow
    ? rect.bottom + 8
    : Math.max(12, rect.top - popRect.height - 8);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  pop.querySelector('[data-cite-pop-close]')?.addEventListener('click', () => closeCitePopover());
  pop.querySelector('[data-cite-copy-tex]')?.addEventListener('click', () => {
    copyText(`\\cite{${key}}`, `已复制 \\cite{${key}}`);
  });
  pop.querySelector('[data-cite-copy-apa]')?.addEventListener('click', () => {
    copyText(formatCitation(entry, 'apa'), '已复制 APA 格式');
  });
  pop.querySelector('[data-cite-open-lib]')?.addEventListener('click', () => {
    closeCitePopover();
    jumpToLibraryEntry(key);
  });
}

function decorateTextNode(tn, matcherMeta) {
  const text = tn.nodeValue;
  if (!text || !text.trim()) return;
  matcherMeta.combined.lastIndex = 0;

  let m;
  let lastIdx = 0;
  let frag = null;

  while ((m = matcherMeta.combined.exec(text)) !== null) {
    const key = resolveMatchKey(m, matcherMeta);
    if (!key) continue;

    if (!frag) frag = document.createDocumentFragment();
    if (m.index > lastIdx) {
      frag.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
    }
    const link = document.createElement('a');
    link.href = `#library/${key}`;
    link.className = 'cite-ref';
    link.dataset.citeRef = key;
    link.textContent = m[0];
    link.title = `查看文献：${key}`;
    frag.appendChild(link);
    lastIdx = m.index + m[0].length;
  }

  if (!frag) return;
  if (lastIdx < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
  tn.parentNode.replaceChild(frag, tn);
}

/**
 * Decorate inline bibliography mentions inside all .prose-body blocks under root.
 */
export function decorateInlineCitations(root) {
  if (!root) return;
  const entries = state.library?.entries || [];
  if (!entries.length) return;
  const matcherMeta = buildCitationMatchers(entries);
  if (!matcherMeta) return;

  root.querySelectorAll('.prose-body').forEach(prose => {
    if (prose.closest('.doc-card-wrap')?.querySelector('ul.ref-list')) return;
    if (prose.querySelector('ul.ref-list')) return;

    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || parent.closest('a, mark, code, button, textarea, script, style, .math-block')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    for (const tn of nodes) {
      decorateTextNode(tn, matcherMeta);
    }
  });

  root.querySelectorAll('a.cite-ref[data-cite-ref]').forEach(link => {
    link.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      openCitePopover(link, link.dataset.citeRef);
    });
  });
}
