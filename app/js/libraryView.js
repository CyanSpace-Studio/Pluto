/**
 * Lightweight Overleaf-Library / Google-Scholar-style Reference Manager.
 * - Sleek `人工核验 | 〇` split toggle pill
 * - Per-reference split version control (`v1 | 〇`)
 * - Repeat-click category pills reset to `全部`
 * - Directly reads and persists library/references.bib and library/meta.json
 */
import { api } from './api.js';
import {
  state,
  buildCardBacklinkMap,
  getCardById,
  jumpToCard,
  updateSidebarBadges,
  triggerRender,
} from './state.js';
import { escHtml, stripHtmlToText, copyText, openModal, closeModal, showToast } from './utils.js';
import { icon } from './icons.js';
import {
  parseBibTeX,
  serializeBibEntry,
  formatCitation,
  getVenueLabel,
} from './bibtex.js';
import { renderVersionPillHtml, bindVersionPills } from './versionControl.js';
import { bindAutoGrow } from './wysiwyg.js';

function getAllCategories() {
  const set = new Set([
    'RL 算法',
    '推理与 KV 存储',
    '异步 RL 框架',
    '训推借卡',
    '训练前缀复用',
  ]);
  for (const m of Object.values(state.library.meta || {})) {
    if (m?.category) set.add(m.category);
  }
  return Array.from(set);
}

function getFilteredEntries(backlinks) {
  const q = state.libSearch.trim().toLowerCase();
  return (state.library.entries || []).filter(entry => {
    const meta = state.library.meta?.[entry.key] || {};
    if (state.libOnlyCited && !(backlinks.get(entry.key)?.length)) return false;
    if (state.libCategory === 'UNVERIFIED' && meta.verified) return false;
    if (
      state.libCategory !== 'ALL' &&
      state.libCategory !== 'UNVERIFIED' &&
      meta.category !== state.libCategory
    ) {
      return false;
    }
    if (!q) return true;
    const hay = [
      entry.key,
      entry.fields?.title || '',
      entry.fields?.author || '',
      entry.fields?.year || '',
      entry.fields?.booktitle || '',
      entry.fields?.journal || '',
      entry.fields?.eprint || '',
      meta.category || '',
      (meta.tags || []).join(' '),
      meta.note || '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

function openImportModal() {
  const cats = getAllCategories();
  openModal(`
    <div class="modal-hdr">
      <h3>粘贴 BibTeX 批量导入</h3>
      <button type="button" class="icon-close" id="impClose">×</button>
    </div>
    <div style="display:flex;flex-direction:column;gap:0.7rem;">
      <div>
        <label class="field-label">从 Google Scholar / arXiv 复制一条或多条 BibTeX 粘贴到下方</label>
        <textarea id="impRawBib" class="editor-textarea" rows="9" placeholder="@inproceedings{example2026,\n  title = {Example Paper},\n  author = {Doe, J.},\n  booktitle = {NeurIPS},\n  year = {2026}\n}"></textarea>
      </div>
      <div>
        <label class="field-label">默认分类</label>
        <select id="impCat" class="select-input">
          ${cats.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('')}
          <option value="未分类">未分类</option>
        </select>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
        <button type="button" class="btn-subtle" id="impCancel">取消</button>
        <button type="button" class="btn-primary" id="impSubmit">解析并导入</button>
      </div>
    </div>
  `);
  document.getElementById('impClose').addEventListener('click', closeModal);
  document.getElementById('impCancel').addEventListener('click', closeModal);
  document.getElementById('impSubmit').addEventListener('click', async () => {
    const rawBib = document.getElementById('impRawBib').value.trim();
    const category = document.getElementById('impCat').value;
    if (!rawBib) return showToast('请先粘贴 BibTeX');
    try {
      const res = await api.importBibTeX(rawBib, category);
      state.library = { entries: res.entries, meta: res.meta, rawBib: res.rawBib };
      state.libSelectedKey = res.added[0] || res.updated[0] || state.libSelectedKey;
      updateSidebarBadges();
      closeModal();
      triggerRender();
      showToast(`导入成功：新增 ${res.added.length} 条，更新 ${res.updated.length} 条`);
    } catch (err) {
      showToast(`导入失败：${err.message}`);
    }
  });
}

function openNewEntryModal() {
  const cats = getAllCategories();
  openModal(`
    <div class="modal-hdr">
      <h3>新建参考文献条目</h3>
      <button type="button" class="icon-close" id="newRefClose">×</button>
    </div>
    <div style="display:flex;flex-direction:column;gap:0.65rem;">
      <div class="editor-grid-2">
        <div>
          <label class="field-label">Cite Key（英文数字）</label>
          <input id="nr-key" class="text-input" placeholder="e.g. smith2026rl" />
        </div>
        <div>
          <label class="field-label">条目类型</label>
          <select id="nr-type" class="select-input">
            <option value="inproceedings">inproceedings (会议)</option>
            <option value="article">article (期刊)</option>
            <option value="misc">misc (arXiv / 预印本)</option>
          </select>
        </div>
      </div>
      <div>
        <label class="field-label">标题 (Title)</label>
        <input id="nr-title" class="text-input" placeholder="Paper title" />
      </div>
      <div class="editor-grid-2">
        <div>
          <label class="field-label">作者 (Author, 用 and 分隔)</label>
          <input id="nr-author" class="text-input" placeholder="Smith, J. and Doe, A." />
        </div>
        <div>
          <label class="field-label">年份 (Year)</label>
          <input id="nr-year" class="text-input" value="2026" />
        </div>
      </div>
      <div class="editor-grid-2">
        <div>
          <label class="field-label">会议/期刊 (booktitle / journal)</label>
          <input id="nr-venue" class="text-input" placeholder="ICML / NeurIPS / OSDI" />
        </div>
        <div>
          <label class="field-label">分类</label>
          <select id="nr-cat" class="select-input">
            ${cats.map(c => `<option value="${escHtml(c)}">${escHtml(c)}</option>`).join('')}
          </select>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:0.3rem;">
        <button type="button" class="btn-subtle" id="newRefCancel">取消</button>
        <button type="button" class="btn-primary" id="newRefSave">创建并保存到 .bib</button>
      </div>
    </div>
  `);
  document.getElementById('newRefClose').addEventListener('click', closeModal);
  document.getElementById('newRefCancel').addEventListener('click', closeModal);
  document.getElementById('newRefSave').addEventListener('click', async () => {
    const key = document.getElementById('nr-key').value.trim();
    const type = document.getElementById('nr-type').value;
    const title = document.getElementById('nr-title').value.trim();
    const author = document.getElementById('nr-author').value.trim();
    const year = document.getElementById('nr-year').value.trim();
    const venue = document.getElementById('nr-venue').value.trim();
    const category = document.getElementById('nr-cat').value;
    if (!key || !title) return showToast('Cite Key 和标题必填');
    if (state.library.entries.some(e => e.key === key)) {
      return showToast(`Cite Key "${key}" 已存在`);
    }
    const fields = { title, author, year };
    if (venue) {
      if (type === 'inproceedings') fields.booktitle = venue;
      else fields.journal = venue;
    }
    const entries = [...state.library.entries, { key, type, fields }];
    const meta = {
      ...state.library.meta,
      [key]: { category, tags: [], verified: false, note: '', version: 1 },
    };
    try {
      const saved = await api.saveLibrary({ entries, meta });
      state.library = saved;
      state.libSelectedKey = key;
      updateSidebarBadges();
      closeModal();
      triggerRender();
      showToast(`已添加条目 ${key}`);
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });
}

export function renderLibraryView(root) {
  const backlinks = buildCardBacklinkMap();
  const categories = getAllCategories();
  const filtered = getFilteredEntries(backlinks);

  let selected = filtered.find(e => e.key === state.libSelectedKey);
  if (!selected && filtered.length) {
    selected = filtered[0];
    state.libSelectedKey = selected.key;
  }

  const unverifiedCount = (state.library.entries || []).filter(e => !state.library.meta?.[e.key]?.verified).length;
  const catPillsHtml = [
    `<button type="button" class="toc-pill is-unverified-filter ${state.libCategory === 'UNVERIFIED' ? 'active' : ''}" data-lib-cat="UNVERIFIED">待核验 (<span class="toc-count-num">${unverifiedCount}</span>)</button>`,
    `<button type="button" class="toc-pill ${state.libCategory === 'ALL' ? 'active' : ''}" data-lib-cat="ALL">全部 (<span class="toc-count-num">${state.library.entries.length}</span>)</button>`,
    ...categories.map(
      cat =>
        `<button type="button" class="toc-pill ${state.libCategory === cat ? 'active' : ''}" data-lib-cat="${escHtml(cat)}">${escHtml(cat)}</button>`
    ),
  ].join('');

  const sortedFiltered = [...filtered].sort((a, b) => {
    const va = state.library.meta?.[a.key]?.verified ? 1 : 0;
    const vb = state.library.meta?.[b.key]?.verified ? 1 : 0;
    if (va !== vb) return va - vb;
    return a.key.localeCompare(b.key);
  });

  const listHtml = sortedFiltered.length
    ? sortedFiltered
        .map(e => {
          const meta = state.library.meta?.[e.key] || {};
          const title = (e.fields?.title || '').replace(/[{}]/g, '');
          const citedBy = backlinks.get(e.key) || [];
          const isAct = selected && selected.key === e.key;
          return `
            <div class="lib-entry-card ${isAct ? 'active' : ''}" data-select-ref="${escHtml(e.key)}">
              <div class="lib-entry-title paper-serif">${escHtml(title || e.key)}</div>
              <div class="lib-entry-authors">${escHtml(e.fields?.author || 'Unknown')} / ${escHtml(
            getVenueLabel(e)
          )} (${escHtml(e.fields?.year || 'n.d.')})</div>
              <div class="lib-entry-meta">
                ${
                  meta.verified
                    ? `<span class="verified-pill">已核验</span>`
                    : `<span class="unverified-pill">待核验</span>`
                }
                <span class="cite-chip">${escHtml(e.key)}</span>
                ${meta.category ? `<span class="rel-tag">${escHtml(meta.category)}</span>` : ''}
                ${
                  citedBy.length
                    ? `<span class="backlink-pill">被 ${citedBy.length} 张卡片引用</span>`
                    : ''
                }
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="rail-empty">未找到匹配的参考文献。</div>`;

  let detailHtml = `<div class="rail-empty">请在左侧选择一条参考文献进行查看与编辑。</div>`;
  if (selected) {
    const meta = state.library.meta?.[selected.key] || { category: '未分类', tags: [], verified: false, note: '', version: 1 };
    const citedBy = backlinks.get(selected.key) || [];
    const citePreview = formatCitation(selected, state.libCiteStyle);
    const f = selected.fields || {};

    const backlinksHtml = citedBy.length
      ? citedBy
          .map(cid => {
            const c = getCardById(cid);
            const rawZh = c?.zh || c?.en || '';
            const excerpt = stripHtmlToText(rawZh).slice(0, 140);
            return `<button type="button" class="backlink-pill" data-jump-from-lib="${escHtml(cid)}" title="${escHtml(excerpt)}">${escHtml(
              cid
            )} ${escHtml(c?.labelZh || '')}</button>`;
          })
          .join('')
      : `<span class="subtitle-meta">当前论文尚未在卡片中绑定此文献。</span>`;

    const editorBodyHtml =
      state.libEditorMode === 'raw'
        ? `<div>
            <label class="field-label">Raw BibTeX（保存直接写入 library/references.bib）</label>
            <textarea id="lib-raw-bib" class="editor-textarea" rows="10">${escHtml(
              serializeBibEntry(selected)
            )}</textarea>
          </div>`
        : `<div style="display:flex;flex-direction:column;gap:0.55rem;">
            <div class="editor-grid-2">
              <div>
                <label class="field-label">Cite Key</label>
                <input id="lf-key" class="text-input" value="${escHtml(selected.key)}" />
              </div>
              <div>
                <label class="field-label">类型 (Type)</label>
                <select id="lf-type" class="select-input">
                  <option value="inproceedings" ${selected.type === 'inproceedings' ? 'selected' : ''}>inproceedings</option>
                  <option value="article" ${selected.type === 'article' ? 'selected' : ''}>article</option>
                  <option value="misc" ${selected.type === 'misc' ? 'selected' : ''}>misc</option>
                </select>
              </div>
            </div>
            <div>
              <label class="field-label">标题 (Title)</label>
              <input id="lf-title" class="text-input" value="${escHtml(f.title || '')}" />
            </div>
            <div class="editor-grid-2">
              <div>
                <label class="field-label">作者 (Author)</label>
                <input id="lf-author" class="text-input" value="${escHtml(f.author || '')}" />
              </div>
              <div>
                <label class="field-label">年份 (Year)</label>
                <input id="lf-year" class="text-input" value="${escHtml(f.year || '')}" />
              </div>
            </div>
            <div class="editor-grid-2">
              <div>
                <label class="field-label">会议 (booktitle)</label>
                <input id="lf-booktitle" class="text-input" value="${escHtml(f.booktitle || '')}" />
              </div>
              <div>
                <label class="field-label">期刊 (journal)</label>
                <input id="lf-journal" class="text-input" value="${escHtml(f.journal || '')}" />
              </div>
            </div>
            <div class="editor-grid-2">
              <div>
                <label class="field-label">arXiv / eprint</label>
                <input id="lf-eprint" class="text-input" value="${escHtml(f.eprint || '')}" />
              </div>
              <div>
                <label class="field-label">DOI / URL</label>
                <input id="lf-doi" class="text-input" value="${escHtml(f.doi || f.url || '')}" />
              </div>
            </div>
          </div>`;

    const verifyPillHtml = `
      <div class="verify-split-pill ${meta.verified ? 'is-verified' : 'is-pending'}">
        <span class="verify-split-label">${meta.verified ? '已核验' : '人工核验'}</span>
        <span class="verify-split-sep" aria-hidden="true"></span>
        <button type="button" class="verify-split-btn" id="btnToggleVerifyRef" title="${
          meta.verified ? '点击取消核验状态' : '点击标记核验通过'
        }">
          ${meta.verified ? icon('check', 12) : '<span class="verify-ring"></span>'}
        </button>
      </div>
    `;

    detailHtml = `
      <div style="display:flex;flex-direction:column;gap:0.9rem;">
        <div style="border-bottom:1px solid var(--border);padding-bottom:0.65rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.4rem;">
            <span class="cite-chip">\\cite{${escHtml(selected.key)}}</span>
            <div style="display:flex;align-items:center;gap:0.42rem;flex-wrap:wrap;">
              ${verifyPillHtml}
              ${renderVersionPillHtml({
                scope: 'ref',
                targetId: selected.key,
                version: meta.version || 1,
                label: '文献版本历史',
              })}
            </div>
          </div>
          <h3 class="paper-serif" style="margin:0;font-size:1.05rem;line-height:1.38;">${escHtml(
            (f.title || '').replace(/[{}]/g, '')
          )}</h3>
          <div class="subtitle-meta" style="margin-top:0.25rem;">${escHtml(f.author || '')}</div>
        </div>

        <div>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.4rem;margin-bottom:0.4rem;">
            <span class="field-label" style="margin:0;">快捷引用格式</span>
            <div style="display:flex;flex-wrap:wrap;gap:0.28rem;">
              ${[
                ['apa', 'APA'],
                ['gbt', 'GB/T'],
                ['bibtex', 'BibTeX'],
                ['inline', '正文'],
                ['cite', '\\cite{}'],
              ]
                .map(
                  ([s, lbl]) =>
                    `<button type="button" class="mini-link-btn" style="${
                      state.libCiteStyle === s
                        ? 'background:var(--primary);color:var(--primary-foreground);border-color:var(--primary);'
                        : ''
                    }" data-cite-style="${s}">${lbl}</button>`
                )
                .join('')}
              <button type="button" class="btn-primary-sm" id="btnCopyCurCite">复制</button>
            </div>
          </div>
          <div class="cite-preview-box">${escHtml(citePreview)}</div>
        </div>

        <div style="border-top:1px solid var(--border);padding-top:0.75rem;display:flex;flex-direction:column;gap:0.65rem;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;">
            <span class="field-label" style="margin:0;">手工校正与分类</span>
            <div class="seg-group" style="font-size:0.7rem;">
              <button type="button" class="seg-btn ${state.libEditorMode === 'form' ? 'active' : ''}" data-lib-mode="form">表单编辑</button>
              <button type="button" class="seg-btn ${state.libEditorMode === 'raw' ? 'active' : ''}" data-lib-mode="raw">Raw BibTeX</button>
            </div>
          </div>

          ${editorBodyHtml}

          <div class="editor-grid-2">
            <div>
              <label class="field-label">分类 (Category)</label>
              <input id="lf-category" class="text-input" list="catSuggestions" value="${escHtml(
                meta.category || ''
              )}" />
              <datalist id="catSuggestions">
                ${categories.map(c => `<option value="${escHtml(c)}"></option>`).join('')}
              </datalist>
            </div>
            <div>
              <label class="field-label">标签 (Tags, 逗号分隔)</label>
              <input id="lf-tags" class="text-input" value="${escHtml(
                (meta.tags || []).join(', ')
              )}" />
            </div>
          </div>

          <div>
            <label class="field-label">个人备注（为何引用 / 核验重点）</label>
            <textarea id="lf-note" class="note-textarea auto-grow-ta" rows="2">${escHtml(meta.note || '')}</textarea>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
            <button type="button" class="btn-danger" id="btnDelRef">删除条目</button>
            <button type="button" class="btn-primary" id="btnSaveRef">保存修改到 .bib</button>
          </div>
        </div>

        <div style="border-top:1px solid var(--border);padding-top:0.75rem;">
          <div class="field-label">被本文引用的卡片（点击跳转）</div>
          <div style="display:flex;flex-wrap:wrap;gap:0.35rem;">${backlinksHtml}</div>
        </div>
      </div>
    `;
  }

  root.innerHTML = `
    <div class="lib-toolbar">
      <div class="lib-toolbar-row">
        <input id="libSearchInput" type="search" class="text-input lib-search" placeholder="搜索作者、标题、会议、年份、cite key 或标签..." value="${escHtml(
          state.libSearch
        )}" />
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.4rem;">
          <label class="subtitle-meta" style="display:inline-flex;align-items:center;gap:0.3rem;cursor:pointer;">
            <input type="checkbox" id="libOnlyCited" ${state.libOnlyCited ? 'checked' : ''} />
            仅看本文引用
          </label>
          <button type="button" class="btn-subtle" id="btnCopyAllBib">复制全部 .bib</button>
          <button type="button" class="btn-subtle" id="btnImportBib">+ 粘贴 BibTeX 导入</button>
          <button type="button" class="btn-primary" id="btnNewRef">+ 新建条目</button>
        </div>
      </div>
      <div class="lib-cat-pills">${catPillsHtml}</div>
    </div>

    <div class="lib-grid" id="libGridRoot">
      <div class="lib-list">${listHtml}</div>
      <div class="lib-detail">${detailHtml}</div>
    </div>
  `;

  const bindLibGrid = gridEl => {
    bindVersionPills(gridEl);
    const noteTa = document.getElementById('lf-note');
    if (noteTa) bindAutoGrow(noteTa, 54, 220);

    gridEl.querySelectorAll('[data-select-ref]').forEach(card => {
      card.addEventListener('click', () => {
        state.libSelectedKey = card.dataset.selectRef;
        triggerRender();
      });
    });
  };

  bindLibGrid(document.getElementById('libGridRoot'));

  // IME-safe live search: only refreshes the list without destroying the search <input>
  const searchInp = document.getElementById('libSearchInput');
  let libComposing = false;
  const refreshLibListOnly = () => {
    const nextFiltered = getFilteredEntries(backlinks);
    const nextSorted = [...nextFiltered].sort((a, b) => {
      const va = state.library.meta?.[a.key]?.verified ? 1 : 0;
      const vb = state.library.meta?.[b.key]?.verified ? 1 : 0;
      if (va !== vb) return va - vb;
      return a.key.localeCompare(b.key);
    });
    const listEl = root.querySelector('.lib-list');
    if (!listEl) return;
    listEl.innerHTML = nextSorted.length
      ? nextSorted
          .map(e => {
            const meta = state.library.meta?.[e.key] || {};
            const title = (e.fields?.title || '').replace(/[{}]/g, '');
            const citedBy = backlinks.get(e.key) || [];
            const isAct = state.libSelectedKey === e.key;
            return `
              <div class="lib-entry-card ${isAct ? 'active' : ''}" data-select-ref="${escHtml(e.key)}">
                <div class="lib-entry-title paper-serif">${escHtml(title || e.key)}</div>
                <div class="lib-entry-authors">${escHtml(e.fields?.author || 'Unknown')} / ${escHtml(getVenueLabel(e))} (${escHtml(e.fields?.year || 'n.d.')})</div>
                <div class="lib-entry-meta">
                  ${meta.verified ? `<span class="verified-pill">已核验</span>` : `<span class="unverified-pill">待核验</span>`}
                  <span class="cite-chip">${escHtml(e.key)}</span>
                  ${meta.category ? `<span class="rel-tag">${escHtml(meta.category)}</span>` : ''}
                  ${citedBy.length ? `<span class="backlink-pill">被 ${citedBy.length} 张卡片引用</span>` : ''}
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="rail-empty">未找到匹配的参考文献。</div>`;
    listEl.querySelectorAll('[data-select-ref]').forEach(card => {
      card.addEventListener('click', () => {
        state.libSelectedKey = card.dataset.selectRef;
        triggerRender();
      });
    });
  };
  searchInp.addEventListener('compositionstart', () => { libComposing = true; });
  searchInp.addEventListener('compositionend', () => {
    libComposing = false;
    state.libSearch = searchInp.value;
    refreshLibListOnly();
  });
  searchInp.addEventListener('input', () => {
    if (libComposing) return;
    state.libSearch = searchInp.value;
    refreshLibListOnly();
  });

  document.getElementById('libOnlyCited').addEventListener('change', e => {
    state.libOnlyCited = e.target.checked;
    triggerRender();
  });

  // Repeat-click category pill resets to ALL
  root.querySelectorAll('[data-lib-cat]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cat = btn.dataset.libCat;
      state.libCategory = state.libCategory === cat && cat !== 'ALL' ? 'ALL' : cat;
      triggerRender();
    });
  });

  document.getElementById('btnCopyAllBib').addEventListener('click', () => {
    copyText(state.library.rawBib || '', `已复制全部 ${state.library.entries.length} 条 BibTeX`);
  });
  document.getElementById('btnImportBib').addEventListener('click', openImportModal);
  document.getElementById('btnNewRef').addEventListener('click', openNewEntryModal);

  if (!selected) return;

  // Sleek `人工核验 | 〇` instant toggle
  document.getElementById('btnToggleVerifyRef')?.addEventListener('click', async () => {
    const curMeta = state.library.meta?.[selected.key] || { category: '未分类', tags: [], verified: false, note: '', version: 1 };
    const nextVerified = !curMeta.verified;
    const nextMeta = {
      ...state.library.meta,
      [selected.key]: { ...curMeta, verified: nextVerified },
    };
    try {
      const saved = await api.saveLibrary({ entries: state.library.entries, meta: nextMeta });
      state.library = saved;
      triggerRender();
      showToast(nextVerified ? `已标记 ${selected.key} 核验通过` : `已恢复 ${selected.key} 为待核验`);
    } catch (err) {
      showToast(`更新失败：${err.message}`);
    }
  });

  root.querySelectorAll('[data-cite-style]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.libCiteStyle = btn.dataset.citeStyle;
      triggerRender();
    });
  });
  document.getElementById('btnCopyCurCite').addEventListener('click', () => {
    copyText(formatCitation(selected, state.libCiteStyle), `已复制 ${state.libCiteStyle.toUpperCase()} 引用`);
  });
  root.querySelectorAll('[data-jump-from-lib]').forEach(btn => {
    btn.addEventListener('click', () => jumpToCard(btn.dataset.jumpFromLib));
  });
  root.querySelectorAll('[data-lib-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.libEditorMode = btn.dataset.libMode;
      triggerRender();
    });
  });

  document.getElementById('btnSaveRef').addEventListener('click', async () => {
    const oldKey = selected.key;
    let updatedEntry;

    if (state.libEditorMode === 'raw') {
      const rawText = document.getElementById('lib-raw-bib').value;
      const parsed = parseBibTeX(rawText);
      if (!parsed.length) return showToast('Raw BibTeX 格式无效');
      updatedEntry = parsed[0];
    } else {
      const newKey = document.getElementById('lf-key').value.trim();
      if (!newKey) return showToast('Cite Key 不能为空');
      if (newKey !== oldKey && state.library.entries.some(e => e.key === newKey)) {
        return showToast(`Cite Key "${newKey}" 已存在`);
      }
      const nextFields = { ...selected.fields };
      nextFields.title = document.getElementById('lf-title').value.trim();
      nextFields.author = document.getElementById('lf-author').value.trim();
      nextFields.year = document.getElementById('lf-year').value.trim();
      const bt = document.getElementById('lf-booktitle').value.trim();
      const jn = document.getElementById('lf-journal').value.trim();
      const ep = document.getElementById('lf-eprint').value.trim();
      const doiOrUrl = document.getElementById('lf-doi').value.trim();
      if (bt) nextFields.booktitle = bt;
      else delete nextFields.booktitle;
      if (jn) nextFields.journal = jn;
      else delete nextFields.journal;
      if (ep) {
        nextFields.eprint = ep;
        if (!nextFields.archivePrefix) nextFields.archivePrefix = 'arXiv';
      } else {
        delete nextFields.eprint;
      }
      if (doiOrUrl) {
        if (/^https?:\/\//i.test(doiOrUrl)) {
          nextFields.url = doiOrUrl;
          delete nextFields.doi;
        } else {
          nextFields.doi = doiOrUrl;
          delete nextFields.url;
        }
      } else {
        delete nextFields.doi;
        delete nextFields.url;
      }
      updatedEntry = {
        key: newKey,
        type: document.getElementById('lf-type').value,
        fields: nextFields,
      };
    }

    const entries = state.library.entries.map(e => (e.key === oldKey ? updatedEntry : e));
    const nextMeta = { ...state.library.meta };
    const prevMeta = nextMeta[oldKey] || {};
    const category = document.getElementById('lf-category').value.trim() || '未分类';
    const tags = document
      .getElementById('lf-tags')
      .value.split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const note = document.getElementById('lf-note').value.trim();

    if (updatedEntry.key !== oldKey) delete nextMeta[oldKey];
    nextMeta[updatedEntry.key] = {
      ...prevMeta,
      category,
      tags,
      verified: Boolean(prevMeta.verified),
      note,
    };

    try {
      const saved = await api.saveLibrary({ entries, meta: nextMeta });
      state.library = saved;
      state.libSelectedKey = updatedEntry.key;
      // If Cite Key changed, keep card citation bindings in sync
      if (updatedEntry.key !== oldKey) {
        for (const c of state.cards) {
          if (Array.isArray(c.citations) && c.citations.includes(oldKey)) {
            c.citations = c.citations.map(k => (k === oldKey ? updatedEntry.key : k));
            api.updateCard(state.paperId, c.id, { citations: c.citations }).catch(() => {});
          }
        }
      }
      updateSidebarBadges();
      triggerRender();
      showToast(`已保存 ${updatedEntry.key} 到 library/references.bib`);
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  });

  document.getElementById('btnDelRef').addEventListener('click', async () => {
    if (!confirm(`确定删除文献「${selected.key}」？`)) return;
    const entries = state.library.entries.filter(e => e.key !== selected.key);
    const nextMeta = { ...state.library.meta };
    delete nextMeta[selected.key];
    try {
      const saved = await api.saveLibrary({ entries, meta: nextMeta });
      state.library = saved;
      state.libSelectedKey = entries[0]?.key || null;
      updateSidebarBadges();
      triggerRender();
      showToast(`已删除 ${selected.key}`);
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
  });
}
