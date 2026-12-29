// WMI-surviving coordinator for an explicit Restart click on Windows Desktop.
// The worker is started outside the desktop Job Object, closes the app, waits
// for the already-running handoff helper to move app.asar, then opens the app.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ACTIVE = new Set(["starting", "ready", "waiting_for_quit", "waiting_for_unlock", "moving"]);

function appendLog(file, message) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`, "utf8");
  } catch { /* diagnostics must not prevent restart */ }
}

function writeStatus(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  } catch { /* the launcher log still records the outcome */ }
}

export function processIdsForExe(exe) {
  if (process.platform !== "win32") return [];
  const target = path.win32.normalize(exe).toLowerCase();
  const query = "$ErrorActionPreference = 'Stop'; " +
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); " +
    "$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath | Select-Object ProcessId,ExecutablePath); " +
    "ConvertTo-Json -InputObject $rows -Compress";
  const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], {
    encoding: "utf8", windowsHide: true, timeout: 8000,
  });
  const parsed = JSON.parse(String(output || "").trim() || "[]");
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows.filter(({ ExecutablePath, ProcessId }) =>
    Number.isSafeInteger(ProcessId) && ProcessId > 0 && typeof ExecutablePath === "string" &&
    path.win32.normalize(ExecutablePath).toLowerCase() === target
  ).map(({ ProcessId }) => ProcessId);
}

export function relaunchEnvironment(source = process.env) {
  const env = { ...source };
  const drop = new Set([
    "ELECTRON_RUN_AS_NODE", "DSH_BASE", "DSH_INSTALL_DIR", "DSH_PROFILE_DIR",
    "DSH_NODE_EXECUTABLE", "DSH_DESKTOP_NODE_EXECUTABLE", "DSH_WEB_URL",
    "DSH_SESSION_ID", "DSH_SHELL", "DSH_PERMISSION_MODE", "DSH_PURGE_RESTART",
  ]);
  for (const key of Object.keys(env)) if (drop.has(key.toUpperCase())) delete env[key];
  const home = env.USERPROFILE || os.homedir();
  env.USERPROFILE ||= home;
  env.APPDATA ||= path.join(home, "AppData", "Roaming");
  env.LOCALAPPDATA ||= path.join(home, "AppData", "Local");
  env.TEMP ||= env.TMP || os.tmpdir();
  env.TMP ||= env.TEMP;
  env.DSH_PROFILE ||= "desktop";
  return env;
}

export async function coordinateDesktopRestart(config, deps = {}) {
  const sleep = deps.sleep || (ms => wait(ms));
  const listPids = deps.listPids || (() => processIdsForExe(config.exe));
  const kill = deps.kill || (pid => process.kill(pid));
  const spawnImpl = deps.spawn || spawn;
  const exists = deps.exists || (file => fs.existsSync(file));
  const log = message => appendLog(config.logPath, message);
  const status = (phase, detail = "") => writeStatus(config.statusPath, {
    token: config.token, phase, detail, pid: process.pid, updated_at: new Date().toISOString(),
  });
  const readHandoff = deps.readHandoff || (() => {
    try { return JSON.parse(fs.readFileSync(config.statePath, "utf8")); }
    catch { return null; }
  });

  status("starting");
  log(`worker started pid=${process.pid} exe=${config.exe}`);
  await sleep(config.delayMs ?? 900);

  // Do not kill the app before its archive helper confirmed it is alive.
  if (config.directRestart !== true) {
    const readyDeadline = Date.now() + (config.readyTimeoutMs ?? 10000);
    let initial = null;
    while (Date.now() < readyDeadline) {
      initial = readHandoff();
      if (initial?.token === config.token && ACTIVE.has(initial.phase)) break;
      if (initial?.token === config.token && ["failed", "expired"].includes(initial.phase)) {
        status("failed", `handoff_${initial.phase}`);
        log(`abort: handoff ${initial.phase}`);
        return { ok: false, relaunched: false, phase: "failed", detail: `handoff ${initial.phase}` };
      }
      await sleep(150);
    }
    if (initial?.token !== config.token || !ACTIVE.has(initial.phase)) {
      status("failed", "handoff_not_ready");
      log("abort: handoff helper was not ready; desktop left open");
      return { ok: false, relaunched: false, phase: "failed", detail: "handoff not ready" };
    }
  }

  // Explicit user action: close every process of this exact desktop install.
  // The archive helper keeps running outside this process tree via WMI.
  let pids = await listPids();
  status("stopping", `pids=${pids.join(",")}`);
  log(`stopping desktop pids=${pids.join(",")}`);
  for (const pid of pids) { try { kill(pid); } catch { /* already gone */ } }
  const quitDeadline = Date.now() + (config.quitTimeoutMs ?? 15000);
  let remaining = pids;
  while (Date.now() < quitDeadline) {
    remaining = await listPids();
    if (!remaining.length) break;
    if (remaining.some(pid => !pids.includes(pid))) {
      // A new process appeared while quitting; it belongs to the same install.
      pids = [...new Set([...pids, ...remaining])];
      for (const pid of remaining) { try { kill(pid); } catch { /* already gone */ } }
    }
    await sleep(200);
  }
  if (remaining.length) {
    status("failed", `desktop_processes_running=${remaining.join(",")}`);
    log(`abort: desktop processes still running ${remaining.join(",")}`);
    return { ok: false, relaunched: false, phase: "failed", detail: "desktop processes still running" };
  }

  let switched = true;
  let handoff = null;
  if (config.directRestart !== true) {
    status("waiting_for_handoff");
    log("desktop exited; waiting for archive handoff");
    const handoffDeadline = Date.now() + (config.handoffTimeoutMs ?? 30000);
    handoff = readHandoff();
    while (Date.now() < handoffDeadline) {
      handoff = readHandoff();
      if (handoff?.token === config.token && ["complete", "already_unsealed", "failed", "expired"].includes(handoff.phase)) break;
      await sleep(150);
    }
    const archiveExists = exists(config.asar);
    // Wait for the helper's explicit terminal acknowledgement. The archive
    // disappears a few milliseconds before `complete` is published; relaunching
    // in that gap makes the helper see the new app and fall back to waiting.
    switched = handoff?.token === config.token && ["complete", "already_unsealed"].includes(handoff.phase);
    log(`handoff observed: archiveExists=${archiveExists} phase=${handoff?.phase || "unknown"}`);
  }

  // Even when the handoff failed, reopen the original app so the user is not
  // stranded outside DSH. The next panel refresh shows the failure reason.
  if (config.relaunch !== false) {
    try {
      const args = Array.isArray(config.relaunchArgs) ? config.relaunchArgs : ["--updated"];
      status("relaunching", switched ? "archive_switched" : "handoff_not_complete");
      const child = spawnImpl(config.exe, args, {
        detached: true, stdio: "ignore", cwd: path.dirname(config.exe),
        env: relaunchEnvironment(process.env), windowsHide: false,
      });
      await new Promise(resolve => {
        let settled = false;
        const done = () => { if (!settled) { settled = true; resolve(); } };
        child.once("spawn", done);
        child.once("error", done);
      });
      child.unref?.();
      log("relaunched desktop executable");
    } catch (error) {
      status("failed", `relaunch_failed: ${error.message}`);
      log(`relaunch failed: ${error.message}`);
      return { ok: false, relaunched: false, phase: "failed", detail: "relaunch failed" };
    }
  }

  if (!switched) {
    const detail = `handoff ${handoff?.phase || "timeout"}; original app reopened`;
    status("failed", detail);
    log(detail);
    return { ok: false, relaunched: true, phase: "failed", detail };
  }
  status("complete");
  log("restart complete");
  await sleep(400);
  return { ok: true, relaunched: true, phase: "complete" };
}

async function main() {
  const configFile = process.argv[2];
  if (!configFile) process.exit(1);
  let config;
  try { config = JSON.parse(fs.readFileSync(configFile, "utf8")); }
  catch { process.exit(1); }
  try {
    const result = await coordinateDesktopRestart(config);
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    appendLog(config.logPath, `worker crashed: ${error.stack || error.message}`);
    writeStatus(config.statusPath, {
      token: config.token, phase: "failed", detail: String(error.message || error),
      pid: process.pid, updated_at: new Date().toISOString(),
    });
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  await main();
}
