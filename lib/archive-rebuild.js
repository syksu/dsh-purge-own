// Direct ASAR rebuild: materialize only files the patch table may touch,
// run the normal patch engine on that sparse tree, then rebuild the original
// archive by updating those entries and appending their replacement bytes.
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteSync } from "./atomic-writers.js";
import { registerPatchedArchiveReadRoot } from "./patched-archive-read.js";
import { diskFs } from "./extract-asar.js";

// resources/app may be virtually mapped into app.asar in Electron. This module
// always reads/writes the physical archive and sparse staging tree.
const fs = diskFs();
const fsp = fs.promises;

const sha256 = data => createHash("sha256").update(data).digest("hex");
export const ARCHIVE_BUILD_STATE_NAME = "app.asar.dshpurge-state.json";
export function archiveBuildStatePath(resources) {
  return path.join(resources, ARCHIVE_BUILD_STATE_NAME);
}

export function readArchiveBuildState(resources, reader = fs) {
  if (!resources) return null;
  try {
    const state = JSON.parse(reader.readFileSync(archiveBuildStatePath(resources), "utf8"));
    if (state?.schema !== 1 || state?.mode !== "archive-rebuild"
        || typeof state.token !== "string" || typeof state.patchedSha256 !== "string"
        || !/^[0-9a-f]{64}$/i.test(state.patchedSha256) || !Number.isSafeInteger(state.patchedSize))
      return null;
    return state;
  } catch {
    return null;
  }
}

export function writeArchiveBuildState(resources, state) {
  atomicWriteSync(archiveBuildStatePath(resources), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  return state;
}

function hashFileSync(file) {
  const fd = fs.openSync(file, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(8 * 1024 * 1024);
    let position = 0;
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, position);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
      position += read;
    }
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

const verifiedArchives = new Map();

/**
 * Return the virtual @deepseek-ai base only when app.asar matches the rebuilt
 * archive recorded in the state sidecar. The hash is checked once per file
 * identity, then cached for the lifetime of this host process.
 */
export function activePatchedArchiveInfo(resources) {
  const state = readArchiveBuildState(resources);
  if (!state) return null;
  const archive = path.join(resources, "app.asar");
  let stat;
  try { stat = fs.statSync(archive); if (!stat.isFile()) return null; }
  catch { return null; }
  if (stat.size !== state.patchedSize) return null;
  const key = path.resolve(archive).toLowerCase();
  let entry = verifiedArchives.get(key);
  if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs || entry.stateHash !== state.patchedSha256) {
    let digest;
    try { digest = hashFileSync(archive); } catch { return null; }
    if (digest !== state.patchedSha256) { verifiedArchives.delete(key); return null; }
    entry = { size: stat.size, mtimeMs: stat.mtimeMs, stateHash: state.patchedSha256, digest };
    verifiedArchives.set(key, entry);
  }
  registerPatchedArchiveReadRoot(resources);
  const root = typeof state.componentRoot === "string" && state.componentRoot
    ? state.componentRoot : "dsh/node_modules/@deepseek-ai";
  return { ...state, archive, resources, aiBase: path.join(archive, ...root.split("/")) };
}

/**
 * Deletion-only patches normally prove their work against the sibling .bak.
 * A rebuilt archive has no such file on disk; its immutable original is the
 * baseline backup named in the verified state. Read just that archive entry.
 */
export function readRebuiltArchiveBaselineText(file) {
  const normalized = String(file || "").replace(/\\/g, "/");
  const match = /^(.*\/resources)\/app\.asar\/(.+)$/i.exec(normalized);
  if (!match) return null;
  const resources = path.normalize(match[1]);
  const info = activePatchedArchiveInfo(resources);
  if (!info?.baselineName) return null;
  const baseline = path.join(resources, info.baselineName);
  const rel = match[2];
  let index;
  try {
    index = readAsarIndex(baseline);
    const entry = index.entries.find(item => item.rel === rel);
    if (!entry || entry.info.unpacked || entry.raw.link !== undefined) return null;
    const bytes = Buffer.alloc(entry.raw.size);
    if (bytes.length && fs.readSync(index.fd, bytes, 0, bytes.length,
      index.dataOffset + Number(entry.raw.offset)) !== bytes.length) return null;
    return bytes.toString("utf8");
  } catch {
    return null;
  } finally {
    if (index) closeAsarIndex(index);
  }
}

function safeName(name) {
  if (!name || name === "." || name === ".." || /[\\/\x00-\x1f:]/.test(name)
      || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
    throw new Error(`Invalid ASAR entry name: ${JSON.stringify(name)}`);
}

/**
 * Parse the physical ASAR header and its packed-file table.
 * Unpacked entries remain in the header but are not part of the archive data.
 */
export function readAsarIndex(archivePath) {
  const fd = fs.openSync(archivePath, "r");
  try {
    const pre = Buffer.alloc(16);
    if (fs.readSync(fd, pre, 0, 16, 0) !== 16 || pre.readUInt32LE(0) !== 4)
      throw new Error("Invalid ASAR header");
    const headerSize = pre.readUInt32LE(4), jsonSize = pre.readUInt32LE(12);
    const archiveSize = fs.fstatSync(fd).size;
    const dataOffset = 8 + headerSize;
    if (jsonSize < 2 || jsonSize > 256 * 1024 * 1024 || dataOffset > archiveSize)
      throw new Error("Invalid ASAR header sizes");
    const headerBuffer = Buffer.alloc(jsonSize);
    if (fs.readSync(fd, headerBuffer, 0, jsonSize, 16) !== jsonSize)
      throw new Error("Truncated ASAR header");
    const header = JSON.parse(headerBuffer.toString("utf8"));
    const entries = [];
    const walk = (node, prefix, unpacked = false) => {
      if (!node || typeof node.files !== "object" || Array.isArray(node.files))
        throw new Error(`Invalid ASAR directory: ${prefix || "."}`);
      for (const [name, raw] of Object.entries(node.files)) {
        safeName(name);
        if (!raw || typeof raw !== "object" || Array.isArray(raw))
          throw new Error(`Invalid ASAR entry: ${name}`);
        const rel = prefix ? `${prefix}/${name}` : name;
        const info = { ...raw, unpacked: unpacked || raw.unpacked === true };
        if (raw.files) walk(raw, rel, info.unpacked);
        else entries.push({ rel, raw, info });
      }
    };
    walk(header, "");
    return {
      path: archivePath, fd, header, entries, headerSize, jsonSize, dataOffset,
      archiveSize, dataBytes: archiveSize - dataOffset,
    };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

export function closeAsarIndex(index) {
  if (index?.fd !== undefined) {
    try { fs.closeSync(index.fd); } catch {}
    index.fd = undefined;
  }
}

/** Only these archive entries can be touched by the current patch table. */
export function isPatchCandidate(rel) {
  const p = "/" + String(rel).replace(/\\/g, "/");
  return rel === "package.json" || rel === "lib/main.js"
    || /\/package\.json$/.test(p)
    || /\/cordis\.patch\.yml$/.test(p)
    || /\/lib\/[^/]+(?:\/.*)?\.(?:js|mjs|cjs|json|ya?ml)$/.test(p)
    || /\/presets\/.*\.(?:js|mjs|cjs|json|ya?ml)$/.test(p)
    || /\/dist\/api\/[^/]+\.js$/.test(p);
}

export function candidateArchiveEntries(index) {
  return index.entries.filter(entry => !entry.info.unpacked && entry.raw.link === undefined
    && typeof entry.raw.size === "number" && isPatchCandidate(entry.rel));
}

/**
 * Materialize the patch-candidate subset into a fresh physical app directory.
 * The directory must not exist so an active unpacked host can never be overwritten.
 */
export async function materializeSparseApp(index, appDir, options = {}) {
  await fsp.mkdir(appDir, { recursive: false });
  if (options.marker) await fsp.writeFile(path.join(appDir, ".dshpurge-sparse-stage"), JSON.stringify(options.marker), "utf8");
  const entries = candidateArchiveEntries(index);
  const dirs = new Set();
  for (const entry of entries) dirs.add(path.dirname(path.join(appDir, ...entry.rel.split("/"))));
  for (const dir of dirs) await fsp.mkdir(dir, { recursive: true });
  const limit = Math.max(1, Math.min(64, Number(options.concurrency) || 32));
  let next = 0, failure = null, count = 0, bytes = 0;
  const workers = Array.from({ length: Math.min(limit, entries.length) }, async () => {
    while (!failure) {
      const entry = entries[next++];
      if (!entry) return;
      try {
        const { raw } = entry;
        const data = Buffer.alloc(raw.size);
        if (raw.size) {
          const read = fs.readSync(index.fd, data, 0, raw.size, index.dataOffset + Number(raw.offset));
          if (read !== raw.size) throw new Error(`ASAR short read: ${entry.rel}`);
        }
        const out = path.join(appDir, ...entry.rel.split("/"));
        await fsp.writeFile(out, data);
        count++;
        bytes += data.length;
      } catch (error) {
        failure = error;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  return { count, bytes, entries: entries.map(entry => entry.rel) };
}

function integrityOf(bytes, blockSize = 4 * 1024 * 1024) {
  const blocks = [];
  for (let at = 0; at < bytes.length; at += blockSize)
    blocks.push(sha256(bytes.subarray(at, at + blockSize)));
  return { algorithm: "SHA256", hash: sha256(bytes), blockSize, blocks };
}

async function hashFile(file) {
  const hash = createHash("sha256");
  const stream = fs.createReadStream(file);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * Compare the patched sparse tree with the original archive entries. Returns
 * only entries whose content actually changed, holding their replacement bytes.
 */
export async function collectChangedArchiveEntries(index, appDir, candidates) {
  const byRel = new Map(index.entries.map(entry => [entry.rel, entry]));
  const changed = [];
  for (const rel of candidates) {
    const original = byRel.get(rel);
    if (!original || original.info.unpacked || original.raw.link !== undefined)
      throw new Error(`Archive entry not found: ${rel}`);
    const file = path.join(appDir, ...rel.split("/"));
    let bytes;
    try { bytes = await fsp.readFile(file); }
    catch (error) { throw new Error(`Patched target unreadable: ${rel} (${error.code || error.message})`); }
    const same = bytes.length === original.raw.size
      && original.raw.integrity?.hash === sha256(bytes);
    if (!same) changed.push({ rel, original, bytes });
  }
  return changed;
}

function headerPrefix(header) {
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const padding = (4 - (json.length % 4)) % 4;
  const headerSize = 8 + json.length + padding;
  const prefix = Buffer.alloc(16 + json.length + padding);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(headerSize, 4);
  prefix.writeUInt32LE(headerSize - 4, 8);
  prefix.writeUInt32LE(json.length, 12);
  json.copy(prefix, 16);
  return { prefix, jsonBytes: json.length };
}

/** Build a new archive from the original packed block and changed entries. */
export async function writeRebuiltArchive(index, changed, outputPath) {
  const header = structuredClone(index.header);
  const lookup = new Map();
  const walk = (node, prefix = "") => {
    for (const [name, raw] of Object.entries(node.files || {})) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (raw.files) walk(raw, rel);
      else lookup.set(rel, raw);
    }
  };
  walk(header);
  let offset = index.dataBytes;
  for (const item of changed) {
    const raw = lookup.get(item.rel);
    if (!raw) throw new Error(`Missing rebuilt target: ${item.rel}`);
    raw.size = item.bytes.length;
    raw.offset = String(offset);
    if (raw.integrity) raw.integrity = integrityOf(item.bytes, raw.integrity.blockSize || 4 * 1024 * 1024);
    offset += item.bytes.length;
  }
  const { prefix, jsonBytes } = headerPrefix(header);
  const out = fs.openSync(outputPath, "wx", 0o644);
  let size = 0;
  try {
    let bits = 0;
    const write = buffer => {
      let at = 0;
      while (at < buffer.length) {
        const n = fs.writeSync(out, buffer, at, buffer.length - at);
        if (!n) throw new Error("ASAR short write");
        at += n;
        bits += n;
      }
    };
    write(prefix);
    const chunk = Buffer.allocUnsafe(8 * 1024 * 1024);
    let remaining = index.dataBytes, position = index.dataOffset;
    while (remaining > 0) {
      const len = Math.min(chunk.length, remaining);
      const n = fs.readSync(index.fd, chunk, 0, len, position);
      if (!n) throw new Error("ASAR short read while rebuilding");
      write(chunk.subarray(0, n));
      position += n;
      remaining -= n;
    }
    for (const item of changed) write(item.bytes);
    fs.fsyncSync(out);
    size = bits;
  } catch (error) {
    try { fs.closeSync(out); } catch {}
    try { fs.unlinkSync(outputPath); } catch {}
    throw error;
  }
  fs.closeSync(out);
  return {
    outputPath, size, headerBytes: jsonBytes, changed: changed.map(item => item.rel),
    originalBytes: index.archiveSize, originalSha256: await hashFile(index.path),
    patchedSha256: await hashFile(outputPath),
  };
}

/** Re-open the output and verify every replaced entry's bytes and integrity hash. */
export function verifyRebuiltArchive(outputPath, changed) {
  const index = readAsarIndex(outputPath);
  try {
    const byRel = new Map(index.entries.map(entry => [entry.rel, entry]));
    for (const item of changed) {
      const rel = typeof item === "string" ? item : item.rel;
      const target = byRel.get(rel);
      if (!target) throw new Error(`Missing rebuilt entry: ${rel}`);
      const bytes = Buffer.alloc(target.raw.size);
      const at = index.dataOffset + Number(target.raw.offset);
      if (fs.readSync(index.fd, bytes, 0, bytes.length, at) !== bytes.length)
        throw new Error(`Short rebuilt entry: ${target.rel}`);
      if (target.raw.integrity && sha256(bytes) !== target.raw.integrity.hash)
        throw new Error(`Rebuilt integrity mismatch: ${target.rel}`);
      const expected = item.bytes;
      if (expected && (expected.length !== bytes.length || !expected.equals(bytes)))
        throw new Error(`Rebuilt content mismatch: ${target.rel}`);
    }
    return { ok: true, checked: changed.length, size: index.archiveSize };
  } finally {
    closeAsarIndex(index);
  }
}
