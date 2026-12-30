#!/usr/bin/env node
/**
 * Pluto CLI: Launch Pluto Research Studio from anywhere with a decoupled Data Vault.
 *
 * Usage:
 *   pluto                     Start Pluto using your active Vault and open browser
 *   pluto <vault-dir>         Start Pluto using a specific Vault directory
 *   pluto use <vault-dir>     Set default Vault directory in ~/.pluto/config.json
 *   pluto status | vault      Show active Vault path, paper count, and server status
 *   pluto --port 4173 --host 127.0.0.1 --no-open
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  USER_PLUTO_CONFIG,
  expandUserPath,
  resolveDataDir,
  resolveAiConfigPath,
  writeUserGlobalConfig,
  ensureVaultScaffold,
} from '../lib/vault.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');
const SERVER_PATH = path.join(APP_ROOT, 'server.mjs');
const PKG = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'));

function printHelp() {
  console.log(`Pluto Research Studio v${PKG.version}

用法:
  pluto [目录] [选项]           启动 Pluto 服务并自动在浏览器打开
  pluto use <目录> [--git]      设置默认论文数据目录 (Vault)，可选初始化 Git
  pluto status | vault          查看当前数据目录、论文数量与服务状态
  pluto --version               查看版本号
  pluto --help                  显示帮助

选项:
  -d, --data <目录>             本次启动临时指定数据目录 (Vault)
  -p, --port <端口>             指定监听端口 (默认 4173)
  -H, --host <地址>             指定监听地址 (默认 127.0.0.1)
      --no-open                 仅启动服务，不自动打开浏览器

示例:
  pluto use ~/PlutoVault --git  创建并绑定独立论文数据目录（可放 iCloud / Syncthing / 私有 Git）
  pluto                         随时随地一键启动并打开浏览器
  pluto --host 0.0.0.0 --no-open
`);
}

function openBrowser(url) {
  const platform = process.platform;
  try {
    if (platform === 'darwin') {
      spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
    } else if (platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref();
    } else {
      spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    }
  } catch {}
}

function countVaultPapers(dataDir) {
  const papersDir = path.join(dataDir, 'papers');
  if (!fs.existsSync(papersDir)) return 0;
  try {
    return fs
      .readdirSync(papersDir, { withFileTypes: true })
      .filter(d => d.isDirectory() && fs.existsSync(path.join(papersDir, d.name, 'paper.json'))).length;
  } catch {
    return 0;
  }
}

async function probeRunningServer(host, port) {
  const probeHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1200);
    const r = await fetch(`http://${probeHost}:${port}/api/system/info`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const flags = {
    dataDir: '',
    port: Number(process.env.PORT || 4173),
    host: process.env.HOST || '127.0.0.1',
    open: true,
    git: false,
    help: false,
    version: false,
  };
  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') flags.help = true;
    else if (a === '-v' || a === '--version') flags.version = true;
    else if (a === '--no-open') flags.open = false;
    else if (a === '--git') flags.git = true;
    else if ((a === '-d' || a === '--data') && argv[i + 1]) flags.dataDir = argv[++i];
    else if (a.startsWith('--data=')) flags.dataDir = a.slice(7);
    else if ((a === '-p' || a === '--port') && argv[i + 1]) flags.port = Number(argv[++i]) || flags.port;
    else if (a.startsWith('--port=')) flags.port = Number(a.slice(7)) || flags.port;
    else if ((a === '-H' || a === '--host') && argv[i + 1]) flags.host = argv[++i];
    else if (a.startsWith('--host=')) flags.host = a.slice(7);
    else if (!a.startsWith('-')) positional.push(a);
  }
  return { flags, positional };
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));
  const sub = positional[0] || '';

  if (flags.help || sub === 'help') {
    printHelp();
    return;
  }
  if (flags.version) {
    console.log(`pluto v${PKG.version}`);
    return;
  }

  if (sub === 'use' || sub === 'init') {
    const rawTarget = positional[1] || flags.dataDir;
    if (!rawTarget) {
      console.error('请指定数据目录路径，例如：pluto use ~/PlutoVault');
      process.exit(1);
    }
    const targetDir = ensureVaultScaffold(rawTarget);
    writeUserGlobalConfig({ dataDir: targetDir });
    if (flags.git && !fs.existsSync(path.join(targetDir, '.git'))) {
      try {
        execFileSync('git', ['init', '-q'], { cwd: targetDir });
        console.log(`已初始化 Vault Git 仓库：${targetDir}`);
      } catch (err) {
        console.warn(`Git 初始化跳过：${err.message}`);
      }
    }
    console.log(`已将默认数据目录 (Vault) 设为：${targetDir}`);
    console.log(`配置文件：${USER_PLUTO_CONFIG}`);
    console.log('运行 `pluto` 即可启动工作台。');
    return;
  }

  if (sub === 'status' || sub === 'vault') {
    const dataDir = resolveDataDir({ appRoot: APP_ROOT, explicitDir: flags.dataDir });
    const aiCfgPath = resolveAiConfigPath({ appRoot: APP_ROOT, dataDir });
    const running = await probeRunningServer(flags.host, flags.port);
    console.log(`Pluto Research Studio v${PKG.version}`);
    console.log(`程序目录: ${APP_ROOT}`);
    console.log(`数据目录: ${dataDir} (${fs.existsSync(dataDir) ? `已存在，${countVaultPapers(dataDir)} 篇论文` : '首次启动时自动创建'})`);
    console.log(`AI 配置 : ${aiCfgPath}`);
    if (running) {
      console.log(`运行状态: 运行中 -> http://${running.host}:${running.port} (数据目录: ${running.dataDir})`);
    } else {
      console.log(`运行状态: 未运行 (端口 ${flags.port} 空闲)`);
    }
    return;
  }

  // Default command: start Pluto (or open browser if already running with same Vault)
  const explicitDir = flags.dataDir || (sub ? expandUserPath(sub) : '');
  const dataDir = resolveDataDir({ appRoot: APP_ROOT, explicitDir });
  ensureVaultScaffold(dataDir);

  const openHost = flags.host === '0.0.0.0' ? '127.0.0.1' : flags.host;
  const openUrl = `http://${openHost}:${flags.port}`;

  const existing = await probeRunningServer(flags.host, flags.port);
  if (existing && path.resolve(existing.dataDir || '') === path.resolve(dataDir)) {
    console.log(`Pluto 已在运行中：${openUrl}`);
    console.log(`数据目录：${dataDir}`);
    if (flags.open) openBrowser(openUrl);
    return;
  }
  if (existing) {
    console.error(`端口 ${flags.port} 已被另一个 Pluto 实例占用（数据目录：${existing.dataDir}）。`);
    console.error(`可改用其他端口启动，例如：pluto --data "${dataDir}" --port ${flags.port + 1}`);
    process.exit(1);
  }

  const RESTART_EXIT_CODE = 75;
  let activeChild = null;
  let shuttingDown = false;

  const spawnServer = () => {
    const child = spawn(
      process.execPath,
      [SERVER_PATH, '--data', dataDir, '--host', flags.host, '--port', String(flags.port)],
      {
        cwd: APP_ROOT,
        env: { ...process.env, PLUTO_DATA_DIR: dataDir, PLUTO_SUPERVISED: '1' },
        stdio: 'inherit',
      }
    );
    activeChild = child;
    child.on('exit', code => {
      if (!shuttingDown && code === RESTART_EXIT_CODE) {
        console.log('[pluto] Dev Agent 请求重启，正在重新加载 Pluto 服务...');
        setTimeout(() => {
          if (!shuttingDown) spawnServer();
        }, 120);
        return;
      }
      process.exit(code ?? 0);
    });
    return child;
  };

  const forwardSignal = sig => {
    shuttingDown = true;
    try {
      activeChild?.kill(sig);
    } catch {}
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  const firstChild = spawnServer();

  if (flags.open) {
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 150));
      if (firstChild.exitCode !== null && firstChild.exitCode !== RESTART_EXIT_CODE) return;
      const ready = await probeRunningServer(flags.host, flags.port);
      if (ready) {
        openBrowser(openUrl);
        break;
      }
    }
  }
}

main().catch(err => {
  console.error(`[pluto] ${err.message}`);
  process.exit(1);
});
