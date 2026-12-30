/**
 * Pluto AI Engine: Unified execution layer supporting three connection modes:
 * 1. `probe`  - Auto-discover local AI CLIs (agy, codex, claudecode, kimi, ...) and test real connectivity
 * 2. `oauth`  - Account OAuth (CLI OAuth flows with live URL/device-code capture + Standard OAuth 2.0 PKCE / OpenRouter PKCE)
 * 3. `apikey` - Direct OpenAI-compatible or Google Gemini API keys
 *
 * Zero external npm dependencies; uses Node built-in `crypto`, `child_process`, `fs`, `os`, `path`, and `fetch`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HOME = os.homedir();

const EXTRA_BIN_DIRS = [
  path.join(HOME, '.local', 'bin'),
  path.join(HOME, '.kimi-code', 'bin'),
  path.join(HOME, '.gemini', 'antigravity', 'bin'),
  path.join(HOME, '.npm-global', 'bin'),
  path.join(HOME, '.cargo', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

export const CLI_REGISTRY = [
  {
    id: 'agy',
    name: 'Antigravity (agy)',
    shortName: 'agy',
    oauthProviderName: 'Google / Antigravity',
    oauthHint: '使用 Google 账号通过 agy 完成 OAuth 授权登录',
    bins: ['agy'],
    primary: true,
    defaultModelHint: '默认（跟随 agy 当前模型）',
    modelPlaceholder: '留空使用默认，如 gemini-2.5-pro',
    versionArgs: ['--version'],
    authStatusArgs: ['login', '--status'],
    loginArgs: ['login'],
    altLoginArgs: ['login', '--no-browser'],
    altLoginLabel: '手动粘贴授权码登录',
    logoutArgs: ['logout'],
    supportsCodePaste: false,
    autoOpenInFrontend: false,
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    shortName: 'codex',
    oauthProviderName: 'OpenAI (ChatGPT)',
    oauthHint: '跳转 OpenAI 官方页面使用 ChatGPT 账号完成 OAuth 授权登录',
    bins: ['codex'],
    primary: true,
    defaultModelHint: '默认（跟随 Codex 当前模型）',
    modelPlaceholder: '留空使用默认，如 gpt-5.4 / o4-mini',
    versionArgs: ['--version'],
    authStatusArgs: ['login', 'status'],
    loginArgs: ['login'],
    altLoginArgs: ['login', '--device-auth'],
    altLoginLabel: '设备码登录',
    logoutArgs: ['logout'],
    supportsCodePaste: false,
    autoOpenInFrontend: false,
  },
  {
    id: 'claudecode',
    name: 'Claude Code',
    shortName: 'claude',
    oauthProviderName: 'Anthropic (Claude)',
    oauthHint: '跳转 Claude 官方页面使用 Anthropic 账号完成 OAuth 授权登录',
    bins: ['claude'],
    primary: true,
    defaultModelHint: '默认（跟随 Claude Code 当前模型）',
    modelPlaceholder: '留空使用默认，如 sonnet / opus',
    versionArgs: ['--version'],
    authStatusArgs: ['auth', 'status'],
    loginArgs: ['auth', 'login'],
    altLoginArgs: null,
    altLoginLabel: '',
    logoutArgs: ['auth', 'logout'],
    supportsCodePaste: false,
    autoOpenInFrontend: false,
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    shortName: 'kimi',
    oauthProviderName: 'Moonshot (Kimi)',
    oauthHint: '跳转 Kimi 官方页面完成设备码 OAuth 授权登录',
    bins: ['kimi'],
    primary: true,
    defaultModelHint: '默认（跟随 Kimi config.toml）',
    modelPlaceholder: '留空使用默认模型别名',
    versionArgs: ['--version'],
    authStatusArgs: ['doctor'],
    loginArgs: ['login'],
    altLoginArgs: null,
    altLoginLabel: '',
    logoutArgs: null,
    supportsCodePaste: false,
    autoOpenInFrontend: true,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    shortName: 'gemini',
    oauthProviderName: 'Google Gemini CLI',
    oauthHint: '使用本地 Gemini CLI 登录态',
    bins: ['gemini'],
    primary: false,
    defaultModelHint: '默认',
    modelPlaceholder: '留空使用默认，如 gemini-2.5-pro',
    versionArgs: ['--version'],
    authStatusArgs: null,
    loginArgs: null,
    logoutArgs: null,
    supportsCodePaste: false,
  },
  {
    id: 'opencode',
    name: 'OpenCode CLI',
    shortName: 'opencode',
    oauthProviderName: 'OpenCode',
    oauthHint: '使用本地 OpenCode CLI 登录态',
    bins: ['opencode'],
    primary: false,
    defaultModelHint: '默认',
    modelPlaceholder: '留空使用默认模型',
    versionArgs: ['--version'],
    authStatusArgs: null,
    loginArgs: null,
    logoutArgs: null,
    supportsCodePaste: false,
  },
];

export const OAUTH_PROVIDERS = [
  {
    id: 'openai',
    name: 'OpenAI (GPT)',
    shortName: 'OpenAI',
    domain: 'auth.openai.com',
    loginActionLabel: '前往 OpenAI 授权登录',
    desc: '跳转 OpenAI 官方页面使用 ChatGPT 账号完成 OAuth 授权登录',
    defaultTransport: 'official',
    cliId: 'codex',
    autoOpenInFrontend: false,
    defaultModel: '',
    modelPlaceholder: '留空跟随账号默认，如 gpt-5.4 / o4-mini',
    pkceDefaults: {
      authorizeUrl: 'https://auth.openai.com/oauth/authorize',
      tokenUrl: 'https://auth.openai.com/oauth/token',
      apiBaseUrl: 'https://api.openai.com/v1',
      apiFormat: 'openai',
      scope: 'openid profile email offline_access',
      requiresClientId: true,
    },
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    shortName: 'Claude',
    domain: 'claude.ai',
    loginActionLabel: '前往 Claude 授权登录',
    desc: '跳转 Claude 官方页面使用 Anthropic 账号完成 OAuth 授权登录',
    defaultTransport: 'official',
    cliId: 'claudecode',
    autoOpenInFrontend: false,
    defaultModel: '',
    modelPlaceholder: '留空跟随账号默认，如 sonnet / opus',
    pkceDefaults: {
      authorizeUrl: 'https://claude.ai/oauth/authorize',
      tokenUrl: 'https://console.anthropic.com/v1/oauth/token',
      apiBaseUrl: 'https://api.anthropic.com/v1',
      apiFormat: 'openai',
      scope: 'org:create_api_key user:profile user:inference',
      requiresClientId: true,
    },
  },
  {
    id: 'google',
    name: 'Google (Gemini)',
    shortName: 'Google',
    domain: 'accounts.google.com',
    loginActionLabel: '前往 Google 授权登录',
    desc: '跳转 Google 官方页面完成 OAuth 授权登录（支持默认账号或自建 Google Cloud OAuth Client）',
    defaultTransport: 'official',
    cliId: 'agy',
    autoOpenInFrontend: false,
    defaultModel: '',
    modelPlaceholder: '留空跟随默认，如 gemini-2.5-pro / gemini-2.5-flash',
    pkceDefaults: {
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      apiBaseUrl: 'https://generativelanguage.googleapis.com',
      apiFormat: 'gemini',
      scope: 'https://www.googleapis.com/auth/generative-language.retriever openid email',
      requiresClientId: true,
    },
  },
  {
    id: 'kimi',
    name: 'Moonshot (Kimi)',
    shortName: 'Kimi',
    domain: 'kimi.com',
    loginActionLabel: '前往 Kimi 授权登录',
    desc: '跳转 Kimi 官方页面完成 OAuth 授权登录',
    defaultTransport: 'official',
    cliId: 'kimi',
    autoOpenInFrontend: true,
    defaultModel: '',
    modelPlaceholder: '留空跟随 Kimi 默认模型',
    pkceDefaults: {
      authorizeUrl: 'https://www.kimi.com/oauth/authorize',
      tokenUrl: 'https://www.kimi.com/oauth/token',
      apiBaseUrl: 'https://api.moonshot.cn/v1',
      apiFormat: 'openai',
      scope: '',
      requiresClientId: true,
    },
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    shortName: 'OpenRouter',
    domain: 'openrouter.ai',
    loginActionLabel: '前往 OpenRouter 授权登录',
    desc: '跳转 OpenRouter 官方页面一键 PKCE 授权，免配 Client ID，支持 GPT / Claude / Gemini 全系列模型',
    defaultTransport: 'pkce',
    cliId: null,
    autoOpenInFrontend: true,
    defaultModel: 'openai/gpt-4o-mini',
    modelPlaceholder: 'openai/gpt-4o-mini / anthropic/claude-3.7-sonnet',
    pkceDefaults: {
      authorizeUrl: 'https://openrouter.ai/auth',
      tokenUrl: 'https://openrouter.ai/api/v1/auth/keys',
      apiBaseUrl: 'https://openrouter.ai/api/v1',
      apiFormat: 'openai',
      scope: '',
      requiresClientId: false,
    },
  },
  {
    id: 'custom',
    name: '自定义运营商',
    shortName: '自定义',
    domain: 'OAuth 2.0 PKCE',
    loginActionLabel: '前往授权登录',
    desc: '接入任意支持标准 OAuth 2.0 Authorization Code + PKCE 的第三方 AI 平台或企业网关',
    defaultTransport: 'pkce',
    cliId: null,
    autoOpenInFrontend: true,
    defaultModel: 'gpt-4o-mini',
    modelPlaceholder: 'gpt-4o-mini',
    pkceDefaults: {
      authorizeUrl: '',
      tokenUrl: '',
      apiBaseUrl: '',
      apiFormat: 'openai',
      scope: 'openid profile',
      requiresClientId: true,
    },
  },
];

const CLI_TO_OAUTH_PROVIDER = {
  codex: 'openai',
  claudecode: 'anthropic',
  agy: 'google',
  kimi: 'kimi',
};

function getOAuthProviderDef(providerId) {
  return OAUTH_PROVIDERS.find(p => p.id === providerId) || OAUTH_PROVIDERS[0];
}

function stripAnsi(str) {
  return String(str || '').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '\n');
}

function buildSearchDirs() {
  const pathEnv = String(process.env.PATH || '');
  const rawDirs = [...pathEnv.split(path.delimiter).filter(Boolean), ...EXTRA_BIN_DIRS];
  const seen = new Set();
  const out = [];
  for (const d of rawDirs) {
    const resolved = d.startsWith('~') ? path.join(HOME, d.slice(1)) : d;
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

function buildEnhancedEnv() {
  const dirs = buildSearchDirs();
  return {
    ...process.env,
    PATH: dirs.join(path.delimiter),
    NO_COLOR: '1',
    TERM: 'dumb',
  };
}

function isExecutableFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveCliBinary(cliSpec) {
  const dirs = buildSearchDirs();
  const bins = Array.isArray(cliSpec?.bins) ? cliSpec.bins : [];
  for (const binName of bins) {
    for (const dir of dirs) {
      const candidate = path.join(dir, binName);
      if (isExecutableFile(candidate)) {
        return { installed: true, binName, binPath: candidate };
      }
    }
  }
  return { installed: false, binName: bins[0] || cliSpec.id, binPath: '' };
}

function runProcessAsync(bin, args, { input = null, timeoutMs = 15000, cwd = undefined, env = undefined } = {}) {
  return new Promise(resolve => {
    const t0 = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    let child = null;

    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...result, durationMs: Date.now() - t0 });
    };

    try {
      child = spawn(bin, args, {
        cwd: cwd || process.cwd(),
        env: env || buildEnhancedEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return finish({ ok: false, code: -1, stdout: '', stderr: '', error: err.message || 'Spawn failed' });
    }

    timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, 1500);
      finish({
        ok: false,
        code: -1,
        timedOut: true,
        stdout,
        stderr,
        error: `Command timed out after ${Math.round(timeoutMs / 1000)}s`,
      });
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      finish({ ok: false, code: -1, stdout, stderr, error: err.message || 'Process error' });
    });
    child.on('close', code => {
      finish({ ok: code === 0, code: code ?? -1, stdout, stderr, error: code === 0 ? '' : `Exit code ${code}` });
    });

    if (input !== null && input !== undefined) {
      try {
        child.stdin.end(String(input), 'utf8');
      } catch {}
    } else {
      try {
        child.stdin.end();
      } catch {}
    }
  });
}

function runCodexJsonExec(bin, args, { input, timeoutMs = 45000, cwd = undefined, env = undefined }) {
  return new Promise(resolve => {
    const t0 = Date.now();
    let stderr = '';
    let lineBuf = '';
    let lastAgentText = '';
    let finalAnswerText = '';
    let turnError = '';
    let settled = false;
    let timer = null;
    let child = null;

    const killChild = () => {
      if (!child) return;
      const target = child;
      child = null;
      try {
        target.stdout?.destroy();
        target.stderr?.destroy();
      } catch {}
      try {
        target.kill('SIGTERM');
      } catch {}
      const hard = setTimeout(() => {
        try {
          target.kill('SIGKILL');
        } catch {}
      }, 500);
      hard.unref?.();
    };

    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...result, durationMs: Date.now() - t0 });
    };

    try {
      child = spawn(bin, args, {
        cwd: cwd || process.cwd(),
        env: env || buildEnhancedEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return finish({ ok: false, text: '', error: err.message || 'Codex spawn failed' });
    }

    timer = setTimeout(() => {
      killChild();
      const text = (finalAnswerText || lastAgentText || '').trim();
      if (text) {
        return finish({ ok: true, text });
      }
      finish({
        ok: false,
        text: '',
        timedOut: true,
        error: `Codex timed out after ${Math.round(timeoutMs / 1000)}s`,
      });
    }, timeoutMs);

    const handleLine = rawLine => {
      const line = rawLine.trim();
      if (!line || !line.startsWith('{')) return;
      try {
        const ev = JSON.parse(line);
        if (ev.type === 'item.completed' && ev.item) {
          if (ev.item.type === 'agent_message' && typeof ev.item.text === 'string') {
            lastAgentText = ev.item.text;
            if (ev.item.phase === 'final_answer') {
              finalAnswerText = ev.item.text;
            }
          }
        } else if (ev.type === 'turn.failed') {
          turnError = ev.error?.message || ev.message || 'Codex turn failed';
          killChild();
          finish({ ok: false, text: '', error: turnError });
        } else if (ev.type === 'turn.completed') {
          const text = (finalAnswerText || lastAgentText || '').trim();
          setTimeout(killChild, 80);
          if (text) finish({ ok: true, text });
          else finish({ ok: false, text: '', error: turnError || 'Codex returned empty output' });
        }
      } catch {}
    };

    child.stdout.on('data', chunk => {
      lineBuf += chunk.toString('utf8');
      let nl;
      while ((nl = lineBuf.indexOf('\n')) !== -1) {
        handleLine(lineBuf.slice(0, nl));
        lineBuf = lineBuf.slice(nl + 1);
      }
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', err => {
      finish({ ok: false, text: '', error: err.message || 'Codex process error' });
    });
    child.on('close', code => {
      if (lineBuf.trim()) handleLine(lineBuf);
      const text = (finalAnswerText || lastAgentText || '').trim();
      if (text) {
        return finish({ ok: true, text });
      }
      const cleanErr = extractConciseError(stderr) || turnError || `Codex exited with code ${code}`;
      finish({ ok: false, text: '', error: cleanErr });
    });

    try {
      child.stdin.end(String(input || ''), 'utf8');
    } catch {}
  });
}

function extractConciseError(raw) {
  const clean = stripAnsi(raw || '').trim();
  if (!clean) return '';
  const lines = clean
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .filter(l => !/^Warning:/i.test(l) && !/^WARNING:/i.test(l) && !/^kimi version/i.test(l) && !/^See log:/i.test(l));
  const errLine = lines.find(l => /error|fail|unauth|credential|token|login|denied|timeout|eof/i.test(l));
  return (errLine || lines[lines.length - 1] || clean).slice(0, 220);
}

function parseVersionText(raw) {
  const clean = stripAnsi(raw || '').trim();
  if (!clean) return '';
  const firstLine = clean
    .split('\n')
    .map(s => s.trim())
    .find(l => l && !/^WARNING:/i.test(l));
  return (firstLine || '').slice(0, 64);
}

function parseAuthStatus(cliId, res) {
  const combined = stripAnsi(`${res.stdout || ''}\n${res.stderr || ''}`).trim();
  if (cliId === 'claudecode') {
    try {
      const jsonMatch = combined.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const obj = JSON.parse(jsonMatch[0]);
        const loggedIn = Boolean(obj.loggedIn);
        const method = obj.authMethod || obj.apiKeySource || '';
        return {
          loggedIn,
          authLabel: loggedIn ? `已登录 (${method || 'OAuth'})` : '未登录',
          detail: method,
        };
      }
    } catch {}
    return {
      loggedIn: res.ok && /logged\s*in/i.test(combined),
      authLabel: res.ok ? '已配置' : '未登录',
      detail: extractConciseError(combined),
    };
  }
  if (cliId === 'codex') {
    const loggedIn = res.ok && /logged\s+in/i.test(combined);
    const cleanLine = combined
      .split('\n')
      .map(s => s.trim())
      .find(l => /logged\s+in/i.test(l));
    return {
      loggedIn,
      authLabel: loggedIn ? cleanLine || '已登录 (ChatGPT)' : '未登录',
      detail: loggedIn ? cleanLine || '' : extractConciseError(combined),
    };
  }
  if (cliId === 'agy') {
    if (res.ok) {
      return {
        loggedIn: true,
        authLabel: '已登录 (Google)',
        detail: parseVersionText(combined),
      };
    }
    const err = extractConciseError(combined);
    const isNetErr = /eof|timeout|connect|network|oauth2\.googleapis/i.test(err);
    return {
      loggedIn: false,
      authLabel: isNetErr ? '需通过实测确认（状态校验超时）' : '未登录或凭证失效',
      detail: err,
    };
  }
  if (cliId === 'kimi') {
    const okConfig = res.ok && /valid|OK\s+config\.toml/i.test(combined);
    return {
      loggedIn: false, // kimi doctor only checks config syntax, not credential presence
      authLabel: okConfig ? '配置正常（需测连通确认凭证）' : '未初始化配置',
      detail: okConfig ? 'config.toml 正常' : extractConciseError(combined),
    };
  }
  return {
    loggedIn: res.ok,
    authLabel: res.ok ? '可用' : '待检测',
    detail: extractConciseError(combined),
  };
}

function buildCombinedPrompt({ systemPrompt, userPrompt, messages }) {
  const parts = [];
  if (systemPrompt) {
    parts.push(`[System Instructions]\n${String(systemPrompt).trim()}`);
  }
  if (Array.isArray(messages) && messages.length) {
    parts.push(
      '[Conversation]\n' +
        messages
          .map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${String(m.content || '').trim()}`)
          .join('\n\n')
    );
  } else if (userPrompt) {
    parts.push(String(userPrompt).trim());
  }
  return parts.join('\n\n');
}

function extractCliOutput(cliId, stdout, stderr) {
  const raw = stripAnsi(stdout || '').trim();
  if (cliId === 'claudecode' && raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      if (obj && obj.type === 'result') {
        if (obj.is_error) {
          return { ok: false, text: '', error: String(obj.result || 'Claude Code error').slice(0, 220) };
        }
        return { ok: true, text: String(obj.result || '').trim() };
      }
    } catch {}
  }
  if (raw) return { ok: true, text: raw };
  return { ok: false, text: '', error: extractConciseError(stderr) || 'CLI returned empty response' };
}

export function createAiEngine({ rootDir, configPath, readJson, writeJsonAtomic }) {
  const oauthCliSessions = new Map();
  const oauthPkcePending = new Map();

  function loadAiConfig() {
    const fileCfg = readJson(configPath, {}) || {};
    const provider =
      fileCfg.provider ||
      process.env.PLUTO_AI_PROVIDER ||
      (process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY ? 'gemini' : 'openai');
    const defaultBase =
      provider === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1';
    const defaultModel = provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini';
    const apiKey =
      fileCfg.apiKey ||
      process.env.PLUTO_AI_API_KEY ||
      (provider === 'gemini' ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY) ||
      '';
    const worktreeEnabled = fileCfg.worktreeEnabled !== undefined ? Boolean(fileCfg.worktreeEnabled) : true;
    const maxWorktrees = Math.max(1, Math.min(16, Math.round(Number(fileCfg.maxWorktrees || 3)) || 3));

    const mode = ['probe', 'oauth', 'apikey'].includes(fileCfg.mode) ? fileCfg.mode : 'apikey';

    const probeCfg = {
      selectedCli: String(fileCfg.probe?.selectedCli || '').trim(),
      modelOverrides:
        fileCfg.probe?.modelOverrides && typeof fileCfg.probe.modelOverrides === 'object'
          ? { ...fileCfg.probe.modelOverrides }
          : {},
      lastResults:
        fileCfg.probe?.lastResults && typeof fileCfg.probe.lastResults === 'object'
          ? { ...fileCfg.probe.lastResults }
          : {},
    };

    const oauthRaw = fileCfg.oauth && typeof fileCfg.oauth === 'object' ? fileCfg.oauth : {};
    const legacyProvider =
      oauthRaw.provider && OAUTH_PROVIDERS.some(p => p.id === oauthRaw.provider)
        ? oauthRaw.provider
        : oauthRaw.kind === 'pkce'
          ? oauthRaw.preset === 'custom'
            ? 'custom'
            : 'openrouter'
          : CLI_TO_OAUTH_PROVIDER[oauthRaw.cliId] || 'openai';

    const rawProviders = oauthRaw.providers && typeof oauthRaw.providers === 'object' ? oauthRaw.providers : {};
    const providersMap = {};
    for (const def of OAUTH_PROVIDERS) {
      const saved = rawProviders[def.id] && typeof rawProviders[def.id] === 'object' ? rawProviders[def.id] : {};
      // Backward compatibility migration from older flat oauth schema
      const isLegacyTarget = !Object.keys(rawProviders).length && def.id === legacyProvider;
      const transport =
        saved.transport === 'pkce' || saved.transport === 'official'
          ? saved.transport
          : isLegacyTarget && oauthRaw.kind === 'pkce'
            ? 'pkce'
            : def.defaultTransport;
      const pDef = def.pkceDefaults || {};
      providersMap[def.id] = {
        transport: def.cliId ? transport : 'pkce',
        model: String(
          saved.model ??
            (isLegacyTarget ? (oauthRaw.kind === 'pkce' ? oauthRaw.model : oauthRaw.cliModel) : undefined) ??
            def.defaultModel ??
            ''
        ).trim(),
        authorizeUrl: String(
          saved.authorizeUrl ?? (isLegacyTarget && oauthRaw.authorizeUrl ? oauthRaw.authorizeUrl : pDef.authorizeUrl || '')
        ).trim(),
        tokenUrl: String(
          saved.tokenUrl ?? (isLegacyTarget && oauthRaw.tokenUrl ? oauthRaw.tokenUrl : pDef.tokenUrl || '')
        ).trim(),
        clientId: String(
          saved.clientId ?? (isLegacyTarget && oauthRaw.clientId ? oauthRaw.clientId : '')
        ).trim(),
        clientSecret: String(
          saved.clientSecret ?? (isLegacyTarget && oauthRaw.clientSecret ? oauthRaw.clientSecret : '')
        ).trim(),
        scope: String(
          saved.scope ?? (isLegacyTarget && oauthRaw.scope !== undefined ? oauthRaw.scope : pDef.scope || '')
        ).trim(),
        apiBaseUrl: String(
          saved.apiBaseUrl ?? (isLegacyTarget && oauthRaw.apiBaseUrl ? oauthRaw.apiBaseUrl : pDef.apiBaseUrl || '')
        )
          .trim()
          .replace(/\/+$/, ''),
        apiFormat:
          saved.apiFormat === 'gemini'
            ? 'gemini'
            : saved.apiFormat === 'openai'
              ? 'openai'
              : pDef.apiFormat === 'gemini'
                ? 'gemini'
                : 'openai',
        accessToken: String(
          saved.accessToken ?? (isLegacyTarget && oauthRaw.accessToken ? oauthRaw.accessToken : '')
        ).trim(),
        refreshToken: String(
          saved.refreshToken ?? (isLegacyTarget && oauthRaw.refreshToken ? oauthRaw.refreshToken : '')
        ).trim(),
        expiresAt: Number(saved.expiresAt ?? (isLegacyTarget ? oauthRaw.expiresAt : 0) ?? 0) || 0,
        accountLabel: String(
          saved.accountLabel ?? (isLegacyTarget && oauthRaw.accountLabel ? oauthRaw.accountLabel : '')
        ).trim(),
      };
    }

    const oauthCfg = {
      provider: legacyProvider,
      providers: providersMap,
    };

    return {
      mode,
      provider,
      baseUrl: (fileCfg.baseUrl || process.env.PLUTO_AI_BASE_URL || defaultBase).replace(/\/+$/, ''),
      model: fileCfg.model || process.env.PLUTO_AI_MODEL || defaultModel,
      apiKey: String(apiKey).trim(),
      worktreeEnabled,
      maxWorktrees,
      probe: probeCfg,
      oauth: oauthCfg,
    };
  }

  function persistRawConfig(nextRaw) {
    writeJsonAtomic(configPath, nextRaw);
  }

  function saveAiConfig(body = {}) {
    const prev = readJson(configPath, {}) || {};
    const cur = loadAiConfig();

    const mode = ['probe', 'oauth', 'apikey'].includes(body.mode) ? body.mode : cur.mode;
    const provider =
      body.provider === 'gemini' ? 'gemini' : body.provider === 'openai' ? 'openai' : cur.provider;
    const defaultBase =
      provider === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.openai.com/v1';
    const defaultModel = provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini';

    const prevProbe = prev.probe && typeof prev.probe === 'object' ? prev.probe : {};
    const inProbe = body.probe && typeof body.probe === 'object' ? body.probe : {};
    const nextProbe = {
      selectedCli:
        inProbe.selectedCli !== undefined ? String(inProbe.selectedCli || '').trim() : cur.probe.selectedCli,
      modelOverrides: {
        ...cur.probe.modelOverrides,
        ...(inProbe.modelOverrides && typeof inProbe.modelOverrides === 'object' ? inProbe.modelOverrides : {}),
      },
      lastResults: {
        ...(prevProbe.lastResults && typeof prevProbe.lastResults === 'object' ? prevProbe.lastResults : {}),
      },
    };

    const inOAuth = body.oauth && typeof body.oauth === 'object' ? body.oauth : {};
    let nextProvider = cur.oauth.provider;
    if (inOAuth.provider && OAUTH_PROVIDERS.some(p => p.id === inOAuth.provider)) {
      nextProvider = inOAuth.provider;
    } else if (inOAuth.cliId && CLI_TO_OAUTH_PROVIDER[inOAuth.cliId]) {
      nextProvider = CLI_TO_OAUTH_PROVIDER[inOAuth.cliId];
    }

    const nextProviders = {};
    for (const def of OAUTH_PROVIDERS) {
      const existing = cur.oauth.providers[def.id] || {};
      const patch =
        inOAuth.providers && typeof inOAuth.providers[def.id] === 'object'
          ? inOAuth.providers[def.id]
          : null;
      if (!patch) {
        nextProviders[def.id] = existing;
        continue;
      }
      nextProviders[def.id] = {
        ...existing,
        ...(patch.transport ? { transport: def.cliId && patch.transport === 'official' ? 'official' : 'pkce' } : {}),
        ...(patch.model !== undefined ? { model: String(patch.model || '').trim() } : {}),
        ...(patch.authorizeUrl !== undefined ? { authorizeUrl: String(patch.authorizeUrl || '').trim() } : {}),
        ...(patch.tokenUrl !== undefined ? { tokenUrl: String(patch.tokenUrl || '').trim() } : {}),
        ...(patch.clientId !== undefined ? { clientId: String(patch.clientId || '').trim() } : {}),
        ...(patch.clearClientSecret
          ? { clientSecret: '' }
          : patch.clientSecret
            ? { clientSecret: String(patch.clientSecret).trim() }
            : {}),
        ...(patch.scope !== undefined ? { scope: String(patch.scope || '').trim() } : {}),
        ...(patch.apiBaseUrl !== undefined
          ? { apiBaseUrl: String(patch.apiBaseUrl || '').trim().replace(/\/+$/, '') }
          : {}),
        ...(patch.apiFormat !== undefined
          ? { apiFormat: patch.apiFormat === 'gemini' ? 'gemini' : 'openai' }
          : {}),
        ...(patch.clearToken ? { accessToken: '', refreshToken: '', expiresAt: 0, accountLabel: '' } : {}),
      };
    }

    const nextOAuth = {
      provider: nextProvider,
      providers: nextProviders,
    };

    const nextCfg = {
      ...prev,
      mode,
      provider,
      baseUrl: String(body.baseUrl || cur.baseUrl || defaultBase).trim().replace(/\/+$/, ''),
      model: String(body.model || cur.model || defaultModel).trim(),
      apiKey: body.clearKey ? '' : String(body.apiKey || '').trim() || prev.apiKey || '',
      worktreeEnabled:
        body.worktreeEnabled !== undefined ? Boolean(body.worktreeEnabled) : cur.worktreeEnabled,
      maxWorktrees:
        body.maxWorktrees !== undefined
          ? Math.max(1, Math.min(16, Math.round(Number(body.maxWorktrees)) || 3))
          : cur.maxWorktrees,
      probe: nextProbe,
      oauth: nextOAuth,
    };
    persistRawConfig(nextCfg);
    return getPublicAiConfig();
  }

  function maskSecret(val) {
    const s = String(val || '').trim();
    if (!s) return '';
    return s.length > 8 ? `${s.slice(0, 4)}...${s.slice(-4)}` : '****';
  }

  function isOAuthProviderConfigured(cfg, providerId) {
    const def = getOAuthProviderDef(providerId);
    const pCfg = cfg.oauth.providers[def.id] || {};
    if (pCfg.transport === 'pkce' || !def.cliId) {
      return Boolean(pCfg.accessToken);
    }
    const spec = CLI_REGISTRY.find(c => c.id === def.cliId);
    return Boolean(spec && resolveCliBinary(spec).installed);
  }

  function isConfiguredForMode(cfg) {
    if (cfg.mode === 'probe') {
      if (!cfg.probe.selectedCli) return false;
      const spec = CLI_REGISTRY.find(c => c.id === cfg.probe.selectedCli);
      return Boolean(spec && resolveCliBinary(spec).installed);
    }
    if (cfg.mode === 'oauth') {
      return isOAuthProviderConfigured(cfg, cfg.oauth.provider);
    }
    return Boolean(cfg.apiKey);
  }

  function getActiveEngineSummary(cfg) {
    if (cfg.mode === 'probe') {
      const spec = CLI_REGISTRY.find(c => c.id === cfg.probe.selectedCli);
      if (spec && resolveCliBinary(spec).installed) {
        const ov = cfg.probe.modelOverrides?.[spec.id];
        return `本机 CLI: ${spec.name}${ov ? ` (${ov})` : ''}`;
      }
      return '探测模式（未选定 CLI）';
    }
    if (cfg.mode === 'oauth') {
      const def = getOAuthProviderDef(cfg.oauth.provider);
      const pCfg = cfg.oauth.providers[def.id] || {};
      const ready = isOAuthProviderConfigured(cfg, def.id);
      if (!ready) return `OAuth: ${def.name}（未授权）`;
      return `OAuth: ${def.name}${pCfg.model ? ` (${pCfg.model})` : ''}`;
    }
    return cfg.apiKey ? `API Key (${cfg.provider === 'gemini' ? 'Gemini' : 'OpenAI'} / ${cfg.model})` : 'API Key（未填写）';
  }

  function getPublicAiConfig() {
    const cfg = loadAiConfig();
    const publicProviders = {};
    for (const def of OAUTH_PROVIDERS) {
      const p = cfg.oauth.providers[def.id] || {};
      publicProviders[def.id] = {
        transport: p.transport || def.defaultTransport,
        model: p.model || '',
        authorizeUrl: p.authorizeUrl || '',
        tokenUrl: p.tokenUrl || '',
        clientId: p.clientId || '',
        hasClientSecret: Boolean(p.clientSecret),
        scope: p.scope || '',
        apiBaseUrl: p.apiBaseUrl || '',
        apiFormat: p.apiFormat || 'openai',
        hasToken: Boolean(p.accessToken),
        tokenPreview: maskSecret(p.accessToken),
        hasRefreshToken: Boolean(p.refreshToken),
        expiresAt: p.expiresAt || 0,
        accountLabel: p.accountLabel || '',
      };
    }

    return {
      configured: isConfiguredForMode(cfg),
      mode: cfg.mode,
      activeSummary: getActiveEngineSummary(cfg),
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      keyPreview: maskSecret(cfg.apiKey),
      worktreeEnabled: cfg.worktreeEnabled,
      maxWorktrees: cfg.maxWorktrees,
      probe: {
        selectedCli: cfg.probe.selectedCli,
        modelOverrides: cfg.probe.modelOverrides,
        lastResults: cfg.probe.lastResults,
      },
      oauth: {
        provider: cfg.oauth.provider,
        providers: publicProviders,
      },
      oauthCatalog: OAUTH_PROVIDERS,
    };
  }

  async function callCliAdapter(cliId, { systemPrompt, userPrompt, messages = null, model = '', cwd = null, timeoutMs = 90000 }) {
    const spec = CLI_REGISTRY.find(c => c.id === cliId);
    if (!spec) return { ok: false, error: `Unknown CLI adapter '${cliId}'` };
    const resolved = resolveCliBinary(spec);
    if (!resolved.installed) {
      return { ok: false, unconfigured: true, error: `未在本机找到 ${spec.name} (${spec.bins.join(' / ')})` };
    }

    const env = buildEnhancedEnv();
    const runCwd = cwd || rootDir;
    const effectiveModel = String(model || '').trim();
    const combinedPrompt = buildCombinedPrompt({ systemPrompt, userPrompt, messages });

    if (cliId === 'codex') {
      const args = ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '--json'];
      if (effectiveModel) args.push('-m', effectiveModel);
      args.push('-');
      const r = await runCodexJsonExec(resolved.binPath, args, {
        input: combinedPrompt,
        timeoutMs,
        cwd: runCwd,
        env,
      });
      return r.ok
        ? { ok: true, text: r.text, latencyMs: r.durationMs }
        : { ok: false, error: r.error || 'Codex invocation failed', latencyMs: r.durationMs };
    }

    if (cliId === 'claudecode') {
      const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--tools', ''];
      if (effectiveModel) args.push('--model', effectiveModel);
      if (systemPrompt) args.push('--system-prompt', String(systemPrompt));
      const bodyOnly = buildCombinedPrompt({ systemPrompt: '', userPrompt, messages });
      const r = await runProcessAsync(resolved.binPath, args, {
        input: bodyOnly,
        timeoutMs,
        cwd: runCwd,
        env,
      });
      const parsed = extractCliOutput('claudecode', r.stdout, r.stderr);
      if (parsed.ok) return { ok: true, text: parsed.text, latencyMs: r.durationMs };
      return {
        ok: false,
        error: parsed.error || r.error || 'Claude Code invocation failed',
        latencyMs: r.durationMs,
      };
    }

    if (cliId === 'agy') {
      const sec = Math.max(15, Math.floor(timeoutMs / 1000) - 2);
      const args = ['--output-format', 'text', '--disable-slash-commands', '--print-timeout', `${sec}s`];
      if (effectiveModel) args.push('--model', effectiveModel);
      args.push('-p', combinedPrompt);
      const r = await runProcessAsync(resolved.binPath, args, {
        timeoutMs,
        cwd: runCwd,
        env,
      });
      const parsed = extractCliOutput('agy', r.stdout, r.stderr);
      if (r.ok && parsed.ok) return { ok: true, text: parsed.text, latencyMs: r.durationMs };
      return {
        ok: false,
        error: extractConciseError(r.stderr) || parsed.error || r.error || 'agy invocation failed',
        latencyMs: r.durationMs,
      };
    }

    if (cliId === 'kimi') {
      const args = ['--output-format', 'text'];
      if (effectiveModel) args.push('-m', effectiveModel);
      args.push('-p', combinedPrompt);
      const r = await runProcessAsync(resolved.binPath, args, {
        timeoutMs,
        cwd: runCwd,
        env,
      });
      const parsed = extractCliOutput('kimi', r.stdout, r.stderr);
      if (r.ok && parsed.ok) return { ok: true, text: parsed.text, latencyMs: r.durationMs };
      return {
        ok: false,
        error: extractConciseError(r.stderr) || parsed.error || r.error || 'kimi invocation failed',
        latencyMs: r.durationMs,
      };
    }

    if (cliId === 'gemini') {
      const args = ['-p', combinedPrompt, '--output-format', 'text'];
      if (effectiveModel) args.push('-m', effectiveModel);
      const r = await runProcessAsync(resolved.binPath, args, { timeoutMs, cwd: runCwd, env });
      const parsed = extractCliOutput('gemini', r.stdout, r.stderr);
      if (r.ok && parsed.ok) return { ok: true, text: parsed.text, latencyMs: r.durationMs };
      return { ok: false, error: extractConciseError(r.stderr) || r.error || 'gemini CLI failed', latencyMs: r.durationMs };
    }

    if (cliId === 'opencode') {
      const args = ['run', combinedPrompt];
      if (effectiveModel) args.push('-m', effectiveModel);
      const r = await runProcessAsync(resolved.binPath, args, { timeoutMs, cwd: runCwd, env });
      const parsed = extractCliOutput('opencode', r.stdout, r.stderr);
      if (r.ok && parsed.ok) return { ok: true, text: parsed.text, latencyMs: r.durationMs };
      return { ok: false, error: extractConciseError(r.stderr) || r.error || 'opencode CLI failed', latencyMs: r.durationMs };
    }

    return { ok: false, error: `Unsupported CLI '${cliId}'` };
  }

  async function inspectSingleCli(spec, { testConnectivity = false, modelOverride = '' } = {}) {
    const resolved = resolveCliBinary(spec);
    const baseItem = {
      id: spec.id,
      name: spec.name,
      shortName: spec.shortName,
      oauthProviderName: spec.oauthProviderName,
      oauthHint: spec.oauthHint,
      primary: spec.primary,
      defaultModelHint: spec.defaultModelHint,
      modelPlaceholder: spec.modelPlaceholder,
      supportsLogin: Boolean(spec.loginArgs),
      supportsAltLogin: Boolean(spec.altLoginArgs),
      altLoginLabel: spec.altLoginLabel || '',
      supportsLogout: Boolean(spec.logoutArgs),
      supportsCodePaste: Boolean(spec.supportsCodePaste),
      autoOpenInFrontend: Boolean(spec.autoOpenInFrontend),
      installed: resolved.installed,
      binPath: resolved.binPath,
      version: '',
      loggedIn: false,
      authLabel: resolved.installed ? '已安装' : '未安装',
      authDetail: '',
      reachable: null,
      latencyMs: null,
      replyPreview: '',
      error: '',
      checkedAt: new Date().toISOString(),
    };

    if (!resolved.installed) {
      return baseItem;
    }

    const env = buildEnhancedEnv();
    const tasks = [
      spec.versionArgs
        ? runProcessAsync(resolved.binPath, spec.versionArgs, { timeoutMs: 4500, env })
        : Promise.resolve({ ok: false, stdout: '', stderr: '' }),
      spec.authStatusArgs
        ? runProcessAsync(resolved.binPath, spec.authStatusArgs, { timeoutMs: 2800, env })
        : Promise.resolve(null),
    ];
    const [verRes, authRes] = await Promise.all(tasks);
    baseItem.version = parseVersionText(verRes?.stdout || verRes?.stderr || '');
    if (authRes) {
      const parsedAuth = parseAuthStatus(spec.id, authRes);
      baseItem.loggedIn = parsedAuth.loggedIn;
      baseItem.authLabel = parsedAuth.authLabel;
      baseItem.authDetail = parsedAuth.detail;
    }

    if (testConnectivity) {
      const ping = await callCliAdapter(spec.id, {
        systemPrompt: 'You are a connectivity check. Reply concisely with the single word OK.',
        userPrompt: 'Reply with OK.',
        model: modelOverride,
        timeoutMs: 32000,
      });
      baseItem.reachable = Boolean(ping.ok);
      baseItem.latencyMs = ping.latencyMs ?? null;
      if (ping.ok) {
        baseItem.loggedIn = true;
        baseItem.replyPreview = String(ping.text || '').slice(0, 60);
        baseItem.error = '';
      } else {
        baseItem.error = String(ping.error || '连通性测试未通过').slice(0, 220);
      }
    }

    return baseItem;
  }

  async function listClis() {
    const cfg = loadAiConfig();
    const cached = cfg.probe.lastResults || {};
    const items = await Promise.all(
      CLI_REGISTRY.map(async spec => {
        const res = resolveCliBinary(spec);
        if (!spec.primary && !res.installed) return null;
        const fresh = await inspectSingleCli(spec, { testConnectivity: false });
        const prev = cached[spec.id];
        if (prev && fresh.installed && prev.binPath === fresh.binPath && prev.reachable !== null && prev.reachable !== undefined) {
          fresh.reachable = prev.reachable;
          fresh.latencyMs = prev.latencyMs;
          fresh.replyPreview = prev.replyPreview || '';
          fresh.error = prev.error || '';
          fresh.checkedAt = prev.checkedAt || fresh.checkedAt;
          if (prev.reachable) fresh.loggedIn = true;
        }
        return fresh;
      })
    );
    return items.filter(Boolean);
  }

  async function probeClis({ target = 'all', autoSelect = false } = {}) {
    const cfg = loadAiConfig();
    const targetSpecs =
      target && target !== 'all'
        ? CLI_REGISTRY.filter(c => c.id === target)
        : CLI_REGISTRY.filter(c => c.primary || resolveCliBinary(c).installed);

    const results = await Promise.all(
      targetSpecs.map(spec =>
        inspectSingleCli(spec, {
          testConnectivity: true,
          modelOverride: cfg.probe.modelOverrides?.[spec.id] || '',
        })
      )
    );

    // Persist probe results into pluto.config.json
    const prevRaw = readJson(configPath, {}) || {};
    const prevProbe = prevRaw.probe && typeof prevRaw.probe === 'object' ? prevRaw.probe : {};
    const mergedResults = {
      ...(prevProbe.lastResults && typeof prevProbe.lastResults === 'object' ? prevProbe.lastResults : {}),
    };
    for (const r of results) {
      mergedResults[r.id] = {
        binPath: r.binPath,
        version: r.version,
        loggedIn: r.loggedIn,
        authLabel: r.authLabel,
        reachable: r.reachable,
        latencyMs: r.latencyMs,
        replyPreview: r.replyPreview,
        error: r.error,
        checkedAt: r.checkedAt,
      };
    }

    let selectedCli = prevProbe.selectedCli || '';
    if (autoSelect && !selectedCli) {
      const passing = results
        .filter(r => r.installed && r.reachable)
        .sort((a, b) => (a.latencyMs || 99999) - (b.latencyMs || 99999));
      if (passing.length) selectedCli = passing[0].id;
    }

    persistRawConfig({
      ...prevRaw,
      probe: {
        ...prevProbe,
        selectedCli,
        lastResults: mergedResults,
      },
    });

    const fullList = await listClis();
    return {
      probed: results,
      clis: fullList,
      config: getPublicAiConfig(),
    };
  }

  async function callHttpProvider({ apiFormat, baseUrl, model, token, systemPrompt, userPrompt, messages, temperature = 0.3 }) {
    if (!token) return { ok: false, unconfigured: true, error: 'AI credentials are not configured' };
    const t0 = Date.now();
    try {
      if (apiFormat === 'gemini') {
        const isBearer = !/^AIza/.test(token) && token.length > 48;
        const baseEndpoint = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const url = isBearer ? baseEndpoint : `${baseEndpoint}?key=${encodeURIComponent(token)}`;
        const headers = { 'Content-Type': 'application/json' };
        if (isBearer) headers.Authorization = `Bearer ${token}`;
        const contents =
          Array.isArray(messages) && messages.length
            ? messages.map(m => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: String(m.content || '') }],
              }))
            : [{ role: 'user', parts: [{ text: userPrompt }] }];
        const resp = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
            contents,
            generationConfig: { temperature },
          }),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          return { ok: false, error: `Gemini HTTP ${resp.status}: ${errText.slice(0, 200)}`, latencyMs: Date.now() - t0 };
        }
        const data = await resp.json();
        const text = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
        return text
          ? { ok: true, text, latencyMs: Date.now() - t0 }
          : { ok: false, error: 'Empty response from Gemini', latencyMs: Date.now() - t0 };
      }

      const msgPayload =
        Array.isArray(messages) && messages.length
          ? messages.map(m => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: String(m.content || ''),
            }))
          : [{ role: 'user', content: userPrompt }];
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          model,
          temperature,
          messages: [...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []), ...msgPayload],
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text();
        return { ok: false, error: `AI HTTP ${resp.status}: ${errText.slice(0, 200)}`, latencyMs: Date.now() - t0 };
      }
      const data = await resp.json();
      const text = String(data?.choices?.[0]?.message?.content || '').trim();
      return text
        ? { ok: true, text, latencyMs: Date.now() - t0 }
        : { ok: false, error: 'Empty response from AI endpoint', latencyMs: Date.now() - t0 };
    } catch (err) {
      return { ok: false, error: err.message || 'AI request failed', latencyMs: Date.now() - t0 };
    }
  }

  async function refreshPkceTokenIfNeeded(cfg, providerId) {
    const pCfg = cfg.oauth.providers[providerId] || {};
    if (!pCfg.accessToken) return pCfg.accessToken;
    if (!pCfg.expiresAt || Date.now() < pCfg.expiresAt - 60000) return pCfg.accessToken;
    if (!pCfg.refreshToken || !pCfg.tokenUrl || providerId === 'openrouter') return pCfg.accessToken;

    try {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: pCfg.refreshToken,
      });
      if (pCfg.clientId) form.set('client_id', pCfg.clientId);
      if (pCfg.clientSecret) form.set('client_secret', pCfg.clientSecret);
      const resp = await fetch(pCfg.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: form.toString(),
      });
      if (!resp.ok) return pCfg.accessToken;
      const tok = await resp.json();
      if (tok.access_token) {
        const prevRaw = readJson(configPath, {}) || {};
        const prevProviders = prevRaw.oauth?.providers && typeof prevRaw.oauth.providers === 'object' ? prevRaw.oauth.providers : {};
        persistRawConfig({
          ...prevRaw,
          oauth: {
            ...(prevRaw.oauth || {}),
            providers: {
              ...prevProviders,
              [providerId]: {
                ...(prevProviders[providerId] || pCfg),
                accessToken: tok.access_token,
                refreshToken: tok.refresh_token || pCfg.refreshToken,
                expiresAt: tok.expires_in ? Date.now() + Number(tok.expires_in) * 1000 : 0,
              },
            },
          },
        });
        return tok.access_token;
      }
    } catch {}
    return pCfg.accessToken;
  }

  async function callConfiguredAI({ systemPrompt, userPrompt, messages = null, temperature = 0.3, cwd = null }) {
    const cfg = loadAiConfig();

    if (cfg.mode === 'probe') {
      if (!cfg.probe.selectedCli) {
        return { ok: false, unconfigured: true, error: '探测模式尚未选定可用 CLI，请先在「设置 -> AI 配置」完成探测并选用' };
      }
      const modelOverride = cfg.probe.modelOverrides?.[cfg.probe.selectedCli] || '';
      return callCliAdapter(cfg.probe.selectedCli, {
        systemPrompt,
        userPrompt,
        messages,
        model: modelOverride,
        cwd,
      });
    }

    if (cfg.mode === 'oauth') {
      const def = getOAuthProviderDef(cfg.oauth.provider);
      const pCfg = cfg.oauth.providers[def.id] || {};
      if (pCfg.transport === 'pkce' || !def.cliId) {
        if (!pCfg.accessToken) {
          return { ok: false, unconfigured: true, error: `${def.name} OAuth 尚未完成授权，请先前往「设置 -> AI 配置 -> OAuth 模式」登录` };
        }
        const token = await refreshPkceTokenIfNeeded(cfg, def.id);
        return callHttpProvider({
          apiFormat: pCfg.apiFormat || 'openai',
          baseUrl: pCfg.apiBaseUrl || def.pkceDefaults?.apiBaseUrl || '',
          model: pCfg.model || def.defaultModel || 'gpt-4o-mini',
          token,
          systemPrompt,
          userPrompt,
          messages,
          temperature,
        });
      }
      return callCliAdapter(def.cliId, {
        systemPrompt,
        userPrompt,
        messages,
        model: pCfg.model || '',
        cwd,
      });
    }

    // API Key mode
    if (!cfg.apiKey) {
      return { ok: false, unconfigured: true, error: 'AI API key is not configured' };
    }
    return callHttpProvider({
      apiFormat: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      token: cfg.apiKey,
      systemPrompt,
      userPrompt,
      messages,
      temperature,
    });
  }

  async function testActiveAiConnection() {
    const cfg = loadAiConfig();
    const res = await callConfiguredAI({
      systemPrompt: 'You are a connectivity check. Reply concisely with the single word OK.',
      userPrompt: 'Reply with OK.',
      temperature: 0,
    });
    return {
      ok: Boolean(res.ok),
      unconfigured: Boolean(res.unconfigured),
      mode: cfg.mode,
      activeSummary: getActiveEngineSummary(cfg),
      latencyMs: res.latencyMs ?? null,
      replyPreview: res.ok ? String(res.text || '').slice(0, 80) : '',
      error: res.ok ? '' : String(res.error || '连接测试失败'),
    };
  }

  // -------------------------------------------------------------------------
  // OAuth Flow A: Managed CLI OAuth Login Sessions (agy / codex / claude / kimi)
  // -------------------------------------------------------------------------
  function extractAuthHints(text) {
    const clean = stripAnsi(text || '');
    const urlMatches = clean.match(/https?:\/\/[^\s"'<>()]+/g) || [];
    const authUrl = urlMatches.find(u => !/github\.io|localhost:\d+\/$/.test(u)) || urlMatches[0] || '';
    // Match device codes like ABCD-1234 or WXYZ-56789
    const codeMatch =
      clean.match(/(?:code|enter|输入)[^A-Z0-9\n]{0,24}\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/i) ||
      clean.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/);
    const deviceCode = codeMatch ? codeMatch[1].toUpperCase() : '';
    const needsCodeInput = /paste|authorization code|enter.*code|输入.*授权码/i.test(clean);
    return { authUrl, deviceCode, needsCodeInput };
  }

  function startCliOAuth(cliIdOrProvider, { useAlt = false } = {}) {
    const maybeProv = OAUTH_PROVIDERS.find(p => p.id === cliIdOrProvider);
    const cliId = maybeProv?.cliId || cliIdOrProvider;
    const providerId = maybeProv?.id || CLI_TO_OAUTH_PROVIDER[cliId] || cliId;
    const spec = CLI_REGISTRY.find(c => c.id === cliId);
    if (!spec || !spec.loginArgs) {
      return { ok: false, error: `不支持为 '${cliIdOrProvider}' 启动官方 OAuth 登录` };
    }
    const resolved = resolveCliBinary(spec);
    if (!resolved.installed) {
      return { ok: false, error: `本机未安装 ${spec.name} (${spec.bins[0]})，可在下方展开自定义 OAuth 2.0 (PKCE) 直接接入` };
    }

    const args = useAlt && Array.isArray(spec.altLoginArgs) ? spec.altLoginArgs : spec.loginArgs;
    const expectsCodePaste = useAlt && args.includes('--no-browser');
    const autoOpenInFrontend = Boolean(spec.autoOpenInFrontend || (useAlt && args.includes('--device-auth')));

    // Cancel any existing pending session for the same CLI
    for (const [sid, sess] of oauthCliSessions.entries()) {
      if (sess.cliId === cliId && sess.status === 'pending') {
        try {
          sess.child?.kill('SIGTERM');
        } catch {}
        oauthCliSessions.delete(sid);
      }
    }

    const sessionId = `cli-oauth-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const env = buildEnhancedEnv();
    let child;
    try {
      child = spawn(resolved.binPath, args, {
        cwd: rootDir,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return { ok: false, error: err.message || 'Failed to launch OAuth login' };
    }

    const provDef = getOAuthProviderDef(providerId);
    const session = {
      sessionId,
      cliId,
      providerId,
      cliName: spec.name,
      providerName: provDef?.name || spec.oauthProviderName,
      domain: provDef?.domain || '',
      autoOpenInFrontend,
      supportsCodePaste: expectsCodePaste,
      status: 'pending',
      authUrl: '',
      deviceCode: '',
      needsCodeInput: expectsCodePaste,
      outputLog: '',
      error: '',
      startedAt: Date.now(),
      child,
    };

    const appendOutput = chunk => {
      const str = stripAnsi(chunk.toString('utf8'));
      session.outputLog = (session.outputLog + str).slice(-4000);
      const hints = extractAuthHints(session.outputLog);
      if (hints.authUrl) session.authUrl = hints.authUrl;
      if (hints.deviceCode) session.deviceCode = hints.deviceCode;
      if (hints.needsCodeInput) session.needsCodeInput = true;
    };

    child.stdout.on('data', appendOutput);
    child.stderr.on('data', appendOutput);
    child.on('error', err => {
      session.status = 'error';
      session.error = err.message || 'Login process error';
    });
    child.on('close', code => {
      if (session.status === 'cancelled') return;
      if (code === 0) {
        session.status = 'success';
      } else {
        session.status = 'error';
        session.error = extractConciseError(session.outputLog) || `登录进程退出 (code ${code})`;
      }
      session.child = null;
    });

    // Auto expire after 5 minutes
    const ttlTimer = setTimeout(() => {
      if (session.status === 'pending') {
        session.status = 'error';
        session.error = 'OAuth 登录超时（5 分钟），请重新发起';
        try {
          child.kill('SIGTERM');
        } catch {}
      }
    }, 5 * 60 * 1000);
    ttlTimer.unref?.();

    oauthCliSessions.set(sessionId, session);
    return { ok: true, session: serializeCliOAuthSession(session) };
  }

  function serializeCliOAuthSession(s) {
    return {
      sessionId: s.sessionId,
      cliId: s.cliId,
      providerId: s.providerId,
      cliName: s.cliName,
      providerName: s.providerName,
      domain: s.domain || '',
      autoOpenInFrontend: Boolean(s.autoOpenInFrontend),
      status: s.status,
      authUrl: s.authUrl,
      deviceCode: s.deviceCode,
      needsCodeInput: s.needsCodeInput,
      supportsCodePaste: s.supportsCodePaste,
      outputLog: s.outputLog.trim().slice(-1200),
      error: s.error,
      startedAt: s.startedAt,
    };
  }

  function getCliOAuthStatus(sessionId) {
    const s = oauthCliSessions.get(sessionId);
    if (!s) return { ok: false, error: 'OAuth session not found' };
    return { ok: true, session: serializeCliOAuthSession(s) };
  }

  function submitCliOAuthCode(sessionId, code) {
    const s = oauthCliSessions.get(sessionId);
    if (!s || s.status !== 'pending' || !s.child) {
      return { ok: false, error: '当前没有等待输入授权码的登录会话' };
    }
    try {
      s.child.stdin.write(`${String(code || '').trim()}\n`);
      return { ok: true, session: serializeCliOAuthSession(s) };
    } catch (err) {
      return { ok: false, error: err.message || '写入授权码失败' };
    }
  }

  function cancelCliOAuth(sessionId) {
    const s = oauthCliSessions.get(sessionId);
    if (!s) return { ok: true };
    s.status = 'cancelled';
    try {
      s.child?.kill('SIGTERM');
    } catch {}
    s.child = null;
    oauthCliSessions.delete(sessionId);
    return { ok: true };
  }

  async function logoutCliOAuth(cliId) {
    const spec = CLI_REGISTRY.find(c => c.id === cliId);
    if (!spec || !spec.logoutArgs) {
      return { ok: false, error: `${spec?.name || cliId} 不支持命令行退出，请手动清理本地凭证` };
    }
    const resolved = resolveCliBinary(spec);
    if (!resolved.installed) return { ok: false, error: `本机未安装 ${spec.name}` };
    const r = await runProcessAsync(resolved.binPath, spec.logoutArgs, { timeoutMs: 8000 });
    return { ok: r.ok, output: stripAnsi(r.stdout || r.stderr || '').trim().slice(0, 200) };
  }

  // -------------------------------------------------------------------------
  // OAuth Flow B: Standard OAuth 2.0 PKCE + OpenRouter OAuth PKCE
  // -------------------------------------------------------------------------
  function base64Url(buf) {
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function startPkceOAuth(body = {}, origin = 'http://127.0.0.1:4173') {
    const cfg = loadAiConfig();
    const providerId =
      body.providerId && OAUTH_PROVIDERS.some(p => p.id === body.providerId)
        ? body.providerId
        : body.preset === 'custom'
          ? 'custom'
          : 'openrouter';
    const def = getOAuthProviderDef(providerId);
    const saved = cfg.oauth.providers[providerId] || {};
    const pDef = def.pkceDefaults || {};

    const authorizeUrl = String(body.authorizeUrl || saved.authorizeUrl || pDef.authorizeUrl || '').trim();
    const tokenUrl = String(body.tokenUrl || saved.tokenUrl || pDef.tokenUrl || '').trim();
    const clientId = String(body.clientId ?? saved.clientId ?? '').trim();
    const clientSecret = String(body.clientSecret || saved.clientSecret || '').trim();
    const scope = String(body.scope ?? saved.scope ?? pDef.scope ?? '').trim();
    const apiBaseUrl = String(body.apiBaseUrl || saved.apiBaseUrl || pDef.apiBaseUrl || '')
      .trim()
      .replace(/\/+$/, '');
    const apiFormat = body.apiFormat === 'gemini' ? 'gemini' : body.apiFormat === 'openai' ? 'openai' : saved.apiFormat || pDef.apiFormat || 'openai';
    const model = String(body.model || saved.model || def.defaultModel || 'gpt-4o-mini').trim();

    if (!authorizeUrl || !tokenUrl) {
      return { ok: false, error: '请填写完整的 Authorize URL 和 Token URL' };
    }
    if (providerId !== 'openrouter' && !clientId) {
      return { ok: false, error: `${def.name} 的标准 OAuth 2.0 (PKCE) 需要填写 Client ID` };
    }

    // Persist provider PKCE settings before redirecting
    saveAiConfig({
      mode: 'oauth',
      oauth: {
        provider: providerId,
        providers: {
          [providerId]: {
            transport: 'pkce',
            authorizeUrl,
            tokenUrl,
            clientId,
            ...(body.clientSecret ? { clientSecret } : {}),
            scope,
            apiBaseUrl,
            apiFormat,
            model,
          },
        },
      },
    });

    const stateToken = base64Url(crypto.randomBytes(18));
    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(crypto.createHash('sha256').update(codeVerifier).digest());
    const callbackUrl = `${origin.replace(/\/+$/, '')}/api/ai/oauth/callback`;

    const now = Date.now();
    for (const [k, v] of oauthPkcePending.entries()) {
      if (now - v.createdAt > 10 * 60 * 1000) oauthPkcePending.delete(k);
    }

    oauthPkcePending.set(stateToken, {
      stateToken,
      providerId,
      providerName: def.name,
      codeVerifier,
      tokenUrl,
      clientId,
      clientSecret,
      callbackUrl,
      apiBaseUrl,
      apiFormat,
      model,
      createdAt: now,
    });

    const u = new URL(authorizeUrl);
    if (providerId === 'openrouter') {
      const cbWithState = new URL(callbackUrl);
      cbWithState.searchParams.set('state', stateToken);
      u.searchParams.set('callback_url', cbWithState.toString());
      u.searchParams.set('code_challenge', codeChallenge);
      u.searchParams.set('code_challenge_method', 'S256');
    } else {
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', clientId);
      u.searchParams.set('redirect_uri', callbackUrl);
      u.searchParams.set('state', stateToken);
      u.searchParams.set('code_challenge', codeChallenge);
      u.searchParams.set('code_challenge_method', 'S256');
      if (scope) u.searchParams.set('scope', scope);
      if (providerId === 'google') {
        u.searchParams.set('access_type', 'offline');
        u.searchParams.set('prompt', 'consent');
      }
    }

    return { ok: true, providerId, authUrl: u.toString(), state: stateToken, callbackUrl };
  }

  async function handlePkceCallback(searchParams) {
    const errParam = searchParams.get('error');
    const errDesc = searchParams.get('error_description') || '';
    if (errParam) {
      return { ok: false, error: `${errParam}${errDesc ? `: ${errDesc}` : ''}` };
    }

    const code = String(searchParams.get('code') || '').trim();
    const stateToken = String(searchParams.get('state') || '').trim();
    if (!code) return { ok: false, error: '回调缺少 code 参数' };

    const tx = stateToken ? oauthPkcePending.get(stateToken) : null;
    if (!tx) {
      return { ok: false, error: 'OAuth state 校验失败或已过期，请重新发起授权' };
    }
    oauthPkcePending.delete(stateToken);

    try {
      let accessToken = '';
      let refreshToken = '';
      let expiresAt = 0;
      let accountLabel = tx.providerName || 'OAuth 2.0';

      if (tx.providerId === 'openrouter') {
        const resp = await fetch(tx.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code,
            code_verifier: tx.codeVerifier,
            code_challenge_method: 'S256',
          }),
        });
        if (!resp.ok) {
          const bodyTxt = await resp.text();
          return { ok: false, error: `OpenRouter 换取密钥失败 (${resp.status}): ${bodyTxt.slice(0, 180)}` };
        }
        const data = await resp.json();
        accessToken = String(data.key || data.access_token || '').trim();
        if (data.user_id) accountLabel = `OpenRouter (${data.user_id})`;
      } else {
        const form = new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: tx.callbackUrl,
          client_id: tx.clientId,
          code_verifier: tx.codeVerifier,
        });
        if (tx.clientSecret) form.set('client_secret', tx.clientSecret);
        const resp = await fetch(tx.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: form.toString(),
        });
        if (!resp.ok) {
          const bodyTxt = await resp.text();
          return { ok: false, error: `OAuth Token 交换失败 (${resp.status}): ${bodyTxt.slice(0, 180)}` };
        }
        const data = await resp.json();
        accessToken = String(data.access_token || '').trim();
        refreshToken = String(data.refresh_token || '').trim();
        if (data.expires_in) expiresAt = Date.now() + Number(data.expires_in) * 1000;
      }

      if (!accessToken) {
        return { ok: false, error: 'Token 端点未返回 access_token' };
      }

      const prevRaw = readJson(configPath, {}) || {};
      const curCfg = loadAiConfig();
      const prevProviders = { ...curCfg.oauth.providers };
      prevProviders[tx.providerId] = {
        ...(prevProviders[tx.providerId] || {}),
        transport: 'pkce',
        apiBaseUrl: tx.apiBaseUrl,
        apiFormat: tx.apiFormat,
        model: tx.model,
        accessToken,
        refreshToken,
        expiresAt,
        accountLabel,
      };
      persistRawConfig({
        ...prevRaw,
        mode: 'oauth',
        oauth: {
          provider: tx.providerId,
          providers: prevProviders,
        },
      });

      return { ok: true, providerId: tx.providerId, accountLabel, config: getPublicAiConfig() };
    } catch (err) {
      return { ok: false, error: err.message || 'OAuth Token 交换网络异常' };
    }
  }

  function revokePkceOAuth(providerId = '') {
    const cur = loadAiConfig();
    const target = providerId && OAUTH_PROVIDERS.some(p => p.id === providerId) ? providerId : cur.oauth.provider;
    return saveAiConfig({
      oauth: {
        providers: {
          [target]: { clearToken: true },
        },
      },
    });
  }

  return {
    loadAiConfig,
    saveAiConfig,
    getPublicAiConfig,
    listClis,
    probeClis,
    callCliAdapter,
    callConfiguredAI,
    testActiveAiConnection,
    startCliOAuth,
    getCliOAuthStatus,
    submitCliOAuthCode,
    cancelCliOAuth,
    logoutCliOAuth,
    startPkceOAuth,
    handlePkceCallback,
    revokePkceOAuth,
  };
}
