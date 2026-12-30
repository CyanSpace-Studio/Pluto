/**
 * Unified Pluto Settings Modal.
 * Tabs: 常规 | AI 配置 (探测模式 / OAuth 模式 / API Key) | 导入论文 | 导出与备份 | 导入 BibTeX
 */
import { api } from './api.js';
import {
  state,
  savePrefs,
  switchPaper,
  persistReviewNow,
  updateSidebarBadges,
  triggerRender,
} from './state.js';
import { escHtml, openModal, closeModal, copyText, showToast } from './utils.js';
import { icon } from './icons.js';

let activeTab = 'general';
let mdExportLang = 'both';
let selectedImportFile = null;
let selectedImportMeta = null;
let aiCfgCache = null;
let devCfgCache = null;
let systemInfoCache = null;

// AI Settings local UI state
let draftAiMode = 'probe'; // 'probe' | 'oauth' | 'apikey'
let draftOAuthProvider = 'openai'; // 'openai' | 'anthropic' | 'google' | 'kimi' | 'openrouter' | 'custom'
let expandedAdvancedPkce = new Set();
let cliListCache = null;
let cliListLoading = false;
let probingTarget = null; // null | 'all' | cliId
let testingActiveAi = false;
let lastActiveTestResult = null;
let activeCliOAuthSession = null;
let openedOAuthSessionIds = new Set();
let oauthPollTimer = null;
let pkcePendingUrl = '';
let pkceMessageListenerBound = false;

function isSettingsModalOpen() {
  const overlay = document.getElementById('modalOverlay');
  return Boolean(overlay && !overlay.classList.contains('hidden') && document.getElementById('ieCloseBtn'));
}

function stopOAuthPolling() {
  if (oauthPollTimer) {
    clearInterval(oauthPollTimer);
    oauthPollTimer = null;
  }
}

function closeSettingsClean() {
  stopOAuthPolling();
  closeModal();
}

function ensurePkceMessageListener() {
  if (pkceMessageListenerBound) return;
  pkceMessageListenerBound = true;
  window.addEventListener('message', async ev => {
    const data = ev.data;
    if (!data || data.type !== 'pluto-oauth-done') return;
    pkcePendingUrl = '';
    if (data.ok) {
      showToast(`OAuth 授权成功：${data.accountLabel || '已完成登录'}`);
      try {
        aiCfgCache = await api.getAiConfig();
        state.aiConfigured = Boolean(aiCfgCache?.configured);
        draftAiMode = 'oauth';
        if (data.providerId) draftOAuthProvider = data.providerId;
      } catch {}
    } else {
      showToast(`OAuth 授权失败：${data.error || '未知错误'}`);
    }
    if (isSettingsModalOpen() && activeTab === 'ai') {
      renderSettingsModal();
    }
  });
}

async function refreshCliList({ silent = false } = {}) {
  cliListLoading = true;
  if (!silent && activeTab === 'ai' && isSettingsModalOpen()) {
    renderSettingsModal();
  }
  try {
    const res = await api.listAiClis();
    cliListCache = Array.isArray(res.clis) ? res.clis : [];
    if (res.config) {
      aiCfgCache = res.config;
      state.aiConfigured = Boolean(aiCfgCache.configured);
    }
  } catch (err) {
    if (!silent) showToast(`CLI 列表读取失败：${err.message}`);
    cliListCache = cliListCache || [];
  } finally {
    cliListLoading = false;
    if (activeTab === 'ai' && isSettingsModalOpen()) {
      renderSettingsModal();
    }
  }
}

export async function openSettingsModal(initialTab = 'general') {
  ensurePkceMessageListener();
  stopOAuthPolling();
  activeTab = initialTab;
  selectedImportFile = null;
  selectedImportMeta = null;
  lastActiveTestResult = null;
  pkcePendingUrl = '';

  try {
    const [aiCfg, devCfg, sysInfo] = await Promise.all([
      api.getAiConfig(),
      api.getDevConfig().catch(() => null),
      api.getSystemInfo().catch(() => null),
    ]);
    aiCfgCache = aiCfg;
    devCfgCache = devCfg;
    systemInfoCache = sysInfo;
    state.aiConfigured = Boolean(aiCfgCache?.configured);
  } catch {
    aiCfgCache = {
      configured: false,
      mode: 'probe',
      activeSummary: '尚未配置 AI 引擎',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      keyPreview: '',
      worktreeEnabled: true,
      maxWorktrees: 3,
      probe: { selectedCli: '', modelOverrides: {}, lastResults: {} },
      oauth: { provider: 'openai', providers: {} },
      oauthCatalog: [],
    };
  }

  // If user has never configured an API key and is opening AI settings, show Probe mode by default for easy setup
  if (!aiCfgCache.configured && aiCfgCache.mode === 'apikey' && !aiCfgCache.keyPreview) {
    draftAiMode = 'probe';
  } else {
    draftAiMode = ['probe', 'oauth', 'apikey'].includes(aiCfgCache.mode) ? aiCfgCache.mode : 'probe';
  }
  draftOAuthProvider = aiCfgCache.oauth?.provider || 'openai';

  renderSettingsModal();

  if (activeTab === 'ai') {
    refreshCliList({ silent: false });
  }
}

function triggerDownload(url, label) {
  window.location.href = url;
  showToast(`正在导出 ${label}...`);
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

function formatLatency(ms) {
  if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return '';
  const n = Number(ms);
  return n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`;
}

function shortenHomePath(p) {
  if (!p) return '';
  return String(p).replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
}

function renderProbeModeHtml() {
  const selectedCli = aiCfgCache?.probe?.selectedCli || '';
  const isProbeActive = aiCfgCache?.mode === 'probe';
  const overrides = aiCfgCache?.probe?.modelOverrides || {};
  const list = Array.isArray(cliListCache) ? cliListCache : [];

  const cardsHtml =
    cliListLoading && !list.length
      ? `<div class="ai-empty-box">正在扫描本机已安装的 AI CLI（agy / codex / claudecode / kimi）...</div>`
      : list
          .map(cli => {
            const isSelected = isProbeActive && selectedCli === cli.id;
            const isProbing = probingTarget === 'all' || probingTarget === cli.id;
            const lat = formatLatency(cli.latencyMs);

            let badgeCls = 'is-muted';
            let badgeText = '未安装';
            if (cli.installed) {
              if (isProbing) {
                badgeCls = 'is-pending';
                badgeText = '连通探测中...';
              } else if (cli.reachable === true) {
                badgeCls = 'is-ok';
                badgeText = `连通通过${lat ? ` (${lat})` : ''}`;
              } else if (cli.reachable === false) {
                badgeCls = 'is-err';
                badgeText = '未通过';
              } else if (cli.loggedIn) {
                badgeCls = 'is-ready';
                badgeText = '已安装 / 已登录';
              } else {
                badgeCls = 'is-warn';
                badgeText = '已安装 / 待检测';
              }
            }

            const diagLine =
              cli.installed && cli.reachable === false && cli.error
                ? `<div class="cli-diag-err">${escHtml(cli.error)}</div>`
                : cli.installed && cli.reachable === true && cli.replyPreview
                  ? `<div class="cli-diag-ok">实测响应正常 (${escHtml(cli.replyPreview)})</div>`
                  : cli.installed && cli.authLabel
                    ? `<div class="cli-diag-meta">${escHtml(cli.authLabel)}</div>`
                    : '';

            const needsLoginHint =
              cli.installed &&
              cli.supportsLogin &&
              (cli.reachable === false || (!cli.loggedIn && cli.reachable !== true));

            return `
              <div class="cli-card ${isSelected ? 'is-selected' : ''} ${cli.installed ? '' : 'is-missing'}">
                <div class="cli-card-main">
                  <div class="cli-card-top">
                    <span class="cli-name">${escHtml(cli.name)}</span>
                    ${cli.version ? `<span class="cli-ver">${escHtml(cli.version)}</span>` : ''}
                    <span class="cli-badge ${badgeCls}">${escHtml(badgeText)}</span>
                  </div>
                  ${
                    cli.installed
                      ? `<div class="cli-path" title="${escHtml(cli.binPath)}">${escHtml(shortenHomePath(cli.binPath))}</div>`
                      : `<div class="cli-path">未在系统 PATH 或常见安装目录中找到 ${escHtml(cli.shortName)}</div>`
                  }
                  ${diagLine}
                </div>
                <div class="cli-card-actions">
                  ${
                    cli.installed
                      ? `
                        <button type="button" class="btn-subtle btn-xs" data-probe-one="${cli.id}" ${probingTarget ? 'disabled' : ''}>
                          ${isProbing ? '探测中...' : '测连通'}
                        </button>
                        ${
                          needsLoginHint
                            ? `<button type="button" class="btn-subtle btn-xs" data-jump-oauth="${cli.id}">去登录</button>`
                            : ''
                        }
                        <button type="button" class="${isSelected ? 'btn-primary-sm' : 'btn-subtle btn-xs'}" data-select-cli="${cli.id}">
                          ${isSelected ? '已选用 ✓' : '选用'}
                        </button>
                      `
                      : ''
                  }
                </div>
                ${
                  isSelected
                    ? `
                      <div class="cli-model-row">
                        <span class="cli-model-label">模型覆盖（可选）</span>
                        <input type="text" class="text-input cli-model-input" data-cli-model-input="${cli.id}"
                               value="${escHtml(overrides[cli.id] || '')}"
                               placeholder="${escHtml(cli.modelPlaceholder || '留空使用默认模型')}" />
                        <button type="button" class="btn-subtle btn-xs" data-save-cli-model="${cli.id}">保存</button>
                      </div>
                    `
                    : ''
                }
              </div>
            `;
          })
          .join('');

  return `
    <div class="ai-mode-section">
      <div class="ai-section-bar">
        <div class="subtitle-meta">自动检测本机已安装的 agy、codex、claudecode、kimi 等 CLI 并实测连通性，通过即可直接用于对话与并行修订。</div>
        <button type="button" class="btn-primary-sm" id="btnProbeAllClis" ${probingTarget ? 'disabled' : ''}>
          ${icon('refresh', 13)}
          <span>${probingTarget === 'all' ? '正在并发探测...' : '一键探测全部'}</span>
        </button>
      </div>
      <div class="cli-probe-list">${cardsHtml}</div>
    </div>
  `;
}

function getOAuthCatalog() {
  if (Array.isArray(aiCfgCache?.oauthCatalog) && aiCfgCache.oauthCatalog.length) {
    return aiCfgCache.oauthCatalog;
  }
  return [
    { id: 'openai', name: 'OpenAI (GPT)', shortName: 'OpenAI', domain: 'auth.openai.com', loginActionLabel: '前往 OpenAI 授权登录', desc: '跳转 OpenAI 官方页面使用 ChatGPT 账号完成 OAuth 授权登录', cliId: 'codex', defaultTransport: 'official', modelPlaceholder: '留空跟随账号默认，如 gpt-5.4 / o4-mini' },
    { id: 'anthropic', name: 'Anthropic (Claude)', shortName: 'Claude', domain: 'claude.ai', loginActionLabel: '前往 Claude 授权登录', desc: '跳转 Claude 官方页面使用 Anthropic 账号完成 OAuth 授权登录', cliId: 'claudecode', defaultTransport: 'official', modelPlaceholder: '留空跟随账号默认，如 sonnet / opus' },
    { id: 'google', name: 'Google (Gemini)', shortName: 'Google', domain: 'accounts.google.com', loginActionLabel: '前往 Google 授权登录', desc: '跳转 Google 官方页面完成 OAuth 授权登录', cliId: 'agy', defaultTransport: 'official', modelPlaceholder: '留空跟随默认，如 gemini-2.5-pro' },
    { id: 'kimi', name: 'Moonshot (Kimi)', shortName: 'Kimi', domain: 'kimi.com', loginActionLabel: '前往 Kimi 授权登录', desc: '跳转 Kimi 官方页面完成 OAuth 授权登录', cliId: 'kimi', defaultTransport: 'official', modelPlaceholder: '留空跟随 Kimi 默认模型' },
    { id: 'openrouter', name: 'OpenRouter', shortName: 'OpenRouter', domain: 'openrouter.ai', loginActionLabel: '前往 OpenRouter 授权登录', desc: '跳转 OpenRouter 官方页面一键 PKCE 授权，免配 Client ID', cliId: null, defaultTransport: 'pkce', modelPlaceholder: 'openai/gpt-4o-mini / anthropic/claude-3.7-sonnet' },
    { id: 'custom', name: '自定义运营商', shortName: '自定义', domain: 'OAuth 2.0 PKCE', loginActionLabel: '前往授权登录', desc: '接入任意支持标准 OAuth 2.0 (PKCE) 的 AI 平台或企业网关', cliId: null, defaultTransport: 'pkce', modelPlaceholder: 'gpt-4o-mini' },
  ];
}

function getProviderAuthSnapshot(def) {
  const providersMap = aiCfgCache?.oauth?.providers || {};
  const pCfg = providersMap[def.id] || {};
  const cli = def.cliId ? (cliListCache || []).find(c => c.id === def.cliId) : null;
  const hasPkceToken = Boolean(pCfg.hasToken);
  const officialInstalled = Boolean(cli?.installed);
  const officialLoggedIn = Boolean(cli && (cli.loggedIn || cli.reachable === true));
  const usePkce = !def.cliId || pCfg.transport === 'pkce' || expandedAdvancedPkce.has(def.id) || (!officialInstalled && hasPkceToken);
  const isAuthed = usePkce ? hasPkceToken : officialLoggedIn;
  const anyAuthed = hasPkceToken || officialLoggedIn;
  return { pCfg, cli, hasPkceToken, officialInstalled, officialLoggedIn, usePkce, isAuthed, anyAuthed };
}

function renderCliOAuthSessionBox(expectedProviderId) {
  const s = activeCliOAuthSession;
  if (!s) return '';
  if (expectedProviderId && s.providerId && s.providerId !== expectedProviderId) return '';
  const statusLabel =
    s.status === 'success' ? 'OAuth 授权成功' : s.status === 'error' ? 'OAuth 授权未完成' : `正在跳转 ${s.domain || '官网'} 等待授权...`;
  const statusCls = s.status === 'success' ? 'is-ok' : s.status === 'error' ? 'is-err' : 'is-pending';

  return `
    <div class="oauth-live-box">
      <div class="oauth-live-hdr">
        <div style="display:flex;align-items:center;gap:0.45rem;">
          <strong>${escHtml(s.providerName || s.cliName)}</strong>
          <span class="cli-badge ${statusCls}">${escHtml(statusLabel)}</span>
        </div>
        ${
          s.status === 'pending'
            ? `<button type="button" class="btn-subtle btn-xs" id="btnCancelCliOAuth">取消</button>`
            : `<button type="button" class="btn-subtle btn-xs" id="btnDismissCliOAuth">关闭</button>`
        }
      </div>
      ${
        s.authUrl
          ? `<div class="oauth-link-row">
              <a href="${escHtml(s.authUrl)}" target="_blank" rel="noopener noreferrer" class="btn-primary-sm">打开 ${escHtml(s.domain || '官网')} 授权页 ↗</a>
              <button type="button" class="btn-subtle btn-xs" id="btnCopyOAuthUrl">复制链接</button>
            </div>`
          : s.status === 'pending'
            ? `<div class="subtitle-meta">已触发浏览器跳转至 ${escHtml(s.domain || '运营商官网')}，请在弹出的网页中完成登录确认...</div>`
            : ''
      }
      ${
        s.deviceCode
          ? `<div class="oauth-code-row">
              <span>设备验证码：</span>
              <code class="oauth-device-code">${escHtml(s.deviceCode)}</code>
              <button type="button" class="btn-subtle btn-xs" id="btnCopyDeviceCode">复制验证码</button>
            </div>`
          : ''
      }
      ${
        s.status === 'pending' && (s.needsCodeInput || s.supportsCodePaste)
          ? `<div class="oauth-paste-row">
              <input type="text" id="cliOAuthCodeInput" class="text-input" placeholder="如官网返回授权码，请粘贴到此处并提交" />
              <button type="button" class="btn-primary-sm" id="btnSubmitCliOAuthCode">提交</button>
            </div>`
          : ''
      }
      ${s.error ? `<div class="cli-diag-err">${escHtml(s.error)}</div>` : ''}
      ${s.outputLog ? `<pre class="oauth-log-tail">${escHtml(s.outputLog)}</pre>` : ''}
    </div>
  `;
}

function renderOAuthModeHtml() {
  const catalog = getOAuthCatalog();
  const isOAuthModeActive = aiCfgCache?.mode === 'oauth';
  const activeOAuthProvId = aiCfgCache?.oauth?.provider || 'openai';
  if (!catalog.some(p => p.id === draftOAuthProvider)) {
    draftOAuthProvider = catalog[0]?.id || 'openai';
  }

  const gridHtml = catalog
    .map(def => {
      const snap = getProviderAuthSnapshot(def);
      const isViewing = draftOAuthProvider === def.id;
      const isActive = isOAuthModeActive && activeOAuthProvId === def.id && snap.anyAuthed;
      return `
        <button type="button" class="oauth-provider-tile ${isViewing ? 'is-viewing' : ''} ${isActive ? 'is-active' : ''}" data-oauth-provider="${def.id}">
          <div class="oauth-tile-top">
            <span class="oauth-tile-name">${escHtml(def.name)}</span>
            <span class="oauth-tile-dot ${snap.anyAuthed ? 'is-ok' : ''}" title="${snap.anyAuthed ? '已登录授权' : '未授权'}"></span>
          </div>
          <div class="oauth-tile-domain">${escHtml(def.domain)}</div>
          <div class="oauth-tile-state">${isActive ? '当前已启用 ✓' : snap.anyAuthed ? '已授权' : '未登录'}</div>
        </button>
      `;
    })
    .join('');

  const def = catalog.find(p => p.id === draftOAuthProvider) || catalog[0];
  const snap = getProviderAuthSnapshot(def);
  const pCfg = snap.pCfg;
  const isThisActive = isOAuthModeActive && activeOAuthProvId === def.id;
  const callbackUri = `${window.location.origin}/api/ai/oauth/callback`;
  const isPurePkce = !def.cliId;
  const showCustomPkce = isPurePkce ? def.id === 'custom' : expandedAdvancedPkce.has(def.id) || pCfg.transport === 'pkce';

  let detailHtml = '';
  if (isPurePkce || showCustomPkce) {
    // Direct Browser OAuth 2.0 PKCE Panel (OpenRouter, Custom, or Advanced PKCE for OpenAI/Claude/Google/Kimi)
    const expText =
      pCfg.expiresAt && pCfg.expiresAt > Date.now()
        ? `有效期至 ${new Date(pCfg.expiresAt).toLocaleString()}`
        : pCfg.hasRefreshToken
          ? '支持自动续期'
          : '';
    const needsClientFields = def.id !== 'openrouter';

    detailHtml = `
      <div class="oauth-provider-card">
        <div class="oauth-card-hdr">
          <div>
            <div class="cli-card-top">
              <span class="cli-name">${escHtml(def.name)}</span>
              <span class="cli-ver">${escHtml(def.domain)}</span>
              <span class="cli-badge ${snap.hasPkceToken ? 'is-ok' : 'is-warn'}">${snap.hasPkceToken ? '已授权' : '未授权'}</span>
            </div>
            <div class="cli-diag-meta">${escHtml(def.desc)}</div>
          </div>
          ${
            !isPurePkce
              ? `<button type="button" class="btn-subtle btn-xs" id="btnSwitchBackOfficial">返回一键官方登录</button>`
              : ''
          }
        </div>

        ${
          snap.hasPkceToken
            ? `<div class="oauth-token-bar is-authed">
                <div>
                  <strong>已连接：${escHtml(pCfg.accountLabel || def.name)}</strong>
                  <div class="subtitle-meta">Token ${escHtml(pCfg.tokenPreview || '****')}${expText ? ` (${expText})` : ''}</div>
                </div>
                <button type="button" class="btn-danger btn-xs" id="btnRevokePkce">退出 / 撤销授权</button>
              </div>`
            : ''
        }

        <div>
          <label class="field-label">模型名称</label>
          <input id="oauthPkceModel" class="text-input" value="${escHtml(pCfg.model || def.defaultModel || '')}" placeholder="${escHtml(def.modelPlaceholder || 'gpt-4o-mini')}" />
        </div>

        ${
          needsClientFields
            ? `
              <div class="oauth-callback-hint">
                <span>本地回调地址 (Redirect URI)：<code>${escHtml(callbackUri)}</code></span>
                <button type="button" class="btn-subtle btn-xs" id="btnCopyCallbackUri">复制</button>
              </div>
              <div class="editor-grid-2">
                <div>
                  <label class="field-label">Authorize URL</label>
                  <input id="oauthAuthUrl" class="text-input" value="${escHtml(pCfg.authorizeUrl || '')}" placeholder="https://auth.example.com/oauth/authorize" />
                </div>
                <div>
                  <label class="field-label">Token URL</label>
                  <input id="oauthTokenUrl" class="text-input" value="${escHtml(pCfg.tokenUrl || '')}" placeholder="https://auth.example.com/oauth/token" />
                </div>
              </div>
              <div class="editor-grid-2">
                <div>
                  <label class="field-label">Client ID</label>
                  <input id="oauthClientId" class="text-input" value="${escHtml(pCfg.clientId || '')}" placeholder="填入该运营商应用的 Client ID" />
                </div>
                <div>
                  <label class="field-label">Client Secret（公开客户端可留空）</label>
                  <input id="oauthClientSecret" type="password" class="text-input" placeholder="${pCfg.hasClientSecret ? '已保存，留空保持不变' : '可选'}" />
                </div>
              </div>
              <div class="editor-grid-2">
                <div>
                  <label class="field-label">API Base URL</label>
                  <input id="oauthApiBase" class="text-input" value="${escHtml(pCfg.apiBaseUrl || '')}" placeholder="https://api.example.com/v1" />
                </div>
                <div>
                  <label class="field-label">Scope / 接口协议</label>
                  <div style="display:flex;gap:0.4rem;">
                    <input id="oauthScope" class="text-input" value="${escHtml(pCfg.scope || '')}" placeholder="openid profile" />
                    <select id="oauthApiFormat" class="select-input" style="width:auto;">
                      <option value="openai" ${pCfg.apiFormat !== 'gemini' ? 'selected' : ''}>OpenAI</option>
                      <option value="gemini" ${pCfg.apiFormat === 'gemini' ? 'selected' : ''}>Gemini</option>
                    </select>
                  </div>
                </div>
              </div>
            `
            : ''
        }

        ${
          pkcePendingUrl
            ? `<div class="oauth-link-row">
                <a href="${escHtml(pkcePendingUrl)}" target="_blank" rel="noopener noreferrer" class="btn-subtle btn-xs">如果未自动弹出窗口，点此打开 ${escHtml(def.domain)} 授权页 ↗</a>
              </div>`
            : ''
        }

        <div class="oauth-card-footer">
          ${
            snap.hasPkceToken
              ? `<button type="button" class="${isThisActive && pCfg.transport === 'pkce' ? 'btn-subtle' : 'btn-primary-sm'}" id="btnSavePkceCfg">
                  ${isThisActive && pCfg.transport === 'pkce' ? '保存模型配置' : `启用 ${escHtml(def.shortName)}`}
                </button>`
              : '<span></span>'
          }
          <button type="button" class="btn-primary" id="btnStartPkceOAuth">
            ${snap.hasPkceToken ? `重新跳转 ${escHtml(def.shortName)} 授权 ↗` : `${escHtml(def.loginActionLabel)} ↗`}
          </button>
        </div>
      </div>
    `;
  } else {
    // Official Browser OAuth Card for OpenAI (GPT) / Anthropic (Claude) / Google (Gemini) / Moonshot (Kimi)
    const cli = snap.cli;
    const statusBadge = !snap.officialInstalled
      ? `<span class="cli-badge is-muted">本机未装官方登录组件 (${escHtml(def.cliId)})</span>`
      : snap.officialLoggedIn
        ? `<span class="cli-badge is-ok">已登录授权</span>`
        : `<span class="cli-badge is-warn">未登录</span>`;

    detailHtml = `
      <div class="oauth-provider-card">
        <div class="oauth-card-hdr">
          <div>
            <div class="cli-card-top">
              <span class="cli-name">${escHtml(def.name)}</span>
              <span class="cli-ver">${escHtml(def.domain)}</span>
              ${statusBadge}
            </div>
            <div class="cli-diag-meta">${escHtml(def.desc)}</div>
            ${cli?.installed && cli.authLabel ? `<div class="cli-path" style="margin-top:0.16rem;">当前状态：${escHtml(cli.authLabel)}</div>` : ''}
          </div>
        </div>

        ${renderCliOAuthSessionBox(def.id)}

        <div class="oauth-action-row">
          ${
            snap.officialInstalled
              ? `
                <button type="button" class="${snap.officialLoggedIn ? 'btn-subtle' : 'btn-primary'}" id="btnStartOfficialOAuth">
                  ${snap.officialLoggedIn ? `重新跳转 ${escHtml(def.shortName)} 登录 ↗` : `${escHtml(def.loginActionLabel)} ↗`}
                </button>
                ${
                  cli?.supportsAltLogin && cli.altLoginLabel
                    ? `<button type="button" class="btn-subtle btn-xs" id="btnStartAltOAuth">${escHtml(cli.altLoginLabel)}</button>`
                    : ''
                }
                ${
                  snap.officialLoggedIn
                    ? `<button type="button" class="${isThisActive ? 'btn-primary-sm' : 'btn-primary'}" id="btnEnableOfficialOAuth">
                        ${isThisActive ? `已启用 ${escHtml(def.shortName)} ✓` : `启用 ${escHtml(def.shortName)}`}
                      </button>`
                    : ''
                }
                ${
                  cli?.supportsLogout && snap.officialLoggedIn
                    ? `<button type="button" class="btn-subtle btn-xs" id="btnLogoutOfficialOAuth">退出登录</button>`
                    : ''
                }
              `
              : `<div class="subtitle-meta">本机未检测到 ${escHtml(def.name)} 官方登录工具，可安装后一键跳转官网登录，或点击下方使用自建 OAuth 2.0 (PKCE) Client ID 接入。</div>`
          }
        </div>

        <div class="cli-model-row">
          <span class="cli-model-label">模型名称（可选）</span>
          <input type="text" id="oauthProviderModelInput" class="text-input cli-model-input"
                 value="${escHtml(pCfg.model || '')}" placeholder="${escHtml(def.modelPlaceholder || '留空跟随默认模型')}" />
          <button type="button" class="btn-subtle btn-xs" id="btnSaveOfficialModel">保存</button>
        </div>

        <div style="display:flex;justify-content:flex-end;">
          <button type="button" class="mini-link-btn" id="btnExpandAdvancedPkce">使用自建 OAuth 2.0 Client ID (PKCE) 接入 ${escHtml(def.shortName)} -></button>
        </div>
      </div>
    `;
  }

  return `
    <div class="ai-mode-section">
      <div class="subtitle-meta">按 AI 运营商选择并点击跳转官网完成 OAuth 授权登录，各运营商登录态与模型设置互不影响。</div>
      <div class="oauth-provider-grid">${gridHtml}</div>
      ${detailHtml}
    </div>
  `;
}

function renderApiKeyModeHtml() {
  const prov = aiCfgCache?.provider || 'openai';
  const baseUrl =
    aiCfgCache?.baseUrl ||
    (prov === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1');
  const model = aiCfgCache?.model || (prov === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini');
  const hasKey = Boolean(aiCfgCache?.keyPreview);

  return `
    <div class="ai-mode-section">
      <div class="subtitle-meta">直接填入 API Key 调用 OpenAI 兼容接口或 Google Gemini API，密钥仅存于本地 pluto.config.json。</div>
      <div class="editor-grid-2">
        <div>
          <label class="field-label">服务商接口</label>
          <select id="aiProvider" class="select-input">
            <option value="openai" ${prov === 'openai' ? 'selected' : ''}>OpenAI 兼容（OpenAI / DeepSeek / 通义 / Ollama）</option>
            <option value="gemini" ${prov === 'gemini' ? 'selected' : ''}>Google Gemini API</option>
          </select>
        </div>
        <div>
          <label class="field-label">模型名称</label>
          <input id="aiModel" class="text-input" value="${escHtml(model)}" placeholder="gpt-4o-mini / deepseek-chat / gemini-2.5-flash" />
        </div>
      </div>
      <div>
        <label class="field-label">Base URL</label>
        <input id="aiBaseUrl" class="text-input" value="${escHtml(baseUrl)}" placeholder="https://api.openai.com/v1" />
      </div>
      <div>
        <label class="field-label">API Key ${hasKey ? `（当前已保存 ${escHtml(aiCfgCache.keyPreview)}，留空保持不变）` : ''}</label>
        <input id="aiApiKey" type="password" class="text-input" placeholder="${hasKey ? '输入新密钥以替换' : 'sk-... 或 Gemini API Key'}" />
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap;">
        ${hasKey ? `<button type="button" class="btn-danger" id="btnClearAiKey">清除密钥</button>` : '<span></span>'}
        <button type="button" class="btn-primary" id="btnSaveAiKeyCfg">保存并启用 API Key</button>
      </div>
    </div>
  `;
}

function renderAiTabHtml() {
  const aiReady = Boolean(aiCfgCache?.configured);
  const activeSummary = aiCfgCache?.activeSummary || '尚未配置 AI 引擎';
  const wtEnabled = aiCfgCache?.worktreeEnabled !== undefined ? Boolean(aiCfgCache.worktreeEnabled) : true;
  const maxWt = Math.max(1, Math.min(16, Math.round(Number(aiCfgCache?.maxWorktrees || 3)) || 3));

  let modePanelHtml = '';
  if (draftAiMode === 'probe') modePanelHtml = renderProbeModeHtml();
  else if (draftAiMode === 'oauth') modePanelHtml = renderOAuthModeHtml();
  else modePanelHtml = renderApiKeyModeHtml();

  const testResultHtml = lastActiveTestResult
    ? `<div class="ai-test-banner ${lastActiveTestResult.ok ? 'is-ok' : 'is-err'}">
        ${
          lastActiveTestResult.ok
            ? `连接通过 (${formatLatency(lastActiveTestResult.latencyMs)})：${escHtml(lastActiveTestResult.replyPreview || 'OK')}`
            : `连接失败：${escHtml(lastActiveTestResult.error || '未知错误')}`
        }
      </div>`
    : '';

  return `
    <div class="ai-settings-wrap">
      <div class="ai-status-bar ${aiReady ? 'is-ready' : ''}">
        <div class="ai-status-left">
          <span class="ai-status-dot ${aiReady ? 'is-ready' : ''}"></span>
          <div>
            <div class="ai-status-title">${aiReady ? '当前已启用' : '尚未启用 AI'}</div>
            <div class="subtitle-meta">${escHtml(activeSummary)}</div>
          </div>
        </div>
        <button type="button" class="btn-subtle btn-xs" id="btnTestActiveAi" ${testingActiveAi || !aiReady ? 'disabled' : ''}>
          ${testingActiveAi ? '测试中...' : '测试当前连接'}
        </button>
      </div>

      ${testResultHtml}

      <div class="ai-mode-tabs" role="tablist">
        <button type="button" class="ai-mode-tab ${draftAiMode === 'probe' ? 'active' : ''}" data-ai-mode="probe">
          探测模式${aiCfgCache?.mode === 'probe' && aiReady ? ' ✓' : ''}
        </button>
        <button type="button" class="ai-mode-tab ${draftAiMode === 'oauth' ? 'active' : ''}" data-ai-mode="oauth">
          OAuth 模式${aiCfgCache?.mode === 'oauth' && aiReady ? ' ✓' : ''}
        </button>
        <button type="button" class="ai-mode-tab ${draftAiMode === 'apikey' ? 'active' : ''}" data-ai-mode="apikey">
          API Key${aiCfgCache?.mode === 'apikey' && aiReady ? ' ✓' : ''}
        </button>
      </div>

      ${modePanelHtml}

      <div class="ai-shared-wt">
        <div class="settings-row">
          <div>
            <div class="settings-row-title">并行 Worktree 多方案修订</div>
            <div class="subtitle-meta">AI 执行批注修改时，默认在并行隔离分支生成多个候选改稿供对比采纳（三种接入模式均支持）</div>
          </div>
          <label style="display:inline-flex;align-items:center;gap:0.45rem;font-size:0.78rem;font-weight:600;cursor:pointer;">
            <input type="checkbox" id="aiWtEnabled" ${wtEnabled ? 'checked' : ''} />
            <span>开启</span>
          </label>
        </div>

        <div class="settings-row" id="aiWtMaxRow" style="${wtEnabled ? '' : 'opacity:0.5;'}">
          <div>
            <div class="settings-row-title">并行 Worktree 上限数量</div>
            <div class="subtitle-meta">单次修改 AI 最多可并行生成的候选方案上限（范围 1 到 16，由 AI 按学术语境自主决定实际数量）</div>
          </div>
          <div style="display:inline-flex;align-items:center;gap:0.35rem;">
            <input type="number" id="aiMaxWt" class="text-input" min="1" max="16" step="1"
                   value="${maxWt}" style="width:72px;text-align:center;padding:0.32rem 0.45rem;" ${wtEnabled ? '' : 'disabled'} />
            <span class="subtitle-meta">个</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderDevTabHtml() {
  const dc = devCfgCache || {
    engine: 'auto',
    model: '',
    permissionMode: 'workspace',
    autoSnapshot: true,
    autoRestart: true,
    customCommand: '',
    extraPrompt: '',
    configured: false,
    activeSummary: '自动选择最佳本机 CLI',
    availableEngines: [],
    appRoot: '',
    devStateDir: '',
  };
  const engines = Array.isArray(dc.availableEngines) ? dc.availableEngines : [];
  const engineOpts = [
    `<option value="auto" ${dc.engine === 'auto' ? 'selected' : ''}>自动选择最佳本机编码 CLI（推荐）</option>`,
    ...engines.map(
      c =>
        `<option value="${escHtml(c.id)}" ${dc.engine === c.id ? 'selected' : ''}>${escHtml(c.name)}${
          c.installed ? ' (已安装)' : ' (未安装)'
        }</option>`
    ),
    `<option value="custom" ${dc.engine === 'custom' ? 'selected' : ''}>自定义命令</option>`,
  ].join('');

  return `
    <div class="ai-settings-wrap">
      <div class="ai-status-bar ${dc.configured ? 'is-ready' : ''}">
        <div class="ai-status-left">
          <span class="ai-status-dot ${dc.configured ? 'is-ready' : ''}"></span>
          <div>
            <div class="ai-status-title">${dc.configured ? 'Dev Agent 就绪' : '尚未检测到可用编码引擎'}</div>
            <div class="subtitle-meta">${escHtml(dc.activeSummary || '')}</div>
          </div>
        </div>
        <span class="dev-cfg-tag">支持重启续跑</span>
      </div>

      <div class="editor-grid-2">
        <div>
          <label class="field-label">Dev 编码引擎 (Coding CLI)</label>
          <select id="devEngineSel" class="select-input">${engineOpts}</select>
        </div>
        <div>
          <label class="field-label">模型覆盖（可选）</label>
          <input id="devModelInput" class="text-input" value="${escHtml(dc.model || '')}" placeholder="留空跟随 CLI 默认模型" />
        </div>
      </div>

      <div id="devCustomCmdRow" class="${dc.engine === 'custom' ? '' : 'hidden'}">
        <label class="field-label">自定义执行命令（支持 {{PROMPT_FILE}} 或从 stdin 读取提示词）</label>
        <input id="devCustomCmdInput" class="text-input" value="${escHtml(dc.customCommand || '')}" placeholder="例如：opencode run &quot;$(cat {{PROMPT_FILE}})&quot;" />
      </div>

      <div class="settings-row">
        <div>
          <div class="settings-row-title">代码修改权限级别</div>
          <div class="subtitle-meta">「工作区自动改码」仅自动编辑 Pluto 源码并做语法校验；「完全自主」跳过全部命令行确认</div>
        </div>
        <select id="devPermMode" class="select-input" style="width:auto;">
          <option value="workspace" ${dc.permissionMode !== 'full' ? 'selected' : ''}>工作区自动改码（推荐）</option>
          <option value="full" ${dc.permissionMode === 'full' ? 'selected' : ''}>完全自主模式</option>
        </select>
      </div>

      <div class="settings-row">
        <div>
          <div class="settings-row-title">改前自动备份（支持一键回滚）</div>
          <div class="subtitle-meta">每次 Dev Agent 修改源码前自动留存文件快照，不污染论文数据与 Git 记录</div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:0.45rem;font-size:0.78rem;font-weight:600;cursor:pointer;">
          <input type="checkbox" id="devAutoSnapshot" ${dc.autoSnapshot !== false ? 'checked' : ''} />
          <span>开启</span>
        </label>
      </div>

      <div class="settings-row">
        <div>
          <div class="settings-row-title">后端源码变更后自动重启 Pluto 服务</div>
          <div class="subtitle-meta">当修改 server.mjs / lib / bin 且语法校验通过时自动平滑重启，Dev 对话与状态持久保留</div>
        </div>
        <label style="display:inline-flex;align-items:center;gap:0.45rem;font-size:0.78rem;font-weight:600;cursor:pointer;">
          <input type="checkbox" id="devAutoRestart" ${dc.autoRestart !== false ? 'checked' : ''} />
          <span>开启</span>
        </label>
      </div>

      <div>
        <label class="field-label">自定义开发规范 / 补充系统指令（可选）</label>
        <textarea id="devExtraPrompt" class="editor-textarea" rows="3" style="min-height:74px;font-family:inherit;" placeholder="例如：优先保持界面简洁紧凑、按钮统一使用圆角风格...">${escHtml(
          dc.extraPrompt || ''
        )}</textarea>
      </div>

      <div class="settings-row">
        <div style="min-width:0;flex:1;">
          <div class="settings-row-title">Pluto 应用源码目录 & Dev 持久化目录</div>
          <div class="subtitle-meta" style="word-break:break-all;">源码：${escHtml(dc.appRoot || '')}</div>
          <div class="subtitle-meta" style="word-break:break-all;">状态：${escHtml(dc.devStateDir || '')}</div>
        </div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
        <button type="button" class="btn-primary" id="btnSaveDevCfg">保存 Dev Agent 配置</button>
      </div>
    </div>
  `;
}

function renderSettingsModal() {
  const pid = encodeURIComponent(state.paperId);
  const paperName = state.paper?.badge || state.paperId;
  const aiReady = Boolean(aiCfgCache?.configured);
  const devReady = Boolean(devCfgCache?.configured);
  const annoMode = state.review.annoMode || 'full';

  let bodyHtml = '';
  if (activeTab === 'general') {
    bodyHtml = `
      <div class="settings-stack">
        <div class="settings-row">
          <div>
            <div class="settings-row-title">默认双语排布方式</div>
            <div class="subtitle-meta">「自动」会在包含表格或宽公式时自动切换为上下并列，其余保持左右并列</div>
          </div>
          <select id="setDefLayout" class="select-input" style="width:auto;">
            <option value="auto" ${state.prefs.defaultLayout === 'auto' ? 'selected' : ''}>自动适配（推荐）</option>
            <option value="horizontal" ${state.prefs.defaultLayout === 'horizontal' ? 'selected' : ''}>始终左右并列</option>
            <option value="vertical" ${state.prefs.defaultLayout === 'vertical' ? 'selected' : ''}>始终上下并列</option>
          </select>
        </div>

        <div class="settings-row">
          <div>
            <div class="settings-row-title">正文字号</div>
            <div class="subtitle-meta">调整卡片与全文模式下的正文阅读字号</div>
          </div>
          <select id="setFontScale" class="select-input" style="width:auto;">
            <option value="compact" ${state.prefs.fontScale === 'compact' ? 'selected' : ''}>紧凑</option>
            <option value="normal" ${state.prefs.fontScale === 'normal' ? 'selected' : ''}>标准</option>
            <option value="large" ${state.prefs.fontScale === 'large' ? 'selected' : ''}>舒展</option>
          </select>
        </div>

        <div class="settings-row">
          <div>
            <div class="settings-row-title">审阅标注与 AI 对话框</div>
            <div class="subtitle-meta">控制正文中划词高亮、图片框选批注与 Pluto AI 对话区的显示</div>
          </div>
          <select id="setAnnoMode" class="select-input" style="width:auto;">
            <option value="full" ${annoMode === 'full' ? 'selected' : ''}>完整模式（批注 + AI 对话）</option>
            <option value="badges" ${annoMode === 'badges' ? 'selected' : ''}>仅数据标注（隐藏批注与对话）</option>
            <option value="clean" ${annoMode === 'clean' ? 'selected' : ''}>纯净阅读模式</option>
          </select>
        </div>

        <div class="settings-row">
          <div style="min-width:0;flex:1;">
            <div class="settings-row-title">数据目录 (Vault)</div>
            <div class="subtitle-meta" style="word-break:break-all;">${escHtml(
              systemInfoCache?.dataDir || '本地默认目录'
            )}</div>
            <div class="subtitle-meta" style="margin-top:0.15rem;">终端运行 <code>pluto use ~/PlutoVault</code> 可切换至任意独立同步目录（如 iCloud / Syncthing / 私有 Git 库）</div>
          </div>
          ${
            systemInfoCache?.dataDir
              ? `<button type="button" class="btn-subtle btn-xs" id="btnCopyVaultDir">复制路径</button>`
              : ''
          }
        </div>

        <div class="settings-row">
          <div>
            <div class="settings-row-title">快捷键速查</div>
            <div class="subtitle-meta">⌘K 全局搜索 / ⌘, 打开设置 / ← → 切换卡片 / 正文输入 @ 或 /cite 插入文献</div>
          </div>
        </div>
      </div>
    `;
  } else if (activeTab === 'ai') {
    bodyHtml = renderAiTabHtml();
  } else if (activeTab === 'dev') {
    bodyHtml = renderDevTabHtml();
  } else if (activeTab === 'importPaper') {
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:0.75rem;">
        <div class="ie-dropzone" id="iePaperDrop">
          <label for="iePaperFile" class="ie-file-btn">
            ${icon('upload', 15)}
            <span>选择 .md / .pdf / .html 文件</span>
          </label>
          <input id="iePaperFile" type="file" accept=".md,.pdf,.html,.htm,text/markdown,application/pdf,text/html" style="display:none;" />
          <span id="iePaperFileName" class="subtitle-meta">${escHtml(selectedImportFile ? selectedImportFile.name : '支持拖拽文件到此处')}</span>
        </div>

        <label style="display:inline-flex;align-items:center;gap:0.45rem;font-size:0.78rem;cursor:pointer;">
          <input type="checkbox" id="ieUseAi" ${aiReady ? 'checked' : ''} />
          <span>规则解析后使用 AI 辅助规范标题与卡片格式${aiReady ? '' : '（未配置 AI 时自动仅使用规则解析）'}</span>
        </label>

        <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
          <button type="button" class="btn-subtle" id="ieCancelBtn">取消</button>
          <button type="button" class="btn-primary" id="ieDoImportPaper" ${selectedImportMeta ? '' : 'disabled'}>一键导入</button>
        </div>
      </div>
    `;
  } else if (activeTab === 'export') {
    bodyHtml = `
      <div class="ie-grid">
        <div class="ie-card" data-dl-url="/api/papers/${pid}/export?format=tex" data-dl-label="LaTeX (.tex)">
          <div class="ie-card-icon">${icon('fileCode', 18)}</div>
          <div class="ie-card-body">
            <div class="ie-card-title">LaTeX 源码 (.tex)</div>
            <div class="ie-card-sub">适配 Overleaf，含 booktabs 表格与 bibliography</div>
          </div>
          <span class="ie-card-dl">${icon('download', 14)}</span>
        </div>

        <div class="ie-card">
          <div class="ie-card-icon">${icon('fileText', 18)}</div>
          <div class="ie-card-body">
            <div class="ie-card-title">Markdown (.md)</div>
            <div class="ie-lang-row">
              <select id="ieMdLang" class="select-input" style="width:auto;padding:0.2rem 0.42rem;font-size:0.72rem;">
                <option value="both" ${mdExportLang === 'both' ? 'selected' : ''}>双语</option>
                <option value="zh" ${mdExportLang === 'zh' ? 'selected' : ''}>中文</option>
                <option value="en" ${mdExportLang === 'en' ? 'selected' : ''}>English</option>
              </select>
              <button type="button" class="btn-subtle" style="padding:0.2rem 0.55rem;font-size:0.72rem;" id="btnDlMd">导出</button>
            </div>
          </div>
        </div>

        <div class="ie-card" data-dl-url="/api/papers/${pid}/export-html" data-dl-label="离线 HTML">
          <div class="ie-card-icon">${icon('globe', 18)}</div>
          <div class="ie-card-body">
            <div class="ie-card-title">离线双语 HTML (.html)</div>
            <div class="ie-card-sub">单文件分享稿，浏览器双击即可打开</div>
          </div>
          <span class="ie-card-dl">${icon('download', 14)}</span>
        </div>

        <div class="ie-card" data-dl-url="/api/library/export-bib" data-dl-label="BibTeX (.bib)">
          <div class="ie-card-icon">${icon('bookOpen', 18)}</div>
          <div class="ie-card-body">
            <div class="ie-card-title">参考文献库 (.bib)</div>
            <div class="ie-card-sub">标准 BibTeX，当前共 ${state.library.entries.length} 条</div>
          </div>
          <span class="ie-card-dl">${icon('download', 14)}</span>
        </div>

        <div class="ie-card" data-dl-url="/api/papers/${pid}/export?format=json" data-dl-label="完整备份 (.json)">
          <div class="ie-card-icon">${icon('database', 18)}</div>
          <div class="ie-card-body">
            <div class="ie-card-title">完整备份 (.json)</div>
            <div class="ie-card-sub">打包全部卡片、批注、图表与文献</div>
          </div>
          <span class="ie-card-dl">${icon('download', 14)}</span>
        </div>
      </div>
    `;
  } else {
    bodyHtml = `
      <div style="display:flex;flex-direction:column;gap:0.7rem;">
        <div class="ie-dropzone">
          <label for="ieBibFile" class="ie-file-btn">
            ${icon('upload', 15)}
            <span>选择 .bib 文件</span>
          </label>
          <input id="ieBibFile" type="file" accept=".bib,.txt" style="display:none;" />
          <span id="ieBibFileName" class="subtitle-meta">也可直接粘贴 BibTeX</span>
        </div>
        <textarea id="ieBibText" class="editor-textarea" rows="8" placeholder="@inproceedings{key2026,\n  title = {...},\n  author = {...},\n  year = {2026}\n}"></textarea>
        <div style="display:flex;justify-content:flex-end;gap:0.5rem;">
          <button type="button" class="btn-subtle" id="ieCancelBtn">取消</button>
          <button type="button" class="btn-primary" id="ieDoImportBib">导入到文献库</button>
        </div>
      </div>
    `;
  }

  openModal(`
    <div class="settings-modal-root">
      <div class="modal-hdr">
        <div style="display:flex;align-items:center;gap:0.45rem;">
          ${icon('settings', 16)}
          <h3>设置 (${escHtml(paperName)})</h3>
        </div>
        <button type="button" class="icon-close" id="ieCloseBtn">${icon('x', 16)}</button>
      </div>

      <div class="ie-tabs" role="tablist">
        <button type="button" class="ie-tab ${activeTab === 'general' ? 'active' : ''}" data-set-tab="general">常规</button>
        <button type="button" class="ie-tab ${activeTab === 'ai' ? 'active' : ''}" data-set-tab="ai">AI 配置${aiReady ? ' ✓' : ''}</button>
        <button type="button" class="ie-tab ${activeTab === 'dev' ? 'active' : ''}" data-set-tab="dev">${icon('wrench', 12)} Dev Agent${devReady ? ' ✓' : ''}</button>
        <button type="button" class="ie-tab ${activeTab === 'importPaper' ? 'active' : ''}" data-set-tab="importPaper">导入论文</button>
        <button type="button" class="ie-tab ${activeTab === 'export' ? 'active' : ''}" data-set-tab="export">导出与备份</button>
        <button type="button" class="ie-tab ${activeTab === 'importBib' ? 'active' : ''}" data-set-tab="importBib">导入 BibTeX</button>
      </div>

      <div class="ie-body">${bodyHtml}</div>
    </div>
  `);

  document.getElementById('ieCloseBtn')?.addEventListener('click', closeSettingsClean);
  document.getElementById('ieCancelBtn')?.addEventListener('click', closeSettingsClean);
  document.querySelectorAll('[data-set-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.setTab;
      renderSettingsModal();
      if (activeTab === 'ai' && !cliListCache) {
        refreshCliList({ silent: false });
      }
    });
  });

  if (activeTab === 'general') {
    document.getElementById('setDefLayout')?.addEventListener('change', e => {
      savePrefs({ defaultLayout: e.target.value });
      triggerRender();
      showToast('已更新默认排布方式');
    });
    document.getElementById('setFontScale')?.addEventListener('change', e => {
      savePrefs({ fontScale: e.target.value });
      showToast('已更新正文字号');
    });
    document.getElementById('setAnnoMode')?.addEventListener('change', async e => {
      state.review.annoMode = e.target.value;
      await persistReviewNow();
      triggerRender();
      showToast('已更新阅读模式');
    });
    document.getElementById('btnCopyVaultDir')?.addEventListener('click', () => {
      if (systemInfoCache?.dataDir) copyText(systemInfoCache.dataDir, '已复制数据目录路径');
    });
  } else if (activeTab === 'dev') {
    const engSel = document.getElementById('devEngineSel');
    const customRow = document.getElementById('devCustomCmdRow');
    engSel?.addEventListener('change', () => {
      customRow?.classList.toggle('hidden', engSel.value !== 'custom');
    });
    document.getElementById('btnSaveDevCfg')?.addEventListener('click', async () => {
      try {
        const saved = await api.saveDevConfig({
          engine: engSel?.value || 'auto',
          model: (document.getElementById('devModelInput')?.value || '').trim(),
          permissionMode: document.getElementById('devPermMode')?.value === 'full' ? 'full' : 'workspace',
          autoSnapshot: Boolean(document.getElementById('devAutoSnapshot')?.checked),
          autoRestart: Boolean(document.getElementById('devAutoRestart')?.checked),
          customCommand: (document.getElementById('devCustomCmdInput')?.value || '').trim(),
          extraPrompt: (document.getElementById('devExtraPrompt')?.value || '').trim(),
        });
        devCfgCache = saved;
        window.dispatchEvent(new CustomEvent('pluto:dev-config-updated', { detail: saved }));
        showToast(`已保存 Dev Agent 配置 (${saved.activeSummary})`);
        renderSettingsModal();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    });
  } else if (activeTab === 'export') {
    document.querySelectorAll('[data-dl-url]').forEach(card => {
      card.addEventListener('click', () => triggerDownload(card.dataset.dlUrl, card.dataset.dlLabel));
    });
    const langSel = document.getElementById('ieMdLang');
    langSel?.addEventListener('change', () => {
      mdExportLang = langSel.value;
    });
    document.getElementById('btnDlMd')?.addEventListener('click', e => {
      e.stopPropagation();
      triggerDownload(`/api/papers/${pid}/export?format=md&lang=${mdExportLang}`, `Markdown (${mdExportLang})`);
    });
  } else if (activeTab === 'importPaper') {
    const fileInput = document.getElementById('iePaperFile');
    const dropzone = document.getElementById('iePaperDrop');
    const nameEl = document.getElementById('iePaperFileName');
    const importBtn = document.getElementById('ieDoImportPaper');

    const loadPaperFile = async file => {
      if (!file) return;
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!['md', 'pdf', 'html', 'htm'].includes(ext)) {
        showToast('仅支持 .md、.pdf 或 .html 文件');
        return;
      }
      selectedImportFile = file;
      nameEl.textContent = `${file.name}（读取中...）`;
      importBtn.disabled = true;
      try {
        if (ext === 'pdf') {
          const base64 = await readFileAsBase64(file);
          selectedImportMeta = { filename: file.name, format: 'pdf', base64 };
        } else {
          const content = await file.text();
          selectedImportMeta = { filename: file.name, format: ext === 'htm' ? 'html' : ext, content };
        }
        nameEl.textContent = file.name;
        importBtn.disabled = false;
      } catch (err) {
        selectedImportMeta = null;
        nameEl.textContent = `读取失败：${err.message}`;
      }
    };

    fileInput?.addEventListener('change', () => loadPaperFile(fileInput.files?.[0]));
    if (dropzone) {
      dropzone.addEventListener('dragover', e => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone.addEventListener('drop', e => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        loadPaperFile(e.dataTransfer?.files?.[0]);
      });
    }

    importBtn?.addEventListener('click', async () => {
      if (!selectedImportMeta) return showToast('请先选择文件');
      const useAI = Boolean(document.getElementById('ieUseAi')?.checked);
      importBtn.disabled = true;
      importBtn.textContent = useAI ? '解析并 AI 规范中...' : '解析导入中...';
      try {
        const res = await api.importPaper({ ...selectedImportMeta, useAI });
        closeSettingsClean();
        await switchPaper(res.paper.id);
        const suffix = res.aiRefined ? '（已 AI 规范格式）' : '';
        showToast(`已导入「${res.paper.badge || res.paper.id}」共 ${res.cardCount} 张卡片${suffix}`);
      } catch (err) {
        showToast(`导入失败：${err.message}`);
        importBtn.disabled = false;
        importBtn.textContent = '一键导入';
      }
    });
  } else if (activeTab === 'importBib') {
    const bibFile = document.getElementById('ieBibFile');
    const bibText = document.getElementById('ieBibText');
    bibFile?.addEventListener('change', async () => {
      const f = bibFile.files?.[0];
      if (!f) return;
      document.getElementById('ieBibFileName').textContent = f.name;
      bibText.value = await f.text();
    });
    document.getElementById('ieDoImportBib')?.addEventListener('click', async () => {
      const rawBib = bibText.value.trim();
      if (!rawBib) return showToast('请先选择或粘贴 BibTeX');
      try {
        const res = await api.importBibTeX(rawBib, '未分类');
        state.library = { entries: res.entries, meta: res.meta, rawBib: res.rawBib };
        updateSidebarBadges();
        closeSettingsClean();
        triggerRender();
        showToast(`BibTeX 导入成功：新增 ${res.added.length} 条，更新 ${res.updated.length} 条`);
      } catch (err) {
        showToast(`导入失败：${err.message}`);
      }
    });
  } else if (activeTab === 'ai') {
    bindAiTabEvents();
  }
}

async function beginCliOAuthFlow(providerOrCliId, { useAlt = false } = {}) {
  stopOAuthPolling();
  try {
    const res = await api.startCliOAuth(providerOrCliId, { useAlt });
    if (!res.ok) return showToast(res.error || '无法发起 OAuth 登录');
    activeCliOAuthSession = res.session;
    draftAiMode = 'oauth';
    if (res.session?.providerId) {
      draftOAuthProvider = res.session.providerId;
      expandedAdvancedPkce.delete(res.session.providerId);
    }
    if (res.session?.autoOpenInFrontend && res.session?.authUrl && !openedOAuthSessionIds.has(res.session.sessionId)) {
      openedOAuthSessionIds.add(res.session.sessionId);
      window.open(res.session.authUrl, '_blank', 'noopener,noreferrer');
    }
    renderSettingsModal();

    oauthPollTimer = setInterval(async () => {
      if (!activeCliOAuthSession || activeCliOAuthSession.status !== 'pending' || !isSettingsModalOpen()) {
        stopOAuthPolling();
        return;
      }
      try {
        const st = await api.getCliOAuthStatus(activeCliOAuthSession.sessionId);
        if (!st.ok) return;
        const prevLogLen = activeCliOAuthSession.outputLog?.length || 0;
        const prevUrl = activeCliOAuthSession.authUrl || '';
        const prevCode = activeCliOAuthSession.deviceCode || '';
        const prevStatus = activeCliOAuthSession.status;
        activeCliOAuthSession = st.session;

        // Auto-open captured official auth URL for device/CLI flows that don't launch browser directly (e.g. Kimi)
        if (
          st.session.autoOpenInFrontend &&
          st.session.authUrl &&
          !openedOAuthSessionIds.has(st.session.sessionId)
        ) {
          openedOAuthSessionIds.add(st.session.sessionId);
          window.open(st.session.authUrl, '_blank', 'noopener,noreferrer');
        }

        const changed =
          st.session.status !== prevStatus ||
          (st.session.authUrl || '') !== prevUrl ||
          (st.session.deviceCode || '') !== prevCode ||
          (st.session.outputLog?.length || 0) !== prevLogLen;

        if (st.session.status === 'success') {
          stopOAuthPolling();
          const pid = st.session.providerId || draftOAuthProvider;
          const saved = await api.saveAiConfig({
            mode: 'oauth',
            oauth: {
              provider: pid,
              providers: { [pid]: { transport: 'official' } },
            },
          });
          aiCfgCache = saved;
          state.aiConfigured = Boolean(saved.configured);
          showToast(`${st.session.providerName || pid} OAuth 授权成功，已自动启用`);
          await refreshCliList({ silent: true });
          if (activeTab === 'ai' && isSettingsModalOpen()) renderSettingsModal();
          return;
        }
        if (st.session.status === 'error') {
          stopOAuthPolling();
        }
        if (changed && activeTab === 'ai' && isSettingsModalOpen()) {
          renderSettingsModal();
        }
      } catch {}
    }, 1000);
  } catch (err) {
    showToast(`启动 OAuth 登录失败：${err.message}`);
  }
}

function bindAiTabEvents() {
  // Mode tabs
  document.querySelectorAll('[data-ai-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      draftAiMode = btn.dataset.aiMode;
      lastActiveTestResult = null;
      renderSettingsModal();
      if ((draftAiMode === 'probe' || draftAiMode === 'oauth') && !cliListCache) {
        refreshCliList({ silent: false });
      }
    });
  });

  // Top active AI connection test
  document.getElementById('btnTestActiveAi')?.addEventListener('click', async () => {
    testingActiveAi = true;
    lastActiveTestResult = null;
    renderSettingsModal();
    try {
      lastActiveTestResult = await api.testAiConnection();
    } catch (err) {
      lastActiveTestResult = { ok: false, error: err.message };
    } finally {
      testingActiveAi = false;
      if (activeTab === 'ai' && isSettingsModalOpen()) {
        renderSettingsModal();
      }
    }
  });

  // Shared Worktree settings (auto-save on change)
  const wtCheck = document.getElementById('aiWtEnabled');
  const wtMaxInp = document.getElementById('aiMaxWt');
  const wtMaxRow = document.getElementById('aiWtMaxRow');
  const persistWorktree = async () => {
    const enabled = Boolean(wtCheck?.checked);
    const parsed = Math.round(Number(wtMaxInp?.value || 3));
    const maxW = Math.max(1, Math.min(16, Number.isFinite(parsed) && parsed > 0 ? parsed : 3));
    if (wtMaxInp) {
      wtMaxInp.value = String(maxW);
      wtMaxInp.disabled = !enabled;
    }
    if (wtMaxRow) wtMaxRow.style.opacity = enabled ? '1' : '0.5';
    try {
      aiCfgCache = await api.saveAiConfig({ worktreeEnabled: enabled, maxWorktrees: maxW });
      showToast(enabled ? `已开启并行 Worktree（上限 ${maxW} 个方案）` : '已关闭并行 Worktree');
    } catch (err) {
      showToast(`保存失败：${err.message}`);
    }
  };
  wtCheck?.addEventListener('change', persistWorktree);
  wtMaxInp?.addEventListener('change', persistWorktree);
  wtMaxInp?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      wtMaxInp.blur();
    }
  });

  // Mode 1: Probe CLI events
  if (draftAiMode === 'probe') {
    document.getElementById('btnProbeAllClis')?.addEventListener('click', async () => {
      probingTarget = 'all';
      renderSettingsModal();
      try {
        const res = await api.probeAiClis({ target: 'all', autoSelect: true });
        cliListCache = res.clis || [];
        if (res.config) {
          aiCfgCache = res.config;
          state.aiConfigured = Boolean(aiCfgCache.configured);
        }
        const passed = (res.probed || []).filter(r => r.installed && r.reachable);
        if (passed.length) {
          if (aiCfgCache.mode !== 'probe' && aiCfgCache.probe?.selectedCli) {
            aiCfgCache = await api.saveAiConfig({
              mode: 'probe',
              probe: { selectedCli: aiCfgCache.probe.selectedCli },
            });
            state.aiConfigured = Boolean(aiCfgCache.configured);
          }
          showToast(`探测完成：${passed.length} 个本机 CLI 连通通过`);
        } else {
          showToast('探测完成，暂无直接通过连通测试的 CLI，请查看诊断提示');
        }
      } catch (err) {
        const msg = /Unknown API endpoint/i.test(err.message)
          ? '服务端仍是旧进程，请重启 node server.mjs (npm start) 后重试'
          : err.message;
        showToast(`探测失败：${msg}`);
      } finally {
        probingTarget = null;
        if (activeTab === 'ai' && isSettingsModalOpen()) renderSettingsModal();
      }
    });

    document.querySelectorAll('[data-probe-one]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cliId = btn.dataset.probeOne;
        probingTarget = cliId;
        renderSettingsModal();
        try {
          const res = await api.probeAiClis({ target: cliId, autoSelect: false });
          cliListCache = res.clis || [];
          if (res.config) aiCfgCache = res.config;
          const item = (res.probed || []).find(r => r.id === cliId);
          if (item?.reachable) {
            showToast(`${item.name} 连通通过 (${formatLatency(item.latencyMs)})`);
          } else {
            showToast(`${item?.name || cliId} 连通未通过：${item?.error || '请检查登录态'}`);
          }
        } catch (err) {
          showToast(`测试失败：${err.message}`);
        } finally {
          probingTarget = null;
          if (activeTab === 'ai' && isSettingsModalOpen()) renderSettingsModal();
        }
      });
    });

    document.querySelectorAll('[data-select-cli]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cliId = btn.dataset.selectCli;
        try {
          aiCfgCache = await api.saveAiConfig({
            mode: 'probe',
            probe: { selectedCli: cliId },
          });
          state.aiConfigured = Boolean(aiCfgCache.configured);
          lastActiveTestResult = null;
          showToast(`已切换至本机 CLI 探测模式 (${aiCfgCache.activeSummary})`);
          renderSettingsModal();
        } catch (err) {
          showToast(`切换失败：${err.message}`);
        }
      });
    });

    document.querySelectorAll('[data-jump-oauth]').forEach(btn => {
      btn.addEventListener('click', () => {
        const cliId = btn.dataset.jumpOauth;
        beginCliOAuthFlow(cliId);
      });
    });

    document.querySelectorAll('[data-save-cli-model]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const cliId = btn.dataset.saveCliModel;
        const inp = document.querySelector(`[data-cli-model-input="${cliId}"]`);
        const val = (inp?.value || '').trim();
        try {
          aiCfgCache = await api.saveAiConfig({
            mode: 'probe',
            probe: { selectedCli: cliId, modelOverrides: { [cliId]: val } },
          });
          showToast(val ? `已保存 ${cliId} 模型覆盖：${val}` : `已恢复 ${cliId} 默认模型`);
          renderSettingsModal();
        } catch (err) {
          showToast(`保存失败：${err.message}`);
        }
      });
    });
  }

  // Mode 2: Provider-centric OAuth events
  if (draftAiMode === 'oauth') {
    const catalog = getOAuthCatalog();
    const def = catalog.find(p => p.id === draftOAuthProvider) || catalog[0];

    document.querySelectorAll('[data-oauth-provider]').forEach(btn => {
      btn.addEventListener('click', () => {
        draftOAuthProvider = btn.dataset.oauthProvider;
        pkcePendingUrl = '';
        renderSettingsModal();
      });
    });

    // Official provider OAuth buttons
    document.getElementById('btnStartOfficialOAuth')?.addEventListener('click', () => {
      beginCliOAuthFlow(def.id, { useAlt: false });
    });

    document.getElementById('btnStartAltOAuth')?.addEventListener('click', () => {
      beginCliOAuthFlow(def.id, { useAlt: true });
    });

    document.getElementById('btnEnableOfficialOAuth')?.addEventListener('click', async () => {
      const modelVal = (document.getElementById('oauthProviderModelInput')?.value || '').trim();
      try {
        aiCfgCache = await api.saveAiConfig({
          mode: 'oauth',
          oauth: {
            provider: def.id,
            providers: { [def.id]: { transport: 'official', model: modelVal } },
          },
        });
        state.aiConfigured = Boolean(aiCfgCache.configured);
        lastActiveTestResult = null;
        showToast(`已启用 ${aiCfgCache.activeSummary}`);
        renderSettingsModal();
      } catch (err) {
        showToast(`启用失败：${err.message}`);
      }
    });

    document.getElementById('btnLogoutOfficialOAuth')?.addEventListener('click', async () => {
      if (!def.cliId) return;
      try {
        const r = await api.logoutCliOAuth(def.cliId);
        showToast(r.ok ? `已退出 ${def.name} 登录态` : r.output || '退出未完成');
        await refreshCliList({ silent: false });
      } catch (err) {
        showToast(`退出失败：${err.message}`);
      }
    });

    document.getElementById('btnSaveOfficialModel')?.addEventListener('click', async () => {
      const val = (document.getElementById('oauthProviderModelInput')?.value || '').trim();
      try {
        aiCfgCache = await api.saveAiConfig({
          oauth: {
            providers: { [def.id]: { model: val } },
          },
        });
        showToast(val ? `已保存 ${def.shortName} 模型：${val}` : `已恢复 ${def.shortName} 默认模型`);
        renderSettingsModal();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    });

    document.getElementById('btnExpandAdvancedPkce')?.addEventListener('click', () => {
      expandedAdvancedPkce.add(def.id);
      renderSettingsModal();
    });

    document.getElementById('btnSwitchBackOfficial')?.addEventListener('click', async () => {
      expandedAdvancedPkce.delete(def.id);
      try {
        aiCfgCache = await api.saveAiConfig({
          oauth: {
            providers: { [def.id]: { transport: 'official' } },
          },
        });
      } catch {}
      renderSettingsModal();
    });

    // Active OAuth live session controls
    document.getElementById('btnCopyOAuthUrl')?.addEventListener('click', () => {
      if (activeCliOAuthSession?.authUrl) copyText(activeCliOAuthSession.authUrl, '已复制授权链接');
    });
    document.getElementById('btnCopyDeviceCode')?.addEventListener('click', () => {
      if (activeCliOAuthSession?.deviceCode) copyText(activeCliOAuthSession.deviceCode, '已复制设备验证码');
    });
    document.getElementById('btnSubmitCliOAuthCode')?.addEventListener('click', async () => {
      const code = (document.getElementById('cliOAuthCodeInput')?.value || '').trim();
      if (!code || !activeCliOAuthSession) return showToast('请输入授权码');
      try {
        await api.submitCliOAuthCode(activeCliOAuthSession.sessionId, code);
        showToast('已提交授权码，等待验证...');
      } catch (err) {
        showToast(`提交失败：${err.message}`);
      }
    });
    document.getElementById('btnCancelCliOAuth')?.addEventListener('click', async () => {
      stopOAuthPolling();
      if (activeCliOAuthSession) {
        try {
          await api.cancelCliOAuth(activeCliOAuthSession.sessionId);
        } catch {}
        activeCliOAuthSession = null;
      }
      renderSettingsModal();
    });
    document.getElementById('btnDismissCliOAuth')?.addEventListener('click', () => {
      activeCliOAuthSession = null;
      renderSettingsModal();
    });

    // PKCE controls (OpenRouter / Custom / Advanced PKCE for any provider)
    document.getElementById('btnCopyCallbackUri')?.addEventListener('click', () => {
      copyText(`${window.location.origin}/api/ai/oauth/callback`, '已复制本地回调地址');
    });

    const collectPkceForm = () => {
      const model = (document.getElementById('oauthPkceModel')?.value || '').trim();
      if (def.id === 'openrouter') {
        return {
          providerId: 'openrouter',
          model: model || 'openai/gpt-4o-mini',
        };
      }
      return {
        providerId: def.id,
        authorizeUrl: (document.getElementById('oauthAuthUrl')?.value || '').trim(),
        tokenUrl: (document.getElementById('oauthTokenUrl')?.value || '').trim(),
        clientId: (document.getElementById('oauthClientId')?.value || '').trim(),
        clientSecret: (document.getElementById('oauthClientSecret')?.value || '').trim(),
        apiBaseUrl: (document.getElementById('oauthApiBase')?.value || '').trim(),
        scope: (document.getElementById('oauthScope')?.value || '').trim(),
        apiFormat: document.getElementById('oauthApiFormat')?.value === 'gemini' ? 'gemini' : 'openai',
        model: model || def.defaultModel || 'gpt-4o-mini',
      };
    };

    document.getElementById('btnStartPkceOAuth')?.addEventListener('click', async () => {
      try {
        const res = await api.startPkceOAuth(collectPkceForm());
        if (!res.ok || !res.authUrl) return showToast(res.error || '无法生成 OAuth 授权地址');
        pkcePendingUrl = res.authUrl;
        const win = window.open(res.authUrl, 'pluto_oauth_popup', 'width=560,height=720');
        if (!win) {
          showToast('浏览器拦截了弹窗，请点击下方链接手动打开授权页');
        } else {
          showToast(`已跳转至 ${def.domain} 授权页面，完成后自动回填`);
        }
        renderSettingsModal();
      } catch (err) {
        showToast(`发起 OAuth 失败：${err.message}`);
      }
    });

    document.getElementById('btnSavePkceCfg')?.addEventListener('click', async () => {
      const form = collectPkceForm();
      try {
        aiCfgCache = await api.saveAiConfig({
          mode: 'oauth',
          oauth: {
            provider: def.id,
            providers: {
              [def.id]: {
                transport: 'pkce',
                ...form,
              },
            },
          },
        });
        state.aiConfigured = Boolean(aiCfgCache.configured);
        lastActiveTestResult = null;
        showToast(`已启用 ${def.name} (OAuth)`);
        renderSettingsModal();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    });

    document.getElementById('btnRevokePkce')?.addEventListener('click', async () => {
      try {
        aiCfgCache = await api.revokePkceOAuth(def.id);
        state.aiConfigured = Boolean(aiCfgCache.configured);
        showToast(`已退出 ${def.name} 授权`);
        renderSettingsModal();
      } catch (err) {
        showToast(`撤销失败：${err.message}`);
      }
    });
  }

  // Mode 3: API Key events
  if (draftAiMode === 'apikey') {
    const provSel = document.getElementById('aiProvider');
    const baseInp = document.getElementById('aiBaseUrl');
    const modelInp = document.getElementById('aiModel');
    const keyInp = document.getElementById('aiApiKey');

    provSel?.addEventListener('change', () => {
      if (provSel.value === 'gemini') {
        if (!baseInp.value || baseInp.value.includes('openai')) {
          baseInp.value = 'https://generativelanguage.googleapis.com';
        }
        if (!modelInp.value || modelInp.value.startsWith('gpt')) {
          modelInp.value = 'gemini-2.5-flash';
        }
      } else {
        if (!baseInp.value || baseInp.value.includes('googleapis')) {
          baseInp.value = 'https://api.openai.com/v1';
        }
        if (!modelInp.value || modelInp.value.startsWith('gemini')) {
          modelInp.value = 'gpt-4o-mini';
        }
      }
    });

    document.getElementById('btnSaveAiKeyCfg')?.addEventListener('click', async () => {
      try {
        aiCfgCache = await api.saveAiConfig({
          mode: 'apikey',
          provider: provSel.value,
          baseUrl: baseInp.value.trim(),
          model: modelInp.value.trim(),
          apiKey: keyInp.value.trim(),
        });
        state.aiConfigured = Boolean(aiCfgCache.configured);
        lastActiveTestResult = null;
        showToast(aiCfgCache.configured ? '已保存并启用 API Key 模式' : '已保存配置（未填写 API Key）');
        renderSettingsModal();
      } catch (err) {
        showToast(`保存失败：${err.message}`);
      }
    });

    document.getElementById('btnClearAiKey')?.addEventListener('click', async () => {
      try {
        aiCfgCache = await api.saveAiConfig({
          mode: 'apikey',
          provider: provSel.value,
          baseUrl: baseInp.value.trim(),
          model: modelInp.value.trim(),
          clearKey: true,
        });
        state.aiConfigured = Boolean(aiCfgCache.configured);
        showToast('已清除 API Key');
        renderSettingsModal();
      } catch (err) {
        showToast(`清除失败：${err.message}`);
      }
    });
  }
}
