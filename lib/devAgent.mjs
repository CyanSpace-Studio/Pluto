/**
 * Pluto Dev Agent Manager:
 * - Persists Dev Agent configuration, conversation history, staged screen-box annotations,
 *   and detached coding tasks outside the paper Vault so everything survives Pluto restarts.
 * - Spawns `lib/devWorker.mjs` detached so long-running self-edits finish even across server restarts.
 * - Supports instant lossless Rollback of any Dev Agent task from per-task pre-edit backups.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { CLI_REGISTRY } from './aiEngine.mjs';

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

const DEV_ENGINES = ['auto', 'claudecode', 'agy', 'codex', 'kimi', 'custom'];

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

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function resolveDevStateDir(dataDir) {
  const preferred = path.join(HOME, '.pluto', 'dev');
  try {
    fs.mkdirSync(preferred, { recursive: true });
    const probe = path.join(preferred, `.w_${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return preferred;
  } catch {
    const fallback = path.join(dataDir, '.pluto-dev');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

function findExecutable(binName) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const dirs = [...new Set([...pathDirs, ...EXTRA_BIN_DIRS])];
  for (const dir of dirs) {
    const full = path.join(dir, binName);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch {}
  }
  return '';
}

function listAvailableCodingClis() {
  const wanted = ['claudecode', 'agy', 'codex', 'kimi'];
  return wanted.map(id => {
    const spec = CLI_REGISTRY.find(c => c.id === id);
    const bin = spec?.bins?.[0] || id;
    const binPath = findExecutable(bin);
    return {
      id,
      name: spec?.name || id,
      shortName: spec?.shortName || bin,
      installed: Boolean(binPath),
      binPath,
      modelPlaceholder: spec?.modelPlaceholder || '留空使用默认模型',
    };
  });
}

export function createDevAgent({ appRoot, dataDir, configPath, host, port }) {
  const devStateDir = resolveDevStateDir(dataDir);
  const devStatePath = path.join(devStateDir, 'dev-state.json');
  const tasksDir = path.join(devStateDir, 'tasks');
  const backupsDir = path.join(devStateDir, 'backups');
  const workerPath = path.join(appRoot, 'lib', 'devWorker.mjs');
  const serverUrl = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`;

  fs.mkdirSync(tasksDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  function loadDevConfig() {
    const raw = readJson(configPath, {}) || {};
    const dc = raw.devAgent && typeof raw.devAgent === 'object' ? raw.devAgent : {};
    const engine = DEV_ENGINES.includes(dc.engine) ? dc.engine : 'auto';
    const permissionMode = dc.permissionMode === 'full' ? 'full' : 'workspace';
    return {
      engine,
      model: String(dc.model || '').trim(),
      permissionMode,
      autoSnapshot: dc.autoSnapshot !== undefined ? Boolean(dc.autoSnapshot) : true,
      autoRestart: dc.autoRestart !== undefined ? Boolean(dc.autoRestart) : true,
      customCommand: String(dc.customCommand || '').trim(),
      extraPrompt: String(dc.extraPrompt || '').trim(),
    };
  }

  function resolveEffectiveEngine(cfg) {
    const clis = listAvailableCodingClis();
    if (cfg.engine === 'custom') {
      return {
        ok: Boolean(cfg.customCommand),
        engine: 'custom',
        label: cfg.customCommand ? '自定义命令' : '自定义命令（未填写）',
        binPath: '',
        error: cfg.customCommand ? '' : '请先在「设置 -> Dev Agent」填写自定义命令',
      };
    }

    if (cfg.engine !== 'auto') {
      const hit = clis.find(c => c.id === cfg.engine);
      if (hit && hit.installed) {
        return { ok: true, engine: hit.id, label: hit.name, binPath: hit.binPath, error: '' };
      }
      return {
        ok: false,
        engine: cfg.engine,
        label: hit?.name || cfg.engine,
        binPath: '',
        error: `本机未检测到 ${hit?.name || cfg.engine}，请在「设置 -> Dev Agent」切换其他引擎`,
      };
    }

    // Auto mode: prefer user's selected AI probe CLI if it's a coding CLI, otherwise claudecode -> agy -> codex -> kimi
    const raw = readJson(configPath, {}) || {};
    const preferredProbe = String(raw.probe?.selectedCli || '').trim();
    const order = [preferredProbe, 'claudecode', 'agy', 'codex', 'kimi'].filter(Boolean);
    const seen = new Set();
    for (const id of order) {
      if (seen.has(id)) continue;
      seen.add(id);
      const hit = clis.find(c => c.id === id && c.installed);
      if (hit) {
        return { ok: true, engine: hit.id, label: `${hit.name} (自动)`, binPath: hit.binPath, error: '' };
      }
    }

    return {
      ok: false,
      engine: 'auto',
      label: '未检测到可用编码 CLI',
      binPath: '',
      error: '本机未检测到 claude / agy / codex / kimi，请先安装任一编码 CLI 或在「设置 -> Dev Agent」配置自定义命令',
    };
  }

  function getPublicDevConfig() {
    const cfg = loadDevConfig();
    const resolved = resolveEffectiveEngine(cfg);
    return {
      ...cfg,
      configured: resolved.ok,
      effectiveEngine: resolved.engine,
      activeSummary: resolved.ok
        ? `${resolved.label}${cfg.model ? ` (${cfg.model})` : ''}`
        : resolved.label,
      availableEngines: listAvailableCodingClis(),
      appRoot,
      devStateDir,
    };
  }

  function saveDevConfig(patch = {}) {
    const prevRaw = readJson(configPath, {}) || {};
    const cur = loadDevConfig();
    const next = {
      engine: DEV_ENGINES.includes(patch.engine) ? patch.engine : cur.engine,
      model: patch.model !== undefined ? String(patch.model || '').trim() : cur.model,
      permissionMode:
        patch.permissionMode === 'full' || patch.permissionMode === 'workspace'
          ? patch.permissionMode
          : cur.permissionMode,
      autoSnapshot: patch.autoSnapshot !== undefined ? Boolean(patch.autoSnapshot) : cur.autoSnapshot,
      autoRestart: patch.autoRestart !== undefined ? Boolean(patch.autoRestart) : cur.autoRestart,
      customCommand: patch.customCommand !== undefined ? String(patch.customCommand || '').trim() : cur.customCommand,
      extraPrompt: patch.extraPrompt !== undefined ? String(patch.extraPrompt || '').trim() : cur.extraPrompt,
    };
    writeJsonAtomic(configPath, {
      ...prevRaw,
      devAgent: next,
    });
    return getPublicDevConfig();
  }

  function readDevState() {
    const st = readJson(devStatePath, null);
    if (!st || typeof st !== 'object') {
      return { messages: [], pendingAnnotations: [], activeTaskId: null, updatedAt: new Date().toISOString() };
    }
    if (!Array.isArray(st.messages)) st.messages = [];
    if (!Array.isArray(st.pendingAnnotations)) st.pendingAnnotations = [];
    return st;
  }

  function saveDevState(next) {
    next.updatedAt = new Date().toISOString();
    writeJsonAtomic(devStatePath, next);
    return next;
  }

  function readTaskLog(taskId, maxChars = 16000) {
    const lp = path.join(tasksDir, `${taskId}.log`);
    if (!fs.existsSync(lp)) return '';
    try {
      const txt = fs.readFileSync(lp, 'utf8');
      return txt.length > maxChars ? txt.slice(-maxChars) : txt;
    } catch {
      return '';
    }
  }

  function getTaskMeta(taskId) {
    const tp = path.join(tasksDir, `${taskId}.json`);
    const task = readJson(tp);
    if (!task) return null;
    // Detect dead worker process if still marked running
    if (task.status === 'running' && task.workerPid && !isPidAlive(task.workerPid)) {
      const elapsed = Date.now() - new Date(task.startedAt || 0).getTime();
      if (elapsed > 2500) {
        task.status = 'failed';
        task.error = task.error || 'Dev Worker 进程意外中止';
        task.finishedAt = new Date().toISOString();
        writeJsonAtomic(tp, task);
      }
    }
    return {
      ...task,
      logTail: readTaskLog(taskId),
    };
  }

  function getStatePayload() {
    const st = readDevState();
    let activeTask = null;
    if (st.activeTaskId) {
      activeTask = getTaskMeta(st.activeTaskId);
      if (!activeTask || activeTask.status !== 'running') {
        // Reconcile state if worker finished or died
        if (activeTask) {
          const idx = st.messages.findIndex(m => m.taskId === activeTask.id && m.role === 'assistant');
          if (idx >= 0 && st.messages[idx].status === 'running') {
            st.messages[idx] = {
              ...st.messages[idx],
              status: activeTask.status,
              content: activeTask.summary || activeTask.error || '执行已结束',
              error: activeTask.error || '',
              changedFiles: activeTask.changedFiles || [],
              backendChanged: Boolean(activeTask.backendChanged),
              frontendChanged: Boolean(activeTask.frontendChanged),
              syntaxOk: activeTask.syntaxOk !== false,
              backupReady: Boolean(activeTask.backupReady),
              finishedAt: activeTask.finishedAt || new Date().toISOString(),
            };
          }
        }
        st.activeTaskId = null;
        saveDevState(st);
        activeTask = activeTask && activeTask.status === 'running' ? activeTask : null;
      }
    }

    return {
      serverPid: process.pid,
      config: getPublicDevConfig(),
      messages: st.messages,
      pendingAnnotations: st.pendingAnnotations,
      activeTaskId: st.activeTaskId,
      activeTask,
    };
  }

  function addAnnotation(anno = {}) {
    const st = readDevState();
    const maxNum = st.pendingAnnotations.reduce((m, item) => Math.max(m, Number(item.number) || 0), 0);
    const entry = {
      id: `da_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      number: maxNum + 1,
      rect: anno.rect || { x: 0, y: 0, w: 0, h: 0, vw: 0, vh: 0 },
      target: anno.target || {},
      context: anno.context || {},
      comment: String(anno.comment || '').trim(),
      createdAt: new Date().toISOString(),
    };
    st.pendingAnnotations.push(entry);
    saveDevState(st);
    return { annotation: entry, pendingAnnotations: st.pendingAnnotations };
  }

  function updateAnnotation(id, patch = {}) {
    const st = readDevState();
    const item = st.pendingAnnotations.find(a => a.id === id);
    if (!item) return null;
    if (patch.comment !== undefined) item.comment = String(patch.comment || '').trim();
    saveDevState(st);
    return { annotation: item, pendingAnnotations: st.pendingAnnotations };
  }

  function removeAnnotation(id) {
    const st = readDevState();
    st.pendingAnnotations = st.pendingAnnotations.filter(a => a.id !== id);
    saveDevState(st);
    return { pendingAnnotations: st.pendingAnnotations };
  }

  function clearAnnotations() {
    const st = readDevState();
    st.pendingAnnotations = [];
    saveDevState(st);
    return { pendingAnnotations: [] };
  }

  function clearHistory() {
    const st = readDevState();
    st.messages = [];
    saveDevState(st);
    return { messages: [] };
  }

  function startTask({ instruction = '', annotations = null, appContext = {} } = {}) {
    const st = readDevState();
    if (st.activeTaskId) {
      const running = getTaskMeta(st.activeTaskId);
      if (running && running.status === 'running') {
        return { ok: false, error: '当前已有 Dev Agent 任务正在执行，请等待完成或先终止它' };
      }
      st.activeTaskId = null;
    }

    const cfg = loadDevConfig();
    const resolved = resolveEffectiveEngine(cfg);
    if (!resolved.ok) {
      return { ok: false, unconfigured: true, error: resolved.error };
    }

    const usedAnnos = Array.isArray(annotations) ? annotations : [...st.pendingAnnotations];
    const cleanInstruction = String(instruction || '').trim();
    if (!cleanInstruction && !usedAnnos.length) {
      return { ok: false, error: '请输入修改需求，或按 D 键锁屏框选需要改进的界面区域' };
    }

    const taskId = `dev_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const taskMetaPath = path.join(tasksDir, `${taskId}.json`);
    const inputPath = path.join(tasksDir, `${taskId}.input.json`);
    const logPath = path.join(tasksDir, `${taskId}.log`);
    const backupDir = path.join(backupsDir, taskId);
    const now = new Date().toISOString();

    const userMsg = {
      id: `dm_${Date.now()}_u`,
      role: 'user',
      taskId,
      content: cleanInstruction || `请按框选的 ${usedAnnos.length} 处界面标注改进 Pluto 应用`,
      annotations: usedAnnos.map(a => ({
        id: a.id,
        number: a.number,
        selector: a.target?.selector || '',
        comment: a.comment || '',
        rect: a.rect || null,
      })),
      createdAt: now,
    };

    const assistantStub = {
      id: `dm_${Date.now()}_a`,
      role: 'assistant',
      taskId,
      engine: resolved.engine,
      status: 'running',
      content: 'Dev Agent 正在分析源码并执行修改...',
      changedFiles: [],
      createdAt: now,
    };

    const historyForPrompt = st.messages.slice(-8).map(m => ({
      role: m.role,
      content: m.content,
    }));

    writeJsonAtomic(inputPath, {
      instruction: cleanInstruction,
      annotations: usedAnnos,
      history: historyForPrompt,
      appContext,
      extraPrompt: cfg.extraPrompt,
    });

    const taskMeta = {
      id: taskId,
      status: 'running',
      engine: resolved.engine,
      engineLabel: resolved.label,
      binPath: resolved.binPath,
      model: cfg.model,
      permissionMode: cfg.permissionMode,
      customCommand: cfg.customCommand,
      autoSnapshot: cfg.autoSnapshot,
      autoRestart: cfg.autoRestart,
      appRoot,
      devStateDir,
      devStatePath,
      inputPath,
      logPath,
      backupDir,
      serverUrl,
      workerPid: null,
      startedAt: now,
      finishedAt: null,
      summary: '',
      error: '',
      changedFiles: [],
      backendChanged: false,
      frontendChanged: false,
      syntaxOk: true,
      backupReady: false,
      rolledBack: false,
    };
    writeJsonAtomic(taskMetaPath, taskMeta);
    fs.writeFileSync(logPath, `[排队] 已创建 Dev 任务 ${taskId} (${resolved.label})\n`, 'utf8');

    // Clear staged annotations once consumed into this run
    st.messages.push(userMsg, assistantStub);
    st.pendingAnnotations = [];
    st.activeTaskId = taskId;
    saveDevState(st);

    // Spawn completely detached worker so Pluto restarts never kill it!
    const child = spawn(process.execPath, [workerPath, taskMetaPath], {
      cwd: appRoot,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    taskMeta.workerPid = child.pid;
    writeJsonAtomic(taskMetaPath, taskMeta);

    return {
      ok: true,
      task: { ...taskMeta, logTail: readTaskLog(taskId) },
      state: getStatePayload(),
    };
  }

  function cancelTask(taskId) {
    const tp = path.join(tasksDir, `${taskId}.json`);
    const task = readJson(tp);
    if (!task) return { ok: false, error: '未找到该任务' };
    if (task.workerPid && isPidAlive(task.workerPid)) {
      try {
        process.kill(task.workerPid, 'SIGTERM');
      } catch {}
    }
    task.status = 'failed';
    task.error = '已手动终止任务';
    task.finishedAt = new Date().toISOString();
    writeJsonAtomic(tp, task);

    const st = readDevState();
    const idx = st.messages.findIndex(m => m.taskId === taskId && m.role === 'assistant');
    if (idx >= 0) {
      st.messages[idx].status = 'failed';
      st.messages[idx].error = '已手动终止任务';
      st.messages[idx].content = '已手动终止此次 Dev Agent 任务。';
      st.messages[idx].finishedAt = task.finishedAt;
    }
    if (st.activeTaskId === taskId) st.activeTaskId = null;
    saveDevState(st);
    return { ok: true, state: getStatePayload() };
  }

  function rollbackTask(taskId) {
    const backupDir = path.join(backupsDir, taskId);
    const manifest = readJson(path.join(backupDir, 'manifest.json'));
    if (!manifest) {
      return { ok: false, error: '未找到该任务的回滚备份快照' };
    }

    const restored = [];
    for (const rel of [...(manifest.modifiedFiles || []), ...(manifest.deletedFiles || [])]) {
      const src = path.join(backupDir, 'files', rel);
      const dst = path.join(appRoot, rel);
      if (fs.existsSync(src)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        restored.push(rel);
      }
    }
    for (const rel of manifest.addedFiles || []) {
      const dst = path.join(appRoot, rel);
      if (fs.existsSync(dst)) {
        try {
          fs.unlinkSync(dst);
          restored.push(rel);
        } catch {}
      }
    }

    const tp = path.join(tasksDir, `${taskId}.json`);
    const task = readJson(tp);
    if (task) {
      task.rolledBack = true;
      writeJsonAtomic(tp, task);
    }

    const st = readDevState();
    const msg = st.messages.find(m => m.taskId === taskId && m.role === 'assistant');
    if (msg) msg.rolledBack = true;
    saveDevState(st);

    const backendChanged = restored.some(f => /^(server\.mjs|lib\/|bin\/)/.test(f));
    return { ok: true, restoredFiles: restored, backendChanged, state: getStatePayload() };
  }

  return {
    devStateDir,
    getPublicDevConfig,
    saveDevConfig,
    getStatePayload,
    getTaskMeta,
    addAnnotation,
    updateAnnotation,
    removeAnnotation,
    clearAnnotations,
    clearHistory,
    startTask,
    cancelTask,
    rollbackTask,
  };
}
