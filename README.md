# DSH 0.4.0-rc.1 Web + Windows 桌面自维护版

## 安装

需要 DSH `0.4.0-rc.1`。

- **Linux Web CLI**：`web` profile，npm/global 安装布局，Node 18+。
- **Windows x64 桌面端**：官方 Electron 桌面端，`desktop` profile，`resources\app.asar` 布局。

其他 DSH 版本、其他桌面家族/平台和其他安装布局不在本版本验证范围。

### 安装（v1.1.0）

在 DSH 的 **插件 → 添加插件** 中输入：

```text
github:syksu/dsh-purge-own#v1.1.0
```

Linux Web 也可使用官方 CLI：

```sh
dsh plugin --profile web add github:syksu/dsh-purge-own#v1.1.0
```

### 本地开发

```sh
dsh plugin --profile web add link:/root/dsh-purge-own
```

## 首次使用

1. 完成安装后打开 DSH。
2. 在 DSH 的 **Purge** 面板中应用宿主补丁（写入前会自动备份）。
3. 点击面板的 **重启** 完成完整退出与重新打开。插件不会在应用后自行重启，也不会自动应用宿主补丁；也可以手动完全退出再打开。

Windows 桌面端点击应用后，插件直接以当前实例的原始 `app.asar` 为基线：只把补丁候选文件放入稀疏临时目录，沿用完整补丁引擎写入并复核，再把改动条目、归档偏移和完整性摘要写回新的归档；校验通过后才启动换包等待助手。失败时删除暂存文件，原归档不变，不会退回“未打补丁也继续换包”。已解包的安装仍保留原有的安全写入流程。
点击 **重启** 后，插件会在后台完整退出桌面端、等待 `resources\app.asar` 被重命名为
`app.asar.purge-<token>.bak`，再自动重新打开 DSH；也可以手动完全退出（Windows 从系统托盘退出，macOS 用 ⌘Q）
后再打开。重新打开时 DSH 从校验通过的已修补 `app.asar` 运行，状态清单记录原始基线、新归档摘要和改动条目；后续再次重建始终以原始基线生成，避免归档反复膨胀。若换包失败或等待超时，原始归档会保留并重新打开原应用，面板会显示换包状态和日志路径。Windows 桌面端由打包运行时提供 Node 24，不要求全局安装 Node。

### 诊断与自检

Purge 面板会显示宿主兼容性、补丁应用状态和换包阶段。开发者在 Linux Web CLI 上可检查宿主补丁和提示词注入状态：

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node ~/.dsh/profiles/web/node_modules/dsh-purge-own/bin/community.js selfcheck --profile web --json
```

验证结果：

- Linux `web`（npm/global）：DSH 0.4.0-rc.1，73 条补丁中 **57 条适用，57 条全部应用**，`selfcheck` 为 `ok`，无 pending/broken，`qualified` 为 `true`。
- Windows x64 `desktop`（Electron `app.asar`）：在隔离副本和真实 0.4.0-rc.1 归档上验证直接重建、归档校验、换包助手替换、Electron 44.11.5 读回和再次重建，并在真实桌面安装上完成应用。首次隔离应用约 5.4 秒，47 个改动文件从重建归档读回后与原解包结果逐字节一致；73 条补丁中 **62 条适用，62 条全部应用**；`diagnose` 检查 73 项，**0 mandatory drift / 0 optional drift / 0 missing**；17 个宿主自检层全部通过。完整 `selfcheck` 的提示词文件与权限配置层仍需安装后在真实 profile 中核对。

如需检查锚点漂移：

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node ~/.dsh/profiles/web/node_modules/dsh-purge-own/bin/community.js diagnose --profile web --json
```

## 维护范围

- DSH 0.4.0-rc.1 的 `web` profile（Linux，npm/global 安装布局）。
- DSH 0.4.0-rc.1 的 Windows x64 官方 Electron 桌面端（`desktop` profile，`app.asar`）。
- 适配 0.4.0-rc.1 的 prompt/session 模块拆分：`dsh-system-prompt`、`dsh-session-store` 与 `dsh-subagent`。
- 0.4.0-rc.1 桌面端已原生限制并清理过量的浏览器会话 Cookie，因此 #91 在新认证包上标记为不适用。
- 其他 DSH 版本、macOS/Linux 桌面端、Tauri/NEXT 等桌面家族和其他安装布局不在维护范围。
- 修改根 `package.json` 版本号后必须重建 Web 面板 `client.js`，否则面板会提示版本不一致。

## 开发与验证

```sh
npm ci --ignore-scripts --legacy-peer-deps
npm --prefix packages/purge-panel ci --ignore-scripts --legacy-peer-deps
npm run check:docs
npm run check:client
npm run test:ui
npm test
npm pack --ignore-scripts
```

真实 TLS 回归会自动查找 OpenSSL；未安装时这两项会明确跳过，也可用环境变量 `PURGE_OPENSSL` 指定可执行文件。

维护要点见 [AGENTS.md](AGENTS.md)，兼容性边界见 [docs/compatibility.md](docs/compatibility.md)。

## 许可

沿用 MIT 许可。原作者署名与第三方代码通知见 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md) 与 [CONTRIBUTORS.md](CONTRIBUTORS.md)。
