# dsh-purge-own（DSH 0.4.0-rc.1 Web 自维护版）

## 安装

需要 DSH `0.4.0-rc.1` 和 Node 18+。

### DSH Web 界面

在 DSH 的 **插件 → 添加插件** 中输入：

```text
github:syksu/dsh-purge-own#v1.0.0
```

### DSH CLI

```sh
dsh plugin --profile web add github:syksu/dsh-purge-own#v1.0.0
```

### 本地开发

```sh
dsh plugin --profile web add link:/root/dsh-purge-own
```

## 首次使用

1. 完成安装后打开 DSH。
2. 在 DSH 的 **Purge** 面板中应用宿主补丁（写入前会自动备份）。
3. 退出并重新打开 DSH。插件不会自动重启 DSH，也不会自动应用宿主补丁。

检查宿主补丁和提示词注入状态：

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node ~/.dsh/profiles/web/node_modules/dsh-purge-own/bin/community.js selfcheck --profile web --json
```

本机验证结果：DSH 0.4.0-rc.1（npm/global Web）上 73 条补丁中 **57 条适用，57 条全部应用**，`selfcheck` 为 `ok`，无 pending/broken，`qualified` 为 `true`。

如需检查锚点漂移：

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node ~/.dsh/profiles/web/node_modules/dsh-purge-own/bin/community.js diagnose --profile web --json
```

## 维护范围

- DSH 0.4.0-rc.1 的 `web` profile，npm/global 安装布局。
- 适配 0.4.0-rc.1 的 prompt/session 模块拆分：`dsh-system-prompt`、`dsh-session-store` 与 `dsh-subagent`。
- 其他 DSH 版本、桌面端和其他安装布局不在维护范围。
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

维护要点见 [AGENTS.md](AGENTS.md)，兼容性边界见 [docs/compatibility.md](docs/compatibility.md)。

## 许可

沿用 MIT 许可。原作者署名与第三方代码通知见 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md) 与 [CONTRIBUTORS.md](CONTRIBUTORS.md)。
