# 安装与升级

当前版本 **1.0.0**，面向 **DSH 0.4.0-rc.1 Web CLI**（`web` profile，npm/global 布局）。

## 安装

在 DSH Web 的 **插件 → 添加插件** 中输入：

```text
github:syksu/dsh-purge-own#v1.0.0
```

或使用官方 CLI：

```sh
dsh plugin --profile web add github:syksu/dsh-purge-own#v1.0.0
```

也可以安装 GitHub Release 上的 TGZ：

```sh
dsh plugin --profile web add "https://github.com/syksu/dsh-purge-own/releases/download/v1.0.0/dsh-purge-own-1.0.0.tgz"
```

生产环境建议把 `#v1.0.0` 换成固定的 40 位提交 SHA。

## 启用与自检

安装后在 DSH 的 Purge 面板中应用宿主补丁，再退出并手动重开 DSH；插件不会自动应用或重启。

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node ~/.dsh/profiles/web/node_modules/dsh-purge-own/bin/community.js selfcheck --profile web --json
```

本机验证结果：DSH 0.4.0-rc.1，73 条补丁中 57 条适用于该宿主，57 条全部应用，`selfcheck` 为 `ok`。

## 升级与回滚

- 升级前插件会在 `$DSH_HOME/dsh-purge-own/backups/` 创建快照。
- 更新插件后仍需手动退出并重新打开 DSH；宿主补丁的变化在重开后才加载。
- 面板的 Purge 状态页提供本机备份回滚。更多兼容边界见 [compatibility.md](compatibility.md)。
