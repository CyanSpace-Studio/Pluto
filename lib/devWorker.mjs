#!/usr/bin/env node
/**
 * Detached Pluto Dev Agent Worker.
 * Runs completely independent of the Pluto HTTP server process so it continues
 * executing seamlessly even if Pluto restarts mid-task.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';

const taskMetaPath = process.argv[2];
if (!taskMetaPath || !fs.existsSync(taskMetaPath)) {
  process.exit(1);
}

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

const APP_SCOPE_FILES = ['server.mjs', 'package.json', 'README.md'];
const APP_SCOPE_DIRS = ['app', 'lib', 'bin', 'scripts'];

function writeFileAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJson(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  writeFileAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

function buildEnhancedEnv() {
  const curPath = process.env.PATH || '';
  const parts = curPath.split(path.delimiter).filter(Boolean);
  const merged = [...parts];
  for (const dir of EXTRA_BIN_DIRS) {
    if (!merged.includes(dir) && fs.existsSync(dir)) merged.push(dir);
  }
  return {
    ...process.env,
    PATH: merged.join(path.delimiter),
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    TERM: 'dumb',
  };
}

function stripAnsi(text) {
  return String(text || '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\r/g, '');
}

function hashBuf(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function scanAppFiles(appRoot) {
  const map = new Map(); // relPath -> { hash, size, buf }
  const walk = relDir => {
    const absDir = path.join(appRoot, relDir);
    if (!fs.existsSync(absDir)) return;
    let entries = [];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      const rel = path.posix.join(relDir, ent.name);
      const abs = path.join(appRoot, rel);
      if (ent.isDirectory()) {
        walk(rel);
      } else if (ent.isFile()) {
        try {
          const stat = fs.statSync(abs);
          if (stat.size > 4 * 1024 * 1024) continue;
          const buf = fs.readFileSync(abs);
          map.set(rel, { hash: hashBuf(buf), size: stat.size, buf });
        } catch {}
      }
    }
  };

  for (const relFile of APP_SCOPE_FILES) {
    const abs = path.join(appRoot, relFile);
    if (fs.existsSync(abs)) {
      try {
        const buf = fs.readFileSync(abs);
        map.set(relFile, { hash: hashBuf(buf), size: buf.length, buf });
      } catch {}
    }
  }
  for (const dir of APP_SCOPE_DIRS) {
    walk(dir);
  }
  return map;
}

function saveRollbackBackup(backupDir, beforeMap, afterMap) {
  const changed = [];
  const added = [];
  const deleted = [];
  const modified = [];

  for (const [rel, after] of afterMap.entries()) {
    const before = beforeMap.get(rel);
    if (!before) {
      added.push(rel);
      changed.push(rel);
    } else if (before.hash !== after.hash) {
      modified.push(rel);
      changed.push(rel);
    }
  }
  for (const rel of beforeMap.keys()) {
    if (!afterMap.has(rel)) {
      deleted.push(rel);
      changed.push(rel);
    }
  }

  changed.sort();
  if (!changed.length) {
    return { changedFiles: [], addedFiles: [], modifiedFiles: [], deletedFiles: [], backupReady: false };
  }

  fs.mkdirSync(path.join(backupDir, 'files'), { recursive: true });
  for (const rel of [...modified, ...deleted]) {
    const before = beforeMap.get(rel);
    if (!before) continue;
    const dst = path.join(backupDir, 'files', rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, before.buf);
  }

  writeJsonAtomic(path.join(backupDir, 'manifest.json'), {
    createdAt: new Date().toISOString(),
    changedFiles: changed,
    addedFiles: added.sort(),
    modifiedFiles: modified.sort(),
    deletedFiles: deleted.sort(),
  });

  return {
    changedFiles: changed,
    addedFiles: added.sort(),
    modifiedFiles: modified.sort(),
    deletedFiles: deleted.sort(),
    backupReady: true,
  };
}

function verifySyntax(appRoot, changedFiles) {
  const jsFiles = changedFiles.filter(f => /\.(m?js)$/i.test(f));
  const errors = [];
  for (const rel of jsFiles) {
    const abs = path.join(appRoot, rel);
    if (!fs.existsSync(abs)) continue;
    try {
      execFileSync(process.execPath, ['--check', abs], { cwd: appRoot, stdio: 'pipe' });
    } catch (err) {
      const msg = String(err.stderr || err.message || 'Syntax error').trim().slice(0, 260);
      errors.push(`${rel}: ${msg}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

function buildDevPrompt(taskInput) {
  const { instruction, annotations = [], history = [], appContext = {}, extraPrompt = '' } = taskInput;
  const parts = [
    `你是 Pluto Dev Agent，正在直接修改 Pluto Research Studio 应用程序源码（工作目录就是 Pluto 项目根目录）。`,
    `请像资深全栈产品工程师一样直接阅读相关源码、完成修改并做语法检查，最后用简洁中文汇报你修改了哪些文件、实现了什么改进以及用户该如何验证。`,
    ``,
    `## Pluto 源码结构`,
    `- 后端服务: server.mjs (零外部 npm 依赖，纯 Node.js ESM)`,
    `- 核心库: lib/aiEngine.mjs, lib/vault.mjs, lib/devAgent.mjs, lib/devWorker.mjs`,
    `- CLI 启动器: bin/pluto.mjs`,
    `- 前端页面与样式: app/index.html, app/styles.css`,
    `- 前端模块: app/js/*.js (main.js, state.js, api.js, cardsView.js, docView.js, cardProse.js, wysiwyg.js, annotations.js, aiChat.js, settingsModal.js, devAgent.js, libraryView.js, materialsView.js, typesetView.js, versionsView.js, versionControl.js, tagPicker.js, figureAnnotator.js, icons.js, utils.js)`,
    ``,
    `## 硬性工程约束`,
    `1. 保持零外部 npm 依赖（仅使用 Node 内置模块与浏览器原生 API）。`,
    `2. 严禁修改、删除或覆盖用户论文数据目录（papers/、library/、pluto.config.json 或根目录备份 html）。`,
    `3. 严禁在代码、注释、UI 文本或回复中使用中圆点符号（U+00B7）与破折号（U+2014）。`,
    `4. 修改任何 .js 或 .mjs 文件后，请运行 node --check 确保无语法错误。`,
    `5. 保持 Pluto 轻盈克制的学术工作台美学风格，不要破坏已有功能与交互细节。`,
  ];

  if (extraPrompt && extraPrompt.trim()) {
    parts.push('', '## 用户自定义开发规范', extraPrompt.trim());
  }

  if (appContext && Object.keys(appContext).length) {
    parts.push(
      '',
      '## 当前界面状态',
      `- 工作区: ${appContext.workspace || 'paper'} (模式: ${appContext.paperMode || 'cards'} / 语言: ${appContext.langMode || 'both'})`,
      `- 当前章节/卡片: section=${appContext.activeSectionId || '-'}, card=${appContext.activeCardId || '-'}, rightRailOpen=${String(appContext.rightRailOpen)}`,
      `- 视口尺寸: ${appContext.viewportW || 0} x ${appContext.viewportH || 0}, URL Hash: ${appContext.urlHash || ''}`
    );
  }

  if (Array.isArray(history) && history.length) {
    const recent = history.slice(-6);
    parts.push('', '## 近期 Dev 对话上下文');
    for (const h of recent) {
      const tag = h.role === 'user' ? '用户' : 'Dev Agent';
      const txt = String(h.content || h.summary || '').trim().slice(0, 500);
      if (txt) parts.push(`- ${tag}: ${txt}`);
    }
  }

  if (Array.isArray(annotations) && annotations.length) {
    parts.push('', `## 用户锁屏框选的界面标注（共 ${annotations.length} 处）`);
    annotations.forEach((a, idx) => {
      const r = a.rect || {};
      const t = a.target || {};
      parts.push(`### 标注 #${a.number || idx + 1}`);
      parts.push(`- 用户修改诉求: ${a.comment ? a.comment : '（用户未写文字说明，请结合框选区域与总体指令优化此处体验）'}`);
      parts.push(`- 屏幕框选坐标: x=${Math.round(r.x || 0)}, y=${Math.round(r.y || 0)}, w=${Math.round(r.w || 0)}, h=${Math.round(r.h || 0)} (视口 ${r.vw || 0}x${r.vh || 0})`);
      if (t.selector) parts.push(`- 命中 DOM 选择器: ${t.selector}`);
      if (t.tag || t.id || t.classes) {
        parts.push(`- 元素标识: <${t.tag || 'div'}${t.id ? ` id="${t.id}"` : ''}${t.classes ? ` class="${t.classes}"` : ''}>`);
      }
      if (t.text) parts.push(`- 元素可见文本: ${t.text}`);
      if (t.styles && Object.keys(t.styles).length) {
        parts.push(`- 关键计算样式: ${JSON.stringify(t.styles)}`);
      }
      if (t.htmlSnippet) {
        parts.push(`- DOM 片段:\n\`\`\`html\n${t.htmlSnippet}\n\`\`\``);
      }
    });
  }

  parts.push('', '## 本次改造需求', instruction ? String(instruction).trim() : '请按上述锁屏框选标注优化 Pluto 应用。');
  return parts.join('\n');
}

function appendLog(logPath, line) {
  const clean = stripAnsi(line);
  if (!clean) return;
  try {
    fs.appendFileSync(logPath, clean.endsWith('\n') ? clean : `${clean}\n`, 'utf8');
  } catch {}
}

function extractReadableStreamEvent(engine, rawLine) {
  const line = rawLine.trim();
  if (!line) return { log: '', finalText: '', turnDone: false, error: '' };
  if (!line.startsWith('{')) {
    return { log: line, finalText: '', turnDone: false, error: '' };
  }
  try {
    const ev = JSON.parse(line);
    if (engine === 'codex') {
      if (ev.type === 'item.completed' && ev.item) {
        if (ev.item.type === 'agent_message' && typeof ev.item.text === 'string') {
          return {
            log: `[Agent] ${ev.item.text.slice(0, 260)}`,
            finalText: ev.item.text,
            isFinal: ev.item.phase === 'final_answer',
            turnDone: false,
            error: '',
          };
        }
        if (ev.item.type === 'command_execution') {
          return { log: `[命令] ${ev.item.command || ''}`, finalText: '', turnDone: false, error: '' };
        }
        if (ev.item.type === 'file_change') {
          const files = (ev.item.changes || []).map(c => c.path).filter(Boolean).join(', ');
          return { log: `[修改文件] ${files || 'updated'}`, finalText: '', turnDone: false, error: '' };
        }
      } else if (ev.type === 'turn.failed') {
        return { log: `[失败] ${ev.error?.message || ev.message || 'turn failed'}`, finalText: '', turnDone: true, error: ev.error?.message || ev.message || 'Codex turn failed' };
      } else if (ev.type === 'turn.completed') {
        return { log: '[完成] Codex 执行结束', finalText: '', turnDone: true, error: '' };
      }
      return { log: '', finalText: '', turnDone: false, error: '' };
    }

    if (engine === 'claudecode' || engine === 'agy') {
      if (ev.type === 'result') {
        if (ev.is_error) {
          return { log: `[错误] ${ev.result || 'CLI error'}`, finalText: '', turnDone: true, error: String(ev.result || 'CLI error') };
        }
        return { log: '[完成] 执行结束', finalText: String(ev.result || '').trim(), isFinal: true, turnDone: true, error: '' };
      }
      if (ev.type === 'assistant' && ev.message?.content) {
        const blocks = Array.isArray(ev.message.content) ? ev.message.content : [];
        const logs = [];
        let txt = '';
        for (const b of blocks) {
          if (b.type === 'text' && b.text) {
            txt += b.text;
            logs.push(`[Agent] ${b.text.slice(0, 220)}`);
          } else if (b.type === 'tool_use') {
            const target = b.input?.file_path || b.input?.path || b.input?.Path || b.input?.command || b.input?.CommandLine || '';
            logs.push(`[工具] ${b.name}${target ? `: ${String(target).slice(0, 120)}` : ''}`);
          }
        }
        return { log: logs.join('\n'), finalText: txt, turnDone: false, error: '' };
      }
      if (ev.type === 'content_block_delta' && ev.delta?.text) {
        return { log: '', finalText: '', turnDone: false, error: '' };
      }
      if (ev.type === 'tool_call' || ev.type === 'tool_use') {
        const name = ev.name || ev.tool || 'tool';
        return { log: `[工具] ${name}`, finalText: '', turnDone: false, error: '' };
      }
      if (typeof ev.text === 'string' && ev.text.trim()) {
        return { log: ev.text.slice(0, 240), finalText: ev.text, turnDone: false, error: '' };
      }
      return { log: '', finalText: '', turnDone: false, error: '' };
    }
  } catch {
    return { log: line, finalText: '', turnDone: false, error: '' };
  }
  return { log: '', finalText: '', turnDone: false, error: '' };
}

function runCodingAgent({ engine, binPath, model, permissionMode, customCommand, prompt, appRoot, logPath, promptFilePath }) {
  return new Promise(resolve => {
    const env = buildEnhancedEnv();
    const isFull = permissionMode === 'full';
    let cmd = binPath;
    let args = [];
    let stdinPayload = null;

    if (engine === 'claudecode') {
      args = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--permission-mode',
        isFull ? 'bypassPermissions' : 'acceptEdits',
      ];
      if (!isFull) {
        args.push('--allowedTools', 'Read,Edit,Write,MultiEdit,Glob,Grep,Bash');
      }
      if (model) args.push('--model', model);
      stdinPayload = prompt;
    } else if (engine === 'codex') {
      args = [
        'exec',
        '-C',
        appRoot,
        '--sandbox',
        isFull ? 'danger-full-access' : 'workspace-write',
        '--json',
        '--skip-git-repo-check',
      ];
      if (model) args.push('-m', model);
      args.push('-');
      stdinPayload = prompt;
    } else if (engine === 'agy') {
      args = ['--mode', isFull ? 'auto' : 'accept-edits', '--output-format', 'stream-json'];
      if (isFull) args.push('--dangerously-skip-permissions');
      if (model) args.push('--model', model);
      args.push('-p', prompt);
    } else if (engine === 'kimi') {
      args = ['--print', '--yolo'];
      if (model) args.push('-m', model);
      args.push('-p', prompt);
    } else if (engine === 'custom') {
      fs.writeFileSync(promptFilePath, prompt, 'utf8');
      const expanded = String(customCommand || '').replace(/\{\{PROMPT_FILE\}\}/g, promptFilePath);
      cmd = '/bin/sh';
      args = ['-c', expanded];
      env.PLUTO_DEV_PROMPT = prompt;
      env.PLUTO_DEV_PROMPT_FILE = promptFilePath;
      stdinPayload = prompt;
    } else {
      return resolve({ ok: false, summary: '', error: `不支持的 Dev Agent 引擎：${engine}` });
    }

    appendLog(logPath, `[启动] 引擎=${engine}${model ? ` 模型=${model}` : ''} 权限=${permissionMode}`);

    let child;
    try {
      child = spawn(cmd, args, {
        cwd: appRoot,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      return resolve({ ok: false, summary: '', error: err.message || '启动 Dev Agent 失败' });
    }

    let settled = false;
    let lineBuf = '';
    let plainOut = '';
    let stderrBuf = '';
    let lastAgentText = '';
    let finalAnswerText = '';
    let streamError = '';

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {}
      const hard = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      }, 600);
      hard.unref?.();
    };

    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      resolve(result);
    };

    const timeoutTimer = setTimeout(() => {
      appendLog(logPath, '[超时] 任务超过 10 分钟限制，已自动终止');
      killChild();
      finish({
        ok: Boolean(finalAnswerText || lastAgentText),
        summary: (finalAnswerText || lastAgentText || '').trim(),
        error: finalAnswerText || lastAgentText ? '' : 'Dev Agent 执行超时（10 分钟）',
      });
    }, 10 * 60 * 1000);

    const handleLine = rawLine => {
      const parsed = extractReadableStreamEvent(engine, rawLine);
      if (parsed.log) appendLog(logPath, parsed.log);
      if (parsed.finalText) {
        lastAgentText = parsed.finalText;
        if (parsed.isFinal) finalAnswerText = parsed.finalText;
      }
      if (parsed.error) streamError = parsed.error;
      if (parsed.turnDone && engine === 'codex') {
        const text = (finalAnswerText || lastAgentText || '').trim();
        setTimeout(killChild, 120);
        if (streamError) finish({ ok: false, summary: text, error: streamError });
        else finish({ ok: true, summary: text, error: '' });
      }
    };

    child.stdout.on('data', chunk => {
      const s = chunk.toString('utf8');
      plainOut += s;
      lineBuf += s;
      let nl;
      while ((nl = lineBuf.indexOf('\n')) !== -1) {
        handleLine(lineBuf.slice(0, nl));
        lineBuf = lineBuf.slice(nl + 1);
      }
    });

    child.stderr.on('data', chunk => {
      const s = stripAnsi(chunk.toString('utf8'));
      stderrBuf += s;
      const trimmed = s.trim();
      if (trimmed && !/^Warning:/i.test(trimmed)) {
        appendLog(logPath, `[stderr] ${trimmed.slice(0, 300)}`);
      }
    });

    child.on('error', err => {
      finish({ ok: false, summary: '', error: err.message || '执行进程异常' });
    });

    child.on('close', code => {
      if (lineBuf.trim()) handleLine(lineBuf);
      const bestText = (finalAnswerText || lastAgentText || stripAnsi(plainOut)).trim();
      if (streamError) {
        return finish({ ok: false, summary: bestText, error: streamError });
      }
      if (code === 0) {
        return finish({ ok: true, summary: bestText || 'Dev Agent 已完成修改。', error: '' });
      }
      const errMsg = stripAnsi(stderrBuf).trim().split('\n').filter(Boolean).slice(-2).join(' | ') || `进程退出码 ${code}`;
      finish({ ok: false, summary: bestText, error: errMsg.slice(0, 320) });
    });

    if (stdinPayload !== null) {
      try {
        child.stdin.end(stdinPayload, 'utf8');
      } catch {}
    } else {
      try {
        child.stdin.end();
      } catch {}
    }
  });
}

function syncTaskIntoDevState(devStatePath, task) {
  const cur = readJson(devStatePath, { messages: [], pendingAnnotations: [], activeTaskId: null }) || {
    messages: [],
    pendingAnnotations: [],
    activeTaskId: null,
  };
  if (!Array.isArray(cur.messages)) cur.messages = [];
  const idx = cur.messages.findIndex(m => m.taskId === task.id && m.role === 'assistant');
  const assistantMsg = {
    id: idx >= 0 ? cur.messages[idx].id : `dm_${Date.now()}_a`,
    role: 'assistant',
    taskId: task.id,
    engine: task.engine,
    status: task.status,
    content: task.summary || (task.status === 'completed' ? '已完成修改。' : task.error || '执行未完成'),
    error: task.error || '',
    changedFiles: task.changedFiles || [],
    addedFiles: task.addedFiles || [],
    modifiedFiles: task.modifiedFiles || [],
    deletedFiles: task.deletedFiles || [],
    backendChanged: Boolean(task.backendChanged),
    frontendChanged: Boolean(task.frontendChanged),
    syntaxOk: task.syntaxOk !== false,
    syntaxErrors: task.syntaxErrors || [],
    backupReady: Boolean(task.backupReady),
    rolledBack: Boolean(task.rolledBack),
    createdAt: idx >= 0 ? cur.messages[idx].createdAt : task.startedAt,
    finishedAt: task.finishedAt || null,
  };
  if (idx >= 0) cur.messages[idx] = assistantMsg;
  else cur.messages.push(assistantMsg);

  if (cur.activeTaskId === task.id && task.status !== 'running') {
    cur.activeTaskId = null;
  }
  cur.updatedAt = new Date().toISOString();
  writeJsonAtomic(devStatePath, cur);
}

async function main() {
  const task = readJson(taskMetaPath);
  if (!task) process.exit(1);

  const { devStateDir, appRoot, logPath, backupDir, devStatePath, inputPath, serverUrl } = task;
  const taskInput = readJson(inputPath, {});

  task.workerPid = process.pid;
  task.status = 'running';
  writeJsonAtomic(taskMetaPath, task);

  // Snapshot Pluto app files before editing
  appendLog(logPath, `[快照] 正在扫描 Pluto 源码目录 (${appRoot})`);
  const beforeMap = scanAppFiles(appRoot);

  const prompt = buildDevPrompt(taskInput);
  const promptFilePath = path.join(devStateDir, 'tasks', `${task.id}.prompt.txt`);

  const runRes = await runCodingAgent({
    engine: task.engine,
    binPath: task.binPath,
    model: task.model || '',
    permissionMode: task.permissionMode || 'workspace',
    customCommand: task.customCommand || '',
    prompt,
    appRoot,
    logPath,
    promptFilePath,
  });

  // Compute changed files & save rollback backup
  const afterMap = scanAppFiles(appRoot);
  const diffInfo = task.autoSnapshot !== false
    ? saveRollbackBackup(backupDir, beforeMap, afterMap)
    : (() => {
        const changed = [];
        for (const [rel, after] of afterMap.entries()) {
          const before = beforeMap.get(rel);
          if (!before || before.hash !== after.hash) changed.push(rel);
        }
        for (const rel of beforeMap.keys()) {
          if (!afterMap.has(rel)) changed.push(rel);
        }
        changed.sort();
        return { changedFiles: changed, addedFiles: [], modifiedFiles: changed, deletedFiles: [], backupReady: false };
      })();

  const syntax = verifySyntax(appRoot, diffInfo.changedFiles);
  const backendChanged = diffInfo.changedFiles.some(f => /^(server\.mjs|lib\/|bin\/)/.test(f));
  const frontendChanged = diffInfo.changedFiles.some(f => /^app\//.test(f));

  if (diffInfo.changedFiles.length) {
    appendLog(logPath, `[变更] 共修改 ${diffInfo.changedFiles.length} 个文件：${diffInfo.changedFiles.join(', ')}`);
  } else {
    appendLog(logPath, '[变更] 本次未改动任何源码文件');
  }
  if (!syntax.ok) {
    appendLog(logPath, `[语法校验失败] ${syntax.errors.join(' | ')}`);
  } else if (diffInfo.changedFiles.some(f => /\.m?js$/i.test(f))) {
    appendLog(logPath, '[语法校验] node --check 全部通过');
  }

  task.status = runRes.ok && syntax.ok ? 'completed' : 'failed';
  task.summary = runRes.summary || (runRes.ok ? '已完成修改。' : '');
  task.error = !syntax.ok ? `语法校验未通过：${syntax.errors.join('; ')}` : runRes.error || '';
  task.changedFiles = diffInfo.changedFiles;
  task.addedFiles = diffInfo.addedFiles;
  task.modifiedFiles = diffInfo.modifiedFiles;
  task.deletedFiles = diffInfo.deletedFiles;
  task.backupReady = diffInfo.backupReady;
  task.backendChanged = backendChanged;
  task.frontendChanged = frontendChanged;
  task.syntaxOk = syntax.ok;
  task.syntaxErrors = syntax.errors;
  task.finishedAt = new Date().toISOString();

  writeJsonAtomic(taskMetaPath, task);
  syncTaskIntoDevState(devStatePath, task);

  // Clean up temp prompt file
  try {
    if (fs.existsSync(promptFilePath)) fs.unlinkSync(promptFilePath);
  } catch {}

  // Auto-restart Pluto server if backend files changed cleanly and autoRestart is enabled
  if (task.status === 'completed' && backendChanged && task.autoRestart && serverUrl) {
    appendLog(logPath, '[重启] 检测到后端源码变更，正在自动重启 Pluto 服务...');
    try {
      await fetch(`${serverUrl}/api/dev/restart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: `dev-task:${task.id}` }),
      });
    } catch {}
  }
}

main().catch(err => {
  try {
    const task = readJson(taskMetaPath);
    if (task) {
      task.status = 'failed';
      task.error = err?.message || 'Dev Worker 异常退出';
      task.finishedAt = new Date().toISOString();
      writeJsonAtomic(taskMetaPath, task);
      if (task.devStatePath) syncTaskIntoDevState(task.devStatePath, task);
    }
  } catch {}
  process.exit(1);
});
