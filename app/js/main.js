/**
 * Pluto Research Studio: Workstation shell controller + ⌘K Command Palette.
 */
import { api } from './api.js';
import {
  state,
  registerRenderer,
  triggerRender,
  syncHash,
  applyInitialHash,
  persistReviewNow,
  updateSidebarBadges,
  getAllTags,
  getTagUsageCounts,
  switchPaper,
  jumpToCard,
  jumpToLibraryEntry,
} from './state.js';
import { escHtml, openModal, closeModal } from './utils.js';
import { PLUTO_LOGO_SVG, icon } from './icons.js';
import {
  initSelectionListeners,
  applyHighlights,
  copyAllNotes,
  closeSelToolbar,
  closeAnnoPopover,
} from './annotations.js';
import { renderDocView } from './docView.js';
import { renderCardsView, navigateCard } from './cardsView.js';
import { renderLibraryView } from './libraryView.js';
import { renderVersionsView } from './versionsView.js';
import { renderMaterialsView } from './materialsView.js';
import { renderTypesetView } from './typesetView.js';
import { openSettingsModal } from './settingsModal.js';
import { closeFigPopover } from './figureAnnotator.js';
import { decorateInlineCitations, closeCitePopover } from './citations.js';
import { closeVersionPopovers } from './versionControl.js';
import { closeCiteAutocomplete, closeWysiwygBubble } from './wysiwyg.js';
import { renameTagGlobally, deleteTagGlobally } from './tagPicker.js';
import {
  initDevAgent,
  toggleDevMode,
  applyDevReadOnlyLock,
  handleDevKeydown,
} from './devAgent.js';

let docScrollSpyBound = false;
let docScrollTicking = false;
let suppressScrollSpyUntil = 0;

function updateActiveDocTocPill(secId) {
  if (!secId) return;
  state.activeSectionId = secId;
  document.querySelectorAll('#tocBar [data-toc-doc]').forEach(el => {
    el.classList.toggle('active', el.dataset.tocDoc === secId);
  });
}

function bindDocScrollSpy() {
  if (docScrollSpyBound) return;
  docScrollSpyBound = true;
  window.addEventListener(
    'scroll',
    () => {
      if (state.workspace !== 'paper' || state.paperMode !== 'doc') return;
      if (Date.now() < suppressScrollSpyUntil) return;
      if (docScrollTicking) return;
      docScrollTicking = true;
      window.requestAnimationFrame(() => {
        docScrollTicking = false;
        if (state.workspace !== 'paper' || state.paperMode !== 'doc') return;
        const articles = Array.from(document.querySelectorAll('#appRoot article[id^="sec-"]'));
        if (!articles.length) return;
        const anchorY = 140;
        let current = articles[0];
        for (const art of articles) {
          if (art.getBoundingClientRect().top <= anchorY) {
            current = art;
          } else {
            break;
          }
        }
        const nextId = current.id.replace(/^sec-/, '');
        if (nextId && nextId !== state.activeSectionId) {
          updateActiveDocTocPill(nextId);
          syncHash();
        }
      });
    },
    { passive: true }
  );
}

function injectStaticIcons() {
  document.getElementById('sbLogoSlot').innerHTML = PLUTO_LOGO_SVG;
  document.getElementById('sbSearchIcon').innerHTML = icon('search', 14);
  document.getElementById('btnSbNewPaper').innerHTML = icon('plus', 13);
  document.getElementById('sbVerIcon').innerHTML = icon('history', 15);
  document.getElementById('sbLibIcon').innerHTML = icon('bookOpen', 15);
  document.getElementById('sbMatIcon').innerHTML = icon('folder', 15);
  document.getElementById('sbTypesetIcon').innerHTML = icon('fileCode', 15);
  document.getElementById('sbTagIcon').innerHTML = icon('tag', 14);
  document.getElementById('sbSettingsIcon').innerHTML = icon('settings', 15);
  document.getElementById('sbDevIcon').innerHTML = icon('wrench', 15);
  const modDevBtn = document.getElementById('btnModDev');
  if (modDevBtn) modDevBtn.innerHTML = `${icon('wrench', 14)}<span>Dev</span>`;
  document.getElementById('btnMobileMenu').innerHTML = icon('menu', 15);
  document.getElementById('btnMobileMenuMod').innerHTML = icon('menu', 15);
  document.getElementById('btnToggleRightRail').innerHTML = icon('panelRight', 15);
  document.getElementById('btnMoreMenu').innerHTML = icon('moreHorizontal', 15);
}

function renderSidebarTags() {
  const chev = document.getElementById('sbTagsChevron');
  const listEl = document.getElementById('sbTagList');
  if (!listEl) return;
  if (chev) chev.innerHTML = icon(state.sidebarTagsExpanded ? 'chevronDown' : 'chevronRight', 12);
  listEl.classList.toggle('hidden', !state.sidebarTagsExpanded);
  if (!state.sidebarTagsExpanded) return;

  const allTags = getAllTags();
  const counts = getTagUsageCounts();
  if (!allTags.length) {
    listEl.innerHTML = `<div class="sb-tag-empty">暂无标签</div>`;
    return;
  }

  listEl.innerHTML = allTags
    .map(t => {
      const cnt = counts.get(t.name) || 0;
      const isAct = state.workspace === 'paper' && state.tagFilter === t.name;
      return `
        <div class="sb-tag-row ${isAct ? 'active' : ''}" data-sb-tag-filter="${escHtml(t.name)}" title="按标签「${escHtml(t.name)}」筛选">
          <span class="tag-dot ${t.tone}"></span>
          <span class="sb-tag-name">${escHtml(t.name)}</span>
          <span class="sb-tag-count">${cnt}</span>
          <span class="sb-tag-acts">
            <button type="button" class="tag-row-act-btn" data-sb-tag-rename="${escHtml(t.name)}" title="重命名">${icon('pencil', 11)}</button>
            <button type="button" class="tag-row-act-btn is-del" data-sb-tag-del="${escHtml(t.name)}" title="删除">${icon('x', 11)}</button>
          </span>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll('[data-sb-tag-filter]').forEach(row => {
    row.addEventListener('click', e => {
      if (e.target.closest('.sb-tag-acts')) return;
      const picked = row.dataset.sbTagFilter;
      state.workspace = 'paper';
      state.paperMode = 'cards';
      state.activeSectionId = 'all';
      state.tagFilter = state.tagFilter === picked ? 'ALL' : picked;
      state.mobileSidebarOpen = false;
      const pool = state.tagFilter === 'ALL' ? state.cards : state.cards.filter(c => (c.tags || []).includes(state.tagFilter));
      state.activeCardId = pool[0]?.id || state.cards[0]?.id || null;
      triggerRender();
    });
  });

  listEl.querySelectorAll('[data-sb-tag-rename]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      renameTagGlobally(btn.dataset.sbTagRename);
    });
  });

  listEl.querySelectorAll('[data-sb-tag-del]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      deleteTagGlobally(btn.dataset.sbTagDel);
    });
  });
}

function renderShellAndHeader() {
  const isEn = state.langMode === 'en';
  const paper = state.paper;
  const inPaper = state.workspace === 'paper';

  const shell = document.getElementById('studioShell');
  shell.classList.toggle('sb-collapsed', state.sidebarCollapsed);
  const sidebar = document.getElementById('studioSidebar');
  sidebar.classList.toggle('mobile-open', state.mobileSidebarOpen);
  document.getElementById('sidebarBackdrop').classList.toggle('hidden', !state.mobileSidebarOpen);
  document.getElementById('btnToggleSidebar').innerHTML = icon(
    state.sidebarCollapsed ? 'chevronRight' : 'chevronLeft',
    15
  );

  // Dynamic multi-paper list in sidebar
  const paperListEl = document.getElementById('sbPaperList');
  const papers = state.papers.length ? state.papers : paper ? [paper] : [];
  paperListEl.innerHTML = papers
    .map(p => {
      const isAct = inPaper && p.id === state.paperId;
      return `<button type="button" class="sb-item ${isAct ? 'active' : ''}" data-switch-paper="${escHtml(p.id)}" title="${escHtml(p.titleZh || p.titleEn || p.id)}">
        <span class="sb-icon">${icon('fileText', 14)}</span>
        <span class="sb-label">${escHtml(p.badge || p.id)}</span>
      </button>`;
    })
    .join('');
  paperListEl.querySelectorAll('[data-switch-paper]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pid = btn.dataset.switchPaper;
      if (pid === state.paperId && state.workspace === 'paper') return;
      switchPaper(pid);
    });
  });

  // Non-paper sidebar active state
  document.querySelectorAll('[data-workspace]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.workspace === state.workspace);
  });

  renderSidebarTags();

  document.getElementById('paperHeader').classList.toggle('hidden', !inPaper);
  document.getElementById('moduleHeader').classList.toggle('hidden', inPaper);

  const moduleTitles = {
    versions: '版本历史',
    library: '文献库',
    materials: '原始资料',
    typeset: '论文排版',
  };

  if (inPaper && paper) {
    document.getElementById('paperTitle').textContent = isEn ? paper.titleEn : paper.titleZh;
    document.title = `Pluto | ${paper.badge || paper.id}`;
  } else {
    const title = moduleTitles[state.workspace] || 'Pluto';
    document.getElementById('moduleTitle').textContent = title;
    document.title = `Pluto | ${title}`;
  }

  document.querySelectorAll('[data-paper-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.paperMode === state.paperMode);
  });
  document.querySelectorAll('[data-lang]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lang === state.langMode);
  });

  const railBtn = document.getElementById('btnToggleRightRail');
  railBtn.classList.toggle('hidden', !inPaper);
  railBtn.classList.toggle('active', state.rightRailOpen);

  const annoMode = state.review.annoMode || 'full';
  const showBadges = annoMode !== 'clean';
  const showComments = annoMode === 'full';
  document.getElementById('moreMenuDropdown').classList.toggle('hidden', !state.showMoreMenu);
  document.getElementById('menuToggleBadges').textContent = showBadges ? '✓ 显示实测/待测标注' : '显示实测/待测标注';
  document.getElementById('menuToggleComments').textContent = showComments ? '✓ 显示划词批注与 AI 对话' : '显示划词批注与 AI 对话';

  document
    .getElementById('mobileCardsBar')
    .classList.toggle('hidden', !(inPaper && state.paperMode === 'cards'));

  const tocBar = document.getElementById('tocBar');
  if (inPaper && paper) {
    const sections = paper.sections || [];
    if (state.paperMode === 'doc') {
      tocBar.innerHTML = sections
        .map(s => {
          const cnt = state.cards.filter(c => c.sectionId === s.id && c.kind !== 'figure').length;
          return `<a href="#sec-${s.id}" class="toc-pill ${state.activeSectionId === s.id ? 'active' : ''}" data-toc-doc="${s.id}">
            <span>${escHtml(isEn ? s.navEn : s.navZh)}</span>
            <span class="toc-pill-count">(<span class="toc-count-num">${cnt}</span>)</span>
          </a>`;
        })
        .join('');
      tocBar.querySelectorAll('[data-toc-doc]').forEach(a => {
        a.addEventListener('click', () => {
          const targetId = a.dataset.tocDoc;
          suppressScrollSpyUntil = Date.now() + 700;
          updateActiveDocTocPill(targetId);
          syncHash();
        });
      });
    } else {
      const allCount = state.cards.filter(c => c.kind !== 'figure').length;
      const allBtn = `<button type="button" class="toc-pill ${
        state.activeSectionId === 'all' ? 'active' : ''
      }" data-toc-sec="all"><span>${isEn ? 'All' : '全部'}</span><span class="toc-pill-count">(<span class="toc-count-num">${allCount}</span>)</span></button>`;
      const secBtns = sections
        .map(s => {
          const secCards = state.cards.filter(c => c.sectionId === s.id && c.kind !== 'figure');
          return `<button type="button" class="toc-pill ${
            state.activeSectionId === s.id ? 'active' : ''
          }" data-toc-sec="${s.id}">
            <span>${escHtml(isEn ? s.navEn : s.navZh)}</span>
            <span class="toc-pill-count">(<span class="toc-count-num">${secCards.length}</span>)</span>
          </button>`;
        })
        .join('');
      tocBar.innerHTML = allBtn + secBtns;
      tocBar.querySelectorAll('[data-toc-sec]').forEach(btn => {
        btn.addEventListener('click', () => {
          const picked = btn.dataset.tocSec;
          // Repeat-click an active section pill resets to 'all'
          state.activeSectionId = state.activeSectionId === picked && picked !== 'all' ? 'all' : picked;
          state.composingCardId = null;
          state.pendingTranslateInfo = null;
          state.tagPopoverCardId = null;
          state.tagPopoverFigureId = null;
          state.activeFigureDrawId = null;
          state.showLinkPicker = false;
          state.showCitePicker = false;
          state.lastSwipeDir = 0;
          state.showDeckIndex = false;
          const pool =
            state.activeSectionId === 'all'
              ? state.cards
              : state.cards.filter(c => c.sectionId === state.activeSectionId);
          const filtered =
            state.tagFilter === 'ALL'
              ? pool
              : pool.filter(c => (c.tags || []).includes(state.tagFilter));
          state.activeCardId = (filtered[0] || pool[0])?.id || null;
          triggerRender();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
      });
    }
  }

  updateSidebarBadges();
}

function renderApp() {
  renderShellAndHeader();
  const root = document.getElementById('appRoot');
  closeSelToolbar();
  closeAnnoPopover({ autoSave: false });
  closeFigPopover();
  closeCitePopover();
  closeVersionPopovers();
  closeCiteAutocomplete();
  closeWysiwygBubble();

  if (state.workspace === 'library') {
    renderLibraryView(root);
    applyDevReadOnlyLock();
    return;
  }
  if (!state.paper) {
    root.innerHTML = `
      <div class="review-card" style="max-width:640px;margin:2.5rem auto;padding:1.8rem 2rem;display:flex;flex-direction:column;gap:0.9rem;">
        <div style="display:flex;align-items:center;gap:0.65rem;">
          ${PLUTO_LOGO_SVG}
          <h2 style="margin:0;font-size:1.25rem;">欢迎使用 Pluto</h2>
        </div>
        <p class="subtitle-meta" style="font-size:0.86rem;line-height:1.7;margin:0;">
          当前本地工作区还没有论文。你可以创建一篇空白双语论文开始撰写，或一键导入现有的 Markdown、PDF、HTML 稿件进入卡片式审阅与双语润色。
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:0.6rem;margin-top:0.25rem;">
          <button type="button" class="btn-primary" id="btnWelcomeCreatePaper">新建空白论文</button>
          <button type="button" class="btn-subtle" id="btnWelcomeImportPaper">导入论文 (.md / .pdf / .html)</button>
          <button type="button" class="btn-subtle" id="btnWelcomeAiSettings">配置 AI 引擎</button>
        </div>
      </div>
    `;
    document.getElementById('btnWelcomeCreatePaper')?.addEventListener('click', async () => {
      try {
        const res = await api.createPaper({ titleZh: '我的第一篇论文', titleEn: 'My First Manuscript' });
        if (res.paper?.id) {
          await switchPaper(res.paper.id);
        }
      } catch (err) {
        alert(`创建论文失败：${err.message}`);
      }
    });
    document.getElementById('btnWelcomeImportPaper')?.addEventListener('click', () => openSettingsModal('importPaper'));
    document.getElementById('btnWelcomeAiSettings')?.addEventListener('click', () => openSettingsModal('ai'));
    return;
  }
  if (state.workspace === 'versions') {
    renderVersionsView(root);
    applyDevReadOnlyLock();
    return;
  }
  if (state.workspace === 'materials') {
    renderMaterialsView(root);
    applyDevReadOnlyLock();
    return;
  }
  if (state.workspace === 'typeset') {
    renderTypesetView(root);
    applyDevReadOnlyLock();
    return;
  }
  if (state.paperMode === 'doc') {
    renderDocView(root);
    bindDocScrollSpy();
  } else {
    renderCardsView(root);
  }

  decorateInlineCitations(root);

  const showBadges = state.review.annoMode !== 'clean';
  root.querySelectorAll('.badge-real, .badge-pending').forEach(el => {
    el.style.display = showBadges ? 'inline-block' : 'none';
  });
  if (state.review.annoMode === 'full') {
    applyHighlights();
  }
  applyDevReadOnlyLock();
}

function openCommandPalette() {
  openModal(`
    <div class="cmdk-wrap">
      <div class="cmdk-input-row">
        ${icon('search', 16)}
        <input id="cmdkInput" type="text" class="cmdk-input" placeholder="搜索卡片、文献、资料、论文或操作..." autofocus />
        <kbd class="sb-kbd">Esc</kbd>
      </div>
      <div id="cmdkList" class="cmdk-list"></div>
    </div>
  `);

  const inp = document.getElementById('cmdkInput');
  const listEl = document.getElementById('cmdkList');
  let items = [];
  let activeIdx = 0;

  const buildItems = query => {
    const q = query.trim().toLowerCase();
    const out = [];

    const actions = [
      { kind: 'action', label: '打开设置', sub: '常规 / AI 配置 / Dev Agent / 导入导出', iconName: 'settings', run: () => openSettingsModal('general') },
      { kind: 'action', label: 'AI 配置', sub: '本机 CLI 探测 / OAuth / API Key', iconName: 'sparkles', run: () => openSettingsModal('ai') },
      { kind: 'action', label: '切换 Dev Agent 模式', sub: '禁止编辑保留点击 / 按 D 锁屏框选改造 Pluto', iconName: 'wrench', run: () => toggleDevMode() },
      { kind: 'action', label: 'Dev Agent 配置', sub: '编码 CLI / 自动备份 / 自动重启', iconName: 'wrench', run: () => openSettingsModal('dev') },
      { kind: 'action', label: '导入新论文', sub: '.md / .pdf / .html', iconName: 'folderPlus', run: () => openSettingsModal('importPaper') },
      { kind: 'action', label: '导出与备份', sub: 'LaTeX / Markdown / HTML / BibTeX', iconName: 'download', run: () => openSettingsModal('export') },
      { kind: 'action', label: '打开版本历史', sub: '卡片修订与 Git 快照', iconName: 'history', run: () => { state.workspace = 'versions'; triggerRender(); } },
      { kind: 'action', label: '打开文献库', sub: `${state.library.entries.length} 条参考文献`, iconName: 'bookOpen', run: () => { state.workspace = 'library'; triggerRender(); } },
      { kind: 'action', label: '打开原始资料', sub: `${(state.materials || []).length} 份素材`, iconName: 'folder', run: () => { state.workspace = 'materials'; triggerRender(); } },
      { kind: 'action', label: '打开论文排版', sub: 'MD / Word 所见即所得 | HTML / LaTeX 渲染', iconName: 'fileCode', run: () => { state.workspace = 'typeset'; triggerRender(); } },
      { kind: 'action', label: '切换到卡片视图', sub: '双语卡片审阅', iconName: 'fileText', run: () => { state.workspace = 'paper'; state.paperMode = 'cards'; triggerRender(); } },
      { kind: 'action', label: '切换到全文视图', sub: '连续通读与编辑', iconName: 'list', run: () => { state.workspace = 'paper'; state.paperMode = 'doc'; triggerRender(); } },
    ];
    for (const a of actions) {
      if (!q || `${a.label} ${a.sub}`.toLowerCase().includes(q)) out.push(a);
    }

    for (const p of state.papers) {
      if (!q || `${p.id} ${p.badge || ''} ${p.titleZh || ''} ${p.titleEn || ''}`.toLowerCase().includes(q)) {
        out.push({
          kind: 'paper',
          label: p.badge || p.id,
          sub: p.titleZh || p.titleEn || '',
          iconName: 'fileText',
          run: () => switchPaper(p.id),
        });
      }
    }

    let cardCount = 0;
    for (const c of state.cards) {
      if (cardCount >= 8) break;
      const hay = `${c.id} ${c.labelZh || ''} ${c.labelEn || ''} ${(c.tags || []).join(' ')}`.toLowerCase();
      if (q && hay.includes(q)) {
        cardCount++;
        out.push({
          kind: 'card',
          label: `${c.id} ${c.labelZh}`,
          sub: (c.tags || []).join(' / ') || c.sectionId,
          iconName: 'tag',
          run: () => jumpToCard(c.id),
        });
      }
    }

    let refCount = 0;
    for (const e of state.library.entries) {
      if (refCount >= 6) break;
      const hay = `${e.key} ${e.fields?.title || ''} ${e.fields?.author || ''} ${e.fields?.year || ''}`.toLowerCase();
      if (q && hay.includes(q)) {
        refCount++;
        out.push({
          kind: 'ref',
          label: `${e.key} ${(e.fields?.title || '').replace(/[{}]/g, '').slice(0, 48)}`,
          sub: `${e.fields?.year || ''}`,
          iconName: 'bookOpen',
          run: () => jumpToLibraryEntry(e.key),
        });
      }
    }

    return out;
  };

  const paint = () => {
    items = buildItems(inp.value);
    if (activeIdx >= items.length) activeIdx = Math.max(0, items.length - 1);
    if (!items.length) {
      listEl.innerHTML = `<div class="rail-empty">无匹配结果</div>`;
      return;
    }
    listEl.innerHTML = items
      .map(
        (it, idx) => `
      <button type="button" class="cmdk-item ${idx === activeIdx ? 'active' : ''}" data-cmdk-idx="${idx}">
        <span class="cmdk-icon">${icon(it.iconName, 14)}</span>
        <span class="cmdk-label">${escHtml(it.label)}</span>
        <span class="cmdk-sub">${escHtml(it.sub)}</span>
      </button>`
      )
      .join('');
    listEl.querySelectorAll('[data-cmdk-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const chosen = items[Number(btn.dataset.cmdkIdx)];
        closeModal();
        chosen?.run();
      });
    });
  };

  inp.addEventListener('input', () => {
    activeIdx = 0;
    paint();
  });
  inp.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = Math.min(items.length - 1, activeIdx + 1);
      paint();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = Math.max(0, activeIdx - 1);
      paint();
    } else if (e.key === 'Enter' && items[activeIdx]) {
      e.preventDefault();
      const chosen = items[activeIdx];
      closeModal();
      chosen.run();
    } else if (e.key === 'Escape') {
      closeModal();
    }
  });

  paint();
  setTimeout(() => inp.focus(), 10);
}

function bindGlobalControls() {
  document.querySelectorAll('[data-workspace]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.workspace = btn.dataset.workspace;
      state.mobileSidebarOpen = false;
      state.showMoreMenu = false;
      triggerRender();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.getElementById('btnToggleSidebar').addEventListener('click', () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    renderShellAndHeader();
  });

  document.getElementById('btnToggleSbTags').addEventListener('click', () => {
    state.sidebarTagsExpanded = !state.sidebarTagsExpanded;
    renderSidebarTags();
  });

  document.getElementById('btnOpenCmdk').addEventListener('click', openCommandPalette);
  document.getElementById('btnSbNewPaper').addEventListener('click', () => openSettingsModal('importPaper'));
  document.getElementById('btnSbSettings').addEventListener('click', () => openSettingsModal('general'));
  document.getElementById('btnModSettings').addEventListener('click', () => openSettingsModal('general'));
  document.getElementById('btnSbDev').addEventListener('click', () => toggleDevMode());
  document.getElementById('btnModDev')?.addEventListener('click', () => toggleDevMode());
  document.getElementById('menuOpenExport').addEventListener('click', () => {
    state.showMoreMenu = false;
    document.getElementById('moreMenuDropdown').classList.add('hidden');
    openSettingsModal('export');
  });

  document.getElementById('btnToggleRightRail').addEventListener('click', () => {
    state.rightRailOpen = !state.rightRailOpen;
    triggerRender();
  });

  const openMobMenu = () => {
    state.mobileSidebarOpen = true;
    renderShellAndHeader();
  };
  document.getElementById('btnMobileMenu').addEventListener('click', openMobMenu);
  document.getElementById('btnMobileMenuMod').addEventListener('click', openMobMenu);
  document.getElementById('sidebarBackdrop').addEventListener('click', () => {
    state.mobileSidebarOpen = false;
    renderShellAndHeader();
  });

  document.querySelectorAll('[data-paper-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.paperMode = btn.dataset.paperMode;
      state.tagPopoverCardId = null;
      state.tagPopoverFigureId = null;
      state.activeFigureDrawId = null;
      state.showMoreMenu = false;
      if (state.paperMode === 'cards' && !state.activeCardId && state.cards.length) {
        state.activeCardId = state.cards[0].id;
      }
      triggerRender();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  document.querySelectorAll('[data-lang]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.langMode = btn.dataset.lang;
      state.showMoreMenu = false;
      triggerRender();
    });
  });

  document.getElementById('btnMoreMenu').addEventListener('click', e => {
    e.stopPropagation();
    state.showMoreMenu = !state.showMoreMenu;
    document.getElementById('moreMenuDropdown').classList.toggle('hidden', !state.showMoreMenu);
  });

  document.getElementById('menuCopyAllNotes').addEventListener('click', () => {
    state.showMoreMenu = false;
    document.getElementById('moreMenuDropdown').classList.add('hidden');
    copyAllNotes();
  });

  document.getElementById('menuToggleBadges').addEventListener('click', async () => {
    const cur = state.review.annoMode || 'full';
    state.review.annoMode = cur === 'clean' ? 'badges' : 'clean';
    state.showMoreMenu = false;
    await persistReviewNow();
    triggerRender();
  });

  document.getElementById('menuToggleComments').addEventListener('click', async () => {
    const cur = state.review.annoMode || 'full';
    state.review.annoMode = cur === 'full' ? 'badges' : 'full';
    state.showMoreMenu = false;
    await persistReviewNow();
    triggerRender();
  });

  document.addEventListener('click', e => {
    if (state.showMoreMenu && !e.target.closest('.more-menu-wrap')) {
      state.showMoreMenu = false;
      document.getElementById('moreMenuDropdown').classList.add('hidden');
    }
    if ((state.tagPopoverCardId || state.tagPopoverFigureId) && !e.target.closest('.tag-dropdown-wrap')) {
      state.tagPopoverCardId = null;
      state.tagPopoverFigureId = null;
      triggerRender();
    }
  });

  document.getElementById('mobPrevCard').addEventListener('click', () => navigateCard(-1));
  document.getElementById('mobNextCard').addEventListener('click', () => navigateCard(1));
  document.getElementById('mobJumpRail').addEventListener('click', () => {
    state.rightRailOpen = true;
    triggerRender();
    setTimeout(() => {
      document.getElementById('cardsRail')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 30);
  });

  document.getElementById('modalOverlay').addEventListener('click', e => {
    if (e.target.id === 'modalOverlay') closeModal();
  });

  document.addEventListener('keydown', e => {
    if (handleDevKeydown(e)) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === ',') {
      e.preventDefault();
      openSettingsModal('general');
      return;
    }

    const activeEl = document.activeElement;
    const tag = activeEl?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl?.isContentEditable) {
      return;
    }
    if (e.key === 'Escape') {
      closeModal();
      closeAnnoPopover({ autoSave: true });
      closeFigPopover();
      closeCitePopover();
      closeVersionPopovers();
      closeCiteAutocomplete();
      closeWysiwygBubble();
      if (state.showMoreMenu) {
        state.showMoreMenu = false;
        document.getElementById('moreMenuDropdown').classList.add('hidden');
      }
      if (state.tagPopoverCardId || state.tagPopoverFigureId || state.activeFigureDrawId) {
        state.tagPopoverCardId = null;
        state.tagPopoverFigureId = null;
        state.activeFigureDrawId = null;
        triggerRender();
      }
      return;
    }
    if (state.workspace !== 'paper' || state.paperMode !== 'cards' || state.composingCardId) return;
    if (e.key === 'ArrowRight' || e.key === 'j') {
      navigateCard(1);
    } else if (e.key === ' ') {
      e.preventDefault();
      navigateCard(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'k') {
      navigateCard(-1);
    }
  });

  initSelectionListeners();
}

async function bootstrap() {
  document.documentElement.dataset.fontScale = state.prefs.fontScale || 'normal';
  injectStaticIcons();
  registerRenderer(renderApp);
  bindGlobalControls();

  try {
    const [papers, lib] = await Promise.all([api.getPapers(), api.getLibrary()]);
    state.papers = papers;
    state.library = lib;
    if (papers.length > 0) {
      state.paperId = papers[0].id;
      const data = await api.getPaper(state.paperId);
      state.paper = data.paper;
      state.cards = (data.cards || []).map(c => ({ ...c, tags: Array.isArray(c.tags) ? c.tags : [] }));
      state.figures = data.figures || [];
      state.materials = data.materials || [];
      state.review = {
        annoMode: 'full',
        sectionNotes: {},
        cardNotes: {},
        inlineAnnos: [],
        figureAnnos: [],
        cardChats: {},
        sectionChats: {},
        ...(data.review || {}),
      };

      if (state.cards.length) {
        state.activeSectionId = state.paper.sections?.[0]?.id || state.cards[0].sectionId;
        state.activeCardId =
          state.cards.find(c => c.sectionId === state.activeSectionId)?.id || state.cards[0].id;
      }
      if (state.materials.length) {
        state.matSelectedId = state.materials[0].id;
      }
    } else {
      state.paperId = '';
      state.paper = null;
      state.cards = [];
      state.figures = [];
      state.materials = [];
    }
    if (state.library.entries.length) {
      state.libSelectedKey = state.library.entries[0].key;
    }

    applyInitialHash();
    renderApp();
    initDevAgent();
  } catch (err) {
    document.getElementById('appRoot').innerHTML = `
      <div class="review-card" style="border-color:var(--error);">
        <h3 style="margin-top:0;color:var(--error);">Pluto 加载失败</h3>
        <p style="font-size:0.85rem;">${escHtml(err.message)}</p>
        <p class="subtitle-meta">请确认本地服务 <code>node server.mjs</code> 正在运行。</p>
      </div>
    `;
  }
}

bootstrap();
