// Production Windows path: rebuild the packed host archive directly instead
// of extracting every file. The normal patch engine still validates every
// anchor; only its input/output tree is sparse.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import * as core from "./core.js";
import { diskFs } from "./extract-asar.js";
import { removeTreeNoFollowSync } from "./remove-tree.js";
import { sealedHostEvidence } from "./desktop-identity.js";
import { requireRuntime } from "./windows-runtime-check.mjs";
import { scheduleWindowsAsarHandoff, readWindowsAsarHandoff } from "./windows-asar-handoff.js";
import {
  activePatchedArchiveInfo, closeAsarIndex, collectChangedArchiveEntries,
  materializeSparseApp, readArchiveBuildState, readAsarIndex, verifyRebuiltArchive,
  writeArchiveBuildState, writeRebuiltArchive,
} from "./archive-rebuild.js";

const ACTIVE_PHASES = new Set(["starting", "ready", "waiting_for_quit", "waiting_for_unlock", "moving"]);

function resultShape({ report = [], swap = null, handoff = null, archiveBuild = null, noop = false, aiBase = "" } = {}) {
  const multi = {
    hosts: [{ aiBase, report, summary: core.summarizeApplyReport(report), hostWritten: true, flash: { ok: true } }],
    report, hookDenyRestoreFailed: [], hookDenyRestoreChanged: [],
  };
  return {
    mode: "archive-rebuild", noop, multi, shim: {},
    flash: { ok: true, entry: "", phase1: "", liangshenDetails: { ok: true, files: [] } },
    summary: core.summarizeApplyReport(report), complete: true, errors: [],
    hostWritten: true, hookDenyRestoreFailed: [], hookDenyRestoreChanged: [],
    handoff: handoff || Boolean(swap), extracted: false, scrubbed: [], cliRepair: null,
    swap, archiveBuild,
  };
}

export function pendingArchiveRebuildHandoff(state) {
  try {
    const handoff = core.sealedAsarHandoff({ execPath: state?.desktop_exe, ctx: state?.ctx });
    if (!handoff?.asar) return null;
    const resources = path.dirname(handoff.asar);
    const build = readArchiveBuildState(resources);
    if (!build?.stagedName) return null;
    const pending = readWindowsAsarHandoff(handoff.asar, { strict: true });
    if (!pending || !ACTIVE_PHASES.has(pending.phase) || pending.token !== build.token) return null;
    const staged = path.join(resources, build.stagedName);
    if (!fs.existsSync(staged)) return null;
    return { handoff: pending, build, stagedPath: staged, asar: handoff.asar, resources };
  } catch {
    return null;
  }
}

/**
 * Build the patched archive (or report that the current rebuilt archive is
 * already clean). Throws before scheduling a swap if any anchored patch fails.
 */
export async function applyArchiveRebuild(state, options = {}) {
  const handoff = core.sealedAsarHandoff({ execPath: state.desktop_exe, ctx: options.ctx });
  if (!handoff?.exe || !handoff?.asar) throw Error("未定位到 Windows 桌面实例，无法重建宿主归档");
  const resources = path.dirname(handoff.asar);
  const asar = handoff.asar;
  const appDir = path.join(resources, "app");
  const active = activePatchedArchiveInfo(resources);
  const dshHome = state.dsh_home || core.findDshHome();
  if (active && !options.forceRebuild && process.versions.electron) {
    const status = await core.patchStatus(state.ai_base || active.aiBase, core.ALL_PATCHES, {
      surface: "desktop", dshHome,
    });
    const needsWork = new Set(["pending", "partial", "drifted", "unmatched", "unknown", "unreadable"]);
    const pending = core.ALL_PATCHES.filter(p => needsWork.has(status[p.id])).map(p => p.id);
    if (!pending.length) return resultShape({
      noop: true, handoff: null, archiveBuild: active, aiBase: state.ai_base || active.aiBase,
    });
  }

  requireRuntime({ surface: "desktop", desktop_exe: handoff.exe, dsh_home: dshHome });
  const token = randomUUID();
  const recovery = pendingArchiveRebuildHandoff(state);
  if (recovery) {
    // Another click while the same staged archive is awaiting quit must not
    // rebuild or replace it. Return the active swap instruction instead.
    return resultShape({
      handoff: recovery.handoff, aiBase: state.ai_base || active?.aiBase || "",
      swap: { ...recovery.handoff, manualQuit: true, handoff: recovery.handoff },
    });
  }
  if (fs.existsSync(appDir)) {
    const marker = path.join(appDir, ".dshpurge-sparse-stage");
    if (!fs.existsSync(marker)) {
      throw Error("检测到解包目录 resources/app；不会将其当作稀疏暂存区覆盖。请先完成当前换包或清理残留后再试。");
    }
    removeTreeNoFollowSync(appDir, { fs: diskFs() });
  }

  let baselineName = "", baselineSha256 = "", sourceSha256 = "";
  if (active) {
    baselineName = active.baselineName || active.backupName || "";
    baselineSha256 = active.baselineSha256 || active.originalSha256 || "";
    if (!baselineName || !baselineSha256) throw Error("重建归档缺少原始基线记录，无法安全再次重建");
    const baseline = path.join(resources, baselineName);
    if (!fs.existsSync(baseline)) throw Error("原始归档备份缺失：" + baseline);
    sourceSha256 = active.patchedSha256;
  }
  const baselinePath = active ? path.join(resources, baselineName) : asar;
  const index = readAsarIndex(baselinePath);
  let stagedPath = "";
  let createdSparse = false;
  let wroteState = false;
  let previousStateRaw = null;
  try {
    previousStateRaw = fs.readFileSync(path.join(resources, "app.asar.dshpurge-state.json"), "utf8");
  } catch { /* first rebuild */ }
  try {
    const relativeRoot = index.entries.find(entry => entry.rel === "dsh/node_modules/@deepseek-ai/dsh-agent-instructions/lib/index.js")
      ? "dsh/node_modules/@deepseek-ai"
      : index.entries.find(entry => entry.rel === "node_modules/@deepseek-ai/dsh-agent-instructions/lib/index.js")
        ? "node_modules/@deepseek-ai" : "";
    if (!relativeRoot) throw Error("归档中未找到 @deepseek-ai 宿主组件，无法重建");
    const materialized = await materializeSparseApp(index, appDir, { marker: { token, createdAt: new Date().toISOString() } });
    createdSparse = true;
    const sparseAiBase = path.join(appDir, ...relativeRoot.split("/"));
    const report = await core.applyPatches(sparseAiBase, core.ALL_PATCHES, {
      surface: "desktop", forApply: true,
      preserveClientBundles: options.preserveClientBundles === true,
      preservePersonalPresets: options.preservePersonalPresets === true,
    });
    const blocked = report.filter(row => row.status === "failed" || row.status === "partial");
    if (blocked.length) {
      throw Error("归档重建已取消，以下补丁未能通过校验：" + blocked.map(row =>
        `#${row.patch_id} ${row.name || ""} (${row.status}${row.error ? ":" + row.error : ""})`).join("；"));
    }
    if (!core.hostCleanMarkersPresent(sparseAiBase)) {
      throw Error("归档重建已取消：暂存宿主未写入完整清洗标记");
    }
    const changed = await collectChangedArchiveEntries(index, appDir, materialized.entries);
    if (!changed.length) throw Error("没有检测到可写入归档的补丁改动");
    stagedPath = path.join(resources, `app.asar.dshpurge-next-${token}`);
    const built = await writeRebuiltArchive(index, changed, stagedPath);
    const verified = verifyRebuiltArchive(stagedPath, changed);
    if (!verified.ok) throw Error("重建归档校验失败");
    if (!baselineSha256) baselineSha256 = built.originalSha256;
    if (!sourceSha256) sourceSha256 = built.originalSha256;
    const backupName = `app.asar.purge-${token}.bak`;
    if (!baselineName) baselineName = backupName;
    const build = {
      schema: 1, mode: "archive-rebuild", token,
      hostVersion: sealedHostEvidence(resources)?.version || "",
      componentRoot: relativeRoot,
      baselineName, baselineSha256,
      backupName, sourceSha256,
      stagedName: path.basename(stagedPath),
      originalSize: baselinePath === asar ? built.originalBytes : fs.statSync(baselinePath).size,
      patchedSize: built.size, patchedSha256: built.patchedSha256,
      changedCount: changed.length, changedFiles: changed.map(row => row.rel),
      createdAt: new Date().toISOString(),
    };
    writeArchiveBuildState(resources, build);
    wroteState = true;
    let swap = null;
    if (options.scheduleSwap !== false) {
      swap = scheduleWindowsAsarHandoff({
        exe: handoff.exe, asar, sourceHash: sourceSha256,
        replacementPath: stagedPath, replacementHash: built.patchedSha256,
        token,
      });
    }
    return {
      ...resultShape({ report, swap, handoff: handoff, archiveBuild: build, aiBase: sparseAiBase }),
      rebuiltArchive: true,
    };
  } catch (error) {
    if (stagedPath) { try { fs.unlinkSync(stagedPath); } catch {} }
    if (wroteState) {
      try {
        const statePath = path.join(resources, "app.asar.dshpurge-state.json");
        if (previousStateRaw !== null) fs.writeFileSync(statePath, previousStateRaw, "utf8");
        else fs.unlinkSync(statePath);
      } catch {}
    }
    throw error;
  } finally {
    closeAsarIndex(index);
    if (createdSparse) {
      try { removeTreeNoFollowSync(appDir, { fs: diskFs() }); }
      catch (error) { console.warn("[dsh-purge] sparse staging cleanup failed:", error.message); }
    }
  }
}
