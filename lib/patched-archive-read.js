// Read-only ASAR roots that were rebuilt and hash-verified by this plugin.
// Only the running Electron runtime can read inside them; plain Node cannot.
import path from "node:path";

const roots = new Set();

export function registerPatchedArchiveReadRoot(resources, archiveName = "app.asar") {
  if (!resources) return;
  const prefix = path.normalize(path.join(resources, archiveName)).replace(/\\/g, "/").toLowerCase() + "/";
  roots.add(prefix);
}

export function clearPatchedArchiveReadRoots() { roots.clear(); }

export function isPatchedArchiveReadPath(target) {
  if (!target || !roots.size) return false;
  const value = String(target).replace(/\\/g, "/").toLowerCase();
  for (const prefix of roots) if (value.startsWith(prefix)) return true;
  return false;
}
