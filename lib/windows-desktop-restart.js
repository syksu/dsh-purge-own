import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { helperNodeFor } from "./windows-asar-handoff.js";

const workerScript = fileURLToPath(new URL("./windows-desktop-restart-worker.mjs", import.meta.url));

function psQuote(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

/**
 * Launch the WMI-surviving restart coordinator. The coordinator waits for
 * the active archive helper, closes the app, waits for the archive switch,
 * then opens the same desktop executable again. Only called for an explicit
 * Restart action; Apply still waits for the user to quit.
 */
export function scheduleWindowsDesktopRestart({
  exe, asar, statePath, token,
  relaunchArgs = ["--updated"], delayMs = 900, handoffTimeoutMs = 30000, direct = false,
}, io = {}) {
  if (process.platform !== "win32" && !io.allowNonWindows) throw Error("桌面主动重启仅支持 Windows");
  if (!exe || !asar || (!direct && (!statePath || !token))) throw Error("桌面重启缺少必要的目标信息");
  if (!path.isAbsolute(exe) || !path.isAbsolute(asar) || (statePath && !path.isAbsolute(statePath))) throw Error("桌面重启目标必须是绝对路径");
  const nodePath = io.nodePath || helperNodeFor(exe);
  if (!nodePath) throw Error("未找到桌面运行时 node.exe，无法启动重启助手");
  if (!fs.existsSync(workerScript)) throw Error("缺少桌面重启助手脚本：" + workerScript);
  const id = randomUUID();
  const configPath = path.join(os.tmpdir(), `dsh-purge-restart-${id}.json`);
  const base = statePath || asar;
  const logPath = `${base}.restart.log`;
  const statusPath = `${base}.restart.json`;
  const config = {
    exe, asar, statePath: statePath || "", token: token || id, relaunchArgs, delayMs,
    handoffTimeoutMs, directRestart: direct === true, logPath, statusPath,
  };
  fs.writeFileSync(configPath, `${JSON.stringify(config)}\n`, "utf8");
  const command = `"${nodePath}" "${workerScript}" "${configPath}"`;
  if (io.launchWorker) {
    const workerPid = io.launchWorker(command, config);
    return { scheduled: true, workerPid, configPath, statusPath, logPath };
  }
  const powershell = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
  const broker = `$ErrorActionPreference='Stop'
$startup=([wmiclass]'Win32_ProcessStartup').CreateInstance()
$startup.ShowWindow=0
$result=([wmiclass]'Win32_Process').Create(${psQuote(command)},$env:TEMP,$startup)
if($result.ReturnValue -ne 0 -or -not $result.ProcessId){ throw ("命令创建失败: " + $result.ReturnValue) }
[Console]::Out.Write([string]$result.ProcessId)
`;
  const encoded = Buffer.from(broker, "utf16le").toString("base64");
  let output;
  try {
    output = execFileSync(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
      encoding: "utf8", windowsHide: true, timeout: 15000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const detail = String(error?.stderr || error?.message || error).replace(/\s+/g, " ").trim().slice(0, 400);
    throw Error("未能启动桌面重启助手：" + detail);
  }
  const workerPid = Number(String(output || "").replace(/^\uFEFF/, "").trim());
  return {
    scheduled: true, workerPid: Number.isSafeInteger(workerPid) && workerPid > 0 ? workerPid : null,
    configPath, statusPath, logPath,
  };
}

export function readWindowsDesktopRestart(statePath) {
  try { return JSON.parse(fs.readFileSync(`${statePath}.restart.json`, "utf8")); }
  catch { return null; }
}
