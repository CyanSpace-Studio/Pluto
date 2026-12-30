/**
 * Unified Split Version Control Pill (`v1 | 〇`) shared across:
 * - Cards
 * - Sections (preserving deleted/reordered cards)
 * - References
 * - Raw Materials
 *
 * Left half (`v1`) opens a history dropdown; clicking any past version immediately switches
 * content to that snapshot.
 * Right half (`〇`) opens a floating commit message popover above `〇` with optional message
 * and a confirm button, creating a new version snapshot + Git commit when available.
 */
import { api } from './api.js';
import { state, triggerRender, updateSidebarBadges } from './state.js';
import { escHtml, showToast } from './utils.js';
import { icon } from './icons.js';

const DROPDOWN_ID = 'plutoVerDropdownPop';
const COMMIT_POP_ID = 'plutoVerCommitPop';
let globalBound = false;

export function closeVersionPopovers() {
  document.getElementById(DROPDOWN_ID)?.remove();
  document.getElementById(COMMIT_POP_ID)?.remove();
}

function ensureGlobalDismiss() {
  if (globalBound) return;
  globalBound = true;
  document.addEventListener('mousedown', e => {
    if (e.target.closest(`#${DROPDOWN_ID}, #${COMMIT_POP_ID}, .ver-split-pill`)) return;
    closeVersionPopovers();
  });
}

export function renderVersionPillHtml({ scope, targetId, version = 1, label = '' }) {
  return `
    <div class="ver-split-pill" data-vc-scope="${escHtml(scope)}" data-vc-id="${escHtml(targetId)}">
      <button type="button" class="ver-split-ver" data-vc-dropdown="1" title="${escHtml(label || '查看并切换版本')}">
        <span>v${Number(version) || 1}</span>
        ${icon('chevronDown', 11)}
      </button>
      <span class="ver-split-divider" aria-hidden="true"></span>
      <button type="button" class="ver-split-commit" data-vc-commit="1" title="提交新版本">
        <span class="ver-commit-circle" aria-hidden="true"></span>
      </button>
    </div>
  `;
}

async function fetchHistory(scope, targetId) {
  if (scope === 'card') return api.getCardHistory(state.paperId, targetId);
  if (scope === 'section') return api.getSectionHistory(state.paperId, targetId);
  if (scope === 'ref') return api.getRefHistory(targetId);
  if (scope === 'material') return api.getMaterialHistory(state.paperId, targetId);
  if (scope === 'typeset') return api.getTypesetHistory(state.paperId);
  throw new Error('Unknown version scope');
}

async function executeCommit(scope, targetId, message) {
  if (scope === 'card') {
    const res = await api.commitCard(state.paperId, targetId, message);
    const card = state.cards.find(c => c.id === targetId);
    if (card && res.card) Object.assign(card, res.card);
    return res;
  }
  if (scope === 'section') {
    const res = await api.commitSection(state.paperId, targetId, message);
    if (res.paper) state.paper = res.paper;
    if (Array.isArray(res.cards)) state.cards = res.cards;
    return res;
  }
  if (scope === 'ref') {
    const res = await api.commitRef(targetId, message);
    if (res.library) state.library = res.library;
    return res;
  }
  if (scope === 'material') {
    const res = await api.commitMaterial(state.paperId, targetId, message);
    if (Array.isArray(res.materials)) state.materials = res.materials;
    return res;
  }
  if (scope === 'typeset') {
    const res = await api.commitTypeset(state.paperId, message);
    if (res.typeset) state.typeset = { ...res.typeset, _paperId: state.paperId };
    return res;
  }
  throw new Error('Unknown version scope');
}

async function executeCheckout(scope, targetId, version) {
  if (scope === 'card') {
    const res = await api.checkoutCard(state.paperId, targetId, version);
    const card = state.cards.find(c => c.id === targetId);
    if (card && res.card) Object.assign(card, res.card);
    return res;
  }
  if (scope === 'section') {
    const res = await api.checkoutSection(state.paperId, targetId, version);
    if (res.paper) state.paper = res.paper;
    if (Array.isArray(res.cards)) {
      state.cards = res.cards;
      const secCards = state.cards.filter(c => c.sectionId === targetId);
      if (state.activeSectionId === targetId && !secCards.some(c => c.id === state.activeCardId)) {
        state.activeCardId = secCards[0]?.id || state.cards[0]?.id || null;
      }
    }
    return res;
  }
  if (scope === 'ref') {
    const res = await api.checkoutRef(targetId, version);
    if (res.library) state.library = res.library;
    return res;
  }
  if (scope === 'material') {
    const res = await api.checkoutMaterial(state.paperId, targetId, version);
    if (Array.isArray(res.materials)) state.materials = res.materials;
    return res;
  }
  if (scope === 'typeset') {
    const res = await api.checkoutTypeset(state.paperId, version);
    if (res.typeset) state.typeset = { ...res.typeset, _paperId: state.paperId };
    return res;
  }
  throw new Error('Unknown version scope');
}

async function openHistoryDropdown(anchorBtn, scope, targetId) {
  const existing = document.getElementById(DROPDOWN_ID);
  const wasSame = existing && existing.dataset.vcKey === `${scope}:${targetId}`;
  closeVersionPopovers();
  if (wasSame) return;

  ensureGlobalDismiss();
  const pop = document.createElement('div');
  pop.id = DROPDOWN_ID;
  pop.className = 'ver-dropdown-pop';
  pop.dataset.vcKey = `${scope}:${targetId}`;
  pop.innerHTML = `<div class="ver-pop-loading">正在读取版本...</div>`;
  document.body.appendChild(pop);

  const place = () => {
    const r = anchorBtn.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const left = Math.max(12, Math.min(r.left, window.innerWidth - pr.width - 12));
    const fitsBelow = r.bottom + 6 + pr.height <= window.innerHeight - 12;
    const top = fitsBelow ? r.bottom + 6 : Math.max(12, r.top - pr.height - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  };
  place();

  try {
    const data = await fetchHistory(scope, targetId);
    const history = Array.isArray(data.history) ? data.history : [];
    const curVer = Number(data.currentVersion || 1);
    const rowsHtml = history
      .map(item => {
        const v = Number(item.version || 1);
        const isCur = v === curVer;
        const ts = String(item.savedAt || '').replace('T', ' ').slice(5, 16);
        const msg = item.message || (v === 1 ? '初始版本' : '');
        const countTag =
          scope === 'section' && Array.isArray(item.cards)
            ? `<span class="ver-item-meta">${item.cards.length} 卡</span>`
            : '';
        return `
          <button type="button" class="ver-dropdown-item ${isCur ? 'is-current' : ''}" data-pick-ver="${v}">
            <div class="ver-item-top">
              <span class="ver-item-num">v${v}</span>
              ${isCur ? `<span class="ver-item-cur">当前</span>` : ''}
              ${item.gitHash ? `<code class="ver-item-hash">${escHtml(item.gitHash)}</code>` : ''}
              ${countTag}
              <span class="ver-item-time">${escHtml(ts)}</span>
            </div>
            ${msg ? `<div class="ver-item-msg">${escHtml(msg)}</div>` : ''}
          </button>
        `;
      })
      .join('');

    pop.innerHTML = `
      <div class="ver-pop-hdr">
        <span>历史版本 (${history.length})</span>
      </div>
      <div class="ver-dropdown-list">${rowsHtml || '<div class="ver-pop-loading">暂无版本记录</div>'}</div>
    `;
    place();

    pop.querySelectorAll('[data-pick-ver]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ver = Number(btn.dataset.pickVer);
        if (ver === curVer) {
          closeVersionPopovers();
          return;
        }
        btn.disabled = true;
        try {
          await executeCheckout(scope, targetId, ver);
          closeVersionPopovers();
          updateSidebarBadges();
          triggerRender();
          showToast(`已切换至 v${ver}`);
        } catch (err) {
          showToast(`切换版本失败：${err.message}`);
          btn.disabled = false;
        }
      });
    });
  } catch (err) {
    pop.innerHTML = `<div class="ver-pop-loading" style="color:var(--error);">读取失败：${escHtml(err.message)}</div>`;
  }
}

function openCommitPopover(anchorBtn, scope, targetId) {
  const existing = document.getElementById(COMMIT_POP_ID);
  const wasSame = existing && existing.dataset.vcKey === `${scope}:${targetId}`;
  closeVersionPopovers();
  if (wasSame) return;

  ensureGlobalDismiss();
  const pop = document.createElement('div');
  pop.id = COMMIT_POP_ID;
  pop.className = 'ver-commit-pop';
  pop.dataset.vcKey = `${scope}:${targetId}`;
  pop.innerHTML = `
    <div class="ver-commit-row">
      <input type="text" class="ver-commit-input" id="vcCommitMsgInput" placeholder="提交说明（可选）" maxlength="120" />
      <button type="button" class="btn-primary-sm" id="vcCommitConfirmBtn">确认</button>
    </div>
  `;
  document.body.appendChild(pop);

  const r = anchorBtn.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  const left = Math.max(12, Math.min(r.right - pr.width, window.innerWidth - pr.width - 12));
  // Prefer popping ABOVE the commit circle `〇` per user request
  const top = r.top - pr.height - 8 >= 10 ? r.top - pr.height - 8 : r.bottom + 8;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  const inp = document.getElementById('vcCommitMsgInput');
  const confirmBtn = document.getElementById('vcCommitConfirmBtn');

  const submit = async () => {
    confirmBtn.disabled = true;
    confirmBtn.textContent = '...';
    try {
      // Allow active view (typeset / library / materials) to flush unsaved draft before committing
      const flushPromises = [];
      window.dispatchEvent(new CustomEvent('pluto:before-version-commit', { detail: { scope, targetId, promises: flushPromises } }));
      if (flushPromises.length) await Promise.allSettled(flushPromises);
      const res = await executeCommit(scope, targetId, inp.value.trim());
      closeVersionPopovers();
      updateSidebarBadges();
      triggerRender();
      showToast(res.gitHash ? `已提交 v${res.version} (${res.gitHash})` : `已提交 v${res.version}`);
    } catch (err) {
      showToast(`提交失败：${err.message}`);
      confirmBtn.disabled = false;
      confirmBtn.textContent = '确认';
    }
  };

  confirmBtn.addEventListener('click', submit);
  inp.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      closeVersionPopovers();
    }
  });
  setTimeout(() => inp.focus(), 10);
}

export function bindVersionPills(root) {
  if (!root) return;
  root.querySelectorAll('.ver-split-pill').forEach(pill => {
    const scope = pill.dataset.vcScope;
    const targetId = pill.dataset.vcId;
    const verBtn = pill.querySelector('[data-vc-dropdown]');
    const commitBtn = pill.querySelector('[data-vc-commit]');

    verBtn?.addEventListener('mousedown', e => e.stopPropagation());
    verBtn?.addEventListener('click', e => {
      e.stopPropagation();
      openHistoryDropdown(verBtn, scope, targetId);
    });

    commitBtn?.addEventListener('mousedown', e => e.stopPropagation());
    commitBtn?.addEventListener('click', e => {
      e.stopPropagation();
      openCommitPopover(commitBtn, scope, targetId);
    });
  });
}
