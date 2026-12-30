/**
 * Paper Typesetting Studio (`论文排版`):
 * - Single-language freeform (never forces bilingual output)
 * - MD & Word: direct full-canvas WYSIWYG editing (单栏 / 双栏 / 双页)
 * - HTML & LaTeX: Overleaf-style split code editor + render preview (单栏 / 双栏 / 双页)
 * - Built-in Pluto Typeset Agent with highlight (`划线`) + box-select (`框选`) annotations,
 *   comment-optional marking, `取消 / 暂存 / 修改 [Pluto]`, and parallel Worktree candidate adoption
 */
import { api } from './api.js';
import { state, triggerRender } from './state.js';
import { escHtml, copyText, showToast } from './utils.js';
import { icon, PLUTO_MINI_SVG } from './icons.js';
import { mdToHtml, htmlToMd } from './markdown.js';
import { renderVersionPillHtml, bindVersionPills } from './versionControl.js';
import { attachWysiwygEditor, extractCleanProseHtml, bindAutoGrow } from './wysiwyg.js';
import { openSettingsModal } from './settingsModal.js';

let tsBoxDrawActive = false;
let tsAgentOpen = true;
let tsAgentBusy = false;
let tsDragState = null;
let tsPendingBox = null;
let tsGlobalBound = false;
const tsSelectedVariant = new Map();

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('读取失败'));
    r.readAsDataURL(file);
  });
}

function sanitizeFragmentHtml(raw) {
  return String(raw || '')
    .replace(/<!DOCTYPE[^>]*>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<\/?(?:html|body)[^>]*>/gi, '')
    .trim();
}

function quickLatexPreviewHtml(tex) {
  const src = String(tex || '');
  const titleM = src.match(/\\title\{([^{}]+)\}/);
  const bodyM = src.match(/\\begin\{document\}([\s\S]*?)\\end\{document\}/);
  let body = bodyM ? bodyM[1] : src;
  body = body
    .replace(/(^|\n)%[^\n]*/g, '')
    .replace(/\\maketitle|\\appendix|\\bibliographystyle\{[^}]*\}|\\bibliography\{[^}]*\}/g, '');

  const parts = [];
  if (titleM) parts.push(`<h1 class="ts-doc-title">${escHtml(titleM[1])}</h1>`);
  body = body.replace(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/, (_, inner) => {
    parts.push(`<div class="ts-doc-abstract"><strong>Abstract.</strong> ${escHtml(inner.trim())}</div>`);
    return '';
  });

  const mdLike = body
    .replace(/\\section\*?\{([^{}]+)\}/g, '\n\n## $1\n\n')
    .replace(/\\subsection\*?\{([^{}]+)\}/g, '\n\n### $1\n\n')
    .replace(/\\textbf\{([^{}]+)\}/g, '**$1**')
    .replace(/\\textit\{([^{}]+)\}/g, '*$1*')
    .replace(/\\emph\{([^{}]+)\}/g, '*$1*')
    .replace(/\\texttt\{([^{}]+)\}/g, '`$1`')
    .replace(/\\item\s+/g, '\n- ')
    .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, '\n')
    .replace(/\\cite[a-zA-Z]*\{([^}]+)\}/g, '[$1]')
    .replace(/\\([%$&#_{}])/g, '$1');

  parts.push(mdToHtml(mdLike));
  return parts.join('\n');
}

function getLayoutClass(template) {
  if (template === 'two-col') return 'is-two-col';
  if (template === 'two-page') return 'is-two-page';
  return 'is-single';
}

function getLayoutLabel(template) {
  if (template === 'two-col') return '双栏';
  if (template === 'two-page') return '双页';
  return '单栏';
}

function buildHtmlSandboxSrcdoc(rawHtml, template) {
  const layoutCss =
    template === 'two-col'
      ? 'body { column-count: 2; column-gap: 1.5rem; } h1, .ts-doc-title { column-span: all; }'
      : template === 'two-page'
        ? 'body { column-count: 2; column-gap: 2.8rem; column-rule: 1px solid #cbd5e1; max-width: 1180px; }'
        : '';
  const hasFullDoc = /<html[\s>]/i.test(rawHtml);
  const baseStyle = `<style>
    body { margin: 0 auto; max-width: 760px; padding: 2rem 2.2rem; font-family: Georgia, "Noto Serif SC", serif; line-height: 1.7; font-size: 14.5px; color: #111827; background: #ffffff; }
    h1 { text-align: center; font-size: 1.4rem; margin: 0 0 1rem; }
    h2 { font-size: 1.12rem; border-bottom: 1px solid #cbd5e1; padding-bottom: 3px; margin-top: 1.2rem; }
    h3 { font-size: 1rem; margin-top: 0.9rem; }
    p { margin: 0 0 0.7rem; text-align: justify; }
    table { width: 100%; border-collapse: collapse; margin: 0.7rem 0; font-size: 0.85rem; }
    th, td { border-bottom: 1px solid #cbd5e1; padding: 4px 6px; text-align: left; }
    code { font-family: ui-monospace, Menlo, monospace; font-size: 0.86em; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
    ${layoutCss}
  </style>`;
  if (hasFullDoc) {
    return rawHtml.replace(/<\/head>/i, `${baseStyle}</head>`);
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${baseStyle}</head><body>${rawHtml}</body></html>`;
}

function getLiveSourceFromDom() {
  const ts = state.typeset;
  if (!ts) return '';
  if (ts.sourceLang === 'md') {
    const el = document.getElementById('tsWysiwygCanvas');
    return el ? htmlToMd(extractCleanProseHtml(el)) : ts.sources?.md || '';
  }
  if (ts.sourceLang === 'word') {
    const el = document.getElementById('tsWysiwygCanvas');
    return el ? extractCleanProseHtml(el) : ts.sources?.word || '';
  }
  return document.getElementById('tsCodeEditor')?.value ?? ts.sources?.[ts.sourceLang] ?? '';
}

async function persistTypesetMeta() {
  const ts = state.typeset;
  if (!ts) return;
  try {
    await api.saveTypeset(state.paperId, {
      sourceLang: ts.sourceLang,
      template: ts.template,
      annotations: ts.annotations || [],
      chatHistory: ts.chatHistory || [],
      sources: ts.sources || {},
    });
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  }
}

async function runTypesetAgentFix({ mode = 'holistic', annotation = null, instruction = '' }) {
  const ts = state.typeset;
  if (!ts || tsAgentBusy) return;
  tsAgentBusy = true;
  tsAgentOpen = true;

  const srcNow = getLiveSourceFromDom();
  if (!ts.sources) ts.sources = {};
  ts.sources[ts.sourceLang] = srcNow;
  if (!Array.isArray(ts.chatHistory)) ts.chatHistory = [];

  const userLabel =
    mode === 'single_anno' && annotation
      ? annotation.kind === 'box'
        ? `【专项修改】页面框选区域${annotation.comment ? ` -> ${annotation.comment}` : '（自动优化该区域排版与表述）'}`
        : `【专项修改】「${(annotation.quote || '').slice(0, 60)}」${annotation.comment ? ` -> ${annotation.comment}` : '（自动优化）'}`
      : `【综合修订】${instruction || '统筹全部排版标注与全文结构，并行生成修订方案'}`;

  ts.chatHistory.push({ role: 'user', content: userLabel });
  await persistTypesetMeta();
  triggerRender();

  try {
    const res = await api.aiFix(state.paperId, {
      scope: 'typeset',
      targetId: ts.sourceLang,
      sourceLang: ts.sourceLang,
      sourceContent: srcNow,
      annotations: ts.annotations || [],
      mode,
      annotation,
      instruction,
    });
    if (res.ok && Array.isArray(res.variants) && res.variants.length) {
      ts.chatHistory.push({
        role: 'assistant',
        kind: 'worktree_variants',
        sourceLang: ts.sourceLang,
        worktreeEnabled: Boolean(res.worktreeEnabled),
        usedGitWorktree: Boolean(res.usedGitWorktree),
        variants: res.variants,
        content: res.variants[0].content,
      });
    } else {
      const hint = res.unconfigured
        ? `当前尚未配置可用 AI 引擎（并行 Worktree 已设为 ${res.worktreeEnabled ? `开启，上限 ${res.branchCount} 个方案` : '关闭'}）。请前往「设置 -> AI 配置」探测本机 CLI、OAuth 登录或填写 API Key，或复制下方完整提示词。`
        : `排版修订失败：${res.error || '未知错误'}`;
      ts.chatHistory.push({
        role: 'assistant',
        content: hint,
        fallbackPrompt: res.fallbackPrompt || '',
      });
    }
    await persistTypesetMeta();
  } catch (err) {
    ts.chatHistory.push({ role: 'assistant', content: `请求失败：${err.message}` });
    await persistTypesetMeta();
  } finally {
    tsAgentBusy = false;
    triggerRender();
  }
}

function closeTsBoxPopover() {
  document.getElementById('tsBoxPopover')?.remove();
  document.querySelectorAll('.ts-draw-rect').forEach(el => el.classList.add('hidden'));
  tsPendingBox = null;
}

function openTsBoxPopover(clientX, clientY) {
  closeTsBoxPopover();
  const pop = document.createElement('div');
  pop.id = 'tsBoxPopover';
  pop.className = 'fig-anno-popover';
  pop.innerHTML = `
    <div class="popover-hdr">
      <span>排版框选标注</span>
      <button type="button" id="tsBoxClose" class="icon-close">${icon('x', 14)}</button>
    </div>
    <textarea id="tsBoxInput" class="auto-grow-ta" rows="2" placeholder="输入修改意见（可留空仅框选标记，⌘/Ctrl + Enter 暂存）..."></textarea>
    <div class="popover-actions">
      <button type="button" id="tsBoxCancel" class="btn-subtle">取消</button>
      <button type="button" id="tsBoxSave" class="btn-subtle">暂存</button>
      <button type="button" id="tsBoxFix" class="btn-primary btn-pluto-fix"><span>修改</span>${PLUTO_MINI_SVG}</button>
    </div>
  `;
  document.body.appendChild(pop);

  const popW = Math.min(340, window.innerWidth * 0.9);
  const left = Math.max(12, Math.min(clientX, window.innerWidth - popW - 12));
  const top = clientY + 185 < window.innerHeight ? clientY + 10 : Math.max(12, clientY - 175);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;

  const inp = document.getElementById('tsBoxInput');
  bindAutoGrow(inp, 56, 180);

  const commitBox = async triggerAiFix => {
    if (!tsPendingBox || !state.typeset) return;
    const comment = inp.value.trim();
    const anno = {
      id: 'tsa_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      kind: 'box',
      sourceLang: state.typeset.sourceLang,
      x: Number(tsPendingBox.x.toFixed(4)),
      y: Number(tsPendingBox.y.toFixed(4)),
      w: Number(tsPendingBox.w.toFixed(4)),
      h: Number(tsPendingBox.h.toFixed(4)),
      comment,
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(state.typeset.annotations)) state.typeset.annotations = [];
    state.typeset.annotations.push(anno);
    closeTsBoxPopover();
    await persistTypesetMeta();
    triggerRender();
    if (triggerAiFix) {
      runTypesetAgentFix({ mode: 'single_anno', annotation: anno });
    } else {
      showToast(comment ? '已暂存排版框选批注' : '已添加排版框选标记');
    }
  };

  document.getElementById('tsBoxClose').addEventListener('click', closeTsBoxPopover);
  document.getElementById('tsBoxCancel').addEventListener('click', closeTsBoxPopover);
  document.getElementById('tsBoxSave').addEventListener('click', () => commitBox(false));
  document.getElementById('tsBoxFix').addEventListener('click', () => commitBox(true));
  inp.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      commitBox(false);
    } else if (e.key === 'Escape') {
      closeTsBoxPopover();
    }
  });
  setTimeout(() => inp.focus(), 10);
}

function ensureTsGlobalListeners() {
  if (tsGlobalBound) return;
  tsGlobalBound = true;

  // Receive highlight annotations created via #annoPopover on Typeset canvas/preview
  window.addEventListener('pluto:typeset-add-anno', async e => {
    const { quote, comment, triggerAiFix } = e.detail || {};
    if (!state.typeset || !quote) return;
    const anno = {
      id: 'tsa_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      kind: 'highlight',
      sourceLang: state.typeset.sourceLang,
      quote,
      comment: comment || '',
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(state.typeset.annotations)) state.typeset.annotations = [];
    state.typeset.annotations.push(anno);
    await persistTypesetMeta();
    triggerRender();
    if (triggerAiFix) {
      runTypesetAgentFix({ mode: 'single_anno', annotation: anno });
    } else {
      showToast(comment ? '已暂存排版划线批注' : '已添加排版划线标记');
    }
  });

  window.addEventListener('mousemove', e => {
    if (!tsDragState) return;
    const { drawRect, rectSnap, startX, startY } = tsDragState;
    const curX = Math.max(0, Math.min(e.clientX - rectSnap.left, rectSnap.width));
    const curY = Math.max(0, Math.min(e.clientY - rectSnap.top, rectSnap.height));
    drawRect.style.left = `${Math.min(startX, curX)}px`;
    drawRect.style.top = `${Math.min(startY, curY)}px`;
    drawRect.style.width = `${Math.abs(curX - startX)}px`;
    drawRect.style.height = `${Math.abs(curY - startY)}px`;
  });

  window.addEventListener('mouseup', e => {
    if (!tsDragState) return;
    const { drawRect, rectSnap, startX, startY } = tsDragState;
    tsDragState = null;
    const curX = Math.max(0, Math.min(e.clientX - rectSnap.left, rectSnap.width));
    const curY = Math.max(0, Math.min(e.clientY - rectSnap.top, rectSnap.height));
    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);
    if (width < 16 || height < 16) {
      drawRect.classList.add('hidden');
      return;
    }
    tsPendingBox = {
      x: left / (rectSnap.width || 1),
      y: top / (rectSnap.height || 1),
      w: width / (rectSnap.width || 1),
      h: height / (rectSnap.height || 1),
    };
    openTsBoxPopover(e.clientX, e.clientY);
  });
}

function renderBoxOverlayHtml(ts) {
  const boxes = (ts.annotations || []).filter(a => a.kind === 'box' && a.sourceLang === ts.sourceLang);
  const itemsHtml = boxes
    .map(
      (b, idx) => `
      <div class="fig-anno-box ts-anno-box" data-ts-box-id="${escHtml(b.id)}"
           title="${escHtml(b.comment || '框选标记')}"
           style="left:${(b.x * 100).toFixed(2)}%;top:${(b.y * 100).toFixed(2)}%;width:${(b.w * 100).toFixed(2)}%;height:${(b.h * 100).toFixed(2)}%;">
        <span class="fig-anno-num">${idx + 1}</span>
      </div>`
    )
    .join('');

  return `
    <div class="ts-box-overlay ${tsBoxDrawActive ? 'is-drawing' : ''}" id="tsBoxOverlay">
      ${itemsHtml}
      <div class="fig-draw-rect ts-draw-rect hidden"></div>
    </div>
  `;
}

function buildRenderPaneHtml(ts) {
  const src = ts.sources?.[ts.sourceLang] || '';
  const compiled = state.typesetLastResult;

  if (ts.sourceLang === 'latex' && compiled && compiled.target === 'pdf' && compiled.outputUrl) {
    return `<iframe class="ts-pdf-frame" src="${escHtml(compiled.outputUrl)}" title="Compiled PDF preview"></iframe>`;
  }
  if (ts.sourceLang === 'html') {
    const srcdoc = buildHtmlSandboxSrcdoc(src, ts.template);
    return `<iframe class="ts-html-frame ${getLayoutClass(ts.template)}" sandbox="allow-same-origin" srcdoc="${escHtml(
      srcdoc
    )}" title="HTML live render"></iframe>`;
  }
  const inner = quickLatexPreviewHtml(src);
  return `<div class="ts-paper-page paper-serif ${getLayoutClass(ts.template)}">${
    inner || '<p class="subtitle-meta">输入 LaTeX 源码后在此实时预览</p>'
  }</div>`;
}

function renderTypesetAgentRailHtml(ts) {
  if (!tsAgentOpen) return '';
  const annos = (ts.annotations || []).filter(a => !a.sourceLang || a.sourceLang === ts.sourceLang);
  const hlCount = annos.filter(a => a.kind !== 'box').length;
  const boxCount = annos.filter(a => a.kind === 'box').length;
  const thread = Array.isArray(ts.chatHistory) ? ts.chatHistory : [];

  const annosHtml = annos.length
    ? `<div class="anno-list" style="margin-top:0;">${annos
        .map((a, idx) => {
          const isBox = a.kind === 'box';
          const quotePart = isBox
            ? `<div class="anno-card-quote">框选区域 #${idx + 1} (${Math.round((a.x || 0) * 100)}%, ${Math.round((a.y || 0) * 100)}%)</div>`
            : `<div class="anno-card-quote">「${escHtml((a.quote || '').slice(0, 75))}${(a.quote || '').length > 75 ? '...' : ''}」</div>`;
          return `
            <div class="anno-card" data-ts-anno-item="${escHtml(a.id)}">
              <div class="anno-card-row">
                <div style="min-width:0;flex:1;">
                  ${quotePart}
                  <div class="anno-card-comment">${a.comment ? escHtml(a.comment) : '<span class="subtitle-meta">仅标记</span>'}</div>
                </div>
                <div style="display:flex;align-items:center;gap:0.22rem;">
                  <button type="button" class="mini-link-btn btn-pluto-fix-sm" data-ts-fix-anno="${escHtml(a.id)}" title="让 Pluto AI 修复此标注">${PLUTO_MINI_SVG}</button>
                  <button type="button" class="icon-close" data-ts-del-anno="${escHtml(a.id)}" title="删除">${icon('x', 12)}</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('')}</div>`
    : `<div class="rail-empty">在页面上划词或开启框选按钮添加标注，也可直接输入指令让 Agent 修改排版。</div>`;

  const msgsHtml = thread.length
    ? `<div class="ai-chat-messages" style="max-height:320px;">
        ${thread
          .map((m, idx) => {
            if (m.role === 'user') {
              return `<div class="ai-msg is-user"><div class="ai-msg-bubble">${escHtml(m.content)}</div></div>`;
            }
            if (m.kind === 'worktree_variants' && Array.isArray(m.variants) && m.variants.length) {
              const activeIdx = Math.min(tsSelectedVariant.get(idx) || 0, m.variants.length - 1);
              const chosen = m.variants[activeIdx];
              const chosenTitle = (chosen.title || chosen.strategy || '').trim();
              return `
                <div class="ai-msg is-assistant">
                  <div class="ai-msg-bubble wt-card-bubble">
                    <div class="wt-card-hdr">
                      <span class="wt-badge">${icon('gitBranch', 12)} <span>Worktree</span></span>
                      <span class="subtitle-meta">${escHtml(chosen.summary || chosenTitle)}</span>
                    </div>
                    ${
                      m.variants.length > 1
                        ? `<div class="wt-tabs">${m.variants
                            .map((v, vi) => {
                              const label = (v.title || v.strategy || '').trim();
                              return `<button type="button" class="wt-tab ${vi === activeIdx ? 'active' : ''}" data-ts-wt-pick="${idx}" data-ts-wt-idx="${vi}">
                                <span>方案 ${vi + 1}${label ? ` ${escHtml(label)}` : ''}</span>
                              </button>`;
                            })
                            .join('')}</div>`
                        : ''
                    }
                    <pre class="ts-wt-code-preview">${escHtml(chosen.content.slice(0, 900))}${chosen.content.length > 900 ? '\n...' : ''}</pre>
                    <div class="ai-msg-actions">
                      <button type="button" class="mini-link-btn" data-ts-wt-copy="${idx}" data-ts-wt-idx="${activeIdx}">复制</button>
                      <button type="button" class="btn-primary-sm" data-ts-wt-adopt="${idx}" data-ts-wt-idx="${activeIdx}">采纳此方案</button>
                    </div>
                  </div>
                </div>
              `;
            }
            const fallbackBtns = m.fallbackPrompt
              ? `<button type="button" class="mini-link-btn" data-ts-ai-settings="1">配置 AI</button>
                 <button type="button" class="mini-link-btn" data-ts-copy-fallback="${idx}">复制完整提示词</button>`
              : '';
            return `
              <div class="ai-msg is-assistant">
                <div class="ai-msg-bubble">
                  <div>${escHtml(m.content)}</div>
                  ${fallbackBtns ? `<div class="ai-msg-actions">${fallbackBtns}</div>` : ''}
                </div>
              </div>
            `;
          })
          .join('')}
        ${tsAgentBusy ? `<div class="ai-msg is-assistant"><div class="ai-msg-bubble ai-thinking">Pluto 排版 Agent 正在并行生成修订方案...</div></div>` : ''}
      </div>`
    : tsAgentBusy
      ? `<div class="ai-chat-messages"><div class="ai-msg is-assistant"><div class="ai-msg-bubble ai-thinking">Pluto 排版 Agent 正在并行生成修订方案...</div></div></div>`
      : '';

  return `
    <aside class="ts-agent-rail rail-panel" aria-label="Pluto Typeset Agent">
      <div class="rail-hdr">
        <div class="rail-title" style="color:var(--primary);">
          ${PLUTO_MINI_SVG}
          <span>排版 Agent</span>
          <span class="rail-count">${annos.length}</span>
        </div>
        <div style="display:flex;align-items:center;gap:0.3rem;">
          <button type="button" class="mini-link-btn btn-pluto-fix-outline" id="btnTsHolisticFix" ${tsAgentBusy ? 'disabled' : ''}>
            <span>综合修订</span>${PLUTO_MINI_SVG}
          </button>
          ${thread.length ? `<button type="button" class="mini-link-btn" id="btnTsClearChat">清空</button>` : ''}
        </div>
      </div>

      <div class="ai-ctx-pills" style="margin-bottom:0.55rem;">
        <span class="ai-ctx-pill">${escHtml(ts.sourceLang.toUpperCase())}</span>
        ${hlCount ? `<span class="ai-ctx-pill">${hlCount} 划线</span>` : ''}
        ${boxCount ? `<span class="ai-ctx-pill">${boxCount} 框选</span>` : ''}
      </div>

      <div class="ts-agent-body">
        ${annosHtml}
        ${msgsHtml}
      </div>

      <div class="ai-composer-row" style="margin-top:0.6rem;">
        <textarea id="tsAgentInput" class="ai-chat-input" rows="1" placeholder="输入总体排版修改意见，自动结合全部标注（Enter 执行）..."></textarea>
        <button type="button" class="btn-primary-sm ai-send-btn" id="btnTsAgentSend" ${tsAgentBusy ? 'disabled' : ''} title="并行生成修订方案">${icon('send', 13)}</button>
      </div>
    </aside>
  `;
}

export async function renderTypesetView(root) {
  ensureTsGlobalListeners();
  closeTsBoxPopover();

  if (!state.typeset || state.typeset._paperId !== state.paperId) {
    root.innerHTML = `<div class="rail-panel"><div class="subtitle-meta">正在载入论文排版工作区...</div></div>`;
    try {
      const data = await api.getTypeset(state.paperId);
      state.typeset = { ...data, _paperId: state.paperId };
      state.typesetLastResult = null;
    } catch (err) {
      root.innerHTML = `<div class="rail-panel" style="color:var(--error);">载入失败：${escHtml(err.message)}</div>`;
      return;
    }
  }

  const ts = state.typeset;
  if (!['md', 'word', 'html', 'latex'].includes(ts.sourceLang)) ts.sourceLang = 'md';
  if (!['single', 'two-col', 'two-page'].includes(ts.template)) ts.template = 'single';
  if (!Array.isArray(ts.annotations)) ts.annotations = [];
  if (!Array.isArray(ts.chatHistory)) ts.chatHistory = [];

  const isWysiwygMode = ts.sourceLang === 'md' || ts.sourceLang === 'word';
  const curSrc = ts.sources?.[ts.sourceLang] || '';
  const compiled = state.typesetLastResult;

  let wysiwygSeedHtml = '';
  if (ts.sourceLang === 'md') {
    wysiwygSeedHtml = mdToHtml(curSrc) || '<p></p>';
  } else if (ts.sourceLang === 'word') {
    const clean = sanitizeFragmentHtml(curSrc);
    wysiwygSeedHtml = (/<[a-z][\s\S]*>/i.test(clean) ? clean : mdToHtml(clean)) || '<p></p>';
  }

  const actionButtonsHtml = isWysiwygMode
    ? `
      <button type="button" class="btn-subtle" id="btnTsExportDoc">
        ${icon('download', 13)}
        <span>${ts.sourceLang === 'word' ? '导出 Word' : '导出 MD'}</span>
      </button>
      <button type="button" class="btn-primary" id="btnTsCompilePdf">导出 PDF</button>
      <button type="button" class="btn-subtle" id="btnTsPrint">打印</button>
    `
    : `
      <button type="button" class="btn-primary" id="btnTsCompilePdf">${ts.sourceLang === 'latex' ? '编译 PDF' : '生成 PDF'}</button>
      <button type="button" class="btn-subtle" id="btnTsPrint">打印</button>
    `;

  const compileBannerHtml =
    compiled && compiled.outputUrl
      ? `<div class="ts-compile-bar">
          <span>已生成：<strong>${escHtml(compiled.target.toUpperCase())}</strong> (${escHtml(compiled.engine || 'pluto')})</span>
          <div style="display:flex;align-items:center;gap:0.4rem;">
            ${!isWysiwygMode && compiled.target === 'pdf' ? `<button type="button" class="mini-link-btn" id="btnTsLivePreview">切回实时预览</button>` : ''}
            ${compiled.downloadUrl ? `<a class="btn-primary-sm" style="text-decoration:none;" href="${escHtml(compiled.downloadUrl)}">下载 ${escHtml(compiled.target.toUpperCase())}</a>` : ''}
          </div>
        </div>`
      : '';

  const workspaceBodyHtml = isWysiwygMode
    ? `
      <div class="ts-wysiwyg-shell">
        <div class="ts-pane-hdr">
          <span>${ts.sourceLang === 'word' ? 'Word 所见即所得排版' : 'Markdown 所见即所得排版'} (${getLayoutLabel(ts.template)})</span>
          <span class="subtitle-meta" id="tsSaveState">支持自由语种、划词标注与框选标注</span>
        </div>
        ${compileBannerHtml}
        <div class="ts-wysiwyg-stage ts-annotatable-host">
          <div class="ts-canvas-layer">
            <div id="tsWysiwygCanvas"
                 class="ts-paper-page ts-paper-editable prose-body paper-serif ${getLayoutClass(ts.template)}"
                 contenteditable="true"
                 spellcheck="false"
                 data-wysiwyg-card="typeset"
                 data-placeholder="自由输入论文正文（不限中英文，支持 Markdown 快捷语法与 @ / /cite 引用）...">${wysiwygSeedHtml}</div>
            ${renderBoxOverlayHtml(ts)}
          </div>
        </div>
      </div>
    `
    : `
      <div class="ts-split">
        <section class="ts-pane ts-editor-pane">
          <div class="ts-pane-hdr">
            <span>${ts.sourceLang === 'latex' ? 'main.tex (LaTeX 源码)' : 'manuscript.html (HTML 源码)'}</span>
            <span class="subtitle-meta" id="tsSaveState">已同步</span>
          </div>
          <textarea id="tsCodeEditor" class="ts-code-editor" spellcheck="false">${escHtml(curSrc)}</textarea>
        </section>

        <section class="ts-pane ts-preview-pane">
          <div class="ts-pane-hdr">
            <span>${ts.sourceLang === 'latex' ? 'LaTeX 渲染预览' : 'HTML 渲染预览'}</span>
            <span class="subtitle-meta">${getLayoutLabel(ts.template)}</span>
          </div>
          ${compileBannerHtml}
          <div class="ts-preview-stage ts-annotatable-host">
            <div class="ts-canvas-layer" style="width:100%;">
              <div id="tsPreviewStage" style="width:100%;display:flex;justify-content:center;">${buildRenderPaneHtml(ts)}</div>
              ${renderBoxOverlayHtml(ts)}
            </div>
          </div>
          ${
            compiled?.log
              ? `<details class="ts-log-box"><summary>编译日志</summary><pre>${escHtml(compiled.log)}</pre></details>`
              : ''
          }
        </section>
      </div>
    `;

  root.innerHTML = `
    <div class="ts-shell">
      <div class="ts-toolbar">
        <div class="ts-tb-group">
          <span class="ts-tb-label">格式</span>
          <div class="seg-group" role="tablist">
            <button type="button" class="seg-btn ${ts.sourceLang === 'md' ? 'active' : ''}" data-ts-src="md">MD</button>
            <button type="button" class="seg-btn ${ts.sourceLang === 'word' ? 'active' : ''}" data-ts-src="word">Word</button>
            <button type="button" class="seg-btn ${ts.sourceLang === 'html' ? 'active' : ''}" data-ts-src="html">HTML</button>
            <button type="button" class="seg-btn ${ts.sourceLang === 'latex' ? 'active' : ''}" data-ts-src="latex">LaTeX</button>
          </div>

          <span class="ts-tb-label">版面</span>
          <div class="seg-group" role="tablist">
            <button type="button" class="seg-btn ${ts.template === 'single' ? 'active' : ''}" data-ts-tpl="single">单栏</button>
            <button type="button" class="seg-btn ${ts.template === 'two-col' ? 'active' : ''}" data-ts-tpl="two-col">双栏</button>
            <button type="button" class="seg-btn ${ts.template === 'two-page' ? 'active' : ''}" data-ts-tpl="two-page">双页</button>
          </div>

          <button type="button" class="btn-subtle" id="btnTsSync" title="从当前论文同步正文（按当前语言，不强行双语）">
            ${icon('refresh', 13)}
            <span>同步论文</span>
          </button>

          <label for="tsUploadSrc" class="btn-subtle" style="cursor:pointer;display:inline-flex;align-items:center;gap:0.3rem;" title="载入 .md / .docx / .html / .tex">
            ${icon('upload', 13)}
            <span>载入文件</span>
          </label>
          <input id="tsUploadSrc" type="file" accept=".md,.docx,.html,.htm,.tex,.txt" style="display:none;" />
        </div>

        <div class="ts-tb-group">
          <button type="button" class="icon-tool-btn fig-draw-toggle ${tsBoxDrawActive ? 'active' : ''}" id="btnTsBoxMode" title="开启/关闭页面框选标注" aria-pressed="${tsBoxDrawActive}">
            ${icon('boxSelect', 14)}
          </button>
          <button type="button" class="icon-tool-btn ${tsAgentOpen ? 'active' : ''}" id="btnToggleTsAgent" title="展开/收起排版 Agent">
            ${PLUTO_MINI_SVG}
          </button>
          ${renderVersionPillHtml({
            scope: 'typeset',
            targetId: state.paperId,
            version: ts.version || 1,
            label: '排版版本历史',
          })}
          ${actionButtonsHtml}
        </div>
      </div>

      <div class="ts-workspace-grid ${tsAgentOpen ? '' : 'agent-closed'}">
        <div class="ts-main-col">${workspaceBodyHtml}</div>
        ${renderTypesetAgentRailHtml(ts)}
      </div>
    </div>
  `;

  bindVersionPills(root);

  const saveStateEl = document.getElementById('tsSaveState');
  const previewStage = document.getElementById('tsPreviewStage');
  let saveTimer = null;

  const persistDraft = () => {
    const val = getLiveSourceFromDom();
    if (!ts.sources) ts.sources = {};
    ts.sources[ts.sourceLang] = val;
    if (saveStateEl) saveStateEl.textContent = '保存中...';
    if (!isWysiwygMode && previewStage) {
      if (state.typesetLastResult?.target === 'pdf') state.typesetLastResult = null;
      previewStage.innerHTML = buildRenderPaneHtml(ts);
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await api.saveTypeset(state.paperId, {
          sourceLang: ts.sourceLang,
          template: ts.template,
          sources: { [ts.sourceLang]: val },
        });
        if (saveStateEl) saveStateEl.textContent = '已保存';
      } catch {
        if (saveStateEl) saveStateEl.textContent = '保存失败';
      }
    }, 650);
  };

  const wysiwygCanvas = document.getElementById('tsWysiwygCanvas');
  if (wysiwygCanvas) {
    attachWysiwygEditor(wysiwygCanvas, { cardId: null, lang: 'zh', isCompose: true });
    wysiwygCanvas.addEventListener('input', persistDraft);
  }
  document.getElementById('tsCodeEditor')?.addEventListener('input', persistDraft);

  // Box-select drag binding on Typeset overlay
  const boxOverlay = document.getElementById('tsBoxOverlay');
  if (boxOverlay && tsBoxDrawActive) {
    const drawRect = boxOverlay.querySelector('.ts-draw-rect');
    boxOverlay.addEventListener('mousedown', e => {
      if (e.button !== 0 || e.target.closest('.ts-anno-box')) return;
      e.preventDefault();
      e.stopPropagation();
      const rectSnap = boxOverlay.getBoundingClientRect();
      const startX = Math.max(0, Math.min(e.clientX - rectSnap.left, rectSnap.width));
      const startY = Math.max(0, Math.min(e.clientY - rectSnap.top, rectSnap.height));
      tsDragState = { drawRect, rectSnap, startX, startY };
      drawRect.style.left = `${startX}px`;
      drawRect.style.top = `${startY}px`;
      drawRect.style.width = '0px';
      drawRect.style.height = '0px';
      drawRect.classList.remove('hidden');
    });
  }

  // Pulse sync between box overlay & agent list
  root.querySelectorAll('[data-ts-box-id]').forEach(box => {
    box.addEventListener('click', e => {
      e.stopPropagation();
      const item = root.querySelector(`[data-ts-anno-item="${box.dataset.tsBoxId}"]`);
      if (item) {
        item.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        item.classList.add('fig-pulse');
        setTimeout(() => item.classList.remove('fig-pulse'), 1100);
      }
    });
  });

  // Flush unsaved draft synchronously before version commit
  if (!window.__plutoTsCommitFlushBound) {
    window.__plutoTsCommitFlushBound = true;
    window.addEventListener('pluto:before-version-commit', e => {
      if (e.detail?.scope !== 'typeset' || !state.typeset) return;
      const curLang = state.typeset.sourceLang;
      const curVal = getLiveSourceFromDom();
      if (!state.typeset.sources) state.typeset.sources = {};
      state.typeset.sources[curLang] = curVal;
      e.detail.promises.push(
        api.saveTypeset(state.paperId, {
          sourceLang: curLang,
          template: state.typeset.template,
          sources: { [curLang]: curVal },
        })
      );
    });
  }

  document.getElementById('btnTsBoxMode')?.addEventListener('click', () => {
    tsBoxDrawActive = !tsBoxDrawActive;
    triggerRender();
  });
  document.getElementById('btnToggleTsAgent')?.addEventListener('click', () => {
    tsAgentOpen = !tsAgentOpen;
    triggerRender();
  });
  document.getElementById('btnTsLivePreview')?.addEventListener('click', () => {
    state.typesetLastResult = null;
    triggerRender();
  });

  // Agent rail bindings
  const agentInput = document.getElementById('tsAgentInput');
  if (agentInput) {
    bindAutoGrow(agentInput, 36, 160);
    agentInput.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const txt = agentInput.value.trim();
        if (!txt && !(ts.annotations || []).length) return;
        agentInput.value = '';
        runTypesetAgentFix({ mode: 'holistic', instruction: txt });
      }
    });
  }
  document.getElementById('btnTsAgentSend')?.addEventListener('click', () => {
    const txt = (agentInput?.value || '').trim();
    if (!txt && !(ts.annotations || []).length) return showToast('请先添加标注或输入修改意见');
    if (agentInput) agentInput.value = '';
    runTypesetAgentFix({ mode: 'holistic', instruction: txt });
  });
  document.getElementById('btnTsHolisticFix')?.addEventListener('click', () => {
    const txt = (agentInput?.value || '').trim();
    if (agentInput) agentInput.value = '';
    runTypesetAgentFix({ mode: 'holistic', instruction: txt });
  });
  document.getElementById('btnTsClearChat')?.addEventListener('click', async () => {
    ts.chatHistory = [];
    await persistTypesetMeta();
    triggerRender();
  });

  root.querySelectorAll('[data-ts-del-anno]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      ts.annotations = (ts.annotations || []).filter(a => a.id !== btn.dataset.tsDelAnno);
      await persistTypesetMeta();
      triggerRender();
    });
  });
  root.querySelectorAll('[data-ts-fix-anno]').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const a = (ts.annotations || []).find(x => x.id === btn.dataset.tsFixAnno);
      if (a) runTypesetAgentFix({ mode: 'single_anno', annotation: a });
    });
  });
  root.querySelectorAll('[data-ts-wt-pick]').forEach(btn => {
    btn.addEventListener('click', () => {
      tsSelectedVariant.set(Number(btn.dataset.tsWtPick), Number(btn.dataset.tsWtIdx));
      triggerRender();
    });
  });
  root.querySelectorAll('[data-ts-wt-copy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = ts.chatHistory[Number(btn.dataset.tsWtCopy)];
      const v = m?.variants?.[Number(btn.dataset.tsWtIdx)];
      if (v) copyText(v.content, `已复制方案 (${v.strategy})`);
    });
  });
  root.querySelectorAll('[data-ts-wt-adopt]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const m = ts.chatHistory[Number(btn.dataset.tsWtAdopt)];
      const v = m?.variants?.[Number(btn.dataset.tsWtIdx)];
      if (!v) return;
      const lang = m.sourceLang || ts.sourceLang;
      ts.sources[lang] = lang === 'word' ? sanitizeFragmentHtml(v.content) : v.content;
      state.typesetLastResult = null;
      await persistTypesetMeta();
      triggerRender();
      showToast(`已采纳「${v.strategy}」并更新排版稿`);
    });
  });
  root.querySelectorAll('[data-ts-ai-settings]').forEach(btn => {
    btn.addEventListener('click', () => openSettingsModal('ai'));
  });
  root.querySelectorAll('[data-ts-copy-fallback]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = ts.chatHistory[Number(btn.dataset.tsCopyFallback)];
      if (m?.fallbackPrompt) copyText(m.fallbackPrompt, '已复制含排版标注的完整提示词');
    });
  });

  // Format / Layout / Sync / Upload / Export buttons
  root.querySelectorAll('[data-ts-src]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.tsSrc;
      if (next === ts.sourceLang) return;
      ts.sources[ts.sourceLang] = getLiveSourceFromDom();
      ts.sourceLang = next;
      tsBoxDrawActive = false;
      state.typesetLastResult = null;
      await api.saveTypeset(state.paperId, { sourceLang: next, sources: ts.sources }).catch(() => {});
      triggerRender();
    });
  });

  root.querySelectorAll('[data-ts-tpl]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const next = btn.dataset.tsTpl;
      if (next === ts.template) return;
      ts.sources[ts.sourceLang] = getLiveSourceFromDom();
      ts.template = next;
      state.typesetLastResult = null;
      await api.saveTypeset(state.paperId, { template: next, sources: ts.sources }).catch(() => {});
      triggerRender();
    });
  });

  document.getElementById('btnTsSync')?.addEventListener('click', async () => {
    try {
      const syncLang = state.langMode === 'en' ? 'en' : 'zh';
      const synced = await api.saveTypeset(state.paperId, { syncFromPaper: true, lang: syncLang });
      state.typeset = { ...synced, _paperId: state.paperId };
      state.typesetLastResult = null;
      triggerRender();
      showToast(`已从论文同步${syncLang === 'en' ? '英文' : '中文'}正文`);
    } catch (err) {
      showToast(`同步失败：${err.message}`);
    }
  });

  document.getElementById('tsUploadSrc')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    try {
      if (ext === 'docx') {
        const b64 = await readFileAsBase64(file);
        const parsed = await api.parseTypesetDocx(state.paperId, b64);
        ts.sourceLang = 'word';
        ts.sources.word = sanitizeFragmentHtml(parsed.html || parsed.markdown || '');
        await api.saveTypeset(state.paperId, { sourceLang: 'word', sources: ts.sources });
        showToast(`已载入 Word 文档 (${parsed.blockCount || 0} 段)`);
      } else {
        const txt = await file.text();
        const lang = ext === 'tex' ? 'latex' : ext === 'html' || ext === 'htm' ? 'html' : 'md';
        ts.sourceLang = lang;
        ts.sources[lang] = txt;
        await api.saveTypeset(state.paperId, { sourceLang: lang, sources: ts.sources });
        showToast(`已载入 ${file.name}`);
      }
      e.target.value = '';
      state.typesetLastResult = null;
      triggerRender();
    } catch (err) {
      showToast(`载入失败：${err.message}`);
    }
  });

  document.getElementById('btnTsExportDoc')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnTsExportDoc');
    const src = getLiveSourceFromDom();
    ts.sources[ts.sourceLang] = src;
    const target = ts.sourceLang === 'word' ? 'docx' : 'md';
    btn.disabled = true;
    try {
      await api.saveTypeset(state.paperId, { sourceLang: ts.sourceLang, template: ts.template, sources: { [ts.sourceLang]: src } });
      const res = await api.compileTypeset(state.paperId, {
        sourceLang: ts.sourceLang,
        target,
        template: ts.template,
        source: src,
      });
      if (res.downloadUrl) {
        window.location.href = res.downloadUrl;
        showToast(`正在导出 ${target.toUpperCase()}...`);
      }
    } catch (err) {
      showToast(`导出失败：${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnTsCompilePdf')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnTsCompilePdf');
    const src = getLiveSourceFromDom();
    ts.sources[ts.sourceLang] = src;
    btn.disabled = true;
    btn.textContent = '生成中...';
    try {
      await api.saveTypeset(state.paperId, {
        sourceLang: ts.sourceLang,
        template: ts.template,
        sources: { [ts.sourceLang]: src },
      });
      const res = await api.compileTypeset(state.paperId, {
        sourceLang: ts.sourceLang,
        target: 'pdf',
        template: ts.template,
        source: src,
      });
      state.typesetLastResult = res;
      if (isWysiwygMode && res.downloadUrl) {
        window.location.href = res.downloadUrl;
        showToast('已生成 PDF 并开始下载');
      } else {
        showToast('PDF 编译成功');
      }
      triggerRender();
    } catch (err) {
      showToast(`生成失败：${err.message}`);
      btn.disabled = false;
      btn.textContent = isWysiwygMode ? '导出 PDF' : '编译 PDF';
    }
  });

  document.getElementById('btnTsPrint')?.addEventListener('click', () => {
    const src = getLiveSourceFromDom();
    const bodyContent =
      ts.sourceLang === 'latex'
        ? quickLatexPreviewHtml(src)
        : ts.sourceLang === 'html'
          ? sanitizeFragmentHtml(src)
          : ts.sourceLang === 'word'
            ? sanitizeFragmentHtml(src)
            : mdToHtml(src);
    const colCss =
      ts.template === 'two-col' || ts.template === 'two-page'
        ? 'column-count:2;column-gap:8mm;'
        : '';
    const w = window.open('', '_blank', 'width=920,height=1100');
    if (!w) return showToast('请允许弹出窗口以打印 PDF');
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escHtml(
      state.paper?.badge || 'Pluto'
    )}</title><style>body{font-family:Georgia,"Noto Serif SC",serif;margin:18mm;line-height:1.65;color:#111;${colCss}}h1{text-align:center;font-size:18pt;column-span:all;}h2{font-size:13pt;border-bottom:1px solid #cbd5e1;padding-bottom:3px;margin-top:16pt;}h3{font-size:11.5pt;margin-top:12pt;}p{text-align:justify;margin:0 0 8pt;}table{width:100%;border-collapse:collapse;font-size:9pt;margin:8pt 0;}th,td{border-bottom:1px solid #cbd5e1;padding:4pt 6pt;text-align:left;}</style></head><body>${bodyContent}</body></html>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 200);
  });
}
