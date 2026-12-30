/**
 * Shared Tag Dropdown & Global Tag Rename/Delete helpers.
 * Used across Cards, Figures, Materials, and the Left Sidebar tag module.
 */
import { api } from './api.js';
import { state, getAllTags, getTagTone, triggerRender } from './state.js';
import { escHtml, showToast } from './utils.js';
import { icon } from './icons.js';

export async function renameTagGlobally(oldName) {
  const next = prompt(`重命名标签「${oldName}」为：`, oldName);
  if (next === null) return;
  const trimmed = next.trim();
  if (!trimmed || trimmed === oldName) return;
  try {
    const res = await api.mutateTags(state.paperId, {
      action: 'rename',
      oldName,
      newName: trimmed,
    });
    if (res.paper) state.paper = res.paper;
    if (Array.isArray(res.cards)) state.cards = res.cards;
    if (Array.isArray(res.figures)) state.figures = res.figures;
    if (Array.isArray(res.materials)) state.materials = res.materials;
    if (state.tagFilter === oldName) state.tagFilter = trimmed;
    triggerRender();
    showToast(`已将标签重命名为「${trimmed}」`);
  } catch (err) {
    showToast(`重命名失败：${err.message}`);
  }
}

export async function deleteTagGlobally(name) {
  if (!confirm(`确定删除标签「${name}」？将从所有卡片、图表与资料中移除该标签。`)) return;
  try {
    const res = await api.mutateTags(state.paperId, { action: 'delete', name });
    if (res.paper) state.paper = res.paper;
    if (Array.isArray(res.cards)) state.cards = res.cards;
    if (Array.isArray(res.figures)) state.figures = res.figures;
    if (Array.isArray(res.materials)) state.materials = res.materials;
    if (state.tagFilter === name) state.tagFilter = 'ALL';
    triggerRender();
    showToast(`已删除标签「${name}」`);
  } catch (err) {
    showToast(`删除失败：${err.message}`);
  }
}

export function renderTagPickerHtml({ scope, targetId, currentTags = [], isOpen = false }) {
  const tags = Array.isArray(currentTags) ? currentTags : [];
  const allTags = getAllTags();

  const chipsHtml = tags
    .map(t => {
      const tone = getTagTone(t);
      return `<span class="tag-chip tone-${tone}">
        <span class="tag-dot ${tone}"></span>
        <span>${escHtml(t)}</span>
        <button type="button" class="tag-chip-rm" data-tp-rm="${escHtml(t)}" data-tp-scope="${escHtml(scope)}" data-tp-id="${escHtml(targetId)}" title="移除标签">${icon('x', 10)}</button>
      </span>`;
    })
    .join('');

  const dropdownHtml = isOpen
    ? `<div class="tag-dropdown" role="menu" data-tp-menu="${escHtml(scope)}:${escHtml(targetId)}">
        <div class="tag-dropdown-list">
          ${allTags
            .map(item => {
              const checked = tags.includes(item.name);
              return `<div class="tag-check-row ${checked ? 'checked' : ''}" data-tp-toggle="${escHtml(item.name)}" data-tp-scope="${escHtml(scope)}" data-tp-id="${escHtml(targetId)}">
                <span class="tag-check-box">${checked ? icon('check', 11) : ''}</span>
                <span class="tag-dot ${item.tone}"></span>
                <span class="tag-check-name">${escHtml(item.name)}</span>
                <span class="tag-row-hover-actions">
                  <button type="button" class="tag-row-act-btn" data-tp-rename="${escHtml(item.name)}" title="重命名标签">${icon('pencil', 11)}</button>
                  <button type="button" class="tag-row-act-btn is-del" data-tp-delete="${escHtml(item.name)}" title="删除标签">${icon('x', 11)}</button>
                </span>
              </div>`;
            })
            .join('')}
        </div>
        <div class="tag-create-wrap">
          <input type="text" class="tag-create-input" data-tp-new="1" data-tp-scope="${escHtml(scope)}" data-tp-id="${escHtml(targetId)}" placeholder="新建标签，回车添加" maxlength="30" />
        </div>
      </div>`
    : '';

  return `
    ${chipsHtml}
    <div class="tag-dropdown-wrap">
      <button type="button" class="tag-trigger-btn ${isOpen ? 'active' : ''}" data-tp-open="1" data-tp-scope="${escHtml(scope)}" data-tp-id="${escHtml(targetId)}" title="选择或管理标签">
        ${icon('tag', 13)}
        <span>标签</span>
        ${icon('chevronDown', 12)}
      </button>
      ${dropdownHtml}
    </div>
  `;
}

export function bindTagPickers(root, { scope, onToggleOpen, onChangeTags }) {
  if (!root) return;

  root.querySelectorAll(`[data-tp-open][data-tp-scope="${scope}"]`).forEach(btn => {
    btn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', e => {
      e.stopPropagation();
      onToggleOpen(btn.dataset.tpId);
    });
  });

  root.querySelectorAll(`[data-tp-rm][data-tp-scope="${scope}"]`).forEach(btn => {
    btn.addEventListener('mousedown', e => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', e => {
      e.stopPropagation();
      onChangeTags(btn.dataset.tpId, cur => cur.filter(t => t !== btn.dataset.tpRm));
    });
  });

  root.querySelectorAll(`[data-tp-toggle][data-tp-scope="${scope}"]`).forEach(row => {
    row.addEventListener('mousedown', e => {
      if (e.target.closest('.tag-row-act-btn')) return;
      e.preventDefault();
      e.stopPropagation();
    });
    row.addEventListener('click', e => {
      if (e.target.closest('.tag-row-act-btn')) return;
      e.stopPropagation();
      const tagName = row.dataset.tpToggle;
      const targetId = row.dataset.tpId;
      onChangeTags(targetId, cur =>
        cur.includes(tagName) ? cur.filter(t => t !== tagName) : [...cur, tagName]
      );
    });
  });

  root.querySelectorAll(`[data-tp-menu^="${scope}:"] [data-tp-rename]`).forEach(btn => {
    btn.addEventListener('mousedown', e => e.stopPropagation());
    btn.addEventListener('click', e => {
      e.stopPropagation();
      renameTagGlobally(btn.dataset.tpRename);
    });
  });

  root.querySelectorAll(`[data-tp-menu^="${scope}:"] [data-tp-delete]`).forEach(btn => {
    btn.addEventListener('mousedown', e => e.stopPropagation());
    btn.addEventListener('click', e => {
      e.stopPropagation();
      deleteTagGlobally(btn.dataset.tpDelete);
    });
  });

  root.querySelectorAll(`[data-tp-new][data-tp-scope="${scope}"]`).forEach(inp => {
    inp.addEventListener('mousedown', e => e.stopPropagation());
    inp.addEventListener('click', e => e.stopPropagation());
    inp.addEventListener('keydown', async e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const name = inp.value.trim();
        if (!name) return;
        const targetId = inp.dataset.tpId;
        try {
          const regRes = await api.mutateTags(state.paperId, { action: 'create', name });
          if (regRes.paper) state.paper = regRes.paper;
        } catch {}
        onChangeTags(targetId, cur => (cur.includes(name) ? cur : [...cur, name]));
        inp.value = '';
      }
    });
  });
}
