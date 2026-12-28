# AGENTS.md — dsh-purge-own 自维护版

本仓库是 `dsh-purge-own` 的自维护版本，基于上游 **YuJunZhiXue/dsh-purge 1.1.71**（MIT，保留原作者署名）独立维护。目标宿主只有 **DSH 0.4.0-rc.1 Web CLI**（`web` profile，npm/global 布局）；不要声称兼容桌面端、旧版 DSH 或其他预发行版。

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

- 期望结果：`drifted` 为空，`selfcheck` 为 `ok`，`patch.applied` 等于 `patch.total`（当前为 57/57）。
- 应用宿主补丁前会自动备份；应用后需要用户手动退出并重开 DSH 才生效。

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
- `bin/community.js`：`purge-own` CLI；`bin/dsh-purge.js`：原 `dsh-purge` CLI。
- `test/`：回归测试；`docs/`：兼容性、安装与功能说明。

## 许可

MIT。原 dsh-purge 作者小杨 / YuJunZhiXue，署名见 [NOTICE.md](NOTICE.md) 和 [CONTRIBUTORS.md](CONTRIBUTORS.md)。
