# AGENTS.md — dsh-purge-own 自维护版

本仓库是 `dsh-purge-own` 的自维护版本，基于上游 **YuJunZhiXue/dsh-purge 1.1.71**（MIT，保留原作者署名）独立维护。目标宿主是 **DSH 0.4.0-rc.1 Linux Web CLI**（`web` profile，npm/global 布局）和 **DSH 0.4.0-rc.1 Windows x64 官方 Electron 桌面端**（`desktop` profile，`resources\app.asar`）；不要声称兼容旧版 DSH、其他预发行版、macOS/Linux 桌面端或 Tauri/NEXT 桌面家族。

## 硬性约束

1. 不自动重启 DSH。
2. 不自动应用宿主补丁。
3. 不修改 `$DSH_HOME/prompt-inject.md`，除非用户明确保存。
4. 没有用户要求时不 commit、push 或发版。
5. 版本号变更时同步 `package.json`、`package-lock.json`、`README.md`、`CHANGELOG.md`；`npm run check:docs` 和 `npm test` 必须通过。
6. 不把未验证的宿主版本写成 `compatible`。

## DSH 0.4.0-rc.1 适配要点

- `lib/core.js` 的 `splitSessionVersions` 必须包含 `0.4.0-rc.1`，否则 #37/#55/#58/#87/#88 会回到旧模块路径并漂移。
- 0.4.0-rc.1 的 `prompt-update` 补丁属于 `dsh-system-prompt`（`systemUpdates` 在这里），`derived-session` 补丁属于 `dsh-session-store`。
- 修改补丁锚点后，对真实宿主运行诊断与自检：

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node bin/community.js diagnose --profile web --json
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node bin/community.js selfcheck --profile web --json
```

- Linux Web 期望结果：`drifted` 为空，`selfcheck` 为 `ok`，`patch.applied` 等于 `patch.total`（当前为 57/57）。
- 应用宿主补丁前会自动备份；应用后需要用户手动退出并重开 DSH 才生效。

## Windows x64 桌面端适配要点

- `resources\app.asar` 是运行中的宿主，旁边的 `resources\app` 只有在完成归档校验/解包提交后才可作为写目标。不要把未校验的残留 `app` 目录当宿主。
- 原生 sidecar 在 0.4.0-rc.1 中带签名，归档头记录的是签名前大小。`lib/signed-sidecars.mjs` 固定 `0.4.0-rc.1` Windows x64 的头与三个签名文件摘要；升级宿主时重新核验，不要删除校验或直接沿用旧指纹。
- `#91` 在 0.4.0-rc.1 上由 `dsh-host-authentication-token` 原生处理，应报告不适用；不能写认证包或强制套旧锚点。
- `#45` 桌面更新安装调用在 0.4.0-rc.1 为五级缩进，`#46` 为可选并复用交接标记。
- 换包由 Broker → WMI 创建随包 `node.exe` 包装器 → PowerShell 等待助手完成。受管 Windows 可能拒绝 WMI 直接启动 `powershell.exe`；保留 Node 包装器路径。
- 应用补丁本身不结束进程、不自动重启；进入等待换包后，用户可点「重启」或手动完整退出。点「重启」时由 WMI 启动的 Node 重启助手结束本次安装的 DSH Desktop 进程，等待归档换包完成并重新打开应用；不要把这套动作改成 Apply 自动触发。原归档保留为 `app.asar.purge-<token>.bak`。
- 隔离验证结果：`diagnose` 检查 73 项为 0 mandatory/optional drift、0 missing；62 条适用补丁全部写入，17 个宿主自检层通过。完整 `selfcheck` 的提示词与权限层要在真实 profile 上再核对。

## 常用命令

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm --prefix packages/purge-panel ci --ignore-scripts --legacy-peer-deps
npm run check:docs
npm run check:client
npm run test:ui
npm test
npm pack --ignore-scripts
node bin/community.js --help
```

Web 面板的版本在构建时写入 `client.js`。修改根 `package.json` 版本后必须运行
`npm run build:client`，并确认 `npm run check:client` 通过，否则面板会显示版本不一致。

## 目录

- `lib/patches/`：补丁定义（`ALL_PATCHES`、`PATCHES` 等）。
- `lib/core.js`：补丁应用、宿主文件路由、诊断。
- `lib/community.js`：兼容性判断、维护与更新入口。
- `lib/windows-asar-handoff.js`：Windows 桌面换包状态机与 Broker/Node 包装器/等待助手。
- `lib/windows-desktop-restart.js`、`lib/windows-desktop-restart-worker.mjs`：Windows 桌面「重启」按钮的主动退出、等待换包与重新打开助手。
- `lib/signed-sidecars.mjs`：已核验官方桌面的原生 sidecar 摘要白名单。
- `lib/archive-rebuild.js`、`lib/archive-rebuild-flow.js`：Windows 桌面生产路线。从原始归档提取补丁候选文件到稀疏临时目录，复用完整补丁引擎，重写条目大小/偏移/完整性摘要并生成新 `app.asar`；状态清单只在归档 SHA-256 与摘要匹配时注册为可读。
- `lib/patched-archive-read.js`：本进程已重建并校验的归档根；仅这些路径由 Electron 的 ASAR 感知 `node:fs` 读取，不放开其它密封归档。
- `lib/extract-asar.js`：归档解析、同步/异步解包与校验；仍负责已解包安装及非直建路径，`extractAsarToSideAsync` + `overlayAsarUnpackedAsync` 保留路径边界校验。
- 直接重建失败会在创建换包助手前删除暂存归档并保留原归档；成功后换包助手只做原归档备份、替换归档与双向 SHA-256 校验。已重建归档再次重建时以状态清单里的原始基线为输入。`/restart` 在活动重建归档上直接完整退出并重启，不再等待换包。
- `bin/community.js`：`purge-own` CLI；`bin/dsh-purge.js`：原 `dsh-purge` CLI。
- `test/`：回归测试；`docs/`：兼容性、安装与功能说明。

## 许可

MIT。原 dsh-purge 作者小杨 / YuJunZhiXue，署名见 [NOTICE.md](NOTICE.md) 和 [CONTRIBUTORS.md](CONTRIBUTORS.md)。
