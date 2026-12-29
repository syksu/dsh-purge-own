import fs from "node:fs";
import path from "node:path";

const isFile = file => {
  try { return Boolean(file) && fs.statSync(file).isFile(); }
  catch { return false; }
};

/**
 * Locate the OpenSSL command-line tool used only by TLS test fixtures.
 * Test runners can inherit a stale PATH after an installer updates the
 * machine PATH, so also check the standard Windows installation locations.
 */
export function opensslExecutable(env = process.env, platform = process.platform) {
  if (env.PURGE_OPENSSL) return isFile(env.PURGE_OPENSSL) ? env.PURGE_OPENSSL : null;
  if (platform !== "win32") return "openssl";
  const candidates = [];
  const searchPath = env.PATH || env.Path || "";
  for (const dir of searchPath.split(path.win32.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, "openssl.exe"));
    // PATH commonly points at Git\cmd; its bundled OpenSSL lives higher up.
    if (path.win32.basename(dir).toLowerCase() === "cmd") {
      const gitRoot = path.win32.dirname(dir);
      for (const sub of ["usr/bin", "mingw64/bin", "ucrt64/bin"]) {
        candidates.push(path.join(gitRoot, sub, "openssl.exe"));
      }
    }
  }
  const roots = [
    env.ProgramFiles || "C:\\Program Files",
    env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, "Programs") : "",
  ].filter(Boolean);
  for (const root of roots) {
    for (const product of ["FireDaemon OpenSSL 3.5", "FireDaemon OpenSSL 4", "OpenSSL-Win64", "Git"]) {
      for (const sub of ["bin", "usr/bin", "mingw64/bin", "ucrt64/bin"]) {
        candidates.push(path.win32.join(root, product, sub, "openssl.exe"));
      }
    }
  }
  return candidates.find(isFile) || null;
}
