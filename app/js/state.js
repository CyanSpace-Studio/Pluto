/**
 * Centralized reactive client state + debounced review persistence.
 */
import { api } from './api.js';
import { showToast } from './utils.js';

export const PRESET_TAGS = [
  { name: '待润色', tone: 'blue' },
  { name: '需补数据', tone: 'amber' },
  { name: '待核引用', tone: 'purple' },
  { name: '逻辑存疑', tone: 'red' },
  { name: '核心贡献', tone: 'teal' },
];

export function getTagTone(name) {
  const preset = PRESET_TAGS.find(t => t.name === name);
  if (preset) return preset.tone;
  const tones = ['blue', 'amber', 'purple', 'teal', 'red', 'gray'];
  let hash = 0;
  for (let i = 0; i < String(name).length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return tones[hash % tones.length];
}

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem('pluto_prefs_v2') || 'null');
    if (saved && typeof saved === 'object') {
      return {
        defaultLayout: ['auto', 'horizontal', 'vertical'].includes(saved.defaultLayout)
          ? saved.defaultLayout
          : 'auto',
        fontScale: ['compact', 'normal', 'large'].includes(saved.fontScale) ? saved.fontScale : 'normal',
      };
    }
  } catch {}
  return { defaultLayout: 'auto', fontScale: 'normal' };
}

export function savePrefs(patch) {
  Object.assign(state.prefs, patch);
  try {
    localStorage.setItem('pluto_prefs_v2', JSON.stringify(state.prefs));
  } catch {}
  document.documentElement.dataset.fontScale = state.prefs.fontScale;
}

export const state = {
  papers: [],
  paperId: '',
  paper: null,
  cards: [],
  figures: [],
  materials: [],
  review: {
    annoMode: 'full',
    sectionNotes: {},
    cardNotes: {},
    inlineAnnos: [],
    figureAnnos: [],
    cardChats: {},
    sectionChats: {},
  },
  library: {
    entries: [],
    meta: {},
    rawBib: '',
  },
  prefs: loadPrefs(),

  // Workbench navigation
  workspace: 'paper', // 'paper' | 'versions' | 'library' | 'materials'
  paperMode: 'cards', // 'cards' | 'doc'
  sidebarCollapsed: false,
  sidebarTagsExpanded: true,
  mobileSidebarOpen: false,
  rightRailOpen: true,
  showMoreMenu: false,

  // Deck / reading state
  langMode: 'both', // 'zh' | 'both' | 'en'
  activeSectionId: 'abstract', // section id or 'all'
  tagFilter: 'ALL', // 'ALL' or tag name
  activeCardId: null,
  composingCardId: null,
  composeDrafts: {},
  pendingTranslateInfo: null,
  aiConfigured: false,
  tagPopoverCardId: null,
  tagPopoverFigureId: null,
  activeFigureDrawId: null,
  lastSwipeDir: 0,
  showDeckIndex: false,

  // Right rail state
  expandedRelIds: new Set(),
  expandedRefKeys: new Set(),
  showLinkPicker: false,
  showCitePicker: false,

  // Library UI state
  libSearch: '',
  libCategory: 'ALL',
  libOnlyCited: false,
  libSelectedKey: null,
  libEditorMode: 'form',
  libCiteStyle: 'apa',

  // Materials UI state
  matSearch: '',
  matTypeFilter: 'ALL', // 'ALL' | 'image' | 'data' | 'note' | 'other'
  matSelectedId: null,

  // Typeset UI state
  typeset: null,
  typesetLastResult: null,

  // Dev Agent Mode (persisted across reloads & server restarts)
  devMode: (() => {
    try {
      return localStorage.getItem('pluto_dev_mode') === '1';
    } catch {
      return false;
    }
  })(),
  devDrawerOpen: (() => {
    try {
      return localStorage.getItem('pluto_dev_drawer') !== '0';
    } catch {
      return true;
    }
  })(),
  devCaptureActive: false,
};

let onRender = () => {};
export function registerRenderer(fn) {
  onRender = fn;
}
export function triggerRender() {
  syncHash();
  onRender();
}

export function getAllTags() {
  const reg = state.paper?.tagRegistry || {};
  const hidden = new Set(Array.isArray(reg.hiddenPresets) ? reg.hiddenPresets : []);
  const custom = Array.isArray(reg.custom) ? reg.custom : [];
  const seen = new Set();
  const out = [];

  for (const p of PRESET_TAGS) {
    if (hidden.has(p.name)) continue;
    seen.add(p.name);
    out.push({ name: p.name, tone: p.tone });
  }
  for (const name of custom) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, tone: getTagTone(name) });
  }
  for (const c of state.cards) {
    for (const t of c.tags || []) {
      if (!seen.has(t)) {
        seen.add(t);
        out.push({ name: t, tone: getTagTone(t) });
      }
    }
  }
  for (const f of state.figures || []) {
    for (const t of f.tags || []) {
      if (!seen.has(t)) {
        seen.add(t);
        out.push({ name: t, tone: getTagTone(t) });
      }
    }
  }
  for (const m of state.materials || []) {
    for (const t of m.tags || []) {
      if (!seen.has(t)) {
        seen.add(t);
        out.push({ name: t, tone: getTagTone(t) });
      }
    }
  }
  return out;
}

export function getTagUsageCounts() {
  const counts = new Map();
  for (const c of state.cards) {
    for (const t of c.tags || []) {
      counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  return counts;
}

export function getUsedTags(pool = state.cards) {
  const counts = new Map();
  for (const c of pool) {
    for (const t of c.tags || []) {
      counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  return Array.from(counts.entries()).map(([name, count]) => ({
    name,
    count,
    tone: getTagTone(name),
  }));
}

export function isWideCardContent(card) {
  if (!card) return false;
  if (card.kind === 'table') return true;
  const combined = `${card.zh || ''}\n${card.en || ''}`;
  if (/<table\b|class="[^"]*booktabs|class="[^"]*overflow-x-auto/i.test(combined)) {
    return true;
  }
  // Check wide display math blocks (> 66 visible characters)
  const mathMatches = combined.matchAll(/<div class="math-block"[^>]*>([\s\S]*?)<\/div>/gi);
  for (const m of mathMatches) {
    const plain = m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (plain.length > 66) return true;
  }
  return false;
}

export function shouldStackCardVertically(card) {
  if (!card) return false;
  if (card.layout === 'vertical') return true;
  if (card.layout === 'horizontal') return false;
  if (state.prefs.defaultLayout === 'vertical') return true;
  if (state.prefs.defaultLayout === 'horizontal') return false;
  return isWideCardContent(card);
}

export function getSectionById(id) {
  return (state.paper?.sections || []).find(s => s.id === id) || null;
}

export function getCardById(id) {
  return state.cards.find(c => c.id === id) || null;
}

export function getVisibleCards() {
  let list =
    state.activeSectionId === 'all'
      ? state.cards
      : state.cards.filter(c => c.sectionId === state.activeSectionId);
  if (state.tagFilter !== 'ALL') {
    list = list.filter(c => (c.tags || []).includes(state.tagFilter));
  }
  return list;
}

export function getAllCardAnnotations(cardId) {
  return (state.review.inlineAnnos || []).filter(a => a.cardId === cardId);
}

export function getSectionAnnotations(secId) {
  return (state.review.inlineAnnos || []).filter(a => a.secId === secId);
}

export function getTotalNoteCount() {
  const secCount = Object.keys(state.review.sectionNotes || {}).length;
  const cardCount = Object.keys(state.review.cardNotes || {}).length;
  const inlineCount = (state.review.inlineAnnos || []).length;
  const figCount = (state.review.figureAnnos || []).length;
  return secCount + cardCount + inlineCount + figCount;
}

export function getFiguresForCard(card) {
  if (!card || card.kind === 'figure') return [];
  const figIds = new Set(Array.isArray(card.figures) ? card.figures : []);
  const text = `${card.zh || ''}\n${card.en || ''}`
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ');
  for (const fig of state.figures || []) {
    const n = fig.number;
    const re = new RegExp(`(?:图\\s*${n}(?![0-9])|Fig\\.?\\s*${n}(?![0-9])|Figure\\s*${n}(?![0-9]))`, 'i');
    if (re.test(text)) figIds.add(fig.id);
  }
  return (state.figures || [])
    .filter(f => figIds.has(f.id))
    .sort((a, b) => (a.number || 0) - (b.number || 0));
}

export function syncHash() {
  try {
    let hash = '#cards';
    if (state.workspace === 'library') {
      hash = state.libSelectedKey ? `#library/${state.libSelectedKey}` : '#library';
    } else if (state.workspace === 'versions') {
      hash = '#versions';
    } else if (state.workspace === 'materials') {
      hash = state.matSelectedId ? `#materials/${state.matSelectedId}` : '#materials';
    } else if (state.workspace === 'typeset') {
      hash = '#typeset';
    } else if (state.paperMode === 'doc') {
      hash =
        state.activeSectionId && state.activeSectionId !== 'all'
          ? `#doc/${state.activeSectionId}`
          : '#doc';
    } else if (state.activeCardId) {
      hash = `#cards/${state.activeCardId}`;
    }
    if (window.location.hash !== hash) {
      history.replaceState(null, '', hash);
    }
  } catch {}
}

export function applyInitialHash() {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) return;
  const [view, arg] = raw.split('/');
  if (view === 'library') {
    state.workspace = 'library';
    if (arg) state.libSelectedKey = arg;
  } else if (view === 'versions') {
    state.workspace = 'versions';
  } else if (view === 'materials') {
    state.workspace = 'materials';
    if (arg) state.matSelectedId = arg;
  } else if (view === 'typeset') {
    state.workspace = 'typeset';
  } else if (view === 'doc') {
    state.workspace = 'paper';
    state.paperMode = 'doc';
    if (arg && getSectionById(arg)) state.activeSectionId = arg;
  } else if (view === 'cards') {
    state.workspace = 'paper';
    state.paperMode = 'cards';
    if (arg && getCardById(arg)) {
      state.activeCardId = arg;
      state.activeSectionId = getCardById(arg).sectionId;
    }
  }
}

let reviewSaveTimer = null;
export function persistReviewDebounced() {
  updateSidebarBadges();
  clearTimeout(reviewSaveTimer);
  reviewSaveTimer = setTimeout(async () => {
    try {
      await api.saveReview(state.paperId, state.review);
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  }, 260);
}

export async function persistReviewNow() {
  updateSidebarBadges();
  clearTimeout(reviewSaveTimer);
  try {
    await api.saveReview(state.paperId, state.review);
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  }
}

export function updateSidebarBadges() {
  const noteEl = document.getElementById('noteCount');
  if (noteEl) noteEl.textContent = String(getTotalNoteCount());
  const libEl = document.getElementById('libCount');
  if (libEl) libEl.textContent = String(state.library.entries.length);
  const verEl = document.getElementById('verCount');
  if (verEl) {
    const editedCards = state.cards.filter(c => (c.version || 1) > 1).length;
    const editedSecs = (state.paper?.sections || []).filter(s => (s.version || 1) > 1).length;
    verEl.textContent = String(editedCards + editedSecs);
  }
  const matEl = document.getElementById('matCount');
  if (matEl) matEl.textContent = String((state.materials || []).length);
}

export async function switchPaper(paperId) {
  try {
    const data = await api.getPaper(paperId);
    state.paperId = paperId;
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
    if (!Array.isArray(state.review.figureAnnos)) state.review.figureAnnos = [];
    if (!state.review.cardChats) state.review.cardChats = {};
    if (!state.review.sectionChats) state.review.sectionChats = {};
    state.workspace = 'paper';
    state.tagFilter = 'ALL';
    state.composingCardId = null;
    state.pendingTranslateInfo = null;
    state.tagPopoverCardId = null;
    state.tagPopoverFigureId = null;
    state.activeFigureDrawId = null;
    state.expandedRelIds = new Set();
    state.expandedRefKeys = new Set();
    state.activeSectionId = state.paper.sections?.[0]?.id || state.cards[0]?.sectionId || 'all';
    state.activeCardId =
      state.cards.find(c => c.sectionId === state.activeSectionId)?.id || state.cards[0]?.id || null;
    state.matSelectedId = state.materials[0]?.id || null;
    state.mobileSidebarOpen = false;
    state.papers = await api.getPapers();
    triggerRender();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    showToast(`切换论文失败：${err.message}`);
  }
}

export function jumpToCard(cardId) {
  const card = getCardById(cardId);
  if (!card) return;
  state.workspace = 'paper';
  state.paperMode = 'cards';
  state.activeSectionId = card.sectionId;
  if (state.tagFilter !== 'ALL' && !(card.tags || []).includes(state.tagFilter)) {
    state.tagFilter = 'ALL';
  }
  state.activeCardId = card.id;
  state.composingCardId = null;
  state.pendingTranslateInfo = null;
  state.tagPopoverCardId = null;
  state.tagPopoverFigureId = null;
  state.activeFigureDrawId = null;
  state.showLinkPicker = false;
  state.showCitePicker = false;
  state.lastSwipeDir = 0;
  state.showDeckIndex = false;
  state.mobileSidebarOpen = false;
  triggerRender();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function jumpToLibraryEntry(key) {
  state.workspace = 'library';
  state.libSelectedKey = key;
  state.mobileSidebarOpen = false;
  triggerRender();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export function buildCardBacklinkMap() {
  const map = new Map();
  for (const c of state.cards) {
    for (const key of c.citations || []) {
      if (!map.has(key)) map.set(key, []);
      if (!map.get(key).includes(c.id)) {
        map.get(key).push(c.id);
      }
    }
  }
  return map;
}
