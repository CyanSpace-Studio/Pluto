/**
 * Pluto Research Studio: Unified Horizontal Card Deck Workbench.
 * - Figures above card prose
 * - Auto + manual horizontal/vertical bilingual split, no wasted language header rows
 * - Silky WYSIWYG Markdown editing + /cite & @ autocomplete
 * - Card & Section split version control (`v1 | 〇`) + safe card deletion
 * - Side hover blue crescent navigation arrows + top card counter
 * - Pluto AI contextual chat replacing static review notes
 */
import { api } from './api.js';
import {
  state,
  getCardById,
  getSectionById,
  getVisibleCards,
  getAllCardAnnotations,
  getUsedTags,
  getTagTone,
  getFiguresForCard,
  shouldStackCardVertically,
  persistReviewNow,
  updateSidebarBadges,
  jumpToCard,
  jumpToLibraryEntry,
  triggerRender,
} from './state.js';
import { escHtml, stripHtmlToText, copyText, showToast } from './utils.js';
import { icon, PLUTO_MINI_SVG } from './icons.js';
import { formatCitation, getVenueLabel, getRefShortLabel } from './bibtex.js';
import { deleteInlineAnno, focusAnnoHighlight, openAnnoEditorForExisting } from './annotations.js';
import { renderFigureCardHtml } from './docView.js';
import { bindFigureAnnotators } from './figureAnnotator.js';
import { htmlToMd, mdToHtml, detectLanguage } from './markdown.js';
import { openSettingsModal } from './settingsModal.js';
import { renderVersionPillHtml, bindVersionPills } from './versionControl.js';
import { renderTagPickerHtml, bindTagPickers } from './tagPicker.js';
import { renderCardProseHtml, bindCardProseEditors } from './cardProse.js';
import { attachWysiwygEditor, extractCleanProseHtml, bindAutoGrow } from './wysiwyg.js';
import { renderAiChatPanelHtml, bindAiChatPanels, runParallelAiFix } from './aiChat.js';

const cardTagSeq = new Map();
let citeUpdateListenerBound = false;

function isCardComposing(card) {
  if (!card || card.locked) return false;
  if (card.kind === 'figure' || card.kind === 'references') return false;
  return state.composingCardId === card.id;
}

function getCardExcerpt(card, isEn) {
  if (card.kind === 'figure') {
    const fig = (state.figures || []).find(f => f.id === card.figureId);
    return stripHtmlToText(isEn ? fig?.captionEn : fig?.captionZh).slice(0, 140);
  }
  const raw = isEn ? card.en || card.zh : card.zh || card.en;
  return stripHtmlToText(raw).slice(0, 140);
}

function getRelatedEntriesForCard(card) {
  const directIds = new Set();
  const list = [];
  for (const rel of card.relatedCards || []) {
    const target = getCardById(rel.cardId);
    if (!target) continue;
    directIds.add(target.id);
    list.push({
      card: target,
      relationZh: rel.relationZh || '相关',
      relationEn: rel.relationEn || rel.relationZh || 'Related',
      isReverse: false,
    });
  }
  for (const other of state.cards) {
    if (other.id === card.id || directIds.has(other.id)) continue;
    const back = (other.relatedCards || []).find(r => r.cardId === card.id);
    if (back) {
      list.push({
        card: other,
        relationZh: `反向 / ${back.relationZh || '相关'}`,
        relationEn: `Backlink / ${back.relationEn || back.relationZh || 'Related'}`,
        isReverse: true,
      });
    }
  }
  return list;
}

let activeWaveCleanup = null;
let lastEdgePointer = null;

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function buildEdgeCrescentPaths(side, W, H, cy) {
  const safeH = Math.max(80, H);
  const yStart = Math.min(6, safeH * 0.06);
  const yEnd = safeH - yStart;
  const spanH = Math.max(20, yEnd - yStart);

  const minCy = Math.min(safeH / 2, yStart + 34);
  const maxCy = Math.max(safeH / 2, yEnd - 34);
  const clampedCy = Math.max(minCy, Math.min(maxCy, cy));

  const tipW = 1.6;
  const baseW = 7.2;
  const peakW = Math.min(W - 1.2, 18.8);
  const sigma = Math.min(142, Math.max(62, spanH * 0.25));
  const taperLen = Math.min(30, spanH * 0.22);

  const uCy = Math.max(0, Math.min(1, (clampedCy - yStart) / spanH));
  const baseAtCy = tipW + (baseW - tipW) * Math.pow(Math.sin(Math.PI * uCy), 0.62);
  const crestGain = Math.max(0, peakW - baseAtCy);

  const steps = 68;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = yStart + t * spanH;
    const baseArc = tipW + (baseW - tipW) * Math.pow(Math.sin(Math.PI * t), 0.62);
    const dy = y - clampedCy;
    const gauss = Math.exp(-0.5 * (dy / sigma) * (dy / sigma));
    const endFade = smoothstep(0, taperLen, y - yStart) * smoothstep(0, taperLen, yEnd - y);
    const w = Math.min(peakW, baseArc + crestGain * gauss * endFade);
    const x = side === 'prev' ? w : W - w;
    pts.push([x, y]);
  }

  const edgeX = side === 'prev' ? 0 : W;
  const coords = pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`);
  const rimPath = `M ${coords[0]} L ${coords.slice(1).join(' L ')}`;
  const fillPath = `M ${edgeX} ${yStart.toFixed(2)} L ${coords.join(' L ')} L ${edgeX} ${yEnd.toFixed(2)} Z`;

  return { fillPath, rimPath, arrowY: clampedCy };
}

function renderEdgeWavePairHtml(side) {
  const isPrev = side === 'prev';
  const gradId = isPrev ? 'deckWaveGradPrev' : 'deckWaveGradNext';
  const x1 = isPrev ? '0%' : '100%';
  const x2 = isPrev ? '100%' : '0%';
  const btnId = isPrev ? 'btnDeckPrev' : 'btnDeckNext';
  const ariaLabel = isPrev ? '上一张' : '下一张';
  const chevron = isPrev ? 'chevronLeft' : 'chevronRight';

  return `
    <div class="deck-edge-wave is-${side}" data-wave-side="${side}" aria-hidden="true">
      <svg class="deck-wave-svg" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="${gradId}" x1="${x1}" y1="0%" x2="${x2}" y2="0%">
            <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.12" />
            <stop offset="48%" stop-color="var(--primary)" stop-opacity="0.20" />
            <stop offset="100%" stop-color="var(--primary)" stop-opacity="0.30" />
          </linearGradient>
        </defs>
        <path class="deck-wave-fill" fill="url(#${gradId})" />
        <path class="deck-wave-rim" />
      </svg>
      <span class="deck-wave-arrow">${icon(chevron, 12)}</span>
    </div>
    <button type="button" class="deck-edge-nav is-${side}" id="${btnId}" aria-label="${ariaLabel}"></button>
  `;
}

function bindFluidEdgeWaves(cardEl) {
  if (activeWaveCleanup) {
    activeWaveCleanup();
    activeWaveCleanup = null;
  }
  if (!cardEl) return;

  const WAVE_W = 20;
  const controllers = [];
  let ro = null;

  ['prev', 'next'].forEach(side => {
    const waveEl = cardEl.querySelector(`.deck-edge-wave[data-wave-side="${side}"]`);
    const btnEl = cardEl.querySelector(side === 'prev' ? '#btnDeckPrev' : '#btnDeckNext');
    if (!waveEl || !btnEl) return;

    const svgEl = waveEl.querySelector('.deck-wave-svg');
    const fillEl = waveEl.querySelector('.deck-wave-fill');
    const rimEl = waveEl.querySelector('.deck-wave-rim');
    const arrowEl = waveEl.querySelector('.deck-wave-arrow');

    let cardH = Math.max(120, cardEl.clientHeight || 360);
    let currentCy = cardH / 2;
    let targetCy = cardH / 2;
    let rafId = 0;

    const paint = cy => {
      if (!cardEl.isConnected) return;
      cardH = Math.max(120, cardEl.clientHeight || cardH);
      svgEl.setAttribute('viewBox', `0 0 ${WAVE_W} ${cardH}`);
      const { fillPath, rimPath, arrowY } = buildEdgeCrescentPaths(side, WAVE_W, cardH, cy);
      fillEl.setAttribute('d', fillPath);
      rimEl.setAttribute('d', rimPath);
      arrowEl.style.top = `${arrowY.toFixed(1)}px`;
    };

    const tick = () => {
      rafId = 0;
      if (!cardEl.isConnected) return;
      const diff = targetCy - currentCy;
      if (Math.abs(diff) < 0.35) {
        currentCy = targetCy;
        paint(currentCy);
        return;
      }
      currentCy += diff * 0.34;
      paint(currentCy);
      rafId = requestAnimationFrame(tick);
    };

    const setPointerY = (clientY, instant = false) => {
      const rect = cardEl.getBoundingClientRect();
      cardH = Math.max(120, rect.height || cardEl.clientHeight || 360);
      targetCy = clientY - rect.top;
      lastEdgePointer = { side, clientY, ts: Date.now() };
      if (instant) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        currentCy = targetCy;
        paint(currentCy);
      } else if (!rafId) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onEnter = e => {
      setPointerY(e.clientY, true);
      waveEl.classList.add('is-visible');
    };
    const onMove = e => {
      if (!waveEl.classList.contains('is-visible')) {
        setPointerY(e.clientY, true);
        waveEl.classList.add('is-visible');
      } else {
        setPointerY(e.clientY, false);
      }
    };
    const onLeave = () => {
      waveEl.classList.remove('is-visible', 'is-pressed');
    };
    const onDown = e => {
      setPointerY(e.clientY, true);
      waveEl.classList.add('is-visible', 'is-pressed');
    };
    const onUp = () => {
      waveEl.classList.remove('is-pressed');
    };
    const onFocus = () => {
      cardH = Math.max(120, cardEl.clientHeight || 360);
      currentCy = targetCy = cardH / 2;
      paint(currentCy);
      waveEl.classList.add('is-visible');
    };
    const onBlur = () => {
      if (!btnEl.matches(':hover')) {
        waveEl.classList.remove('is-visible', 'is-pressed');
      }
    };

    btnEl.addEventListener('mouseenter', onEnter);
    btnEl.addEventListener('mousemove', onMove);
    btnEl.addEventListener('mouseleave', onLeave);
    btnEl.addEventListener('mousedown', onDown);
    btnEl.addEventListener('mouseup', onUp);
    btnEl.addEventListener('focus', onFocus);
    btnEl.addEventListener('blur', onBlur);

    // Paint initial shape; if pointer stayed on the same edge across a click flip, keep crescent seamlessly visible
    paint(currentCy);
    if (lastEdgePointer && lastEdgePointer.side === side && Date.now() - lastEdgePointer.ts < 850) {
      const savedY = lastEdgePointer.clientY;
      setPointerY(savedY, true);
      requestAnimationFrame(() => {
        if (!cardEl.isConnected) return;
        if (btnEl.matches(':hover')) {
          setPointerY(savedY, true);
          waveEl.classList.add('is-visible');
        }
      });
    }

    controllers.push({
      repaint: () => paint(currentCy),
      stop: () => {
        if (rafId) cancelAnimationFrame(rafId);
      },
    });
  });

  if (controllers.length && typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      if (!cardEl.isConnected) {
        ro.disconnect();
        return;
      }
      controllers.forEach(c => c.repaint());
    });
    ro.observe(cardEl);
  }

  activeWaveCleanup = () => {
    controllers.forEach(c => c.stop());
    if (ro) ro.disconnect();
  };
}

function renderComposeBoxHtml(card) {
  const seed = state.composeDrafts[card.id] ?? ((card.zh || '').trim() || (card.en || '').trim());
  const info = state.pendingTranslateInfo?.cardId === card.id ? state.pendingTranslateInfo : null;
  const fallbackHtml = info
    ? `<div class="compose-fallback">
        <div class="compose-fallback-hdr">
          <span>尚未配置 AI 或调用失败。你可以先在设置中配置 AI，或复制提示词后粘贴译文合并。</span>
          <div style="display:flex;gap:0.4rem;flex-wrap:wrap;">
            <button type="button" class="mini-link-btn" id="btnComposeOpenAi">AI 设置</button>
            <button type="button" class="mini-link-btn" id="btnComposeCopyPrompt">复制翻译提示词</button>
          </div>
        </div>
        <textarea id="composeFallbackInput" class="md-textarea auto-grow-ta" style="min-height:90px;margin-top:0.5rem;" placeholder="在此粘贴 ${
          info.targetLang === 'en' ? 'English' : '中文'
        } Markdown 译文..."></textarea>
        <div style="display:flex;justify-content:flex-end;margin-top:0.45rem;">
          <button type="button" class="btn-primary-sm" id="btnComposeMerge">合并为双语</button>
        </div>
      </div>`
    : '';

  return `
    <div class="compose-box" data-compose-card="${card.id}">
      <div id="composeWysiwyg"
           class="prose-body card-prose paper-serif is-wysiwyg compose-wysiwyg"
           contenteditable="true"
           spellcheck="false"
           data-wysiwyg-card="${card.id}"
           data-wysiwyg-compose="1"
           data-placeholder="直接输入内容（支持 Markdown 快捷语法与 @ / /cite 引用，中英文均可，完成后自动生成双语）...">${seed}</div>
      <div class="compose-actions">
        <button type="button" class="btn-subtle" id="btnComposeSaveOnly">仅保存</button>
        <button type="button" class="btn-primary-sm" id="btnComposeAi">
          ${icon('sparkles', 13)}
          <span>完成并 AI 生成双语</span>
        </button>
      </div>
      ${fallbackHtml}
    </div>
  `;
}

function renderCardHtml(card, swipeClass, activeIdx, totalCount, edgeNavHtml = '') {
  const isEn = state.langMode === 'en';
  const showComments = state.review.annoMode === 'full';
  const isLocked = Boolean(card.locked);
  const isComposing = isCardComposing(card);
  const sec = getSectionById(card.sectionId);
  const title = isEn ? card.labelEn : card.labelZh;
  const stacked = shouldStackCardVertically(card);

  let bodyHtml = '';
  if (isComposing) {
    bodyHtml = renderComposeBoxHtml(card);
  } else if (card.kind === 'figure') {
    const fig = (state.figures || []).find(f => f.id === card.figureId);
    bodyHtml = renderFigureCardHtml(fig, isEn);
  } else {
    bodyHtml = renderCardProseHtml(card, { editable: !isLocked });
  }

  const cardFigures = getFiguresForCard(card);
  const cardFiguresHtml = cardFigures.length
    ? `<div class="card-figures-block">${cardFigures
        .map(fig => renderFigureCardHtml(fig, isEn, card.id))
        .join('')}</div>`
    : '';

  const aiFooterHtml =
    showComments && !isComposing
      ? `<div class="card-review-footer">${renderAiChatPanelHtml({
          scope: 'card',
          targetId: card.id,
          showAnnos: !state.rightRailOpen,
        })}</div>`
      : '';

  const refJumpBtn =
    card.kind === 'references'
      ? `<button type="button" class="mini-link-btn" data-open-lib="1">${isEn ? 'Library' : '文献库'}</button>`
      : '';

  const layoutBtnHtml =
    !isComposing && state.langMode === 'both' && card.kind !== 'figure'
      ? `<button type="button" class="icon-tool-btn ${stacked ? 'active' : ''}" id="btnToggleCardLayout" title="${
          stacked ? '当前上下并列，点击切换左右并列' : '当前左右并列，点击切换上下并列'
        }">${icon(stacked ? 'rows' : 'columns', 14)}</button>`
      : '';

  const deleteBtnHtml =
    card.kind !== 'figure' && !isLocked
      ? `<button type="button" class="icon-tool-btn is-danger-hover" id="btnDeleteCard" title="删除卡片（可通过章节版本恢复）">${icon(
          'trash',
          14
        )}</button>`
      : '';

  const relatedCount = getRelatedEntriesForCard(card).length;
  const citeCount = (card.citations || []).length;
  const hiddenRailCountsHtml = !state.rightRailOpen
    ? `<div class="card-hdr-rail-counts">
        <button type="button" class="hdr-count-pill" data-open-right-rail="related" title="${
          isEn ? `Related cards (${relatedCount})` : `关联卡片 ${relatedCount} 张，点击展开右边栏`
        }">${icon('link', 12)}<span>${relatedCount}</span></button>
        <button type="button" class="hdr-count-pill" data-open-right-rail="refs" title="${
          isEn ? `References (${citeCount})` : `参考文献 ${citeCount} 篇，点击展开右边栏`
        }">${icon('bookOpen', 12)}<span>${citeCount}</span></button>
      </div>`
    : '';

  return `
    <section class="review-card is-active ${swipeClass}" data-card-shell="${card.id}">
      <div class="review-card-hdr">
        <div class="card-title-group">
          <div class="card-id-row">
            <span class="card-pos-badge">${activeIdx + 1} / ${totalCount}</span>
            <span class="card-id-pill">${escHtml(card.id)}</span>
            ${sec ? `<span class="rel-sec">${escHtml(isEn ? sec.navEn : sec.navZh)}</span>` : ''}
            <span class="card-label-subtle ${!isLocked ? 'is-title-editable' : ''}"
                  ${!isLocked ? 'contenteditable="true" spellcheck="false" id="directTitleEl"' : ''}
                  title="卡片短标题">${escHtml(title)}</span>
            <span id="cardDirtyIndicator" class="dirty-pill hidden">编辑中</span>
          </div>
        </div>

        <div class="card-hdr-actions">
          ${refJumpBtn}
          ${hiddenRailCountsHtml}
          ${renderTagPickerHtml({
            scope: 'card',
            targetId: card.id,
            currentTags: card.tags || [],
            isOpen: state.tagPopoverCardId === card.id,
          })}
          ${renderVersionPillHtml({
            scope: 'card',
            targetId: card.id,
            version: card.version || 1,
            label: '卡片版本历史',
          })}
          ${layoutBtnHtml}
          <button type="button" class="icon-tool-btn ${isLocked ? 'is-locked' : ''}" id="btnCardLock" title="${
            isLocked ? '解锁编辑' : '锁定只读'
          }">
            ${icon(isLocked ? 'lock' : 'unlock', 14)}
          </button>
          ${deleteBtnHtml}
        </div>
      </div>

      ${cardFiguresHtml}
      ${bodyHtml}
      ${aiFooterHtml}
      ${edgeNavHtml}
    </section>
  `;
}

function renderRightRailHtml(activeCard, isEn) {
  if (!activeCard || !state.rightRailOpen) return '';
  const related = getRelatedEntriesForCard(activeCard);
  const libByKey = new Map((state.library.entries || []).map(e => [e.key, e]));
  const citedKeys = activeCard.citations || [];

  const relPillsHtml = related.length
    ? `<div class="rail-chip-flow">${related
        .map(({ card: target, relationZh, relationEn, isReverse }) => {
          const isExp = state.expandedRelIds.has(target.id);
          const label = isEn ? target.labelEn : target.labelZh;
          const relLabel = isEn ? relationEn : relationZh;
          return `
            <div class="rail-pill ${isExp ? 'is-expanded' : ''}" data-peek-rel="${target.id}" data-dbl-goto-rel="${target.id}" title="${escHtml(
            `${target.id} ${label} (${relLabel}) - 单击预览，双击跳转`
          )}">
              <span class="rail-pill-id">${escHtml(target.id)}</span>
              <span class="rail-pill-text">${escHtml(label)}</span>
              ${
                !isReverse
                  ? `<button type="button" class="rail-pill-rm" data-unlink-card="${target.id}" title="取消关联">${icon(
                      'x',
                      10
                    )}</button>`
                  : ''
              }
            </div>`;
        })
        .join('')}</div>`
    : `<div class="rail-empty">${isEn ? 'No linked cards' : '暂无关联卡片'}</div>`;

  const expandedRelCards = related.filter(({ card: target }) => state.expandedRelIds.has(target.id));
  const relDetailHtml = expandedRelCards.length
    ? expandedRelCards
        .map(({ card: target, relationZh, relationEn, isReverse }) => {
          const sec = getSectionById(target.sectionId);
          return `
            <div class="rail-detail-card">
              <div class="rel-item-top">
                <div class="rel-badges">
                  <span class="rel-tag ${isReverse ? 'reverse' : ''}">${escHtml(
            isEn ? relationEn : relationZh
          )}</span>
                  <span class="rel-sec">${escHtml(sec ? (isEn ? sec.navEn : sec.navZh) : target.sectionId)} ${escHtml(
            target.id
          )}</span>
                </div>
                <div style="display:flex;align-items:center;gap:0.25rem;">
                  <button type="button" class="mini-link-btn" data-goto-rel="${target.id}">${
            isEn ? 'Open' : '跳转'
          }</button>
                  <button type="button" class="icon-close" data-peek-rel="${target.id}" title="收起">${icon('x', 12)}</button>
                </div>
              </div>
              <div class="rel-item-full paper-serif" style="margin-top:0.35rem;padding-top:0.35rem;">${
                isEn ? target.en || target.zh : target.zh || target.en
              }</div>
            </div>`;
        })
        .join('')
    : '';
  const relItemsHtml = `${relPillsHtml}${relDetailHtml}`;

  const existingRelSet = new Set([activeCard.id, ...(activeCard.relatedCards || []).map(r => r.cardId)]);
  const linkCandidates = state.cards.filter(c => !existingRelSet.has(c.id));
  const linkPickerHtml = state.showLinkPicker
    ? `<div class="inline-picker">
        <input id="linkFilterInput" type="text" class="text-input" style="font-size:0.74rem;padding:0.35rem 0.5rem;" placeholder="搜索卡片..." />
        <input id="linkRelTagInput" type="text" class="text-input" style="font-size:0.74rem;padding:0.35rem 0.5rem;" placeholder="关系标签" value="相关论述" />
        <div class="picker-results" id="linkPickerResults">
          ${linkCandidates
            .slice(0, 20)
            .map(c => {
              const sec = getSectionById(c.sectionId);
              return `<button type="button" class="picker-option" data-add-link="${c.id}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${escHtml(
                  c.id
                )}</strong> ${escHtml(isEn ? c.labelEn : c.labelZh)}</span>
                <span class="rel-sec" style="white-space:nowrap;">${escHtml(
                  sec ? (isEn ? sec.navEn : sec.navZh) : ''
                )}</span>
              </button>`;
            })
            .join('')}
        </div>
      </div>`
    : '';

  const sortedCitedKeys = [...citedKeys].sort((ka, kb) => {
    const va = state.library.meta?.[ka]?.verified ? 1 : 0;
    const vb = state.library.meta?.[kb]?.verified ? 1 : 0;
    return va - vb;
  });

  const refPillsHtml = sortedCitedKeys.length
    ? `<div class="rail-chip-flow">${sortedCitedKeys
        .map(key => {
          const entry = libByKey.get(key);
          const meta = state.library.meta?.[key] || {};
          const isExp = state.expandedRefKeys.has(key);
          if (!entry) {
            return `
              <div class="rail-pill is-ref ${isExp ? 'is-expanded' : ''}" data-toggle-ref="${escHtml(key)}" title="文献库中未找到 \\cite{${escHtml(key)}}">
                <span class="ref-pill-dot is-unverified"></span>
                <span class="rail-pill-text">${escHtml(key)}</span>
                <button type="button" class="rail-pill-rm" data-unbind-cite="${escHtml(key)}" title="移除绑定">${icon('x', 10)}</button>
              </div>`;
          }
          const shortName = getRefShortLabel(entry);
          const inlineAuthor = formatCitation(entry, 'inline');
          const title = (entry.fields?.title || '').replace(/[{}]/g, '').trim();
          const statusTitle = meta.verified ? '已核验' : '待核验';
          return `
            <div class="rail-pill is-ref ${meta.verified ? 'is-verified' : 'is-unverified'} ${
            isExp ? 'is-expanded' : ''
          }" data-toggle-ref="${escHtml(key)}" title="${escHtml(
            `${shortName} (${inlineAuthor}) [${statusTitle}] ${title}`
          )}">
              <span class="ref-pill-dot ${meta.verified ? 'is-verified' : 'is-unverified'}"></span>
              <span class="rail-pill-text">${escHtml(shortName)}</span>
              <button type="button" class="rail-pill-rm" data-unbind-cite="${escHtml(key)}" title="移除绑定">${icon(
            'x',
            10
          )}</button>
            </div>`;
        })
        .join('')}</div>`
    : `<div class="rail-empty">${isEn ? 'No references bound' : '暂无关联文献'}</div>`;

  const expandedRefKeys = sortedCitedKeys.filter(key => state.expandedRefKeys.has(key));
  const refDetailHtml = expandedRefKeys.length
    ? expandedRefKeys
        .map(key => {
          const entry = libByKey.get(key);
          const meta = state.library.meta?.[key] || {};
          if (!entry) {
            return `
              <div class="rail-detail-card">
                <div class="rel-item-top">
                  <span class="cite-chip">\\cite{${escHtml(key)}}</span>
                  <button type="button" class="icon-close" data-toggle-ref="${escHtml(key)}" title="收起">${icon('x', 12)}</button>
                </div>
                <div class="subtitle-meta">文献库中未找到此条目</div>
              </div>`;
          }
          const venue = getVenueLabel(entry);
          const title = (entry.fields?.title || '').replace(/[{}]/g, '').trim();
          return `
            <div class="rail-detail-card">
              <div class="rel-item-top">
                <div class="rel-badges">
                  ${meta.verified ? `<span class="verified-pill">已核验</span>` : `<span class="unverified-pill">待核验</span>`}
                  <button type="button" class="cite-chip" data-copy-cite-key="${escHtml(key)}" title="复制 \\cite{${escHtml(
            key
          )}}">\\cite{${escHtml(key)}}</button>
                </div>
                <button type="button" class="icon-close" data-toggle-ref="${escHtml(key)}" title="收起">${icon('x', 12)}</button>
              </div>
              <div class="rel-item-title" style="cursor:default;">${escHtml(formatCitation(entry, 'inline'))}</div>
              <div class="rail-detail-title">${escHtml(title)}</div>
              <div class="subtitle-meta" style="margin-top:0.18rem;">${escHtml(venue)}${
            meta.category ? ` / ${escHtml(meta.category)}` : ''
          }</div>
              ${
                meta.note
                  ? `<div style="margin-top:0.35rem;font-size:0.74rem;color:var(--foreground);"><strong>备注：</strong>${escHtml(
                      meta.note
                    )}</div>`
                  : ''
              }
              <div class="rel-item-actions" style="margin-top:0.45rem;flex-wrap:wrap;">
                <button type="button" class="mini-link-btn" data-copy-fmt="bibtex" data-fmt-key="${escHtml(key)}">BibTeX</button>
                <button type="button" class="mini-link-btn" data-copy-fmt="apa" data-fmt-key="${escHtml(key)}">APA</button>
                <button type="button" class="mini-link-btn" data-copy-fmt="gbt" data-fmt-key="${escHtml(key)}">GB/T</button>
                <button type="button" class="mini-link-btn" data-open-lib-entry="${escHtml(key)}">${isEn ? 'Library' : '文献库'}</button>
              </div>
            </div>`;
        })
        .join('')
    : '';
  const refItemsHtml = `${refPillsHtml}${refDetailHtml}`;

  const citedSet = new Set(citedKeys);
  const citeCandidates = (state.library.entries || []).filter(e => !citedSet.has(e.key));
  const citePickerHtml = state.showCitePicker
    ? `<div class="inline-picker">
        <input id="citeFilterInput" type="text" class="text-input" style="font-size:0.74rem;padding:0.35rem 0.5rem;" placeholder="搜索作者 / 标题 / key" />
        <div class="picker-results" id="citePickerResults">
          ${citeCandidates
            .slice(0, 20)
            .map(e => {
              const title = (e.fields?.title || '').replace(/[{}]/g, '');
              return `<button type="button" class="picker-option" data-bind-cite="${escHtml(e.key)}">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${escHtml(
                  formatCitation(e, 'inline')
                )}</strong> ${escHtml(title)}</span>
              </button>`;
            })
            .join('')}
        </div>
      </div>`
    : '';

  // Top Right Rail Panel: Inline & Figure Annotations for the active card
  const showAnnosPanel = state.review.annoMode === 'full';
  const cardInlineAnnos = showAnnosPanel ? getAllCardAnnotations(activeCard.id) : [];
  const cardFigIds = new Set(getFiguresForCard(activeCard).map(f => f.id));
  const cardFigAnnos = showAnnosPanel
    ? (state.review.figureAnnos || []).filter(fa => cardFigIds.has(fa.figureId))
    : [];
  const totalAnnos = cardInlineAnnos.length + cardFigAnnos.length;

  const railAnnosItemsHtml = totalAnnos
    ? `<div class="rail-anno-list">
        ${cardInlineAnnos
          .map(
            a => `
          <div class="rail-anno-item anno-color-${escHtml(a.color || 'amber')}" data-rail-focus-anno="${escHtml(a.id)}">
            <div class="rail-anno-main">
              <div class="rail-anno-quote">「${escHtml(
                a.quote.length > 56 ? `${a.quote.slice(0, 56)}...` : a.quote
              )}」</div>
              <div class="rail-anno-comment">${
                a.comment ? escHtml(a.comment) : '<span class="subtitle-meta">仅高亮标记</span>'
              }</div>
            </div>
            <div class="rail-anno-acts">
              <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-rail-fix-inline="${escHtml(
                a.id
              )}" title="发送给 Pluto AI 专项修改">${PLUTO_MINI_SVG}</button>
              <button type="button" class="icon-close" data-rail-del-inline="${escHtml(a.id)}" title="删除批注">${icon(
                'x',
                12
              )}</button>
            </div>
          </div>`
          )
          .join('')}
        ${cardFigAnnos
          .map(
            fa => `
          <div class="rail-anno-item is-fig">
            <div class="rail-anno-main">
              <div class="rail-anno-quote">[图片框选 ${escHtml(fa.figureId)}]</div>
              <div class="rail-anno-comment">${
                fa.comment ? escHtml(fa.comment) : '<span class="subtitle-meta">仅框选标记</span>'
              }</div>
            </div>
            <div class="rail-anno-acts">
              <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-rail-fix-fig="${escHtml(
                fa.id
              )}" title="发送给 Pluto AI 专项修改">${PLUTO_MINI_SVG}</button>
              <button type="button" class="icon-close" data-rail-del-fig="${escHtml(fa.id)}" title="删除图片批注">${icon(
                'x',
                12
              )}</button>
            </div>
          </div>`
          )
          .join('')}
      </div>`
    : `<div class="rail-empty rail-empty-compact">${
        isEn ? 'Select text or box a figure to annotate' : '划词正文或框选图片即可添加批注'
      }</div>`;

  const annosPanelHtml = showAnnosPanel
    ? `
      <div class="rail-panel">
        <div class="rail-hdr">
          <div class="rail-title">
            <span>${isEn ? 'Annotations' : '批注'}</span>
            <span class="rail-count">${totalAnnos}</span>
          </div>
          ${
            totalAnnos
              ? `<button type="button" class="mini-link-btn btn-pluto-fix-outline" id="btnRailFixAllAnnos" title="按全部批注并行修订">${PLUTO_MINI_SVG}<span>${
                  isEn ? 'Fix all' : '修改全部'
                }</span></button>`
              : ''
          }
        </div>
        ${railAnnosItemsHtml}
      </div>
    `
    : '';

  return `
    <aside id="cardsRail" class="cards-rail" aria-label="Annotations, related cards and references">
      ${annosPanelHtml}

      <div class="rail-panel">
        <div class="rail-hdr">
          <div class="rail-title">
            <span>${isEn ? 'Related Cards' : '关联卡片'}</span>
            <span class="rail-count">${related.length}</span>
          </div>
          <button type="button" class="mini-link-btn" id="btnToggleLinkPicker">
            ${state.showLinkPicker ? (isEn ? 'Done' : '收起') : isEn ? 'Add' : '关联'}
          </button>
        </div>
        <div class="rail-list">${relItemsHtml}</div>
        ${linkPickerHtml}
      </div>

      <div class="rail-panel">
        <div class="rail-hdr">
          <div class="rail-title">
            <span>${isEn ? 'References' : '参考文献'}</span>
            <span class="rail-count">${citedKeys.length}</span>
          </div>
          <button type="button" class="mini-link-btn" id="btnToggleCitePicker">
            ${state.showCitePicker ? (isEn ? 'Done' : '收起') : isEn ? 'Bind' : '绑定'}
          </button>
        </div>
        <div class="rail-list">${refItemsHtml}</div>
        ${citePickerHtml}
      </div>
    </aside>
  `;
}

function isInteractiveSwipeBlock(target) {
  return Boolean(
    target &&
      target.closest(
        '.overflow-x-auto, .fig-card, .fig-canvas-wrap, .fig-svg-wrap, .math-block, .compose-box, .ai-chat-panel, #citeRefPopover, #citeAutoPopover, #wysiwygBubble, textarea, input, select, button, [contenteditable="true"], .tag-dropdown, #annoPopover, #selToolbar, #figAnnoPopover'
      )
  );
}

let lastWheelFlipAt = 0;

function bindDeckGestures(viewport) {
  if (!viewport) return;
  let startX = 0;
  let startY = 0;
  let tracking = false;
  let swiping = false;
  let dx = 0;

  viewport.addEventListener(
    'touchstart',
    e => {
      if (state.composingCardId || e.touches.length !== 1) return;
      if (isInteractiveSwipeBlock(e.target)) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      dx = 0;
      tracking = true;
      swiping = false;
    },
    { passive: true }
  );

  viewport.addEventListener(
    'touchmove',
    e => {
      if (!tracking || e.touches.length !== 1) return;
      const t = e.touches[0];
      const curDx = t.clientX - startX;
      const curDy = t.clientY - startY;
      if (!swiping) {
        if (Math.abs(curDx) > 14 && Math.abs(curDx) > Math.abs(curDy) * 1.3) {
          swiping = true;
        } else if (Math.abs(curDy) > 18) {
          tracking = false;
          return;
        }
      }
      if (swiping) {
        dx = curDx;
        const cardEl = viewport.querySelector('.review-card');
        if (cardEl) {
          cardEl.style.transition = 'none';
          cardEl.style.transform = `translateX(${dx * 0.45}px) rotate(${dx * 0.012}deg)`;
        }
      }
    },
    { passive: true }
  );

  const finishTouch = () => {
    if (!tracking) return;
    tracking = false;
    const cardEl = viewport.querySelector('.review-card');
    if (swiping && Math.abs(dx) > 60) {
      navigateCard(dx < 0 ? 1 : -1);
    } else if (cardEl && swiping) {
      cardEl.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      cardEl.style.transform = '';
      setTimeout(() => {
        if (cardEl) cardEl.style.transition = '';
      }, 200);
    }
    swiping = false;
    dx = 0;
  };

  viewport.addEventListener('touchend', finishTouch, { passive: true });
  viewport.addEventListener('touchcancel', finishTouch, { passive: true });

  viewport.addEventListener(
    'wheel',
    e => {
      if (state.composingCardId) return;
      if (document.activeElement?.isContentEditable) return;
      if (isInteractiveSwipeBlock(e.target)) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.4 && Math.abs(e.deltaX) > 28) {
        const now = Date.now();
        e.preventDefault();
        if (now - lastWheelFlipAt < 420) return;
        lastWheelFlipAt = now;
        navigateCard(e.deltaX > 0 ? 1 : -1);
      }
    },
    { passive: false }
  );
}

function getCrossSectionNeighbors(activeCard, visible, activeIdx, isEn) {
  const sections = state.paper?.sections || [];
  const curSecPos = sections.findIndex(s => s.id === state.activeSectionId);
  const inAllMode = state.activeSectionId === 'all';
  const allowCross = !inAllMode && state.tagFilter === 'ALL';

  let hasPrevSection = false;
  let hasNextSection = false;
  let prevTitle = '';
  let nextTitle = '';

  if (activeIdx > 0) {
    const p = visible[activeIdx - 1];
    prevTitle = isEn ? p.labelEn : p.labelZh;
  } else if (allowCross && curSecPos > 0) {
    for (let i = curSecPos - 1; i >= 0; i--) {
      const sc = state.cards.filter(c => c.sectionId === sections[i].id);
      if (sc.length) {
        hasPrevSection = true;
        prevTitle = `${isEn ? sections[i].navEn : sections[i].navZh} ${
          isEn ? sc[sc.length - 1].labelEn : sc[sc.length - 1].labelZh
        }`;
        break;
      }
    }
  }

  if (activeIdx < visible.length - 1) {
    const n = visible[activeIdx + 1];
    nextTitle = isEn ? n.labelEn : n.labelZh;
  } else if (allowCross && curSecPos !== -1 && curSecPos < sections.length - 1) {
    for (let i = curSecPos + 1; i < sections.length; i++) {
      const sc = state.cards.filter(c => c.sectionId === sections[i].id);
      if (sc.length) {
        hasNextSection = true;
        nextTitle = `${isEn ? sections[i].navEn : sections[i].navZh} ${isEn ? sc[0].labelEn : sc[0].labelZh}`;
        break;
      }
    }
  }

  return {
    isFirstGlobal: activeIdx === 0 && !hasPrevSection,
    isLastGlobal: activeIdx === visible.length - 1 && !hasNextSection,
    prevTitle,
    nextTitle,
  };
}

function bindCardEditing(root, card) {
  if (card.locked) return;

  const dirtyPill = document.getElementById('cardDirtyIndicator');
  const titleEl = document.getElementById('directTitleEl');

  // Subtle card short title direct edit
  if (titleEl) {
    let titleDirty = false;
    const saveTitle = async () => {
      if (!titleDirty) return;
      titleDirty = false;
      const nextTitle = titleEl.textContent.trim();
      const field = state.langMode === 'en' ? 'labelEn' : 'labelZh';
      if (!nextTitle || nextTitle === card[field]) {
        if (dirtyPill) dirtyPill.classList.add('hidden');
        return;
      }
      try {
        const updated = await api.updateCard(state.paperId, card.id, { [field]: nextTitle });
        Object.assign(card, updated);
        if (dirtyPill) dirtyPill.classList.add('hidden');
        updateSidebarBadges();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    };
    titleEl.addEventListener('input', () => {
      titleDirty = true;
      if (dirtyPill) dirtyPill.classList.remove('hidden');
    });
    titleEl.addEventListener('blur', saveTitle);
    titleEl.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        titleEl.blur();
      }
    });
  }

  // New card language-free WYSIWYG compose mode
  const composeBox = root.querySelector(`[data-compose-card="${card.id}"]`);
  if (composeBox) {
    const editorEl = document.getElementById('composeWysiwyg');
    if (editorEl) {
      attachWysiwygEditor(editorEl, { cardId: card.id, lang: 'zh', isCompose: true });
      editorEl.addEventListener('input', () => {
        state.composeDrafts[card.id] = editorEl.innerHTML;
      });
      setTimeout(() => {
        if (!state.pendingTranslateInfo) editorEl.focus();
      }, 20);
    }

    const fallbackTa = document.getElementById('composeFallbackInput');
    if (fallbackTa) bindAutoGrow(fallbackTa, 88, 240);

    document.getElementById('btnComposeSaveOnly')?.addEventListener('click', async () => {
      const html = extractCleanProseHtml(editorEl);
      const md = htmlToMd(html).trim();
      if (!md) {
        showToast('请先输入内容');
        return;
      }
      const lang = detectLanguage(md);
      try {
        const updated = await api.updateCard(state.paperId, card.id, { [lang]: html });
        Object.assign(card, updated);
        delete state.composeDrafts[card.id];
        state.composingCardId = null;
        state.pendingTranslateInfo = null;
        triggerRender();
        showToast(`已保存（识别为${lang === 'zh' ? '中文' : 'English'}）`);
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    });

    document.getElementById('btnComposeAi')?.addEventListener('click', async () => {
      const html = extractCleanProseHtml(editorEl);
      const md = htmlToMd(html).trim();
      if (!md) {
        showToast('请先输入内容');
        return;
      }
      state.composeDrafts[card.id] = html;
      const btn = document.getElementById('btnComposeAi');
      const oldHtml = btn ? btn.innerHTML : '';
      if (btn) {
        btn.disabled = true;
        btn.textContent = '生成中...';
      }
      try {
        const res = await api.translateCard(state.paperId, card.id, { markdown: md });
        Object.assign(card, res.card);
        if (res.translated) {
          delete state.composeDrafts[card.id];
          state.composingCardId = null;
          state.pendingTranslateInfo = null;
          triggerRender();
          showToast('已生成双语卡片');
        } else {
          state.composingCardId = card.id;
          state.pendingTranslateInfo = {
            cardId: card.id,
            sourceLang: res.sourceLang,
            targetLang: res.targetLang,
            prompt: res.prompt || '',
          };
          triggerRender();
          showToast(res.aiError ? `AI 调用失败：${res.aiError}` : '请先在设置中配置 AI 或粘贴译文合并');
        }
      } catch (err) {
        showToast(`生成失败：${err.message}`);
        if (btn) {
          btn.disabled = false;
          btn.innerHTML = oldHtml;
        }
      }
    });

    document.getElementById('btnComposeOpenAi')?.addEventListener('click', () => {
      openSettingsModal('ai');
    });
    document.getElementById('btnComposeCopyPrompt')?.addEventListener('click', () => {
      const p = state.pendingTranslateInfo?.prompt || '';
      if (p) copyText(p, '已复制翻译提示词');
    });
    document.getElementById('btnComposeMerge')?.addEventListener('click', async () => {
      const info = state.pendingTranslateInfo;
      const otherMd = (document.getElementById('composeFallbackInput')?.value || '').trim();
      if (!info || !otherMd) {
        showToast('请先粘贴译文');
        return;
      }
      const srcHtml = extractCleanProseHtml(editorEl);
      const patch = { [info.targetLang]: mdToHtml(otherMd) };
      if (srcHtml) patch[info.sourceLang] = srcHtml;
      try {
        const updated = await api.updateCard(state.paperId, card.id, patch);
        Object.assign(card, updated);
        delete state.composeDrafts[card.id];
        state.composingCardId = null;
        state.pendingTranslateInfo = null;
        triggerRender();
        showToast('已合并为双语卡片');
      } catch (err) {
        showToast(`合并失败：${err.message}`);
      }
    });
    return;
  }

  // Standard card: bind shared WYSIWYG prose & section subheading editors
  bindCardProseEditors(root, {
    onCardDirty: (_, isDirty) => {
      if (dirtyPill) dirtyPill.classList.toggle('hidden', !isDirty);
    },
  });
}

export function renderCardsView(root) {
  const isEn = state.langMode === 'en';
  const secPool =
    state.activeSectionId === 'all'
      ? state.cards
      : state.cards.filter(c => c.sectionId === state.activeSectionId);
  const usedTags = getUsedTags(secPool);

  const visible = getVisibleCards();
  const sec = state.activeSectionId === 'all' ? null : getSectionById(state.activeSectionId);
  const heading = sec ? (isEn ? sec.titleEn : sec.titleZh) : isEn ? 'All Cards' : '全部卡片';

  const sectionVerPillHtml = sec
    ? renderVersionPillHtml({
        scope: 'section',
        targetId: sec.id,
        version: sec.version || 1,
        label: '章节版本历史（含已删除卡片）',
      })
    : '';

  const filterBarHtml = usedTags.length
    ? `<div class="flag-filter-group">
        <button type="button" class="mini-filter-btn ${state.tagFilter === 'ALL' ? 'active' : ''}" data-tag-filter="ALL">全部 (${secPool.length})</button>
        ${usedTags
          .map(
            t => `<button type="button" class="mini-filter-btn ${
              state.tagFilter === t.name ? 'active' : ''
            }" data-tag-filter="${escHtml(t.name)}">
              <span class="tag-dot ${t.tone}"></span>
              <span>${escHtml(t.name)} (${t.count})</span>
            </button>`
          )
          .join('')}
      </div>`
    : '';

  if (!visible.length) {
    root.innerHTML = `
      <div class="cards-workspace rail-closed">
        <div class="cards-main">
          <div class="deck-header">
            <div class="deck-header-top">
              <div class="card-nav-heading">
                <h2 class="paper-serif ${sec ? 'is-sec-heading-editable' : ''}" ${
                  sec ? `contenteditable="true" spellcheck="false" id="deckSecTitleEl"` : ''
                }>${escHtml(heading)}</h2>
                ${filterBarHtml}
              </div>
              <div class="card-nav-actions">
                ${sectionVerPillHtml}
                <button type="button" class="btn-subtle" id="btnAddCard">${icon('plus', 13)} <span>新建卡片</span></button>
              </div>
            </div>
          </div>
          <div class="review-card" style="text-align:center;">
            <p class="subtitle-meta" style="margin-bottom:0.75rem;">当前筛选下暂无卡片</p>
            ${
              state.tagFilter !== 'ALL'
                ? `<button type="button" class="btn-subtle" id="btnResetTagFilter">显示全部</button>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
    bindVersionPills(root);
    const emptySecTitleEl = document.getElementById('deckSecTitleEl');
    if (sec && emptySecTitleEl) {
      let dirty = false;
      emptySecTitleEl.addEventListener('input', () => { dirty = true; });
      emptySecTitleEl.addEventListener('blur', async () => {
        if (!dirty) return;
        dirty = false;
        const val = emptySecTitleEl.textContent.trim();
        const field = isEn ? 'titleEn' : 'titleZh';
        if (!val || val === sec[field]) return;
        try {
          const res = await api.updateSection(state.paperId, sec.id, { [field]: val });
          if (res.paper) state.paper = res.paper;
          triggerRender();
        } catch (err) {
          showToast(`章节标题保存失败：${err.message}`);
        }
      });
      emptySecTitleEl.addEventListener('keydown', e => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); emptySecTitleEl.blur(); }
      });
    }
    document.getElementById('btnAddCard')?.addEventListener('click', () => handleCreateCard());
    document.getElementById('btnResetTagFilter')?.addEventListener('click', () => {
      state.tagFilter = 'ALL';
      triggerRender();
    });
    root.querySelectorAll('[data-tag-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        const picked = btn.dataset.tagFilter;
        state.tagFilter = state.tagFilter === picked && picked !== 'ALL' ? 'ALL' : picked;
        state.lastSwipeDir = 0;
        triggerRender();
      });
    });
    return;
  }

  let activeCard = visible.find(c => c.id === state.activeCardId);
  if (!activeCard) {
    activeCard = visible[0];
    state.activeCardId = activeCard.id;
  }
  const activeIdx = visible.findIndex(c => c.id === activeCard.id);
  const remainingAhead = visible.length - 1 - activeIdx;
  const navCtx = getCrossSectionNeighbors(activeCard, visible, activeIdx, isEn);

  const swipeClass =
    state.lastSwipeDir === 1
      ? 'deck-enter-next'
      : state.lastSwipeDir === -1
        ? 'deck-enter-prev'
        : '';
  state.lastSwipeDir = 0;

  const TONE_CSS_VAR = {
    blue: 'var(--primary)',
    amber: 'var(--warning)',
    purple: 'var(--chart-2)',
    red: 'var(--error)',
    teal: 'var(--chart-3)',
    gray: 'var(--muted-foreground)',
  };

  const buildSegStyle = (tags, isAct) => {
    if (!tags || !tags.length) return '';
    const uniqueTones = [];
    for (const t of tags) {
      const tone = getTagTone(t);
      if (TONE_CSS_VAR[tone] && !uniqueTones.includes(tone)) uniqueTones.push(tone);
    }
    if (uniqueTones.length < 2) return '';
    const alpha = isAct ? 74 : 52;
    const stops = uniqueTones.map((tone, i) => {
      const pct = Math.round((i / (uniqueTones.length - 1)) * 100);
      return `color-mix(in srgb, ${TONE_CSS_VAR[tone]} ${alpha}%, transparent) ${pct}%`;
    });
    return ` style="background:linear-gradient(90deg, ${stops.join(', ')});"`;
  };

  const progressSegsHtml = visible
    .map((c, idx) => {
      const isAct = c.id === activeCard.id;
      const cardTags = c.tags || [];
      const firstTone = cardTags.length ? getTagTone(cardTags[0]) : 'none';
      const multiStyle = buildSegStyle(cardTags, isAct);
      const tip = `${idx + 1}. ${isEn ? c.labelEn : c.labelZh}${
        cardTags.length ? ` [${cardTags.join(', ')}]` : ''
      }`;
      return `<button type="button" class="deck-seg tone-seg-${firstTone} ${
        multiStyle ? 'is-multi-tone' : ''
      } ${isAct ? 'active' : ''}"${multiStyle} data-select-card="${c.id}" data-target-idx="${idx}" title="${escHtml(
        tip
      )}" aria-label="${escHtml(tip)}"></button>`;
    })
    .join('');

  const indexPopoverHtml = state.showDeckIndex
    ? `<div class="deck-index-popover">
        <div class="deck-index-grid">
          ${visible
            .map((c, idx) => {
              const annoCount = getAllCardAnnotations(c.id).length;
              const firstTone = (c.tags || []).length ? getTagTone(c.tags[0]) : 'gray';
              const isAct = c.id === activeCard.id;
              return `<button type="button" class="strip-chip ${isAct ? 'active' : ''}" data-select-card="${
                c.id
              }" data-target-idx="${idx}" title="${escHtml(`${c.id} ${isEn ? c.labelEn : c.labelZh}`)}">
                ${(c.tags || []).length ? `<span class="tag-dot ${firstTone}"></span>` : ''}
                <span class="chip-text">${idx + 1}. ${escHtml(isEn ? c.labelEn : c.labelZh)}</span>
                ${annoCount ? `<span class="chip-anno">${annoCount}</span>` : ''}
              </button>`;
            })
            .join('')}
        </div>
      </div>`
    : '';

  const prevEdgeHtml = !navCtx.isFirstGlobal ? renderEdgeWavePairHtml('prev') : '';
  const nextEdgeHtml = !navCtx.isLastGlobal ? renderEdgeWavePairHtml('next') : '';

  const cardHtml = renderCardHtml(activeCard, swipeClass, activeIdx, visible.length, `${prevEdgeHtml}${nextEdgeHtml}`);

  root.innerHTML = `
    <div class="cards-workspace ${state.rightRailOpen ? '' : 'rail-closed'}">
      <div class="cards-main">
        <div class="deck-header">
          <div class="deck-header-top">
            <div class="card-nav-heading">
              <h2 class="paper-serif ${sec ? 'is-sec-heading-editable' : ''}" ${
                sec ? `contenteditable="true" spellcheck="false" id="deckSecTitleEl"` : ''
              }>${escHtml(heading)}</h2>
              ${filterBarHtml}
            </div>
            <div class="card-nav-actions">
              ${sectionVerPillHtml}
              <button type="button" class="btn-subtle ${
                state.showDeckIndex ? 'is-active-toggle' : ''
              }" id="btnToggleDeckIndex">${icon('list', 13)} <span>${isEn ? 'Index' : '目录'}</span></button>
              <button type="button" class="btn-subtle" id="btnAddCard">${icon('plus', 13)} <span>${
                isEn ? 'Card' : '新建'
              }</span></button>
            </div>
          </div>
          <div class="deck-progress" role="tablist" aria-label="Card progress">${progressSegsHtml}</div>
          ${indexPopoverHtml}
        </div>

        <div class="deck-stage ${remainingAhead >= 2 ? 'has-stack-2' : remainingAhead >= 1 ? 'has-stack-1' : ''}">
          ${remainingAhead >= 2 ? '<div class="deck-backplate deck-backplate-2" aria-hidden="true"></div>' : ''}
          ${remainingAhead >= 1 ? '<div class="deck-backplate deck-backplate-1" aria-hidden="true"></div>' : ''}
          <div id="deckViewport" class="deck-viewport">
            ${cardHtml}
          </div>
        </div>
      </div>

      ${renderRightRailHtml(activeCard, isEn)}
    </div>
  `;

  // Mobile sticky bottom bar
  const mobCounter = document.getElementById('mobCardCounter');
  if (mobCounter) mobCounter.textContent = `${activeIdx + 1} / ${visible.length}`;
  const mobPrev = document.getElementById('mobPrevCard');
  const mobNext = document.getElementById('mobNextCard');
  if (mobPrev) mobPrev.disabled = navCtx.isFirstGlobal;
  if (mobNext) mobNext.disabled = navCtx.isLastGlobal;

  bindDeckGestures(document.getElementById('deckViewport'));
  bindFluidEdgeWaves(document.querySelector('#deckViewport .review-card'));
  bindCardEditing(root, activeCard);
  bindFigureAnnotators(root);
  bindVersionPills(root);
  bindAiChatPanels(root);

  // Editable section heading in deck header
  const secTitleEl = document.getElementById('deckSecTitleEl');
  if (sec && secTitleEl) {
    let secDirty = false;
    secTitleEl.addEventListener('input', () => {
      secDirty = true;
    });
    secTitleEl.addEventListener('blur', async () => {
      if (!secDirty) return;
      secDirty = false;
      const val = secTitleEl.textContent.trim();
      const field = isEn ? 'titleEn' : 'titleZh';
      if (!val || val === sec[field]) return;
      try {
        const res = await api.updateSection(state.paperId, sec.id, { [field]: val });
        if (res.paper) state.paper = res.paper;
        triggerRender();
      } catch (err) {
        showToast(`章节标题保存失败：${err.message}`);
      }
    });
    secTitleEl.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        secTitleEl.blur();
      }
    });
  }

  // Live-refresh right rail when @ / /cite inserts a new citation while typing
  if (!citeUpdateListenerBound) {
    citeUpdateListenerBound = true;
    window.addEventListener('pluto:card-citations-updated', e => {
      if (state.workspace !== 'paper' || state.paperMode !== 'cards') return;
      const curCard = getCardById(state.activeCardId);
      if (!curCard || curCard.id !== e.detail?.cardId) return;
      const rail = document.getElementById('cardsRail');
      if (!rail) return;
      const tmp = document.createElement('div');
      tmp.innerHTML = renderRightRailHtml(curCard, state.langMode === 'en');
      const nextRail = tmp.firstElementChild;
      if (nextRail) rail.replaceWith(nextRail);
    });
  }

  // Tag picker bindings for card (serialized per card to prevent rapid-toggle races)
  bindTagPickers(root, {
    scope: 'card',
    onToggleOpen: cardId => {
      state.tagPopoverCardId = state.tagPopoverCardId === cardId ? null : cardId;
      state.tagPopoverFigureId = null;
      triggerRender();
    },
    onChangeTags: async (cardId, updater) => {
      const target = getCardById(cardId);
      if (!target) return;
      const seq = (cardTagSeq.get(cardId) || 0) + 1;
      cardTagSeq.set(cardId, seq);
      const nextTags = updater(Array.isArray(target.tags) ? target.tags : []);
      target.tags = nextTags;
      triggerRender();
      try {
        const updated = await api.updateCard(state.paperId, cardId, { tags: nextTags });
        if (cardTagSeq.get(cardId) !== seq) return;
        target.tags = Array.isArray(updated.tags) ? updated.tags : nextTags;
        triggerRender();
      } catch (err) {
        if (cardTagSeq.get(cardId) === seq) showToast(`标签保存失败：${err.message}`);
      }
    },
  });

  // Tag filter buttons (repeat click resets to ALL)
  root.querySelectorAll('[data-tag-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      const picked = btn.dataset.tagFilter;
      state.tagFilter = state.tagFilter === picked && picked !== 'ALL' ? 'ALL' : picked;
      state.lastSwipeDir = 0;
      state.showDeckIndex = false;
      const nextVis = getVisibleCards();
      state.activeCardId = nextVis[0]?.id || null;
      triggerRender();
    });
  });

  // Navigation controls
  root.querySelectorAll('[data-select-card]').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetIdx = Number(btn.dataset.targetIdx);
      state.lastSwipeDir = targetIdx > activeIdx ? 1 : targetIdx < activeIdx ? -1 : 0;
      state.activeCardId = btn.dataset.selectCard;
      state.composingCardId = null;
      state.pendingTranslateInfo = null;
      state.tagPopoverCardId = null;
      state.showLinkPicker = false;
      state.showCitePicker = false;
      state.showDeckIndex = false;
      triggerRender();
    });
  });

  document.getElementById('btnToggleDeckIndex')?.addEventListener('click', () => {
    state.showDeckIndex = !state.showDeckIndex;
    triggerRender();
  });

  document.getElementById('btnDeckPrev')?.addEventListener('click', () => navigateCard(-1));
  document.getElementById('btnDeckNext')?.addEventListener('click', () => navigateCard(1));
  document.getElementById('btnAddCard')?.addEventListener('click', () => handleCreateCard(activeCard));

  // Manual horizontal / vertical bilingual layout toggle
  document.getElementById('btnToggleCardLayout')?.addEventListener('click', async () => {
    const currentlyStacked = shouldStackCardVertically(activeCard);
    const nextLayout = currentlyStacked ? 'horizontal' : 'vertical';
    activeCard.layout = nextLayout;
    triggerRender();
    try {
      await api.updateCard(state.paperId, activeCard.id, { layout: nextLayout });
    } catch (err) {
      showToast(`布局保存失败：${err.message}`);
    }
  });

  // Read-only lock toggle
  document.getElementById('btnCardLock')?.addEventListener('click', async () => {
    const nextLocked = !activeCard.locked;
    try {
      const updated = await api.updateCard(state.paperId, activeCard.id, { locked: nextLocked });
      activeCard.locked = Boolean(updated.locked);
      triggerRender();
    } catch (err) {
      showToast(`操作失败：${err.message}`);
    }
  });

  // Card deletion (auto-backed up into section version history)
  document.getElementById('btnDeleteCard')?.addEventListener('click', async () => {
    if (!confirm(`确定删除卡片「${activeCard.id} ${activeCard.labelZh}」？删除前将自动保存章节版本，随时可恢复。`)) {
      return;
    }
    try {
      const res = await api.deleteCard(state.paperId, activeCard.id);
      if (res.paper) state.paper = res.paper;
      if (Array.isArray(res.cards)) state.cards = res.cards;
      const nextVis = getVisibleCards();
      state.activeCardId = nextVis[Math.min(activeIdx, Math.max(0, nextVis.length - 1))]?.id || null;
      state.composingCardId = null;
      updateSidebarBadges();
      triggerRender();
      showToast('已删除卡片（可在章节版本中随时恢复）');
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
  });

  root.querySelectorAll('[data-open-lib]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      state.workspace = 'library';
      triggerRender();
    });
  });

  root.querySelectorAll('[data-open-right-rail]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      state.rightRailOpen = true;
      triggerRender();
    });
  });

  // Right rail bindings: Top Annotations panel (inline + figure)
  root.querySelectorAll('[data-rail-focus-anno]').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('[data-rail-fix-inline], [data-rail-del-inline]')) return;
      const annoId = el.dataset.railFocusAnno;
      focusAnnoHighlight(annoId);
      setTimeout(() => openAnnoEditorForExisting(annoId), 160);
    });
  });
  root.querySelectorAll('[data-rail-del-inline]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      deleteInlineAnno(btn.dataset.railDelInline);
    });
  });
  root.querySelectorAll('[data-rail-fix-inline]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const a = (state.review.inlineAnnos || []).find(item => item.id === btn.dataset.railFixInline);
      if (a) runParallelAiFix({ scope: 'card', targetId: activeCard.id, mode: 'single_anno', annotation: a });
    });
  });
  root.querySelectorAll('[data-rail-del-fig]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const id = btn.dataset.railDelFig;
      state.review.figureAnnos = (state.review.figureAnnos || []).filter(fa => fa.id !== id);
      await persistReviewNow();
      triggerRender();
      showToast('已删除图片批注');
    });
  });
  root.querySelectorAll('[data-rail-fix-fig]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const fa = (state.review.figureAnnos || []).find(item => item.id === btn.dataset.railFixFig);
      if (fa) runParallelAiFix({ scope: 'card', targetId: activeCard.id, mode: 'single_anno', annotation: fa });
    });
  });
  document.getElementById('btnRailFixAllAnnos')?.addEventListener('click', () => {
    runParallelAiFix({ scope: 'card', targetId: activeCard.id, mode: 'holistic', instruction: '按全部标注综合改写' });
  });

  // Right rail bindings: Related Cards (compact pills + single active preview drawer)
  root.querySelectorAll('[data-peek-rel]').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('[data-unlink-card]')) return;
      const id = el.dataset.peekRel;
      if (state.expandedRelIds.has(id)) {
        state.expandedRelIds.delete(id);
      } else {
        state.expandedRelIds.clear();
        state.expandedRelIds.add(id);
      }
      triggerRender();
    });
  });
  root.querySelectorAll('[data-dbl-goto-rel]').forEach(el => {
    el.addEventListener('dblclick', e => {
      if (e.target.closest('[data-unlink-card]')) return;
      jumpToCard(el.dataset.dblGotoRel);
    });
  });
  root.querySelectorAll('[data-goto-rel]').forEach(btn => {
    btn.addEventListener('click', () => jumpToCard(btn.dataset.gotoRel));
  });
  root.querySelectorAll('[data-unlink-card]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const targetId = btn.dataset.unlinkCard;
      const next = (activeCard.relatedCards || []).filter(r => r.cardId !== targetId);
      try {
        const updated = await api.updateCard(state.paperId, activeCard.id, { relatedCards: next });
        activeCard.relatedCards = updated.relatedCards;
        state.expandedRelIds.delete(targetId);
        triggerRender();
        showToast(`已取消与 ${targetId} 的关联`);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    });
  });

  document.getElementById('btnToggleLinkPicker')?.addEventListener('click', () => {
    state.showLinkPicker = !state.showLinkPicker;
    triggerRender();
  });

  const linkFilter = document.getElementById('linkFilterInput');
  if (linkFilter) {
    const existingRelSet = new Set([activeCard.id, ...(activeCard.relatedCards || []).map(r => r.cardId)]);
    const linkCandidates = state.cards.filter(c => !existingRelSet.has(c.id));
    const bindLinkOptions = container => {
      container.querySelectorAll('[data-add-link]').forEach(opt => {
        opt.addEventListener('click', async () => {
          const targetId = opt.dataset.addLink;
          const tag = (document.getElementById('linkRelTagInput')?.value || '').trim() || '相关论述';
          const next = [
            ...(activeCard.relatedCards || []),
            { cardId: targetId, relationZh: tag, relationEn: tag },
          ];
          try {
            const updated = await api.updateCard(state.paperId, activeCard.id, { relatedCards: next });
            activeCard.relatedCards = updated.relatedCards;
            state.showLinkPicker = false;
            triggerRender();
            showToast(`已关联 ${targetId}`);
          } catch (err) {
            showToast(`关联失败：${err.message}`);
          }
        });
      });
    };
    const resultsDiv = document.getElementById('linkPickerResults');
    bindLinkOptions(resultsDiv);
    linkFilter.addEventListener('input', () => {
      const q = linkFilter.value.trim().toLowerCase();
      const filtered = linkCandidates.filter(
        c =>
          c.id.toLowerCase().includes(q) ||
          (c.labelZh || '').toLowerCase().includes(q) ||
          (c.labelEn || '').toLowerCase().includes(q)
      );
      resultsDiv.innerHTML = filtered
        .slice(0, 20)
        .map(c => {
          const s = getSectionById(c.sectionId);
          return `<button type="button" class="picker-option" data-add-link="${c.id}">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${escHtml(
              c.id
            )}</strong> ${escHtml(isEn ? c.labelEn : c.labelZh)}</span>
            <span class="rel-sec" style="white-space:nowrap;">${escHtml(
              s ? (isEn ? s.navEn : s.navZh) : ''
            )}</span>
          </button>`;
        })
        .join('');
      bindLinkOptions(resultsDiv);
    });
  }

  // Right rail bindings: Cited References (compact pills + single active detail card)
  root.querySelectorAll('[data-toggle-ref]').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('[data-unbind-cite]')) return;
      const key = el.dataset.toggleRef;
      if (state.expandedRefKeys.has(key)) {
        state.expandedRefKeys.delete(key);
      } else {
        state.expandedRefKeys.clear();
        state.expandedRefKeys.add(key);
      }
      triggerRender();
    });
  });
  root.querySelectorAll('[data-copy-cite-key]').forEach(btn => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.copyCiteKey;
      copyText(`\\cite{${k}}`, `已复制 \\cite{${k}}`);
    });
  });
  root.querySelectorAll('[data-copy-fmt]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.fmtKey;
      const fmt = btn.dataset.copyFmt;
      const entry = (state.library.entries || []).find(e => e.key === key);
      if (entry) copyText(formatCitation(entry, fmt), `已复制 ${fmt.toUpperCase()} 格式`);
    });
  });
  root.querySelectorAll('[data-open-lib-entry]').forEach(btn => {
    btn.addEventListener('click', () => jumpToLibraryEntry(btn.dataset.openLibEntry));
  });
  root.querySelectorAll('[data-unbind-cite]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const key = btn.dataset.unbindCite;
      const next = (activeCard.citations || []).filter(k => k !== key);
      try {
        const updated = await api.updateCard(state.paperId, activeCard.id, { citations: next });
        activeCard.citations = updated.citations;
        state.expandedRefKeys.delete(key);
        triggerRender();
        showToast(`已移除引用 ${key}`);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      }
    });
  });

  document.getElementById('btnToggleCitePicker')?.addEventListener('click', () => {
    state.showCitePicker = !state.showCitePicker;
    triggerRender();
  });
  const citeFilter = document.getElementById('citeFilterInput');
  if (citeFilter) {
    const citedSet = new Set(activeCard.citations || []);
    const citeCandidates = (state.library.entries || []).filter(e => !citedSet.has(e.key));
    const bindCiteOptions = container => {
      container.querySelectorAll('[data-bind-cite]').forEach(opt => {
        opt.addEventListener('click', async () => {
          const key = opt.dataset.bindCite;
          const next = [...new Set([...(activeCard.citations || []), key])];
          try {
            const updated = await api.updateCard(state.paperId, activeCard.id, { citations: next });
            activeCard.citations = updated.citations;
            state.showCitePicker = false;
            triggerRender();
            showToast(`已绑定 ${key}`);
          } catch (err) {
            showToast(`绑定失败：${err.message}`);
          }
        });
      });
    };
    const resultsDiv = document.getElementById('citePickerResults');
    bindCiteOptions(resultsDiv);
    citeFilter.addEventListener('input', () => {
      const q = citeFilter.value.trim().toLowerCase();
      const filtered = citeCandidates.filter(e => {
        const hay = `${e.key} ${e.fields?.title || ''} ${e.fields?.author || ''} ${e.fields?.year || ''}`.toLowerCase();
        return hay.includes(q);
      });
      resultsDiv.innerHTML = filtered
        .slice(0, 20)
        .map(e => {
          const title = (e.fields?.title || '').replace(/[{}]/g, '');
          return `<button type="button" class="picker-option" data-bind-cite="${escHtml(e.key)}">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>${escHtml(
              formatCitation(e, 'inline')
            )}</strong> ${escHtml(title)}</span>
          </button>`;
        })
        .join('');
      bindCiteOptions(resultsDiv);
    });
  }
}

export function navigateCard(delta) {
  const visible = getVisibleCards();
  if (!visible.length) return;
  const idx = visible.findIndex(c => c.id === state.activeCardId);
  const nextIdx = idx + delta;
  const dir = delta > 0 ? 1 : -1;

  if (nextIdx >= 0 && nextIdx < visible.length) {
    state.lastSwipeDir = dir;
    state.activeCardId = visible[nextIdx].id;
    state.composingCardId = null;
    state.pendingTranslateInfo = null;
    state.tagPopoverCardId = null;
    state.showLinkPicker = false;
    state.showCitePicker = false;
    state.showDeckIndex = false;
    triggerRender();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }

  if (state.activeSectionId !== 'all' && state.tagFilter === 'ALL') {
    const sections = state.paper?.sections || [];
    const curSecPos = sections.findIndex(s => s.id === state.activeSectionId);
    if (curSecPos !== -1) {
      for (let i = curSecPos + dir; i >= 0 && i < sections.length; i += dir) {
        const secCards = state.cards.filter(c => c.sectionId === sections[i].id);
        if (secCards.length) {
          const isEn = state.langMode === 'en';
          state.activeSectionId = sections[i].id;
          state.activeCardId = dir > 0 ? secCards[0].id : secCards[secCards.length - 1].id;
          state.lastSwipeDir = dir;
          state.composingCardId = null;
          state.pendingTranslateInfo = null;
          state.tagPopoverCardId = null;
          state.showLinkPicker = false;
          state.showCitePicker = false;
          state.showDeckIndex = false;
          triggerRender();
          showToast(
            dir > 0
              ? `进入下一节：${isEn ? sections[i].navEn : sections[i].navZh}`
              : `回到上一节：${isEn ? sections[i].navEn : sections[i].navZh}`
          );
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
      }
    }
  }
}

async function handleCreateCard(afterCard) {
  const secId =
    afterCard?.sectionId ||
    (state.activeSectionId !== 'all' ? state.activeSectionId : state.paper?.sections?.[0]?.id);
  try {
    const res = await api.createCard(state.paperId, {
      sectionId: secId,
      afterCardId: afterCard?.id || null,
      labelZh: '新卡片',
      labelEn: 'New Card',
      zh: '',
      en: '',
      figures: [],
      tags: [],
      status: 'none',
    });
    state.cards = res.cards;
    state.activeSectionId = secId;
    state.tagFilter = 'ALL';
    state.activeCardId = res.card.id;
    state.composingCardId = res.card.id;
    state.pendingTranslateInfo = null;
    triggerRender();
    showToast(`已新建卡片 ${res.card.id}`);
  } catch (err) {
    showToast(`新建失败：${err.message}`);
  }
}
