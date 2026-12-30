/**
 * Git Version Snapshot modal panel.
 */
import { api } from './api.js';
import { escHtml, openModal, closeModal, showToast } from './utils.js';

export async function openGitSnapshotModal() {
  openModal(`
    <div class="modal-hdr">
      <h3>版本管理 Git 快照</h3>
      <button type="button" class="icon-close" id="gitModalClose">×</button>
    </div>
    <div class="subtitle-meta">正在读取仓库状态...</div>
  `);
  document.getElementById('gitModalClose').addEventListener('click', closeModal);

  let status;
  try {
    status = await api.getGitStatus();
  } catch (err) {
    openModal(`
      <div class="modal-hdr">
        <h3>版本管理 Git 快照</h3>
        <button type="button" class="icon-close" id="gitModalClose">×</button>
      </div>
      <div style="color:var(--error);font-size:0.8rem;">读取失败：${escHtml(err.message)}</div>
    `);
    document.getElementById('gitModalClose').addEventListener('click', closeModal);
    return;
  }

  renderGitModalBody(status);
}

function renderGitModalBody(status) {
  if (!status.initialized) {
    openModal(`
      <div class="modal-hdr">
        <h3>版本管理 Git 快照</h3>
        <button type="button" class="icon-close" id="gitModalClose">×</button>
      </div>
      <p style="font-size:0.82rem;color:var(--muted-foreground);">当前目录尚未初始化 Git 仓库。运行 <code>git init</code> 后即可一键保存论文与文献库版本快照。</p>
    `);
    document.getElementById('gitModalClose').addEventListener('click', closeModal);
    return;
  }

  const changesHtml = status.changes.length
    ? status.changes
        .map(
          ch => `<div class="git-row"><span><code>${escHtml(ch.path)}</code></span><span class="badge-pending">${escHtml(ch.status || 'M')}</span></div>`
        )
        .join('')
    : `<div class="subtitle-meta" style="padding:0.4rem 0;">工作区干净，暂无未提交修改。</div>`;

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

  openModal(`
    <div class="modal-hdr">
      <h3>版本管理 Git 快照 <span class="paper-badge" style="margin-left:0.35rem;">${escHtml(status.branch)}</span></h3>
      <button type="button" class="icon-close" id="gitModalClose">×</button>
    </div>

    <div style="margin-bottom:0.85rem;">
      <label class="field-label">保存新快照（仅提交 papers/ 与 library/ 变更）</label>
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
  `);

  document.getElementById('gitModalClose').addEventListener('click', closeModal);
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
      renderGitModalBody(res);
    } catch (err) {
      showToast(`快照失败：${err.message}`);
      btn.disabled = false;
      btn.textContent = '保存版本快照';
    }
  });
}
