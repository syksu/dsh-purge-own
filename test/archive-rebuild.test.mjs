import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import {
  activePatchedArchiveInfo, candidateArchiveEntries, closeAsarIndex,
  collectChangedArchiveEntries, materializeSparseApp, readAsarIndex,
  readRebuiltArchiveBaselineText, verifyRebuiltArchive, writeArchiveBuildState, writeRebuiltArchive,
} from "../lib/archive-rebuild.js";
import { clearPatchedArchiveReadRoots, isPatchedArchiveReadPath } from "../lib/patched-archive-read.js";
import { hostLayoutEvidence } from "../lib/host-layout.js";
import { readWindowsAsarHandoff, scheduleWindowsAsarHandoff } from "../lib/windows-asar-handoff.js";
import { coordinateDesktopRestart } from "../lib/windows-desktop-restart-worker.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function buildArchive(file, entries) {
  const files = {};
  const blobs = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const bytes = Buffer.from(text);
    const parts = name.split("/");
    let node = { files };
    for (const part of parts.slice(0, -1)) node = (node.files[part] ??= { files: {} });
    node.files[parts.at(-1)] = {
      size: bytes.length, offset: String(offset),
      integrity: { algorithm: "SHA256", hash: sha(bytes), blockSize: 4 * 1024 * 1024, blocks: [sha(bytes)] },
    };
    blobs.push(bytes);
    offset += bytes.length;
  }
  const json = Buffer.from(JSON.stringify({ files }));
  const padded = Math.ceil(json.length / 4) * 4;
  const prefix = Buffer.alloc(16 + padded);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(8 + padded, 4);
  prefix.writeUInt32LE(4 + padded, 8);
  prefix.writeUInt32LE(json.length, 12);
  json.copy(prefix, 16);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([prefix, ...blobs]));
}

function temp(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("sparse materialization, changed-entry collection, rebuild, and readback verification", async t => {
  const root = temp(t, "purge-rebuild-unit-");
  const resources = path.join(root, "resources");
  const original = path.join(resources, "app.asar");
  const entries = {
    "package.json": JSON.stringify({ name: "@deepseek-ai/dsh-desktop", main: "lib/main.js" }),
    "lib/main.js": "console.log('shell');\n",
    "other.txt": "must remain outside sparse staging",
    "dsh/node_modules/@deepseek-ai/example/package.json": '{"name":"example"}',
    "dsh/node_modules/@deepseek-ai/example/lib/index.js": "export const value = 'original';\n",
    "dsh/node_modules/@deepseek-ai/example/lib/client.js": "export const client = 'same';\n",
  };
  buildArchive(original, entries);
  const index = readAsarIndex(original);
  t.after(() => closeAsarIndex(index));
  const candidates = candidateArchiveEntries(index).map(entry => entry.rel);
  assert.ok(candidates.includes("lib/main.js"));
  assert.ok(candidates.includes("dsh/node_modules/@deepseek-ai/example/lib/index.js"));
  assert.ok(candidates.includes("dsh/node_modules/@deepseek-ai/example/lib/client.js"));
  assert.ok(!candidates.includes("other.txt"));

  const app = path.join(resources, "app");
  const sparse = await materializeSparseApp(index, app, { marker: { token: "unit" }, concurrency: 2 });
  assert.equal(sparse.count, candidates.length);
  assert.equal(fs.existsSync(path.join(app, "other.txt")), false);
  assert.equal(fs.existsSync(path.join(app, ".dshpurge-sparse-stage")), true);
  const changedPath = path.join(app, "dsh", "node_modules", "@deepseek-ai", "example", "lib", "index.js");
  fs.writeFileSync(changedPath, "export const value = 'patched with a longer body';\n");
  const changed = await collectChangedArchiveEntries(index, app, sparse.entries);
  assert.deepEqual(changed.map(item => item.rel), ["dsh/node_modules/@deepseek-ai/example/lib/index.js"]);

  const staged = path.join(resources, "app.asar.next");
  const built = await writeRebuiltArchive(index, changed, staged);
  const verified = verifyRebuiltArchive(staged, changed);
  assert.equal(verified.ok, true);
  assert.equal(verified.checked, 1);
  assert.equal(verified.size, built.size);

  const rebuilt = readAsarIndex(staged);
  t.after(() => closeAsarIndex(rebuilt));
  const changedEntry = rebuilt.entries.find(entry => entry.rel === changed[0].rel);
  assert.equal(changedEntry.raw.size, changed[0].bytes.length);
  assert.equal(changedEntry.raw.integrity.hash, sha(changed[0].bytes));
  const oldEntry = index.entries.find(entry => entry.rel === "dsh/node_modules/@deepseek-ai/example/lib/client.js");
  const newEntry = rebuilt.entries.find(entry => entry.rel === oldEntry.rel);
  const bytes = Buffer.alloc(newEntry.raw.size);
  fs.readSync(rebuilt.fd, bytes, 0, bytes.length, rebuilt.dataOffset + Number(newEntry.raw.offset));
  assert.equal(bytes.toString(), entries[oldEntry.rel]);
  assert.equal(sha(bytes), oldEntry.raw.integrity.hash);

  const baselineName = "app.asar.original-baseline";
  const baseline = path.join(resources, baselineName);
  fs.copyFileSync(original, baseline);
  const state = {
    schema: 1, mode: "archive-rebuild", token: "unit", baselineName,
    componentRoot: "dsh/node_modules/@deepseek-ai",
    patchedSize: built.size, patchedSha256: sha(fs.readFileSync(staged)),
  };
  writeArchiveBuildState(resources, state);
  closeAsarIndex(index);
  fs.renameSync(staged, original);
  clearPatchedArchiveReadRoots();
  const active = activePatchedArchiveInfo(resources);
  assert.ok(active);
  assert.equal(active.token, "unit");
  assert.match(active.aiBase.replaceAll("\\", "/"), /app\.asar\/dsh\/node_modules\/@deepseek-ai$/);
  assert.equal(isPatchedArchiveReadPath(path.join(active.aiBase, "example", "lib", "index.js")), true);
  assert.equal(readRebuiltArchiveBaselineText(path.join(resources, "app.asar", "dsh", "node_modules",
    "@deepseek-ai", "example", "lib", "index.js")), entries["dsh/node_modules/@deepseek-ai/example/lib/index.js"]);
  const layout = hostLayoutEvidence(active.aiBase, {
    appPath: path.join(resources, "app.asar"), argv: [], execArgv: [],
  });
  assert.equal(layout.state, "rebuilt_archive_entry");
  assert.equal(layout.process.matches_target, true);
  clearPatchedArchiveReadRoots();

  // Verify must reject content that no longer matches its recorded integrity.
  fs.copyFileSync(original, staged);
  const tampered = readAsarIndex(staged);
  const target = tampered.entries.find(entry => entry.rel === changed[0].rel);
  const at = tampered.dataOffset + Number(target.raw.offset);
  const tamperFd = fs.openSync(staged, "r+");
  fs.writeSync(tamperFd, Buffer.from([0]), 0, 1, at);
  fs.closeSync(tamperFd);
  closeAsarIndex(tampered);
  assert.throws(() => verifyRebuiltArchive(staged, changed), /integrity mismatch/);

  // A wrong state hash invalidates the active rebuilt archive.
  state.patchedSha256 = "0".repeat(64);
  writeArchiveBuildState(resources, state);
  assert.equal(activePatchedArchiveInfo(resources), null);
  clearPatchedArchiveReadRoots();
});

test("replacement handoff installs and hashes the rebuilt archive without an unpacked directory", {
  skip: process.platform !== "win32",
}, async t => {
  const root = temp(t, "purge-replacement-handoff-");
  const resources = path.join(root, "resources");
  fs.mkdirSync(resources);
  const exe = path.join(root, "DeepSeek Harness.exe");
  fs.writeFileSync(exe, "fixture executable");
  const asar = path.join(resources, "app.asar");
  const replacement = path.join(resources, "app.asar.dshpurge-next-unit");
  fs.writeFileSync(asar, "original archive");
  fs.writeFileSync(replacement, "replacement archive");
  const token = randomUUID();
  t.after(() => {
    for (const suffix of [".ps1", "-runner.mjs"]) {
      fs.rmSync(path.join(os.tmpdir(), `dsh-purge-handoff-${token}${suffix}`), { force: true });
    }
  });
  assert.throws(() => scheduleWindowsAsarHandoff({
    exe, asar, replacementPath: replacement, replacementHash: "0".repeat(64), token,
  }), /哈希不符/);
  assert.throws(() => scheduleWindowsAsarHandoff({
    exe, asar, appDir: path.join(resources, "app"), replacementPath: replacement, token,
  }), /不能同时/);
  assert.throws(() => scheduleWindowsAsarHandoff({
    exe, asar, replacementPath: path.join(root, "outside.asar"), token,
  }), /resources 目录/);

  scheduleWindowsAsarHandoff({
    exe, asar, replacementPath: replacement, replacementHash: sha(fs.readFileSync(replacement)), token,
  });
  let state;
  for (let i = 0; i < 200; i++) {
    await wait(100);
    state = readWindowsAsarHandoff(asar);
    if (["complete", "failed", "expired"].includes(state?.phase)) break;
  }
  assert.equal(state?.phase, "complete", JSON.stringify(state));
  assert.equal(fs.readFileSync(asar, "utf8"), "replacement archive");
  assert.equal(fs.readFileSync(path.join(resources, `app.asar.purge-${token}.bak`), "utf8"), "original archive");
  assert.equal(fs.existsSync(replacement), false);
  assert.equal(state.token, token);
});

test("replacement handoff rejects staged bytes changed after scheduling and retains the original", {
  skip: process.platform !== "win32",
}, async t => {
  const root = temp(t, "purge-replacement-rollback-");
  const resources = path.join(root, "resources");
  fs.mkdirSync(resources);
  const exe = path.join(root, "DeepSeek Harness.exe");
  let linked = false;
  try { fs.linkSync(process.execPath, exe); linked = true; }
  catch { fs.copyFileSync(process.execPath, exe); }
  const asar = path.join(resources, "app.asar");
  const replacement = path.join(resources, "app.asar.dshpurge-next-unit");
  fs.writeFileSync(asar, "original archive");
  fs.writeFileSync(replacement, "replacement archive");
  const token = randomUUID();
  const holder = spawn(exe, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
  t.after(() => {
    try { holder.kill(); } catch {}
    for (const suffix of [".ps1", "-runner.mjs"]) {
      fs.rmSync(path.join(os.tmpdir(), `dsh-purge-handoff-${token}${suffix}`), { force: true });
    }
    void linked;
  });
  scheduleWindowsAsarHandoff({
    exe, asar, replacementPath: replacement, replacementHash: sha(fs.readFileSync(replacement)), token,
  });
  let state;
  for (let i = 0; i < 150; i++) {
    await wait(100);
    state = readWindowsAsarHandoff(asar);
    if (["waiting_for_quit", "failed", "expired"].includes(state?.phase)) break;
  }
  assert.equal(state?.phase, "waiting_for_quit", JSON.stringify(state));
  // The helper already checked the staged hash when it was scheduled.
  fs.writeFileSync(replacement, "changed after scheduling");
  holder.kill();
  for (let i = 0; i < 200; i++) {
    await wait(100);
    state = readWindowsAsarHandoff(asar);
    if (["failed", "complete", "expired"].includes(state?.phase)) break;
  }
  assert.equal(state?.phase, "failed", JSON.stringify(state));
  assert.match(state.detail, /staged replacement archive changed/i);
  assert.equal(fs.readFileSync(asar, "utf8"), "original archive");
  assert.equal(fs.readFileSync(replacement, "utf8"), "changed after scheduling");
});

test("direct restart closes and relaunches without waiting for or reading a handoff state", async t => {
  const root = temp(t, "purge-direct-restart-");
  const exe = path.join(root, "DeepSeek Harness.exe");
  fs.writeFileSync(exe, "fixture executable");
  const statusPath = path.join(root, "restart.json");
  const events = [];
  let alive = true;
  const child = new EventEmitter();
  child.unref = () => events.push("unref");
  const result = await coordinateDesktopRestart({
    exe, asar: path.join(root, "app.asar"), statePath: "", token: "direct",
    statusPath, logPath: path.join(root, "restart.log"), delayMs: 0, handoffTimeoutMs: 0,
    directRestart: true, relaunchArgs: ["--updated"],
  }, {
    sleep: () => Promise.resolve(),
    listPids: () => alive ? [4242] : [],
    kill: pid => { events.push(`kill:${pid}`); alive = false; },
    readHandoff: () => { throw Error("direct restart must not require a handoff"); },
    spawn: (file, args) => {
      events.push(`spawn:${file}:${args.join(" ")}`);
      queueMicrotask(() => child.emit("spawn"));
      return child;
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.relaunched, true);
  assert.deepEqual(events, ["kill:4242", `spawn:${exe}:--updated`, "unref"]);
  assert.equal(JSON.parse(fs.readFileSync(statusPath, "utf8")).phase, "complete");
});
