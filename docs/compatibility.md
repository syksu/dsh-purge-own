# 兼容性

本仓库是 `dsh-purge-own` 的自维护版本，只对下面列出的宿主组合做过验证。`unknown` 表示没有证据，不能当作可用。

## 当前验证结果

| 项目 | 值 |
| --- | --- |
| 插件版本 | `dsh-purge-own` 1.1.0 |
| 宿主 | DSH `0.4.0-rc.1` |
| Linux Web 运行方式 | npm/global Web CLI，`web` profile，Node 24 当前环境 |
| Linux Web 结果 | 73 条补丁中 57 条适用，57 条全部应用；`selfcheck` 为 `ok`，无 pending/broken；诊断 67 项，无 mandatory/optional drift |
| Windows 桌面运行方式 | 官方 Electron x64 桌面端，`desktop` profile，`resources\app.asar` 内含 `dsh/node_modules/@deepseek-ai` |
| Windows 桌面结果 | 在真实 0.4.0-rc.1 归档的隔离副本上验证直接重建、Electron 读回、应用、换包与备份，并在真实桌面安装上完成应用；重启助手在隔离夹具中验证完整结束进程、等待换包并重新打开；73 条中 62 条适用，62 条全部应用，诊断 73 项无 mandatory/optional drift 或 missing；17 个宿主自检层通过 |

## 版本边界

- `0.4.0-rc.1` Linux `web`：`compatible`，证据是 npm/global Web CLI 上的 `diagnose` 与 `selfcheck`。
- `0.4.0-rc.1` Windows x64 官方 `desktop`：`compatible`，证据是真实安装归档隔离副本上的重建/应用/换包回归、Electron 读回、桌面相关单元测试以及真实桌面安装应用。
- 其他 DSH 版本（包括 `0.4.0-alpha.1`、0.4.0 正式版、其他 0.4 预发行版）：不在本仓库的验证范围，不声明兼容。
- macOS/Linux 桌面端、Tauri/NEXT 等桌面家族、其他桌面架构、其他安装布局：不在维护范围。

## 0.4.0-rc.1 适配说明

- `dsh-system-prompt` 接管了 `systemUpdates` / `assembleSystemAdmission`，所以 #55、#87、#88 的 `prompt-update` 目标必须走 `dsh-system-prompt`。
- `dsh-session-store` 接管了派生会话，所以 #58 的 `derived-session` 目标必须走 `dsh-session-store`。
- `dsh-subagent` 0.4.0-rc.1 的版本需要被 #37 接受，否则子代理权限锁文案补丁会被跳过。
- 以上路由由 `lib/core.js` 的 `splitSessionVersions` 控制；升级 DSH 后必须先跑 `diagnose`，再跑 `selfcheck`，不要直接把新版本写成 `compatible`。

## Windows x64 桌面端适配说明

- 桌面布局是 `resources\app.asar`（内含 `dsh\node_modules\@deepseek-ai`）加同目录 `resources\app.asar.unpacked` 原生旁路。首次应用到密封归档时，以原始归档为基线，仅稀疏提取补丁候选文件到临时目录，校验后直接重建新归档；已解包安装仍走原安全解包流程，不能把残留的 `resources\app` 当宿主。
- 0.4.0-rc.1 安装归档里的原生 `.node` 文件带 Authenticode 签名，大小与 ASAR 头中的预签名记录不同；`lib/signed-sidecars.mjs` 按归档头 SHA256 固定这三个签名后文件的 SHA256，校验失败时不会换包。
- 浏览器登录 Cookie 已迁到 `dsh-host-authentication-token` 且宿主原生会过期超额 Cookie，`#91` 在该宿主上明确标记为不适用，不写认证包。
- 桌面更新安装调用在 0.4.0-rc.1 中位于五级缩进；`#45` 的交接锚点同时接受旧版四级缩进，`#46` 复用同一交接标记。
- 某些受管 Windows 主机拒绝 WMI 直接创建的 PowerShell 进程。换包代理通过 WMI 启动随桌面运行时附带的 `node.exe` 包装器，由它启动等待退出的 PowerShell 助手；不要把 WMI 目标改回 `powershell.exe`。
- 点击「应用」不会自动结束进程或重启；等待换包阶段可由用户点「重启」，或手动完整退出后重新打开。点「重启」时，WMI 启动的 Node 重启助手结束本次安装的 DSH Desktop 进程，等待已有归档换包助手完成，再重新打开应用；原归档保留为 `resources\app.asar.purge-<token>.bak`。
