/**
 * Standalone Versions Module: Card Revision Summary + Workspace Git Snapshots.
 */
import { api } from './api.js';
import { state, getSectionById, jumpToCard, triggerRender } from './state.js';
import { escHtml, showToast } from './utils.js';

export async function renderVersionsView(root) {
  const editedSecs = (state.paper?.sections || [])
    .filter(s => (s.version || 1) > 1)
    .sort((a, b) => (b.version || 1) - (a.version || 1));

  const editedCards = state.cards
    .filter(c => (c.version || 1) > 1)
    .sort((a, b) => (b.version || 1) - (a.version || 1));

  const secRowsHtml = editedSecs
    .map(s => `
      <div class="git-row">
        <div style="min-width:0;flex:1;display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
          <span class="paper-badge">章节</span>
          <span class="ver-pill">v${s.version || 1}</span>
          <span style="font-weight:600;">${escHtml(s.titleZh || s.navZh || s.id)}</span>
        </div>
        <button type="button" class="mini-link-btn" data-ver-jump-sec="${escHtml(s.id)}">查看章节</button>
      </div>
    `)
    .join('');

  const cardRowsHtml = editedCards
    .map(c => {
      const sec = getSectionById(c.sectionId);
      return `
    <div class="git-row">
      <div style="min-width:0;flex:1;display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap;">
        <span class="card-id-pill">${escHtml(c.id)}</span>
        <span class="ver-pill">v${c.version || 1}</span>
        <span style="font-weight:600;">${escHtml(c.labelZh)}</span>
        <span class="subtitle-meta">${escHtml(sec ? sec.navZh : c.sectionId)}</span>
      </div>
      <button type="button" class="mini-link-btn" data-ver-jump="${escHtml(c.id)}">查看</button>
    </div>
      `;
    })
    .join('');

  const totalRevCount = editedSecs.length + editedCards.length;
  const revListHtml = totalRevCount ? secRowsHtml + cardRowsHtml : `<div class="rail-empty">暂无修订记录</div>`;

  root.innerHTML = `
    <div class="versions-grid">
      <section class="rail-panel">
        <div class="rail-hdr">
          <div class="rail-title">
            <span>章节与卡片修订记录</span>
            <span class="rail-count">${totalRevCount}</span>
          </div>
        </div>
        <div class="git-list">${revListHtml}</div>
      </section>

      <section class="rail-panel" id="gitSnapshotsSection">
        <div class="rail-hdr">
          <div class="rail-title">
            <span>工作区 Git 快照</span>
            <span class="rail-count" id="gitBranchPill">加载中...</span>
          </div>
        </div>
        <div class="subtitle-meta">正在读取 Git 仓库状态...</div>
      </section>
    </div>
  `;

  root.querySelectorAll('[data-ver-jump]').forEach(btn => {
    btn.addEventListener('click', () => jumpToCard(btn.dataset.verJump));
  });
  root.querySelectorAll('[data-ver-jump-sec]').forEach(btn => {
    btn.addEventListener('click', () => {
      const secId = btn.dataset.verJumpSec;
      state.workspace = 'paper';
      state.paperMode = 'cards';
      state.activeSectionId = secId;
      state.tagFilter = 'ALL';
      state.activeCardId = state.cards.find(c => c.sectionId === secId)?.id || state.cards[0]?.id || null;
      triggerRender();
    });
  });

  await loadAndRenderGitSection();
}

async function loadAndRenderGitSection() {
  const container = document.getElementById('gitSnapshotsSection');
  if (!container) return;
  let status;
  try {
    status = await api.getGitStatus();
  } catch (err) {
    container.innerHTML = `
      <div class="rail-hdr"><div class="rail-title"><span>工作区 Git 快照</span></div></div>
      <div style="color:var(--error);font-size:0.8rem;">读取失败：${escHtml(err.message)}</div>
    `;
    return;
  }
  renderGitSectionBody(container, status);
}

function renderGitSectionBody(container, status) {
  if (!status.initialized) {
    container.innerHTML = `
      <div class="rail-hdr"><div class="rail-title"><span>工作区 Git 快照</span></div></div>
      <p class="subtitle-meta">当前目录尚未初始化 Git 仓库。运行 <code>git init</code> 后即可在此保存工作区快照。</p>
    `;
    return;
  }

  const changesHtml = status.changes.length
    ? status.changes
        .map(
          ch => `<div class="git-row"><span><code>${escHtml(ch.path)}</code></span><span class="badge-pending">${escHtml(ch.status || 'M')}</span></div>`
        )
        .join('')
    : `<div class="subtitle-meta" style="padding:0.35rem 0;">工作区干净，暂无未提交修改。</div>`;

  const commitsHtml = status.commits.length
    ? status.commits
        .map(
          c => `
        <div class="git-row">
          <div style="min-width:0;flex:1;">
            <span class="git-hash">${escHtml(c.shortHash)}</span>
            <span style="margin-left:0.45rem;">${escHtml(c.message)}</span>
          </div>
          <span class="subtitle-meta" style="white-space:nowrap;">${escHtml((c.date || '').slice(0, 16))}</span>
        </div>`
        )
        .join('')
    : `<div class="subtitle-meta">暂无提交历史。</div>`;

  container.innerHTML = `
    <div class="rail-hdr">
      <div class="rail-title">
        <span>工作区 Git 快照</span>
        <span class="paper-badge">${escHtml(status.branch || 'HEAD')}</span>
      </div>
    </div>

    ${
      status.error
        ? `<div class="subtitle-meta" style="color:var(--warning);margin-bottom:0.65rem;">提示：${escHtml(status.error)}</div>`
        : ''
    }

    <div style="margin-bottom:0.9rem;">
      <label class="field-label">保存新快照（提交 papers/ 与 library/ 的变更）</label>
      <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
        <input id="gitSnapMsg" type="text" class="text-input" style="flex:1 1 240px;" placeholder="例如：润色第 2 节命题 1 与主动消峰描述" />
        <button id="gitSnapBtn" type="button" class="btn-primary">保存版本快照</button>
      </div>
    </div>

    <div style="margin-bottom:0.9rem;">
      <div class="field-label">未提交变更（${status.changes.length}）</div>
      <div class="git-list">${changesHtml}</div>
    </div>

    <div>
      <div class="field-label">最近快照记录</div>
      <div class="git-list">${commitsHtml}</div>
    </div>
  `;

  const btn = document.getElementById('gitSnapBtn');
  const inp = document.getElementById('gitSnapMsg');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = '提交中...';
    try {
      const res = await api.createSnapshot(inp.value.trim());
      if (res.committed === false) {
        showToast('papers/ 与 library/ 暂无新变更');
      } else {
        showToast('已保存新的 Git 版本快照');
      }
      renderGitSectionBody(container, res);
    } catch (err) {
      showToast(`快照失败：${err.message}`);
      btn.disabled = false;
      btn.textContent = '保存版本快照';
    }
  });
}
