/**
 * Raw Materials (`原始资料`) Workspace:
 * Stores images, CSV/JSON datasets, experiment logs, and scratch notes per paper,
 * with per-material version control (`v1 | 〇`), tags, preview, and one-click insertion into cards.
 */
import { api } from './api.js';
import {
  state,
  getCardById,
  updateSidebarBadges,
  jumpToCard,
  triggerRender,
} from './state.js';
import { escHtml, showToast } from './utils.js';
import { icon } from './icons.js';
import { mdToHtml } from './markdown.js';
import { renderVersionPillHtml, bindVersionPills } from './versionControl.js';
import { bindAutoGrow } from './wysiwyg.js';

const TYPE_META = {
  ALL: { label: '全部', icon: 'folder' },
  image: { label: '图片', icon: 'image' },
  data: { label: '数据', icon: 'table' },
  note: { label: '笔记', icon: 'fileText' },
  other: { label: '其他', icon: 'file' },
};

function formatSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('文件读取失败'));
    r.readAsDataURL(file);
  });
}

function renderCsvPreview(text) {
  const lines = String(text || '')
    .trim()
    .split(/\r?\n/)
    .slice(0, 20);
  if (!lines.length) return '<div class="subtitle-meta">空数据文件</div>';
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const rows = lines.map(l => l.split(sep).map(c => c.trim()));
  const head = rows[0];
  const body = rows.slice(1);
  return `<div class="overflow-x-auto"><table class="booktabs">
    <thead><tr>${head.map(h => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${body.map(r => `<tr>${r.map(c => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
}

function getMatFileUrl(mat) {
  const v = encodeURIComponent(mat.updatedAt || String(mat.version || 1));
  return `/api/papers/${encodeURIComponent(state.paperId)}/materials/${encodeURIComponent(mat.id)}/file?v=${v}`;
}

function buildInsertSnippetHtml(mat) {
  const fileUrl = getMatFileUrl(mat);
  if (mat.type === 'image' && mat.storedFile) {
    return `<figure class="mat-inline-fig"><img src="${fileUrl}" alt="${escHtml(mat.title)}" style="max-width:100%;border-radius:0.5rem;" /><figcaption class="fig-caption">${escHtml(
      mat.description || mat.title
    )}</figcaption></figure>`;
  }
  if (mat.type === 'data' && mat.textContent) {
    if (mat.filename?.endsWith('.csv') || mat.filename?.endsWith('.tsv')) {
      return renderCsvPreview(mat.textContent);
    }
    return `<pre class="mat-code-block">${escHtml(mat.textContent.slice(0, 2000))}</pre>`;
  }
  if (mat.textContent) {
    return mdToHtml(mat.textContent) || `<p>${escHtml(mat.textContent)}</p>`;
  }
  return `<p><a href="${fileUrl}" target="_blank" rel="noopener">${escHtml(mat.title)} (${escHtml(mat.filename)})</a></p>`;
}

export function renderMaterialsView(root) {
  const all = state.materials || [];
  const q = state.matSearch.trim().toLowerCase();
  const filtered = all.filter(m => {
    if (state.matTypeFilter !== 'ALL' && m.type !== state.matTypeFilter) return false;
    if (!q) return true;
    const hay = `${m.title} ${m.filename} ${m.description || ''} ${(m.tags || []).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  let selected = filtered.find(m => m.id === state.matSelectedId);
  if (!selected && filtered.length) {
    selected = filtered[0];
    state.matSelectedId = selected.id;
  }

  const typePillsHtml = Object.entries(TYPE_META)
    .map(([key, info]) => {
      const count = key === 'ALL' ? all.length : all.filter(m => m.type === key).length;
      return `<button type="button" class="toc-pill ${state.matTypeFilter === key ? 'active' : ''}" data-mat-type="${key}">
        ${icon(info.icon, 12)}
        <span>${info.label} (<span class="toc-count-num">${count}</span>)</span>
      </button>`;
    })
    .join('');

  const listHtml = filtered.length
    ? filtered
        .map(m => {
          const isAct = selected && selected.id === m.id;
          const info = TYPE_META[m.type] || TYPE_META.other;
          const fileUrl = getMatFileUrl(m);
          const thumbHtml =
            m.type === 'image' && m.storedFile
              ? `<img class="mat-thumb" src="${fileUrl}" alt="${escHtml(m.title)}" />`
              : `<div class="mat-thumb mat-thumb-icon">${icon(info.icon, 18)}</div>`;
          return `
            <div class="lib-entry-card mat-list-card ${isAct ? 'active' : ''}" data-select-mat="${escHtml(m.id)}">
              ${thumbHtml}
              <div style="min-width:0;flex:1;">
                <div class="lib-entry-title">${escHtml(m.title)}</div>
                <div class="lib-entry-authors">${escHtml(m.filename)} / ${formatSize(m.sizeBytes)} / v${m.version || 1}</div>
                ${
                  (m.tags || []).length
                    ? `<div class="lib-entry-meta">${m.tags.map(t => `<span class="rel-tag">${escHtml(t)}</span>`).join('')}</div>`
                    : ''
                }
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="rail-empty">暂无原始资料，可拖拽上传图片/CSV/JSON/PDF 或新建实验笔记。</div>`;

  let detailHtml = `<div class="rail-empty">选择一条资料查看预览、管理版本或接入论文正文。</div>`;
  if (selected) {
    const fileUrl = getMatFileUrl(selected);
    let previewHtml = '';
    if (selected.type === 'image' && selected.storedFile) {
      previewHtml = `<div class="mat-preview-box"><img src="${fileUrl}" alt="${escHtml(selected.title)}" class="mat-preview-img" /></div>`;
    } else if (selected.type === 'data' && selected.textContent) {
      previewHtml = `<div class="mat-preview-box">${
        selected.filename?.endsWith('.csv') || selected.filename?.endsWith('.tsv')
          ? renderCsvPreview(selected.textContent)
          : `<pre class="mat-code-block">${escHtml(selected.textContent.slice(0, 4000))}</pre>`
      }</div>`;
    } else if (selected.type === 'note' || selected.textContent) {
      previewHtml = `
        <div>
          <label class="field-label">资料内容（支持 Markdown）</label>
          <textarea id="matContentInput" class="note-textarea auto-grow-ta" rows="6">${escHtml(selected.textContent || '')}</textarea>
        </div>
      `;
    } else if (selected.storedFile) {
      previewHtml = `<div class="mat-preview-box"><a href="${fileUrl}" target="_blank" rel="noopener" class="btn-subtle">打开原文件：${escHtml(selected.filename)}</a></div>`;
    }

    const targetCard = getCardById(state.activeCardId) || state.cards[0];
    const cardOptionsHtml = (state.cards || [])
      .filter(c => c.kind !== 'figure' && c.kind !== 'references')
      .map(
        c =>
          `<option value="${escHtml(c.id)}" ${targetCard && c.id === targetCard.id ? 'selected' : ''}>${escHtml(c.id)} ${escHtml(
            (c.labelZh || '').slice(0, 16)
          )}</option>`
      )
      .join('');
    detailHtml = `
      <div style="display:flex;flex-direction:column;gap:0.85rem;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;border-bottom:1px solid var(--border);padding-bottom:0.65rem;">
          <div style="min-width:0;flex:1 1 180px;">
            <input id="matTitleInput" class="text-input" style="font-weight:700;font-size:0.95rem;" value="${escHtml(selected.title)}" />
          </div>
          <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
            ${renderVersionPillHtml({
              scope: 'material',
              targetId: selected.id,
              version: selected.version || 1,
              label: '资料版本历史',
            })}
            ${
              cardOptionsHtml
                ? `<select id="matInsertCardSel" class="select-input" style="width:auto;max-width:160px;padding:0.2rem 0.4rem;font-size:0.72rem;">${cardOptionsHtml}</select>
                   <button type="button" class="btn-primary-sm" id="btnMatInsertCard">接入正文</button>`
                : ''
            }
          </div>
        </div>

        ${previewHtml}

        <div class="editor-grid-2">
          <div>
            <label class="field-label">类型</label>
            <select id="matTypeSel" class="select-input">
              <option value="image" ${selected.type === 'image' ? 'selected' : ''}>图片</option>
              <option value="data" ${selected.type === 'data' ? 'selected' : ''}>数据</option>
              <option value="note" ${selected.type === 'note' ? 'selected' : ''}>笔记</option>
              <option value="other" ${selected.type === 'other' ? 'selected' : ''}>其他</option>
            </select>
          </div>
          <div>
            <label class="field-label">标签（逗号分隔）</label>
            <input id="matTagsInput" class="text-input" value="${escHtml((selected.tags || []).join(', '))}" />
          </div>
        </div>

        <div>
          <label class="field-label">说明与实验来源</label>
          <textarea id="matDescInput" class="note-textarea auto-grow-ta" rows="2" placeholder="记录实验配置、数据日期或图表说明...">${escHtml(
            selected.description || ''
          )}</textarea>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;">
          <button type="button" class="btn-danger" id="btnDelMat">删除资料</button>
          <button type="button" class="btn-primary" id="btnSaveMat">保存修改</button>
        </div>
      </div>
    `;
  }

  root.innerHTML = `
    <div class="lib-toolbar">
      <div class="lib-toolbar-row">
        <input id="matSearchInput" type="search" class="text-input lib-search" placeholder="搜索资料名称、文件名、说明或标签..." value="${escHtml(
          state.matSearch
        )}" />
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.4rem;">
          <label for="matUploadInput" class="btn-subtle" style="cursor:pointer;display:inline-flex;align-items:center;gap:0.35rem;">
            ${icon('upload', 14)}
            <span>上传素材文件</span>
          </label>
          <input id="matUploadInput" type="file" multiple style="display:none;" />
          <button type="button" class="btn-primary" id="btnNewMatNote">+ 新建数据 / 笔记</button>
        </div>
      </div>
      <div class="lib-cat-pills">${typePillsHtml}</div>
    </div>

    <div class="mat-drop-banner" id="matDropZone">支持将图片（PNG/JPG/SVG）、表格数据（CSV/JSON）或实验文档直接拖入此处</div>

    <div class="lib-grid">
      <div class="lib-list">${listHtml}</div>
      <div class="lib-detail">${detailHtml}</div>
    </div>
  `;

  bindVersionPills(root);
  root.querySelectorAll('.auto-grow-ta').forEach(ta => bindAutoGrow(ta, 54, 280));

  // IME-safe live search: only refreshes the list without destroying <input>
  const searchInp = document.getElementById('matSearchInput');
  let matComposing = false;
  const refreshMatListOnly = () => {
    const query = state.matSearch.trim().toLowerCase();
    const nextFiltered = (state.materials || []).filter(m => {
      if (state.matTypeFilter !== 'ALL' && m.type !== state.matTypeFilter) return false;
      if (!query) return true;
      const hay = `${m.title} ${m.filename} ${m.description || ''} ${(m.tags || []).join(' ')}`.toLowerCase();
      return hay.includes(query);
    });
    const listEl = root.querySelector('.lib-list');
    if (!listEl) return;
    listEl.innerHTML = nextFiltered.length
      ? nextFiltered
          .map(m => {
            const isAct = state.matSelectedId === m.id;
            const info = TYPE_META[m.type] || TYPE_META.other;
            const fUrl = getMatFileUrl(m);
            const thumb =
              m.type === 'image' && m.storedFile
                ? `<img class="mat-thumb" src="${fUrl}" alt="${escHtml(m.title)}" />`
                : `<div class="mat-thumb mat-thumb-icon">${icon(info.icon, 18)}</div>`;
            return `
              <div class="lib-entry-card mat-list-card ${isAct ? 'active' : ''}" data-select-mat="${escHtml(m.id)}">
                ${thumb}
                <div style="min-width:0;flex:1;">
                  <div class="lib-entry-title">${escHtml(m.title)}</div>
                  <div class="lib-entry-authors">${escHtml(m.filename)} / ${formatSize(m.sizeBytes)} / v${m.version || 1}</div>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="rail-empty">无匹配资料</div>`;
    listEl.querySelectorAll('[data-select-mat]').forEach(el => {
      el.addEventListener('click', () => {
        state.matSelectedId = el.dataset.selectMat;
        triggerRender();
      });
    });
  };
  searchInp.addEventListener('compositionstart', () => { matComposing = true; });
  searchInp.addEventListener('compositionend', () => {
    matComposing = false;
    state.matSearch = searchInp.value;
    refreshMatListOnly();
  });
  searchInp.addEventListener('input', () => {
    if (matComposing) return;
    state.matSearch = searchInp.value;
    refreshMatListOnly();
  });

  // Repeat-click type filter resets to ALL
  root.querySelectorAll('[data-mat-type]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.matType;
      state.matTypeFilter = state.matTypeFilter === t && t !== 'ALL' ? 'ALL' : t;
      triggerRender();
    });
  });

  const uploadFiles = async fileList => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    for (const file of files) {
      try {
        const base64 = await readAsDataUrl(file);
        const res = await api.createMaterial(state.paperId, {
          filename: file.name,
          mimeType: file.type,
          base64,
        });
        state.materials = res.materials;
        state.matSelectedId = res.material.id;
      } catch (err) {
        showToast(`上传 ${file.name} 失败：${err.message}`);
      }
    }
    updateSidebarBadges();
    triggerRender();
    showToast(`已上传 ${files.length} 个素材文件`);
  };

  document.getElementById('matUploadInput')?.addEventListener('change', async e => {
    await uploadFiles(e.target.files);
    e.target.value = '';
  });
  const dropZone = document.getElementById('matDropZone');
  if (dropZone) {
    dropZone.addEventListener('dragover', e => {
      e.preventDefault();
      dropZone.classList.add('is-dragover');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-dragover'));
    dropZone.addEventListener('drop', e => {
      e.preventDefault();
      dropZone.classList.remove('is-dragover');
      uploadFiles(e.dataTransfer?.files);
    });
  }

  document.getElementById('btnNewMatNote')?.addEventListener('click', async () => {
    try {
      const res = await api.createMaterial(state.paperId, {
        title: '实验记录',
        type: 'note',
        textContent: '### 实验配置\n\n- 硬件：\n- 参数：\n- 观测结果：\n',
      });
      state.materials = res.materials;
      state.matSelectedId = res.material.id;
      updateSidebarBadges();
      triggerRender();
      showToast('已新建实验笔记');
    } catch (err) {
      showToast(`新建失败：${err.message}`);
    }
  });

  root.querySelectorAll('[data-select-mat]').forEach(el => {
    el.addEventListener('click', () => {
      state.matSelectedId = el.dataset.selectMat;
      triggerRender();
    });
  });

  if (!selected) return;

  document.getElementById('btnSaveMat')?.addEventListener('click', async () => {
    const patch = {
      title: document.getElementById('matTitleInput').value.trim() || selected.title,
      type: document.getElementById('matTypeSel').value,
      description: document.getElementById('matDescInput').value.trim(),
      tags: document
        .getElementById('matTagsInput')
        .value.split(',')
        .map(s => s.trim())
        .filter(Boolean),
    };
    const contentEl = document.getElementById('matContentInput');
    if (contentEl) patch.textContent = contentEl.value;
    try {
      const res = await api.updateMaterial(state.paperId, selected.id, patch);
      state.materials = res.materials;
      triggerRender();
      showToast('已保存资料修改');
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });

  document.getElementById('btnDelMat')?.addEventListener('click', async () => {
    if (!confirm(`确定删除资料「${selected.title}」？`)) return;
    try {
      const res = await api.deleteMaterial(state.paperId, selected.id);
      state.materials = res.materials;
      state.matSelectedId = state.materials[0]?.id || null;
      updateSidebarBadges();
      triggerRender();
      showToast('已删除资料');
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
  });

  document.getElementById('btnMatInsertCard')?.addEventListener('click', async () => {
    const pickedId = document.getElementById('matInsertCardSel')?.value || state.activeCardId;
    const targetCard = getCardById(pickedId) || state.cards[0];
    if (!targetCard) return;
    const snippet = buildInsertSnippetHtml(selected);
    const lang = state.langMode === 'en' ? 'en' : 'zh';
    const nextHtml = `${(targetCard[lang] || '').trim()}\n${snippet}`.trim();
    try {
      const updated = await api.updateCard(state.paperId, targetCard.id, { [lang]: nextHtml });
      Object.assign(targetCard, updated);
      showToast(`已将「${selected.title}」接入卡片 ${targetCard.id}`);
      jumpToCard(targetCard.id);
    } catch (err) {
      showToast(`接入失败：${err.message}`);
    }
  });
}
