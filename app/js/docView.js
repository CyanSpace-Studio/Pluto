/**
 * Continuous Section-Based Document View (`全文`):
 * - Renders each section as seamless continuous academic prose (not boxed cards)
 * - Section-level horizontal/vertical bilingual layout toggle in the section header
 * - Reuses the exact same silky WYSIWYG Markdown editor, colored highlights & @ / /cite autocomplete
 * - Toggleable Right Rail (Annotations + Compact Reference Pills) matching Cards Mode
 * - Subtle outer-margin `↗` jump trigger that never overlaps prose
 * - Section-level version control (`v1 | 〇`) & Pluto AI section chat
 */
import { api } from './api.js';
import {
  state,
  isWideCardContent,
  getFiguresForCard,
  getSectionById,
  persistReviewNow,
  jumpToCard,
  jumpToLibraryEntry,
  triggerRender,
} from './state.js';
import { escHtml, copyText, showToast } from './utils.js';
import { icon, PLUTO_MINI_SVG } from './icons.js';
import { formatCitation, getVenueLabel, getRefShortLabel } from './bibtex.js';
import { deleteInlineAnno, focusAnnoHighlight, openAnnoEditorForExisting } from './annotations.js';
import { renderInteractiveFigureHtml, bindFigureAnnotators } from './figureAnnotator.js';
import { renderVersionPillHtml, bindVersionPills } from './versionControl.js';
import { bindCardProseEditors } from './cardProse.js';
import { renderAiChatPanelHtml, bindAiChatPanels, runParallelAiFix } from './aiChat.js';

export function buildLiveReferencesHtml(isEn) {
  const entries = [...(state.library.entries || [])].sort((a, b) =>
    formatCitation(a, 'apa').localeCompare(formatCitation(b, 'apa'))
  );
  if (!entries.length) {
    return `<p>${isEn ? 'No entries in library yet.' : '文献库暂无条目。'}</p>`;
  }
  return `<ul class="ref-list">${entries
    .map(e => `<li>${escHtml(formatCitation(e, 'apa'))}</li>`)
    .join('')}</ul>`;
}

export function renderFigureCardHtml(fig, isEn, contextCardId = null) {
  return renderInteractiveFigureHtml(fig, isEn, contextCardId);
}

function getEffectiveSectionLayout(sec, secCards) {
  if (sec.layout === 'vertical' || sec.layout === 'horizontal') return sec.layout;
  if (state.prefs.defaultLayout === 'vertical') return 'vertical';
  if (state.prefs.defaultLayout === 'horizontal') return 'horizontal';
  return 'auto';
}

function renderFlowSegment(card, lang, showMarginJump = true) {
  const isEn = lang === 'en';
  const canEdit = !card.locked && card.kind !== 'references' && card.kind !== 'figure';
  const subField = isEn ? 'subheadingEn' : 'subheadingZh';
  const subVal = (card[subField] || '').trim();
  const subHtml = subVal
    ? `<h3 class="section-subheading paper-serif ${canEdit ? 'is-subhead-editable' : ''}"
           ${canEdit ? `contenteditable="true" spellcheck="false" data-subhead-card="${card.id}" data-subhead-lang="${lang}"` : ''}
           data-placeholder="${isEn ? 'Subsection heading...' : '章节子标题...'}">${escHtml(subVal)}</h3>`
    : '';

  let content = '';
  if (card.kind === 'references') {
    content = isEn ? buildLiveReferencesHtml(true) : card.zh || buildLiveReferencesHtml(false);
  } else {
    content = isEn ? card.en : card.zh;
  }

  const jumpBtn = showMarginJump
    ? `<button type="button" class="doc-margin-jump" data-jump-card="${card.id}" title="在卡片视图中审阅 (${escHtml(card.id)})">↗</button>`
    : '';

  return `
    <div class="doc-seg" data-card-wrap="${card.id}">
      ${jumpBtn}
      ${subHtml}
      <div class="prose-body card-prose paper-serif ${canEdit ? 'is-wysiwyg' : ''}"
           data-sec-id="${card.sectionId}"
           data-card-id="${card.id}"
           data-lang="${lang}"
           ${canEdit ? `contenteditable="true" spellcheck="false" data-wysiwyg-card="${card.id}" data-wysiwyg-lang="${lang}"` : ''}
           data-placeholder="${isEn ? 'Write English prose...' : '输入正文...'}">${content || ''}</div>
    </div>
  `;
}

function renderSingleLangSectionFlow(secCards, lang, isEn, shownFigIds) {
  const parts = [];
  for (const card of secCards) {
    const figs = getFiguresForCard(card).filter(f => !shownFigIds.has(f.id));
    figs.forEach(f => {
      shownFigIds.add(f.id);
      parts.push(`<div class="doc-inline-figure">${renderFigureCardHtml(f, isEn, card.id)}</div>`);
    });
    parts.push(renderFlowSegment(card, lang, true));
  }
  return `<div class="doc-single-flow">${parts.join('')}</div>`;
}

function renderBilingualBand(cards, mode, isEn) {
  const cls = mode === 'vertical' ? 'is-vertical' : 'is-horizontal';
  return `
    <div class="doc-bilingual-band ${cls}">
      <div class="doc-lang-column has-corner-badge">
        ${cards.map(c => renderFlowSegment(c, 'zh', true)).join('')}
        <span class="lang-corner-badge" aria-hidden="true">中</span>
      </div>
      <div class="doc-lang-column has-corner-badge">
        ${cards.map(c => renderFlowSegment(c, 'en', false)).join('')}
        <span class="lang-corner-badge" aria-hidden="true">EN</span>
      </div>
    </div>
  `;
}

function renderSectionBodyHtml(sec, secCards, isEn, shownFigIds) {
  if (state.langMode === 'zh') {
    return renderSingleLangSectionFlow(secCards, 'zh', false, shownFigIds);
  }
  if (state.langMode === 'en') {
    return renderSingleLangSectionFlow(secCards, 'en', true, shownFigIds);
  }

  const layout = getEffectiveSectionLayout(sec, secCards);
  // Group continuous runs so figures sit cleanly above their referencing segment and wide tables auto-stack in 'auto' mode
  const out = [];
  let run = [];
  let runMode = null;

  const flushRun = () => {
    if (!run.length) return;
    out.push(renderBilingualBand(run, runMode || 'horizontal', isEn));
    run = [];
    runMode = null;
  };

  for (const card of secCards) {
    const figs = getFiguresForCard(card).filter(f => !shownFigIds.has(f.id));
    if (figs.length) {
      flushRun();
      figs.forEach(f => {
        shownFigIds.add(f.id);
        out.push(`<div class="doc-inline-figure">${renderFigureCardHtml(f, isEn, card.id)}</div>`);
      });
    }
    const desiredMode =
      layout === 'vertical'
        ? 'vertical'
        : layout === 'horizontal'
          ? 'horizontal'
          : isWideCardContent(card)
            ? 'vertical'
            : 'horizontal';
    if (runMode && runMode !== desiredMode) {
      flushRun();
    }
    runMode = desiredMode;
    run.push(card);
  }
  flushRun();

  return `<div class="doc-section-body">${out.join('')}</div>`;
}

function getAllPaperCitedKeys() {
  const seen = new Set();
  const list = [];
  for (const c of state.cards) {
    for (const k of c.citations || []) {
      if (k && !seen.has(k)) {
        seen.add(k);
        list.push(k);
      }
    }
  }
  return list.sort((ka, kb) => {
    const va = state.library.meta?.[ka]?.verified ? 1 : 0;
    const vb = state.library.meta?.[kb]?.verified ? 1 : 0;
    return va - vb;
  });
}

function resolveSectionIdForFigAnno(fa) {
  if (fa.cardId) {
    const c = state.cards.find(item => item.id === fa.cardId);
    if (c?.sectionId) return c.sectionId;
  }
  const fig = (state.figures || []).find(f => f.id === fa.figureId);
  if (fig) {
    const sec = (state.paper?.sections || []).find(s => s.figureAfter === fig.number);
    if (sec) return sec.id;
  }
  return state.activeSectionId && state.activeSectionId !== 'all'
    ? state.activeSectionId
    : state.paper?.sections?.[0]?.id || '';
}

function renderDocRightRailHtml(isEn) {
  if (!state.rightRailOpen) return '';
  const showAnnosPanel = state.review.annoMode === 'full';
  const inlineAnnos = showAnnosPanel ? state.review.inlineAnnos || [] : [];
  const figAnnos = showAnnosPanel ? state.review.figureAnnos || [] : [];
  const totalAnnos = inlineAnnos.length + figAnnos.length;

  const railAnnosHtml = totalAnnos
    ? `<div class="rail-anno-list doc-rail-anno-list">
        ${inlineAnnos
          .map(a => {
            const sec = getSectionById(a.secId);
            const locTag = a.cardId || (sec ? (isEn ? sec.navEn : sec.navZh) : '');
            return `
              <div class="rail-anno-item anno-color-${escHtml(a.color || 'amber')}" data-rail-focus-anno="${escHtml(a.id)}">
                <div class="rail-anno-main">
                  <div class="rail-anno-quote">${locTag ? `<span class="rail-anno-loc">${escHtml(locTag)}</span> ` : ''}「${escHtml(
              a.quote.length > 52 ? `${a.quote.slice(0, 52)}...` : a.quote
            )}」</div>
                  <div class="rail-anno-comment">${
                    a.comment ? escHtml(a.comment) : '<span class="subtitle-meta">仅高亮标记</span>'
                  }</div>
                </div>
                <div class="rail-anno-acts">
                  <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-doc-fix-inline="${escHtml(
                    a.id
                  )}" title="发送给 Pluto AI 专项修改">${PLUTO_MINI_SVG}</button>
                  <button type="button" class="icon-close" data-rail-del-inline="${escHtml(a.id)}" title="删除批注">${icon(
                    'x',
                    12
                  )}</button>
                </div>
              </div>`;
          })
          .join('')}
        ${figAnnos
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
                  <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-doc-fix-fig="${escHtml(
                    fa.id
                  )}" title="发送给 Pluto AI 专项修改">${PLUTO_MINI_SVG}</button>
                  <button type="button" class="icon-close" data-doc-del-fig="${escHtml(fa.id)}" title="删除图片批注">${icon(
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
            <span>${isEn ? 'Annotations' : '全文批注'}</span>
            <span class="rail-count">${totalAnnos}</span>
          </div>
        </div>
        ${railAnnosHtml}
      </div>
    `
    : '';

  const libByKey = new Map((state.library.entries || []).map(e => [e.key, e]));
  const sortedCitedKeys = getAllPaperCitedKeys();
  const refPillsHtml = sortedCitedKeys.length
    ? `<div class="rail-chip-flow">${sortedCitedKeys
        .map(key => {
          const entry = libByKey.get(key);
          const meta = state.library.meta?.[key] || {};
          const isExp = state.expandedRefKeys.has(key);
          if (!entry) {
            return `
              <div class="rail-pill is-ref ${isExp ? 'is-expanded' : ''}" data-doc-toggle-ref="${escHtml(key)}" title="文献库中未找到 \\cite{${escHtml(key)}}">
                <span class="ref-pill-dot is-unverified"></span>
                <span class="rail-pill-text">${escHtml(key)}</span>
              </div>`;
          }
          const shortName = getRefShortLabel(entry);
          const inlineAuthor = formatCitation(entry, 'inline');
          const title = (entry.fields?.title || '').replace(/[{}]/g, '').trim();
          const statusTitle = meta.verified ? '已核验' : '待核验';
          return `
            <div class="rail-pill is-ref ${meta.verified ? 'is-verified' : 'is-unverified'} ${
            isExp ? 'is-expanded' : ''
          }" data-doc-toggle-ref="${escHtml(key)}" title="${escHtml(
            `${shortName} (${inlineAuthor}) [${statusTitle}] ${title}`
          )}">
              <span class="ref-pill-dot ${meta.verified ? 'is-verified' : 'is-unverified'}"></span>
              <span class="rail-pill-text">${escHtml(shortName)}</span>
            </div>`;
        })
        .join('')}</div>`
    : `<div class="rail-empty">${isEn ? 'No references cited' : '暂无关联文献'}</div>`;

  const expandedKeys = sortedCitedKeys.filter(k => state.expandedRefKeys.has(k));
  const refDetailHtml = expandedKeys.length
    ? expandedKeys
        .map(key => {
          const entry = libByKey.get(key);
          const meta = state.library.meta?.[key] || {};
          if (!entry) {
            return `
              <div class="rail-detail-card">
                <div class="rel-item-top">
                  <span class="cite-chip">\\cite{${escHtml(key)}}</span>
                  <button type="button" class="icon-close" data-doc-toggle-ref="${escHtml(key)}" title="收起">${icon('x', 12)}</button>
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
                <button type="button" class="icon-close" data-doc-toggle-ref="${escHtml(key)}" title="收起">${icon('x', 12)}</button>
              </div>
              <div class="rel-item-title" style="cursor:default;">${escHtml(formatCitation(entry, 'inline'))}</div>
              <div class="rail-detail-title">${escHtml(title)}</div>
              <div class="subtitle-meta" style="margin-top:0.18rem;">${escHtml(venue)}${
            meta.category ? ` / ${escHtml(meta.category)}` : ''
          }</div>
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

  return `
    <aside id="docRail" class="cards-rail" aria-label="Document annotations and references">
      ${annosPanelHtml}
      <div class="rail-panel">
        <div class="rail-hdr">
          <div class="rail-title">
            <span>${isEn ? 'References' : '全文文献'}</span>
            <span class="rail-count">${sortedCitedKeys.length}</span>
          </div>
          <button type="button" class="mini-link-btn" data-doc-open-lib="1">${isEn ? 'Library' : '文献库'}</button>
        </div>
        <div class="rail-list">${refPillsHtml}${refDetailHtml}</div>
      </div>
    </aside>
  `;
}

export function renderDocView(root) {
  const isEn = state.langMode === 'en';
  const showComments = state.review.annoMode === 'full';
  const sections = state.paper?.sections || [];
  const figByNum = new Map((state.figures || []).map(f => [f.number, f]));
  const shownFigIds = new Set();

  const html = sections
    .map(sec => {
      const secCards = state.cards.filter(c => c.sectionId === sec.id && c.kind !== 'figure');
      const heading = isEn ? sec.titleEn : sec.titleZh;
      const bodyHtml = renderSectionBodyHtml(sec, secCards, isEn, shownFigIds);
      const afterFig = sec.figureAfter ? figByNum.get(sec.figureAfter) : null;
      const figHtml =
        afterFig && !shownFigIds.has(afterFig.id)
          ? (shownFigIds.add(afterFig.id), renderFigureCardHtml(afterFig, isEn))
          : '';
      const aiSectionHtml = showComments
        ? `<div class="section-note-box">${renderAiChatPanelHtml({
            scope: 'section',
            targetId: sec.id,
            showAnnos: !state.rightRailOpen,
          })}</div>`
        : '';

      const effectiveLayout = getEffectiveSectionLayout(sec, secCards);
      const isVertical =
        effectiveLayout === 'vertical' ||
        (effectiveLayout === 'auto' && secCards.length > 0 && secCards.every(isWideCardContent));
      const layoutToggleHtml =
        state.langMode === 'both'
          ? `<button type="button" class="icon-tool-btn ${isVertical ? 'active' : ''}" data-doc-sec-layout="${sec.id}" data-doc-cur-vert="${isVertical ? '1' : '0'}" title="${
              isVertical ? '当前上下并列，点击切换本节左右并列' : '当前左右并列，点击切换本节上下并列'
            }">${icon(isVertical ? 'rows' : 'columns', 14)}</button>`
          : '';

      const secRefSet = new Set();
      secCards.forEach(c => (c.citations || []).forEach(k => secRefSet.add(k)));
      const secRefCountHtml =
        !state.rightRailOpen && secRefSet.size > 0
          ? `<button type="button" class="hdr-count-pill" data-open-right-rail="refs" title="本节引用 ${secRefSet.size} 篇文献，点击展开右边栏">${icon(
              'bookOpen',
              12
            )}<span>${secRefSet.size}</span></button>`
          : '';

      return `
        <article id="sec-${sec.id}" class="sec-article">
          <div class="sec-hdr">
            <h2 class="paper-serif is-sec-heading-editable" contenteditable="true" spellcheck="false" data-doc-sec-title="${sec.id}">${escHtml(
              heading
            )}</h2>
            <div class="sec-hdr-right">
              ${secRefCountHtml}
              ${renderVersionPillHtml({
                scope: 'section',
                targetId: sec.id,
                version: sec.version || 1,
                label: '章节版本历史',
              })}
              ${layoutToggleHtml}
            </div>
          </div>
          ${bodyHtml}
          ${aiSectionHtml}
        </article>
        ${figHtml}
      `;
    })
    .join('');

  root.innerHTML = `
    <div class="cards-workspace doc-workspace ${state.rightRailOpen ? '' : 'rail-closed'}">
      <div class="cards-main">
        <div class="doc-stack">${html}</div>
      </div>
      ${renderDocRightRailHtml(isEn)}
    </div>
  `;

  bindFigureAnnotators(root);
  bindVersionPills(root);
  bindCardProseEditors(root);
  bindAiChatPanels(root);

  // Open right rail from hidden-rail header count pill
  root.querySelectorAll('[data-open-right-rail]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      state.rightRailOpen = true;
      triggerRender();
    });
  });

  // Editable section titles
  root.querySelectorAll('[data-doc-sec-title]').forEach(el => {
    const secId = el.dataset.docSecTitle;
    const sec = (state.paper?.sections || []).find(s => s.id === secId);
    if (!sec) return;
    let dirty = false;
    el.addEventListener('input', () => {
      dirty = true;
    });
    el.addEventListener('blur', async () => {
      if (!dirty) return;
      dirty = false;
      const val = el.textContent.trim();
      const field = isEn ? 'titleEn' : 'titleZh';
      if (!val || val === sec[field]) return;
      try {
        const res = await api.updateSection(state.paperId, secId, { [field]: val });
        if (res.paper) state.paper = res.paper;
      } catch (err) {
        showToast(`保存章节标题失败：${err.message}`);
      }
    });
    el.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        el.blur();
      }
    });
  });

  // Section-level horizontal / vertical bilingual layout toggle
  root.querySelectorAll('[data-doc-sec-layout]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const secId = btn.dataset.docSecLayout;
      const sec = (state.paper?.sections || []).find(s => s.id === secId);
      if (!sec) return;
      const nextLayout = btn.dataset.docCurVert === '1' ? 'horizontal' : 'vertical';
      sec.layout = nextLayout;
      triggerRender();
      try {
        const res = await api.updateSection(state.paperId, secId, { layout: nextLayout });
        if (res.paper) state.paper = res.paper;
      } catch (err) {
        showToast(`布局保存失败：${err.message}`);
      }
    });
  });

  // Jump to Card mode from subtle margin trigger
  root.querySelectorAll('[data-jump-card]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      jumpToCard(btn.dataset.jumpCard);
    });
  });

  // Doc Right Rail bindings: Annotations
  root.querySelectorAll('[data-rail-focus-anno]').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('[data-doc-fix-inline], [data-rail-del-inline]')) return;
      const annoId = el.dataset.railFocusAnno;
      focusAnnoHighlight(annoId);
      setTimeout(() => openAnnoEditorForExisting(annoId), 180);
    });
  });
  root.querySelectorAll('[data-rail-del-inline]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      deleteInlineAnno(btn.dataset.railDelInline);
    });
  });
  root.querySelectorAll('[data-doc-fix-inline]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const a = (state.review.inlineAnnos || []).find(item => item.id === btn.dataset.docFixInline);
      if (a) runParallelAiFix({ scope: 'section', targetId: a.secId, mode: 'single_anno', annotation: a });
    });
  });
  root.querySelectorAll('[data-doc-del-fig]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const id = btn.dataset.docDelFig;
      state.review.figureAnnos = (state.review.figureAnnos || []).filter(fa => fa.id !== id);
      await persistReviewNow();
      triggerRender();
      showToast('已删除图片批注');
    });
  });
  root.querySelectorAll('[data-doc-fix-fig]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const fa = (state.review.figureAnnos || []).find(item => item.id === btn.dataset.docFixFig);
      if (!fa) return;
      const secId = resolveSectionIdForFigAnno(fa);
      if (secId) runParallelAiFix({ scope: 'section', targetId: secId, mode: 'single_anno', annotation: fa });
    });
  });

  // Doc Right Rail bindings: Compact Reference Pills + Detail Drawer
  root.querySelectorAll('[data-doc-toggle-ref]').forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      const key = el.dataset.docToggleRef;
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
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const key = btn.dataset.copyCiteKey;
      copyText(`\\cite{${key}}`, `已复制 \\cite{${key}}`);
    });
  });
  root.querySelectorAll('[data-copy-fmt]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const key = btn.dataset.fmtKey;
      const fmt = btn.dataset.copyFmt;
      const entry = (state.library.entries || []).find(item => item.key === key);
      if (!entry) return;
      const txt = formatCitation(entry, fmt);
      copyText(txt, `已复制 ${fmt.toUpperCase()} 格式`);
    });
  });
  root.querySelectorAll('[data-open-lib-entry]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      jumpToLibraryEntry(btn.dataset.openLibEntry);
    });
  });
  root.querySelectorAll('[data-doc-open-lib]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      state.workspace = 'library';
      triggerRender();
    });
  });
}
