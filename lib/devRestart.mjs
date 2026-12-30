#!/usr/bin/env node
/**
 * Detached Pluto server restarter (fallback when server.mjs runs directly without `pluto` CLI supervisor).
 * Waits for oldPid to exit, then spawns a fresh detached server.mjs with identical args & Vault env.
 */
import { spawn } from 'node:child_process';

const payloadArg = process.argv[2];
if (!payloadArg) process.exit(1);

let cfg;
try {
  cfg = JSON.parse(payloadArg);
} catch {
  process.exit(1);
}

const { oldPid, serverPath, args = [], cwd, env = {} } = cfg;

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isPidAlive(oldPid)) {
    await new Promise(r => setTimeout(r, 80));
  }
  await new Promise(r => setTimeout(r, 150));

  const child = spawn(process.execPath, [serverPath, ...args], {
    cwd,
    env: { ...process.env, ...env },
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

main().catch(() => process.exit(1));
