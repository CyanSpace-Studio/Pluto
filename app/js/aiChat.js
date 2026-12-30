/**
 * Pluto AI Review Chat & Parallel Worktree Candidate Engine UI.
 * - Replaces static Review Notes & Section Notes with contextual Pluto AI chat
 * - Auto-injects all inline highlight marks (with or without comments), figure boxes, & refs
 * - Handles targeted single-annotation fixes (`修改 [Pluto]`) and holistic multi-annotation synthesis
 * - Displays parallel Worktree candidate revisions side-by-side via switchable tabs with 1-click Adopt
 */
import { api } from './api.js';
import {
  state,
  getCardById,
  getSectionById,
  getAllCardAnnotations,
  getSectionAnnotations,
  getFiguresForCard,
  persistReviewNow,
  triggerRender,
} from './state.js';
import { escHtml, copyText, showToast } from './utils.js';
import { icon, PLUTO_MINI_SVG } from './icons.js';
import { mdToHtml, detectLanguage } from './markdown.js';
import { deleteInlineAnno, focusAnnoHighlight, openAnnoEditorForExisting } from './annotations.js';
import { bindAutoGrow } from './wysiwyg.js';
import { openSettingsModal } from './settingsModal.js';

const pendingAiKeys = new Set();
const selectedVariantMap = new Map(); // `${scope}:${targetId}:${msgIdx}` -> variantIdx
let globalFixListenerBound = false;

function getThread(scope, targetId) {
  if (scope === 'section') {
    if (!state.review.sectionChats) state.review.sectionChats = {};
    return Array.isArray(state.review.sectionChats[targetId]) ? state.review.sectionChats[targetId] : [];
  }
  if (!state.review.cardChats) state.review.cardChats = {};
  return Array.isArray(state.review.cardChats[targetId]) ? state.review.cardChats[targetId] : [];
}

function setThread(scope, targetId, list) {
  if (scope === 'section') {
    if (!state.review.sectionChats) state.review.sectionChats = {};
    state.review.sectionChats[targetId] = list;
  } else {
    if (!state.review.cardChats) state.review.cardChats = {};
    state.review.cardChats[targetId] = list;
  }
}

function getContextSummary(scope, targetId) {
  if (scope === 'card') {
    const card = getCardById(targetId);
    const annos = getAllCardAnnotations(targetId);
    const figs = getFiguresForCard(card);
    const figIds = new Set(figs.map(f => f.id));
    const figAnnos = (state.review.figureAnnos || []).filter(fa => figIds.has(fa.figureId));
    const citeCount = (card?.citations || []).length;
    const relCount = (card?.relatedCards || []).length;
    return { annos, figAnnos, citeCount, relCount };
  }
  const sec = getSectionById(targetId);
  const annos = getSectionAnnotations(targetId);
  const secCards = state.cards.filter(c => c.sectionId === targetId && c.kind !== 'figure');
  const figIds = new Set();
  if (sec?.figureAfter) figIds.add(`fig-${sec.figureAfter}`);
  for (const c of secCards) {
    for (const f of getFiguresForCard(c)) figIds.add(f.id);
  }
  const figAnnos = (state.review.figureAnnos || []).filter(fa => figIds.has(fa.figureId));
  return { annos, figAnnos, cardCount: secCards.length };
}

export async function runParallelAiFix({ scope, targetId, mode = 'holistic', annotation = null, instruction = '' }) {
  const key = `${scope}:${targetId}`;
  if (pendingAiKeys.has(key)) return;
  pendingAiKeys.add(key);

  const cur = [...getThread(scope, targetId)];
  const userLabel =
    mode === 'single_anno' && annotation
      ? annotation.quote
        ? `【专项修改】「${annotation.quote.slice(0, 60)}${annotation.quote.length > 60 ? '...' : ''}」${
            annotation.comment ? ` -> ${annotation.comment}` : '（无评语，自动优化）'
          }`
        : `【专项修改】图片框选 [${annotation.figureId || 'figure'}]${
            annotation.comment ? ` -> ${annotation.comment}` : '（自动完善相关描述）'
          }`
      : `【综合修订】${instruction || '统筹全部批注与上下文，生成完整顺畅的修订方案'}`;

  cur.push({ role: 'user', content: userLabel });
  setThread(scope, targetId, cur);
  await persistReviewNow();
  triggerRender();

  setTimeout(() => {
    const panel = document.querySelector(`.ai-chat-panel[data-ai-chat-scope="${scope}"][data-ai-chat-id="${targetId}"]`);
    panel?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, 40);

  try {
    const requestedTargetLang =
      state.langMode === 'both'
        ? 'both'
        : state.langMode === 'en'
          ? 'en'
          : 'zh';
    const res = await api.aiFix(state.paperId, {
      scope,
      targetId,
      mode,
      annotation,
      instruction,
      targetLang: requestedTargetLang,
    });
    const latest = [...getThread(scope, targetId)];
    if (res.ok && Array.isArray(res.variants) && res.variants.length) {
      latest.push({
        role: 'assistant',
        kind: 'worktree_variants',
        mode: res.mode,
        targetLang: res.targetLang || 'zh',
        worktreeEnabled: Boolean(res.worktreeEnabled),
        usedGitWorktree: Boolean(res.usedGitWorktree),
        variants: res.variants,
        content: res.variants[0].content,
      });
    } else {
      const hint = res.unconfigured
        ? `当前尚未配置可用 AI 引擎（并行 Worktree 已设为 ${res.worktreeEnabled ? `开启，上限 ${res.branchCount} 个方案` : '关闭'}）。请前往「设置 -> AI 配置」使用本机 CLI 探测、OAuth 登录或 API Key，或复制下方完整上下文提示词。`
        : `并行修订失败：${res.error || '未知错误'}。你可以检查设置，或复制完整提示词使用。`;
      latest.push({
        role: 'assistant',
        content: hint,
        fallbackPrompt: res.fallbackPrompt || '',
      });
    }
    setThread(scope, targetId, latest);
    await persistReviewNow();
  } catch (err) {
    const latest = [...getThread(scope, targetId)];
    latest.push({ role: 'assistant', content: `修订请求失败：${err.message}` });
    setThread(scope, targetId, latest);
    await persistReviewNow();
  } finally {
    pendingAiKeys.delete(key);
    triggerRender();
  }
}

function ensureGlobalFixListener() {
  if (globalFixListenerBound) return;
  globalFixListenerBound = true;
  window.addEventListener('pluto:ai-fix-anno', e => {
    const { scope, targetId, annotation } = e.detail || {};
    if (!scope || !targetId || !annotation) return;
    runParallelAiFix({ scope, targetId, mode: 'single_anno', annotation });
  });
}

function isBilingualVariant(v) {
  return Boolean(v && typeof v.zh === 'string' && v.zh.trim() && typeof v.en === 'string' && v.en.trim());
}

function estimateVisualLength(text) {
  const plain = String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let score = 0;
  for (const ch of plain) {
    score += ch.charCodeAt(0) > 127 ? 2 : 1;
  }
  return score;
}

function estimateVariantScore(v) {
  if (isBilingualVariant(v)) {
    return estimateVisualLength(v.zh) + estimateVisualLength(v.en);
  }
  return estimateVisualLength(v?.content || v?.zh || v?.en || '');
}

function shouldRenderVariantsSideBySide(variants) {
  if (!Array.isArray(variants) || variants.length < 2 || variants.length > 3) return false;
  const hasHeavyBlock = variants.some(v =>
    /<table|^\|.*\|$|```/m.test(String(v.content || `${v.zh || ''}\n${v.en || ''}`))
  );
  if (hasHeavyBlock) return false;
  const maxScore = Math.max(...variants.map(estimateVariantScore));
  // Compact variants display side-by-side; longer academic paragraphs stay in tabbed view
  const threshold = variants.length === 2 ? 260 : 190;
  return maxScore <= threshold;
}

function renderVariantBodyHtml(v, compact = false) {
  if (isBilingualVariant(v)) {
    const zhHtml = mdToHtml(v.zh) || `<p>${escHtml(v.zh)}</p>`;
    const enHtml = mdToHtml(v.en) || `<p>${escHtml(v.en)}</p>`;
    if (compact) {
      return `
        <div class="wt-col-bilingual">
          <div class="wt-bi-block"><span class="wt-bi-tag">中</span><div class="prose-body paper-serif">${zhHtml}</div></div>
          <div class="wt-bi-block"><span class="wt-bi-tag">EN</span><div class="prose-body paper-serif">${enHtml}</div></div>
        </div>
      `;
    }
    return `
      <div class="wt-bilingual-preview">
        <div class="wt-bi-pane">
          <span class="wt-bi-tag">中</span>
          <div class="prose-body paper-serif">${zhHtml}</div>
        </div>
        <div class="wt-bi-pane">
          <span class="wt-bi-tag">EN</span>
          <div class="prose-body paper-serif">${enHtml}</div>
        </div>
      </div>
    `;
  }
  const raw = v.content || v.zh || v.en || '';
  return mdToHtml(raw) || `<p>${escHtml(raw)}</p>`;
}

function renderVariantsBubbleHtml(m, scope, targetId, msgIdx) {
  const variants = Array.isArray(m.variants) ? m.variants : [];
  if (!variants.length) return '';

  // Compact multi-variant side-by-side view
  if (shouldRenderVariantsSideBySide(variants)) {
    const colsHtml = variants
      .map((v, i) => {
        const title = (v.title || v.strategy || '').trim();
        const bodyHtml = renderVariantBodyHtml(v, true);
        return `
          <div class="wt-compare-col">
            <div class="wt-col-hdr">
              <span class="wt-col-idx">方案 ${i + 1}</span>
              ${title ? `<span class="wt-col-title">${escHtml(title)}</span>` : ''}
            </div>
            ${v.summary && v.summary !== title ? `<div class="wt-col-summary">${escHtml(v.summary)}</div>` : ''}
            <div class="wt-col-body ${isBilingualVariant(v) ? '' : 'prose-body paper-serif'}">${bodyHtml}</div>
            <div class="wt-col-actions">
              <button type="button" class="mini-link-btn" data-wt-copy="${msgIdx}" data-wt-idx="${i}">复制</button>
              ${
                scope === 'card'
                  ? `<button type="button" class="btn-primary-sm" data-wt-adopt="${msgIdx}" data-wt-idx="${i}">采纳此方案</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="ai-msg is-assistant">
        <div class="ai-msg-bubble wt-card-bubble">
          <div class="wt-card-hdr">
            <span class="wt-badge">${icon('gitBranch', 12)} <span>Worktree</span></span>
          </div>
          <div class="wt-compare-grid cols-${variants.length}">${colsHtml}</div>
        </div>
      </div>
    `;
  }

  // Standard tabbed view for longer content (or single-variant direct view)
  const mapKey = `${scope}:${targetId}:${msgIdx}`;
  const activeIdx = Math.min(selectedVariantMap.get(mapKey) || 0, variants.length - 1);
  const chosen = variants[activeIdx];
  const chosenTitle = (chosen.title || chosen.strategy || '').trim();

  const tabsHtml =
    variants.length > 1
      ? `<div class="wt-tabs">
          ${variants
            .map((v, i) => {
              const label = (v.title || v.strategy || '').trim();
              return `
            <button type="button" class="wt-tab ${i === activeIdx ? 'active' : ''}" data-wt-pick="${msgIdx}" data-wt-idx="${i}">
              <span>方案 ${i + 1}${label ? ` ${escHtml(label)}` : ''}</span>
            </button>`;
            })
            .join('')}
        </div>`
      : '';

  const previewHtml = renderVariantBodyHtml(chosen, false);

  return `
    <div class="ai-msg is-assistant">
      <div class="ai-msg-bubble wt-card-bubble">
        <div class="wt-card-hdr">
          <span class="wt-badge">${icon('gitBranch', 12)} <span>Worktree</span></span>
          <span class="subtitle-meta">${escHtml(chosen.summary || chosenTitle)}</span>
        </div>
        ${tabsHtml}
        <div class="wt-preview ${isBilingualVariant(chosen) ? 'is-bilingual' : 'prose-body paper-serif'}">${previewHtml}</div>
        <div class="ai-msg-actions">
          <button type="button" class="mini-link-btn" data-wt-copy="${msgIdx}" data-wt-idx="${activeIdx}">复制方案</button>
          ${
            scope === 'card'
              ? `<button type="button" class="btn-primary-sm" data-wt-adopt="${msgIdx}" data-wt-idx="${activeIdx}">${
                  isBilingualVariant(chosen) ? '同步采纳双语方案' : '采纳此方案'
                }</button>`
              : ''
          }
        </div>
      </div>
    </div>
  `;
}

export function renderAiChatPanelHtml({ scope, targetId, showAnnos = true }) {
  ensureGlobalFixListener();
  const isEn = state.langMode === 'en';
  const ctx = getContextSummary(scope, targetId);
  const thread = getThread(scope, targetId);
  const isBusy = pendingAiKeys.has(`${scope}:${targetId}`);

  const annoListHtml =
    showAnnos && ctx.annos.length
      ? `<div class="anno-list">${ctx.annos
        .map(
          a => `
        <div class="anno-card anno-color-${escHtml(a.color || 'amber')}" data-anno-card="${a.id}" data-focus-anno="${a.id}">
          <div class="anno-card-row">
            <div style="min-width:0;flex:1;">
              <div class="anno-card-quote">${scope === 'section' && a.cardId ? `[${escHtml(a.cardId)}] ` : ''}「${escHtml(
            a.quote.length > 90 ? a.quote.slice(0, 90) + '...' : a.quote
          )}」</div>
              <div class="anno-card-comment">${a.comment ? escHtml(a.comment) : '<span class="subtitle-meta">仅高亮标记（可点右侧按钮直接让 AI 修改）</span>'}</div>
            </div>
            <div style="display:flex;align-items:center;gap:0.25rem;">
              <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-fix-inline-anno="${a.id}" title="发送给 Pluto AI 专项修复">${PLUTO_MINI_SVG}</button>
              <button type="button" class="icon-close" data-del-anno="${a.id}" title="删除标注">${icon('x', 13)}</button>
            </div>
          </div>
        </div>`
        )
        .join('')}</div>`
    : '';

  const messagesHtml = thread.length
    ? `<div class="ai-chat-messages" data-ai-thread="${escHtml(scope)}:${escHtml(targetId)}">
        ${thread
          .map((m, idx) => {
            if (m.role === 'user') {
              return `<div class="ai-msg is-user"><div class="ai-msg-bubble">${escHtml(m.content)}</div></div>`;
            }
            if (m.kind === 'worktree_variants' && Array.isArray(m.variants) && m.variants.length) {
              return renderVariantsBubbleHtml(m, scope, targetId, idx);
            }
            const rendered = mdToHtml(m.content) || `<p>${escHtml(m.content)}</p>`;
            const fallbackBtns = m.fallbackPrompt
              ? `<button type="button" class="mini-link-btn" data-ai-open-settings="1">配置 AI</button>
                 <button type="button" class="mini-link-btn" data-ai-copy-fallback="${idx}">复制完整提示词</button>`
              : '';
            const applyBtn =
              scope === 'card' && !m.fallbackPrompt
                ? `<button type="button" class="mini-link-btn" data-ai-apply="${idx}">应用到正文</button>`
                : '';
            return `
              <div class="ai-msg is-assistant">
                <div class="ai-msg-bubble prose-body">
                  ${rendered}
                  <div class="ai-msg-actions">
                    <button type="button" class="mini-link-btn" data-ai-copy-msg="${idx}">复制</button>
                    ${applyBtn}
                    ${fallbackBtns}
                  </div>
                </div>
              </div>
            `;
          })
          .join('')}
        ${isBusy ? `<div class="ai-msg is-assistant"><div class="ai-msg-bubble ai-thinking">Pluto AI 正在并行生成修订方案...</div></div>` : ''}
      </div>`
    : isBusy
      ? `<div class="ai-chat-messages"><div class="ai-msg is-assistant"><div class="ai-msg-bubble ai-thinking">Pluto AI 正在并行生成修订方案...</div></div></div>`
      : '';

  const quickChips =
    scope === 'card'
      ? ['按全部标注综合改写', '学术润色', '核对双语一致', '检查论证漏洞']
      : ['综合本节全部批注修订', '审阅本节逻辑连贯性', '提炼本节修改清单'];

  const headerQuickHtml = !thread.length
    ? `<div class="ai-quick-row">
        ${quickChips
          .map(
            q =>
              `<button type="button" class="ai-quick-chip" data-ai-quick="${escHtml(q)}">${escHtml(q)}</button>`
          )
          .join('')}
      </div>`
    : '';

  return `
    <div class="ai-chat-panel" data-ai-chat-scope="${escHtml(scope)}" data-ai-chat-id="${escHtml(targetId)}">
      <div class="ai-chat-hdr">
        <div class="ai-chat-title">
          ${PLUTO_MINI_SVG}
          <span>Pluto AI</span>
          ${headerQuickHtml}
        </div>
        ${
          thread.length
            ? `<div style="display:flex;align-items:center;gap:0.35rem;">
                <button type="button" class="mini-link-btn" data-ai-clear="1">清空</button>
              </div>`
            : ''
        }
      </div>

      ${annoListHtml}
      ${messagesHtml}

      <div class="ai-composer-row">
        <textarea class="ai-chat-input" rows="1" data-ai-input="1" placeholder="${
          isEn
            ? 'Ask Pluto AI or write overall revision instructions (Enter to send)...'
            : '输入总体意见或向 Pluto AI 提问，批注已自动注入（Enter 发送）...'
        }"></textarea>
        <button type="button" class="btn-primary-sm ai-send-btn" data-ai-send="1" title="发送" ${isBusy ? 'disabled' : ''}>
          ${icon('send', 13)}
        </button>
      </div>
    </div>
  `;
}

export function bindAiChatPanels(root) {
  if (!root) return;
  ensureGlobalFixListener();

  root.querySelectorAll('.ai-chat-panel').forEach(panel => {
    const scope = panel.dataset.aiChatScope;
    const targetId = panel.dataset.aiChatId;
    const input = panel.querySelector('[data-ai-input]');
    const sendBtn = panel.querySelector('[data-ai-send]');

    bindAutoGrow(input, 38, 180);

    // Inline annotation interactions inside panel
    panel.querySelectorAll('[data-focus-anno]').forEach(el => {
      el.addEventListener('click', e => {
        if (e.target.closest('[data-del-anno], [data-fix-inline-anno]')) return;
        const annoId = el.dataset.focusAnno;
        focusAnnoHighlight(annoId);
        setTimeout(() => openAnnoEditorForExisting(annoId), 160);
      });
    });
    panel.querySelectorAll('[data-del-anno]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        deleteInlineAnno(btn.dataset.delAnno);
      });
    });
    panel.querySelectorAll('[data-fix-inline-anno]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const a = (state.review.inlineAnnos || []).find(item => item.id === btn.dataset.fixInlineAnno);
        if (a) runParallelAiFix({ scope, targetId, mode: 'single_anno', annotation: a });
      });
    });

    // Holistic multi-annotation + overall instruction parallel worktree revision
    panel.querySelector('[data-ai-holistic]')?.addEventListener('click', () => {
      const instruction = (input?.value || '').trim();
      if (input) input.value = '';
      runParallelAiFix({ scope, targetId, mode: 'holistic', instruction });
    });

    // Candidate worktree variant tab switching, copy, and adopt
    panel.querySelectorAll('[data-wt-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const msgIdx = Number(btn.dataset.wtPick);
        const vIdx = Number(btn.dataset.wtIdx);
        selectedVariantMap.set(`${scope}:${targetId}:${msgIdx}`, vIdx);
        triggerRender();
      });
    });
    panel.querySelectorAll('[data-wt-copy]').forEach(btn => {
      btn.addEventListener('click', () => {
        const m = getThread(scope, targetId)[Number(btn.dataset.wtCopy)];
        const v = m?.variants?.[Number(btn.dataset.wtIdx)];
        if (!v) return;
        const copyPayload = isBilingualVariant(v) ? `【中文】\n${v.zh}\n\n【English】\n${v.en}` : v.content;
        const label = v.title || v.strategy || '';
        copyText(copyPayload, `已复制方案 ${Number(btn.dataset.wtIdx) + 1}${label ? ` (${label})` : ''}`);
      });
    });
    panel.querySelectorAll('[data-wt-adopt]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (scope !== 'card') return;
        const m = getThread(scope, targetId)[Number(btn.dataset.wtAdopt)];
        const v = m?.variants?.[Number(btn.dataset.wtIdx)];
        const card = getCardById(targetId);
        if (!v || !card) return;
        const label = v.title || v.strategy || `方案 ${Number(btn.dataset.wtIdx) + 1}`;
        try {
          let patch;
          let toastMsg;
          if (isBilingualVariant(v)) {
            patch = { zh: mdToHtml(v.zh), en: mdToHtml(v.en) };
            toastMsg = `已采纳「${label}」并同步更新中英文正文（可随时从版本历史恢复）`;
          } else {
            const lang =
              m.targetLang === 'en' || m.targetLang === 'zh'
                ? m.targetLang
                : detectLanguage(v.content || v.zh || v.en || '');
            patch = { [lang]: mdToHtml(v.content || v[lang] || '') };
            toastMsg = `已采纳「${label}」并写入卡片${lang === 'en' ? '英文' : '中文'}正文（可随时从版本历史恢复）`;
          }
          const updated = await api.updateCard(state.paperId, card.id, patch);
          Object.assign(card, updated);
          triggerRender();
          showToast(toastMsg);
        } catch (err) {
          showToast(`采纳失败：${err.message}`);
        }
      });
    });

    const sendMessage = async text => {
      const msg = String(text || '').trim();
      const key = `${scope}:${targetId}`;
      if (!msg || pendingAiKeys.has(key)) return;
      // Quick holistic chips route directly into parallel Worktree revision engine
      if (msg === '按全部标注综合改写' || msg === '综合本节全部批注修订') {
        runParallelAiFix({ scope, targetId, mode: 'holistic', instruction: msg });
        return;
      }

      pendingAiKeys.add(key);
      const cur = [...getThread(scope, targetId)];
      const historyForApi = cur
        .filter(m => !m.fallbackPrompt && m.kind !== 'worktree_variants')
        .map(m => ({ role: m.role, content: m.content }));
      cur.push({ role: 'user', content: msg });
      setThread(scope, targetId, cur);
      if (input) input.value = '';
      if (sendBtn) sendBtn.disabled = true;
      await persistReviewNow();
      triggerRender();

      try {
        const res = await api.aiChat(state.paperId, {
          scope,
          targetId,
          message: msg,
          history: historyForApi,
          langMode: state.langMode || 'both',
        });
        const latest = [...getThread(scope, targetId)];
        if (res.ok) {
          latest.push({ role: 'assistant', content: res.reply });
        } else {
          const hint = res.unconfigured
            ? '当前尚未配置可用 AI 引擎。你可以在「设置 -> AI 配置」中探测本机 CLI、使用 OAuth 登录或填入 API Key，或点击下方按钮复制已自动组装好正文与全部批注的完整提示词。'
            : `AI 调用失败：${res.error || '未知错误'}。你可以检查设置，或复制完整提示词使用。`;
          latest.push({
            role: 'assistant',
            content: hint,
            fallbackPrompt: res.fallbackPrompt || '',
          });
        }
        setThread(scope, targetId, latest);
        await persistReviewNow();
      } catch (err) {
        const latest = [...getThread(scope, targetId)];
        latest.push({ role: 'assistant', content: `请求失败：${err.message}` });
        setThread(scope, targetId, latest);
        await persistReviewNow();
      } finally {
        pendingAiKeys.delete(key);
        triggerRender();
      }
    };

    sendBtn?.addEventListener('click', () => sendMessage(input?.value));
    input?.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage(input.value);
      }
    });

    panel.querySelectorAll('[data-ai-quick]').forEach(chip => {
      chip.addEventListener('click', () => sendMessage(chip.dataset.aiQuick));
    });

    panel.querySelector('[data-ai-clear]')?.addEventListener('click', async () => {
      setThread(scope, targetId, []);
      await persistReviewNow();
      triggerRender();
    });

    panel.querySelectorAll('[data-ai-open-settings]').forEach(btn => {
      btn.addEventListener('click', () => openSettingsModal('ai'));
    });

    panel.querySelectorAll('[data-ai-copy-msg]').forEach(btn => {
      btn.addEventListener('click', () => {
        const m = getThread(scope, targetId)[Number(btn.dataset.aiCopyMsg)];
        if (m) copyText(m.content, '已复制回复');
      });
    });

    panel.querySelectorAll('[data-ai-copy-fallback]').forEach(btn => {
      btn.addEventListener('click', () => {
        const m = getThread(scope, targetId)[Number(btn.dataset.aiCopyFallback)];
        if (m?.fallbackPrompt) copyText(m.fallbackPrompt, '已复制含批注上下文的完整提示词');
      });
    });

    panel.querySelectorAll('[data-ai-apply]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (scope !== 'card') return;
        const m = getThread(scope, targetId)[Number(btn.dataset.aiApply)];
        const card = getCardById(targetId);
        if (!m || !card) return;
        const cleanMd = m.content.replace(/^```(?:markdown|md)?\s*/i, '').replace(/```\s*$/, '').trim();
        const zhBlock = cleanMd.match(/【中文】\s*([\s\S]*?)(?=【English】|$)/i);
        const enBlock = cleanMd.match(/【English】\s*([\s\S]*)$/i);

        let patch;
        let confirmText;
        let toastText;
        if (state.langMode === 'both' && zhBlock && enBlock && zhBlock[1].trim() && enBlock[1].trim()) {
          patch = { zh: mdToHtml(zhBlock[1].trim()), en: mdToHtml(enBlock[1].trim()) };
          confirmText = `确认将此双语回复同步替换卡片 ${card.id} 的中英文正文？（可随时在版本历史中切回）`;
          toastText = '已同步应用到卡片中英文正文';
        } else {
          const lang = state.langMode === 'en' || state.langMode === 'zh' ? state.langMode : detectLanguage(cleanMd);
          const bodyMd =
            lang === 'zh' && zhBlock && zhBlock[1].trim()
              ? zhBlock[1].trim()
              : lang === 'en' && enBlock && enBlock[1].trim()
                ? enBlock[1].trim()
                : cleanMd;
          patch = { [lang]: mdToHtml(bodyMd) };
          confirmText = `确认将此回复替换卡片 ${card.id} 的${lang === 'zh' ? '中文' : 'English'}正文？（可随时在版本历史中切回）`;
          toastText = `已应用到卡片${lang === 'zh' ? '中文' : 'English'}正文`;
        }
        if (!confirm(confirmText)) return;
        try {
          const updated = await api.updateCard(state.paperId, card.id, patch);
          Object.assign(card, updated);
          triggerRender();
          showToast(toastText);
        } catch (err) {
          showToast(`应用失败：${err.message}`);
        }
      });
    });
  });
}
