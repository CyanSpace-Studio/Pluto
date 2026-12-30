/**
 * Shared Pluto Vault & Global Config resolver used by both `bin/pluto.mjs` and `server.mjs`.
 * Keeps application code cleanly decoupled from user manuscripts/bibliography (`DATA_DIR`)
 * and machine-local AI credentials (`~/.pluto/ai.config.json`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const USER_PLUTO_DIR = path.join(os.homedir(), '.pluto');
export const USER_PLUTO_CONFIG = path.join(USER_PLUTO_DIR, 'config.json');
export const USER_AI_CONFIG = path.join(USER_PLUTO_DIR, 'ai.config.json');
export const DEFAULT_VAULT_DIR = path.join(os.homedir(), 'PlutoVault');

export function expandUserPath(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2));
  }
  return path.resolve(s);
}

export function readUserGlobalConfig() {
  try {
    if (!fs.existsSync(USER_PLUTO_CONFIG)) return {};
    return JSON.parse(fs.readFileSync(USER_PLUTO_CONFIG, 'utf8')) || {};
  } catch {
    return {};
  }
}

export function writeUserGlobalConfig(patch = {}) {
  const prev = readUserGlobalConfig();
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  fs.mkdirSync(USER_PLUTO_DIR, { recursive: true });
  const tmp = `${USER_PLUTO_CONFIG}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, USER_PLUTO_CONFIG);
  return next;
}

/**
 * Resolve active Vault (`DATA_DIR`) in priority order:
 * 1. explicitDir (CLI argument / --data)
 * 2. PLUTO_DATA_DIR environment variable
 * 3. ~/.pluto/config.json -> dataDir
 * 4. Backward compatibility: appRoot if appRoot/papers or appRoot/library already exists
 * 5. ~/PlutoVault
 */
export function resolveDataDir({ appRoot, explicitDir = '' } = {}) {
  if (explicitDir) return expandUserPath(explicitDir);
  if (process.env.PLUTO_DATA_DIR) return expandUserPath(process.env.PLUTO_DATA_DIR);

  const globalCfg = readUserGlobalConfig();
  if (globalCfg.dataDir) return expandUserPath(globalCfg.dataDir);

  if (appRoot) {
    const hasLegacyPapers = fs.existsSync(path.join(appRoot, 'papers'));
    const hasLegacyLib = fs.existsSync(path.join(appRoot, 'library'));
    if (hasLegacyPapers || hasLegacyLib) {
      return path.resolve(appRoot);
    }
  }
  return DEFAULT_VAULT_DIR;
}

/**
 * Resolve AI config path:
 * - Honors PLUTO_AI_CONFIG env override if set
 * - Preserves existing legacy `pluto.config.json` inside `dataDir` or `appRoot` if present
 * - Otherwise stores machine-local AI settings in `~/.pluto/ai.config.json` so Vault folders stay clean for cloud/Git sync
 */
export function resolveAiConfigPath({ appRoot, dataDir } = {}) {
  if (process.env.PLUTO_AI_CONFIG) return expandUserPath(process.env.PLUTO_AI_CONFIG);
  if (fs.existsSync(USER_AI_CONFIG)) return USER_AI_CONFIG;
  if (dataDir && fs.existsSync(path.join(dataDir, 'pluto.config.json'))) {
    return path.join(dataDir, 'pluto.config.json');
  }
  if (appRoot && fs.existsSync(path.join(appRoot, 'pluto.config.json'))) {
    return path.join(appRoot, 'pluto.config.json');
  }
  return USER_AI_CONFIG;
}

export function ensureVaultScaffold(dir) {
  const target = expandUserPath(dir);
  fs.mkdirSync(path.join(target, 'papers'), { recursive: true });
  fs.mkdirSync(path.join(target, 'library'), { recursive: true });
  const vaultIgnore = path.join(target, '.gitignore');
  if (!fs.existsSync(vaultIgnore)) {
    fs.writeFileSync(
      vaultIgnore,
      '.DS_Store\n*.tmp\nexports/\npluto.config.json\n.pluto-worktrees/\n',
      'utf8'
    );
  }
  return target;
}
