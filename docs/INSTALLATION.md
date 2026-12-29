# 安装与升级

当前版本 **1.1.0**，面向 **DSH 0.4.0-rc.1**：

- Linux `web` profile，npm/global 布局；
- Windows x64 官方 Electron 桌面端，`desktop` profile，`resources\app.asar` 布局。

## 安装（Linux Web）

在 DSH Web 的 **插件 → 添加插件** 中输入：

```text
github:syksu/dsh-purge-own#v1.1.0
```

或使用官方 CLI：

```sh
dsh plugin --profile web add github:syksu/dsh-purge-own#v1.1.0
```

也可以安装 GitHub Release 上的 TGZ：

```sh
dsh plugin --profile web add "https://github.com/syksu/dsh-purge-own/releases/download/v1.1.0/dsh-purge-own-1.1.0.tgz"
```

生产环境建议把 `#v1.1.0` 换成固定的 40 位提交 SHA。

## 安装（Windows x64 桌面端）

在 DSH Desktop 的 **插件 → 添加插件** 中输入：

```text
github:syksu/dsh-purge-own#v1.1.0
```

也可以选择本仓库目录或 GitHub Release 上的 TGZ 安装。

安装后重启要求以面板提示为准；插件本身不会自动重启 DSH，也不会自动应用宿主补丁。

## 启用与自检

安装后在 DSH 的 Purge 面板中应用宿主补丁，再点 Purge 面板的「重启」（或手动完全退出后再打开）。插件不会自动应用，也不会在应用后自行重启。

```sh
PURGE_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js \
DSH_HOME=/root/.dsh \
node ~/.dsh/profiles/web/node_modules/dsh-purge-own/bin/community.js selfcheck --profile web --json
```

本机验证结果：DSH 0.4.0-rc.1，73 条补丁中 57 条适用于该宿主，57 条全部应用，`selfcheck` 为 `ok`。

### Windows 桌面端的启用流程

1. 在 Purge 面板点击应用。
2. 插件直接以当前实例的原始 `app.asar` 为基线：只把补丁候选文件放入稀疏临时目录，沿用完整补丁引擎写入并复核，再重建归档的偏移和完整性摘要；校验通过后启动换包助手的等待阶段。失败时原归档不变。
3. 点击 Purge 面板的 **重启**：插件会启动独立重启助手，完整结束本次安装的 DSH Desktop 进程；也可以手动完整退出（Windows 从系统托盘退出，不要只关闭窗口）。
4. 换包助手确认进程退出后，将原归档重命名为 `resources\app.asar.purge-<token>.bak`；点击「重启」的路径随后自动重新打开 DSH Desktop。若归档仍被占用，会在短时间内重试；若失败或超时，原归档保留并重新打开原应用，状态显示在面板中。
5. 重开后，在 Purge 面板核对加载状态与换包阶段。

隔离验证结果：Windows x64 `desktop` 上 73 条补丁中 62 条适用且全部写入，`diagnose` 为 0 mandatory drift / 0 optional drift / 0 missing，17 个宿主自检层通过。提示词文件和权限配置层需在真实 profile 中核对。

## 升级与回滚

- 升级前插件会在 `$DSH_HOME/dsh-purge-own/backups/` 创建快照。
- 更新插件后仍需重启或重新打开 DSH；宿主补丁的变化在重开后才加载。
- 面板的 Purge 状态页提供本机备份回滚。更多兼容边界见 [compatibility.md](compatibility.md)。
