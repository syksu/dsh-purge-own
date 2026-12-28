# 兼容性

本仓库是 `dsh-purge-own` 的自维护版本，只对下面列出的宿主组合做过验证。`unknown` 表示没有证据，不能当作可用。

## 当前验证结果

| 项目 | 值 |
| --- | --- |
| 插件版本 | `dsh-purge-own` 1.0.0 |
| 宿主 | DSH `0.4.0-rc.1` |
| 运行方式 | npm/global Web CLI，`web` profile |
| 宿主布局 | Linux，Node 24 当前环境 |
| 自检结果 | 73 条补丁中 57 条适用，57 条全部应用；`selfcheck` 为 `ok`，无 pending/broken |
| 诊断结果 | 67 项检查，无 mandatory drift，无 optional drift |

## 版本边界

- `0.4.0-rc.1`：`compatible`，证据是本机 npm/global Web CLI 上的 `diagnose` 与 `selfcheck`。
- 其他 DSH 版本（包括 `0.4.0-alpha.1`、0.4.0 正式版、其他 0.4 预发行版）：不在本仓库的验证范围，不声明兼容。
- 桌面端、其他安装布局和其他平台：不在维护范围。

## 0.4.0-rc.1 适配说明

- `dsh-system-prompt` 接管了 `systemUpdates` / `assembleSystemAdmission`，所以 #55、#87、#88 的 `prompt-update` 目标必须走 `dsh-system-prompt`。
- `dsh-session-store` 接管了派生会话，所以 #58 的 `derived-session` 目标必须走 `dsh-session-store`。
- `dsh-subagent` 0.4.0-rc.1 的版本需要被 #37 接受，否则子代理权限锁文案补丁会被跳过。
- 以上路由由 `lib/core.js` 的 `splitSessionVersions` 控制；升级 DSH 后必须先跑 `diagnose`，再跑 `selfcheck`，不要直接把新版本写成 `compatible`。
