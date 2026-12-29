import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { compatibility } from "../lib/community.js";
import { ALL_PATCHES, patchStatusDetail } from "../lib/core.js";
import { listDesktopPackageRoots } from "../lib/desktop.js";
import { scheduleWindowsDesktopRestart } from "../lib/windows-desktop-restart.js";
import { coordinateDesktopRestart, relaunchEnvironment } from "../lib/windows-desktop-restart-worker.mjs";

function write(file, text = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function buildAsar(target, entries) {
  const files = {};
  const blobs = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const bytes = Buffer.from(text, "utf8");
    const parts = name.split("/");
    let node = { files };
    for (const part of parts.slice(0, -1)) node = (node.files[part] ??= { files: {} });
    node.files[parts.at(-1)] = { size: bytes.length, offset: String(offset) };
    blobs.push(bytes);
    offset += bytes.length;
  }
  const json = Buffer.from(JSON.stringify({ files }), "utf8");
  const headerSize = Math.ceil(json.length / 4) * 4;
  const pre = Buffer.alloc(16 + headerSize);
  pre.writeUInt32LE(4, 0);
  pre.writeUInt32LE(8 + headerSize, 4);
  pre.writeUInt32LE(4 + headerSize, 8);
  pre.writeUInt32LE(json.length, 12);
  json.copy(pre, 16);
  write(target, Buffer.concat([pre, ...blobs]));
}

function seedArchive(resources, kind, version) {
  const entries = {
    "package.json": JSON.stringify(kind === "next"
      ? { name: "dsh-desktop-next", main: "lib/main.js", version }
      : { name: "@deepseek-ai/dsh-desktop", main: "lib/main.js", version }),
    "lib/main.js": "// shell",
  };
  if (kind !== "next") {
    const root = "dsh/node_modules/@deepseek-ai/dsh-desktop-host";
    entries[root + "/package.json"] = JSON.stringify({ name: "@deepseek-ai/dsh-desktop-host", version });
    entries[root + "/lib/cli.js"] = "// cli";
  }
  buildAsar(path.join(resources, "app.asar"), entries);
}

function seedPhysicalHost(resources, version) {
  const base = path.join(resources, "app", "dsh", "node_modules", "@deepseek-ai");
  write(path.join(base, "dsh-agent-instructions", "lib", "index.js"), "// host");
  write(path.join(base, "dsh-agent-loop", "package.json"), JSON.stringify({ version }));
  write(path.join(base, "dsh-system-prompt", "package.json"), JSON.stringify({ version }));
  write(path.join(base, "dsh", "package.json"), JSON.stringify({
    name: "@deepseek-ai/dsh", version, bin: { dsh: "lib/bin.js" },
  }));
  write(path.join(base, "dsh", "lib", "bin.js"), "// cli");
  return base;
}

test("0.4.0-rc.1 official Windows x64 desktop is qualified; NEXT remains a distinct shell", { skip: process.platform !== "win32" || process.arch !== "x64" }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-desktop-040-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, "resources");
  seedArchive(resources, "official", "0.4.0-rc.1");
  const base = seedPhysicalHost(resources, "0.4.0-rc.1");
  const compatible = compatibility(base);
  assert.equal(compatible.host_version, "0.4.0-rc.1");
  assert.equal(compatible.prompt_version, "0.4.0-rc.1");
  assert.equal(compatible.cli_version, "0.4.0-rc.1");
  assert.equal(compatible.host_family, "bundled-host");
  assert.equal(compatible.kernel.qualified, true);
  assert.equal(compatible.family_qualified, true);
  assert.equal(compatible.qualified, true);
  assert.equal(compatible.level, "qualified");

  const nextRoot = path.join(root, "next");
  const nextResources = path.join(nextRoot, "resources");
  seedArchive(nextResources, "next", "0.4.0-rc.1");
  const nextBase = seedPhysicalHost(nextResources, "0.4.0-rc.1");
  const next = compatibility(nextBase);
  assert.equal(next.host_family, "next");
  assert.equal(next.kernel.qualified, false);
  assert.equal(next.family_qualified, false);
  assert.equal(next.qualified, false);
  assert.equal(next.level, "unverified");
});

test("explicit desktop selection never falls back to another common install while its archive is sealed", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-desktop-select-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const selected = path.join(root, "selected");
  const selectedResources = path.join(selected, "resources");
  seedArchive(selectedResources, "official", "0.4.0-rc.1");
  const selectedExe = write(path.join(selected, "DeepSeek Harness.exe"), "fixture executable");

  const local = path.join(root, "local");
  const decoy = path.join(local, "Programs", "DeepSeek Harness");
  seedPhysicalHost(path.join(decoy, "resources"), "0.4.0-rc.1");
  const env = {
    DSH_DESKTOP_INSTALL: selected,
    DSH_EXE: selectedExe,
    LOCALAPPDATA: local,
    ProgramFiles: path.join(root, "program-files"),
    "ProgramFiles(x86)": path.join(root, "program-files-x86"),
  };
  assert.deepEqual(listDesktopPackageRoots({
    execPath: process.execPath, resourcesPath: "", argv: [], env,
  }), []);
  assert.deepEqual(listDesktopPackageRoots({
    execPath: process.execPath, resourcesPath: "", argv: [], env,
    discover: false,
  }), []);
});

test("0.4 host-authentication-token native cookie cleanup retires #91 without writing it", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-cookie-040-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, "node_modules", "@deepseek-ai");
  write(path.join(base, "dsh-client-connection", "package.json"), JSON.stringify({
    name: "@deepseek-ai/dsh-client-connection", version: "0.4.0-rc.1",
  }));
  write(path.join(base, "dsh-client-connection", "lib", "index.js"), "export const CONNECT_PATH = '/connect';\n");
  write(path.join(base, "dsh-host-authentication-token", "package.json"), JSON.stringify({
    name: "@deepseek-ai/dsh-host-authentication-token", version: "0.4.0-rc.1",
  }));
  const owner = path.join(base, "dsh-host-authentication-token", "lib", "index.js");
  const native = [
    "const RETAINED_OTHER_COOKIES = 16;",
    "function supersededCookieNames(headerValue, ownName) { return []; }",
    "function exchange(req, res) { const superseded = supersededCookieNames(req.headers.cookie, ownName); return superseded; }",
  ].join("\n");
  write(owner, native);
  const patch = ALL_PATCHES.find(row => row.id === 91);
  const report = await patchStatusDetail(base, [patch], { dshHome: root, surface: "desktop" });
  assert.equal(report.status[91], "na");
  assert.equal(report.files[91][0].path, owner);
  assert.match(report.files[91][0].reason, /原生限制并清理过量登录 Cookie/);

  write(owner, "function cookieName(authority) { return authority; }\n");
  const withoutCleanup = await patchStatusDetail(base, [patch], { dshHome: root, surface: "desktop" });
  assert.notEqual(withoutCleanup.status[91], "na");
});

test("desktop restart worker waits for the archive switch and then relaunches", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-restart-unit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const exe = path.join(root, "DeepSeek Harness.exe");
  const asar = path.join(root, "app.asar");
  const backup = asar + ".bak";
  const statePath = asar + ".purge-handoff.json";
  const statusPath = statePath + ".restart.json";
  const logPath = statePath + ".restart.log";
  const token = "unit-token";
  write(asar, "original archive");
  write(statePath, JSON.stringify({ token, phase: "waiting_for_quit" }));
  const events = [];
  let alive = true;
  const child = new EventEmitter();
  child.unref = () => events.push("unref");
  const config = {
    exe, asar, statePath, token, statusPath, logPath, delayMs: 0,
    handoffTimeoutMs: 5000, relaunchArgs: ["--updated"],
  };
  const result = await coordinateDesktopRestart(config, {
    sleep: () => Promise.resolve(),
    listPids: () => alive ? [4242] : [],
    kill: pid => {
      events.push(`kill:${pid}`);
      alive = false;
      fs.renameSync(asar, backup);
      fs.writeFileSync(statePath, JSON.stringify({ token, phase: "complete" }));
    },
    spawn: (file, args) => {
      events.push(`spawn:${file}:${args.join(" ")}`);
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.relaunched, true);
  assert.deepEqual(events, [`kill:4242`, `spawn:${exe}:--updated`, "unref"]);
  assert.equal(fs.readFileSync(backup, "utf8"), "original archive");
  assert.equal(JSON.parse(fs.readFileSync(statusPath, "utf8")).phase, "complete");
});

test("desktop restart worker reopens the original app if the handoff did not complete", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-restart-fail-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const exe = path.join(root, "DeepSeek Harness.exe");
  const asar = path.join(root, "app.asar");
  const statePath = asar + ".purge-handoff.json";
  const token = "unit-token";
  write(asar, "original archive");
  write(statePath, JSON.stringify({ token, phase: "waiting_for_quit" }));
  let alive = true, spawned = 0;
  const child = new EventEmitter();
  child.unref = () => {};
  const result = await coordinateDesktopRestart({
    exe, asar, statePath, token, statusPath: statePath + ".restart.json",
    logPath: statePath + ".restart.log", delayMs: 0, handoffTimeoutMs: 0,
  }, {
    sleep: () => Promise.resolve(),
    listPids: () => alive ? [100] : [],
    kill: () => { alive = false; },
    spawn: () => { spawned++; queueMicrotask(() => child.emit("spawn")); return child; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.relaunched, true);
  assert.equal(result.phase, "failed");
  assert.equal(spawned, 1);
  assert.equal(fs.existsSync(asar), true);
});

test("desktop restart worker does not relaunch until the handoff publishes completion", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-restart-ack-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const exe = path.join(root, "DeepSeek Harness.exe");
  const asar = path.join(root, "app.asar");
  const statePath = asar + ".purge-handoff.json";
  const token = "unit-token";
  write(asar, "original archive");
  write(statePath, JSON.stringify({ token, phase: "waiting_for_quit" }));
  const events = [];
  let alive = true, archiveExists = true, handoffReads = 0;
  const child = new EventEmitter();
  child.unref = () => events.push("unref");
  const result = await coordinateDesktopRestart({
    exe, asar, statePath, token, statusPath: statePath + ".restart.json",
    logPath: statePath + ".restart.log", delayMs: 0, handoffTimeoutMs: 5000,
  }, {
    sleep: () => Promise.resolve(),
    listPids: () => alive ? [77] : [],
    kill: () => {
      alive = false;
      archiveExists = false; // the helper has moved the file but not published complete yet
      events.push("archive-gone-before-complete");
    },
    exists: file => file === asar ? archiveExists : fs.existsSync(file),
    readHandoff: () => {
      handoffReads++;
      // First read is readiness, later reads observe two pending states before complete.
      if (handoffReads <= 3) return { token, phase: "waiting_for_quit" };
      return { token, phase: "complete" };
    },
    spawn: () => {
      events.push(`spawn-after-${handoffReads}-reads`);
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(events, [
    "archive-gone-before-complete", "spawn-after-4-reads", "unref",
  ]);
});

test("relaunch environment removes host-only Electron and DSH variables", () => {
  const env = relaunchEnvironment({
    PATH: "C:\\Windows\\System32",
    ELECTRON_RUN_AS_NODE: "1",
    DSH_BASE: "C:\\app.asar\\node_modules",
    DSH_INSTALL_DIR: "C:\\app.asar\\dsh",
    DSH_PROFILE: "",
  });
  assert.equal(env.PATH, "C:\\Windows\\System32");
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.DSH_BASE, undefined);
  assert.equal(env.DSH_INSTALL_DIR, undefined);
  assert.equal(env.DSH_PROFILE, "desktop");
  assert.ok(env.USERPROFILE);
  assert.ok(env.APPDATA);
  assert.ok(env.LOCALAPPDATA);
});

test("desktop restart scheduler writes a self-contained worker config", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-restart-schedule-"));
  const configPath = [];
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    for (const file of configPath) fs.rmSync(file, { force: true });
  });
  const exe = path.join(root, "DeepSeek Harness.exe");
  const asar = path.join(root, "app.asar");
  const statePath = asar + ".purge-handoff.json";
  let captured;
  const scheduled = scheduleWindowsDesktopRestart({
    exe, asar, statePath, token: "token-123", delayMs: 0,
  }, {
    nodePath: process.execPath,
    allowNonWindows: true,
    launchWorker: (command, config) => {
      captured = { command, config };
      return 4321;
    },
  });
  configPath.push(scheduled.configPath);
  assert.equal(scheduled.workerPid, 4321);
  assert.match(captured.command, /windows-desktop-restart-worker\.mjs/);
  assert.equal(captured.config.token, "token-123");
  assert.equal(captured.config.exe, exe);
  assert.equal(captured.config.statePath, statePath);
  assert.deepEqual(JSON.parse(fs.readFileSync(scheduled.configPath, "utf8")), captured.config);
});

test("real Windows restart worker closes the fixture, observes the handoff, and relaunches", {
  skip: process.platform !== "win32",
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "purge-restart-real-"));
  const fakeExe = path.join(root, "purge-restart-fixture.exe");
  fs.copyFileSync(process.execPath, fakeExe);
  const asar = path.join(root, "app.asar");
  const backup = asar + ".bak";
  const statePath = asar + ".purge-handoff.json";
  const token = "fixture-" + Date.now();
  const ready = path.join(root, "holder-ready");
  const relaunched = path.join(root, "relaunched");
  write(asar, "original archive");
  write(statePath, JSON.stringify({ token, phase: "waiting_for_quit" }));
  const holder = spawn(fakeExe, ["-e",
    "require('node:fs').writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)", ready,
  ], { stdio: "ignore", windowsHide: true });
  const holderExit = new Promise(resolve => holder.once("exit", resolve));
  let scheduled;
  t.after(() => {
    try { holder.kill(); } catch {}
    if (scheduled?.workerPid) { try { process.kill(scheduled.workerPid); } catch {} }
    if (scheduled?.configPath) fs.rmSync(scheduled.configPath, { force: true });
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  for (let i = 0; i < 100 && !fs.existsSync(ready); i++) await wait(100);
  assert.equal(fs.existsSync(ready), true, "fixture holder did not start");
  scheduled = scheduleWindowsDesktopRestart({
    exe: fakeExe, asar, statePath, token, delayMs: 200, handoffTimeoutMs: 15000,
    relaunchArgs: ["-e", "require('node:fs').writeFileSync(process.argv[1],'relaunched')", relaunched],
  });
  assert.equal(scheduled.scheduled, true);
  // Simulate the existing archive handoff helper once the app processes close.
  await Promise.race([holderExit, wait(15000)]);
  if (fs.existsSync(asar)) fs.renameSync(asar, backup);
  write(statePath, JSON.stringify({ token, phase: "complete" }));
  for (let i = 0; i < 200 && !fs.existsSync(relaunched); i++) await wait(100);
  assert.equal(fs.existsSync(relaunched), true, "worker did not relaunch the fixture");
  const status = JSON.parse(fs.readFileSync(scheduled.statusPath, "utf8"));
  assert.equal(status.phase, "complete", JSON.stringify(status));
  assert.equal(fs.readFileSync(backup, "utf8"), "original archive");
});
