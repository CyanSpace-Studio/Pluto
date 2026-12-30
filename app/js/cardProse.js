/**
 * Shared Card Prose Renderer & Silky WYSIWYG Binder for both Cards Mode and Doc Mode.
 * Handles:
 * - Automatic + manual horizontal vs vertical bilingual layout (wide tables stack vertically)
 * - Compact corner language badges (no wasted full-line language headers)
 * - Prominent editable section subheadings decoupled from understated card titles
 * - Live WYSIWYG Markdown editing + /cite & @ citation autocomplete
 */
import { api } from './api.js';
import { state, shouldStackCardVertically, updateSidebarBadges, triggerRender } from './state.js';
import { escHtml, showToast } from './utils.js';
import { attachWysiwygEditor } from './wysiwyg.js';
import { buildLiveReferencesHtml } from './docView.js';

function renderSubheadingSlot(card, lang, editable) {
  const field = lang === 'en' ? 'subheadingEn' : 'subheadingZh';
  const val = (card[field] || '').trim();
  if (!val && !editable) return '';
  if (!val && editable) {
    return `<div class="subhead-add-row"><button type="button" class="subhead-add-btn" data-add-subhead="${card.id}" data-subhead-lang="${lang}">+ ${
      lang === 'en' ? 'Add subsection heading' : '添加章节子标题'
    }</button></div>`;
  }
  return `<h3 class="section-subheading paper-serif ${editable ? 'is-subhead-editable' : ''}"
              ${editable ? `contenteditable="true" spellcheck="false" data-subhead-card="${card.id}" data-subhead-lang="${lang}"` : ''}
              data-placeholder="${lang === 'en' ? 'Subsection heading...' : '章节子标题...'}">${escHtml(val)}</h3>`;
}

function renderSingleLangPane(card, lang, editable, showCornerBadge = false) {
  const isEn = lang === 'en';
  let content = '';
  if (card.kind === 'references') {
    content = isEn ? buildLiveReferencesHtml(true) : card.zh || buildLiveReferencesHtml(false);
  } else {
    content = isEn ? card.en : card.zh;
  }
  const canEdit = editable && !card.locked && card.kind !== 'references' && card.kind !== 'figure';
  const subField = isEn ? 'subheadingEn' : 'subheadingZh';
  const hasSubhead = Boolean((card[subField] || '').trim());
  const cornerBadge = showCornerBadge
    ? `<span class="lang-corner-badge" aria-hidden="true">${isEn ? 'EN' : '中'}</span>`
    : '';

  return `
    <div class="prose-pane ${showCornerBadge ? 'has-corner-badge' : ''} ${hasSubhead ? 'has-subhead' : 'no-subhead'}">
      ${renderSubheadingSlot(card, lang, canEdit)}
      <div class="prose-body card-prose paper-serif ${canEdit ? 'is-wysiwyg' : ''}"
           data-sec-id="${card.sectionId}"
           data-card-id="${card.id}"
           data-lang="${lang}"
           ${canEdit ? `contenteditable="true" spellcheck="false" data-wysiwyg-card="${card.id}" data-wysiwyg-lang="${lang}"` : ''}
           data-placeholder="${isEn ? 'Write English text (Markdown & @cite supported)...' : '输入正文（支持 Markdown 快捷语法与 @ / /cite 引用）...'}">${
             content || ''
           }</div>
      ${cornerBadge}
    </div>
  `;
}

export function renderCardProseHtml(card, { editable = true } = {}) {
  const canEdit = editable && !card.locked && card.kind !== 'references' && card.kind !== 'figure';
  if (state.langMode === 'zh') {
    return `<div class="card-single-pane">${renderSingleLangPane(card, 'zh', canEdit, false)}</div>`;
  }
  if (state.langMode === 'en') {
    return `<div class="card-single-pane">${renderSingleLangPane(card, 'en', canEdit, false)}</div>`;
  }
  const stacked = shouldStackCardVertically(card);
  return `
    <div class="card-bilingual-split ${stacked ? 'is-vertical' : 'is-horizontal'}">
      <div class="card-split-col">
        ${renderSingleLangPane(card, 'zh', canEdit, true)}
      </div>
      <div class="card-split-col">
        ${renderSingleLangPane(card, 'en', canEdit, true)}
      </div>
    </div>
  `;
}

export function bindCardProseEditors(root, { onCardDirty } = {}) {
  if (!root) return;

  // Bind WYSIWYG prose blocks
  root.querySelectorAll('[data-wysiwyg-card][data-wysiwyg-lang]').forEach(el => {
    const cardId = el.dataset.wysiwygCard;
    const lang = el.dataset.wysiwygLang;
    const card = state.cards.find(c => c.id === cardId);
    if (!card || card.locked) return;

    attachWysiwygEditor(el, {
      cardId,
      lang,
      onDirty: isDirty => onCardDirty?.(cardId, isDirty),
      onCommitSave: async (nextHtml, done, manualSave = false) => {
        if (nextHtml === (card[lang] || '').trim()) {
          done?.();
          return;
        }
        try {
          const updated = await api.updateCard(state.paperId, cardId, { [lang]: nextHtml });
          Object.assign(card, updated);
          updateSidebarBadges();
          done?.();
          if (manualSave) showToast('已保存');
        } catch (err) {
          showToast(`保存失败：${err.message}`);
        }
      },
    });
  });

  // Bind inline editable section subheadings
  root.querySelectorAll('[data-subhead-card][data-subhead-lang]').forEach(el => {
    const cardId = el.dataset.subheadCard;
    const lang = el.dataset.subheadLang;
    const field = lang === 'en' ? 'subheadingEn' : 'subheadingZh';
    const card = state.cards.find(c => c.id === cardId);
    if (!card || card.locked) return;

    let dirty = false;
    const commit = async () => {
      if (!dirty) return;
      dirty = false;
      const nextVal = el.textContent.trim();
      if (nextVal === (card[field] || '').trim()) return;
      try {
        const updated = await api.updateCard(state.paperId, cardId, { [field]: nextVal });
        Object.assign(card, updated);
        if (!nextVal) triggerRender();
      } catch (err) {
        showToast(`子标题保存失败：${err.message}`);
      }
    };
    el.addEventListener('input', () => {
      dirty = true;
    });
    el.addEventListener('blur', commit);
    el.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        el.blur();
      } else if (e.key === 'Escape') {
        el.textContent = card[field] || '';
        dirty = false;
        el.blur();
      }
    });
  });

  // Bind "+ 添加章节子标题" trigger
  root.querySelectorAll('[data-add-subhead]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const cardId = btn.dataset.addSubhead;
      const lang = btn.dataset.subheadLang;
      const row = btn.closest('.subhead-add-row');
      if (!row) return;
      const h3 = document.createElement('h3');
      h3.className = 'section-subheading paper-serif is-subhead-editable';
      h3.contentEditable = 'true';
      h3.spellcheck = false;
      h3.dataset.subheadCard = cardId;
      h3.dataset.subheadLang = lang;
      h3.dataset.placeholder = lang === 'en' ? 'Subsection heading...' : '章节子标题...';
      row.replaceWith(h3);
      bindCardProseEditors(h3.parentElement, { onCardDirty });
      h3.addEventListener('blur', () => {
        if (!h3.textContent.trim()) {
          h3.replaceWith(row);
        }
      });
      h3.focus();
    });
  });
}
