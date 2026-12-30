/**
 * Continuous Section-Based Document View (`全文`):
 * - Renders each section as seamless continuous academic prose (not boxed cards)
 * - Section-level horizontal/vertical bilingual layout toggle in the section header
 * - Reuses the exact same silky WYSIWYG Markdown editor & @ / /cite autocomplete
 * - Subtle outer-margin `↗` jump trigger that never overlaps prose
 * - Section-level version control (`v1 | 〇`) & Pluto AI section chat
 */
import { api } from './api.js';
import {
  state,
  isWideCardContent,
  getFiguresForCard,
  jumpToCard,
  triggerRender,
} from './state.js';
import { escHtml, showToast } from './utils.js';
import { icon } from './icons.js';
import { formatCitation } from './bibtex.js';
import { renderInteractiveFigureHtml, bindFigureAnnotators } from './figureAnnotator.js';
import { renderVersionPillHtml, bindVersionPills } from './versionControl.js';
import { bindCardProseEditors } from './cardProse.js';
import { renderAiChatPanelHtml, bindAiChatPanels } from './aiChat.js';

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
  if (mode === 'vertical') {
    return `
      <div class="doc-bilingual-band is-vertical">
        <div class="doc-lang-column has-corner-badge">
          <span class="lang-corner-badge" aria-hidden="true">中</span>
          ${cards.map(c => renderFlowSegment(c, 'zh', true)).join('')}
        </div>
        <div class="doc-lang-column has-corner-badge">
          <span class="lang-corner-badge" aria-hidden="true">EN</span>
          ${cards.map(c => renderFlowSegment(c, 'en', false)).join('')}
        </div>
      </div>
    `;
  }
  return `
    <div class="doc-bilingual-band is-horizontal">
      <div class="doc-lang-column has-corner-badge">
        <span class="lang-corner-badge" aria-hidden="true">中</span>
        ${cards.map(c => renderFlowSegment(c, 'zh', true)).join('')}
      </div>
      <div class="doc-lang-column has-corner-badge">
        <span class="lang-corner-badge" aria-hidden="true">EN</span>
        ${cards.map(c => renderFlowSegment(c, 'en', false)).join('')}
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
        ? `<div class="section-note-box">${renderAiChatPanelHtml({ scope: 'section', targetId: sec.id })}</div>`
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

      return `
        <article id="sec-${sec.id}" class="sec-article">
          <div class="sec-hdr">
            <h2 class="paper-serif is-sec-heading-editable" contenteditable="true" spellcheck="false" data-doc-sec-title="${sec.id}">${escHtml(
              heading
            )}</h2>
            <div class="sec-hdr-right">
              ${layoutToggleHtml}
              ${renderVersionPillHtml({
                scope: 'section',
                targetId: sec.id,
                version: sec.version || 1,
                label: '章节版本历史',
              })}
            </div>
          </div>
          ${bodyHtml}
          ${aiSectionHtml}
        </article>
        ${figHtml}
      `;
    })
    .join('');

  root.innerHTML = `<div class="doc-stack">${html}</div>`;
  bindFigureAnnotators(root);
  bindVersionPills(root);
  bindCardProseEditors(root);
  bindAiChatPanels(root);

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
}
