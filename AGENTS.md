# 项目协作约定

## 每轮开始前保存本地版本

- 每一轮新请求开始时先检查仓库、分支和 `git status`。
- 有未提交工作时先做一次本地快照提交，说明中写明本轮开始前快照和范围；工作区干净时不创建空提交。
- 遵守 `.gitignore`，不提交数据库、密钥、依赖、构建缓存、发布包和本机证据。
- 仅允许本地提交；不自动 push、不改写历史、不用重置或清理用户文件解决冲突。

## 目录和产物

- 桌面端源代码统一放在 `desktop/`：`desktop/src/` 是前端，`desktop/shared/` 是跨桌面/小程序共享层，`desktop/src-tauri/` 是 Rust/Tauri 层。平台专用代码仍在根目录 `mac/` 与 `windows/`。
- 网页端源代码统一放在 `web/`，构建为静态文件发布到 OrangePi 的 `~/qbank/web`；它复用 `desktop/shared/` 和 `cloud/qbank-auth`，不另建账号或权限体系。
- 普通 macOS App 的唯一输出是仓库根目录 `build/题库.app`，命令为 `sh mac/scripts/env.sh pnpm tauri build --bundles app`。
- 临时前端与 Rust 缓存只放在 `build/` 或被忽略的 `desktop/src-tauri/target/`，完成后清理；`build/` 不放说明文件。
- `pnpm release:mac` 是独立的更新发布流程，不作为普通 App 构建出口。

## 代理使用

GitHub 相关活动通过已配置的 Clash Verge `7897` 端口执行，不自动推送。

## 生产拓扑（2026-12-12 起）

题库运行时已迁移到 OrangePi 5 Plus；PVE 容器 `101` 仅保留为回滚副本。

| 入口 | 地址 | 角色 |
| --- | --- | --- |
| `orangepi` | `100.77.5.123:22` | 生产主机（Tailscale），题库全部运行时服务 |
| `orangepi-ip` | `192.168.0.160:22` | 生产主机（局域网备用） |
| 公网 `qbank.acharrystar.top:8013` | `8.141.124.97:8013` | 阿里云 frps -> OrangePi frpc -> sslh `8444` -> Caddy `8443` / sshd `22` |

- 运行时目录统一在 `/home/orangepi/qbank`，由 `systemctl --user` 管理：`qbank-auth`、`qbank-homework-timer`、`qbank-dormitory`、`qbank-caddy`、`qbank-sslh`、`qbank-frpc`。
- 公网 `8013` 同时承载 HTTPS 和发布 SSH：TLS 由 Caddy 终止，SSH 只允许 `orangepi` 用户；GitHub Release 使用 `orangepi@8.141.124.97:8013`。
- 公网根路径 `https://qbank.acharrystar.top:8013/` 由 Caddy 提供网页端静态文件；`/v1/*`、`/health`、下载页、作业计时和宿舍轮班继续走各自原路由。
- Caddy 只监听 `127.0.0.1:8443`；`frpc` 连接 `127.0.0.1:8444`（sslh），不要把 `8443` 或 `8444` 直接暴露到公网。
- 旧 PVE 容器 `101` 的题库服务已停止并移出默认 runlevel。需要回滚时从 PVE 主机 `star` 使用 `pct exec 101 -- ...` 恢复；`8013` 已不再指向容器 `101`。
- PVE 管理入口：`qbank-pve-lan`（`192.168.100.2:22`）或 `8.141.124.97:8012`（PVE 主机，不是容器 `101`）。
- 证书由阿里云 nginx HTTP-01 + certbot 自动续期，OrangePi 每日 `qbank-cert-pull` 拉取并在证书变化时重启 Caddy；当前证书到 2027-03-12。迁移、回滚和剩余手工步骤见 [`docs/OrangePi迁移部署.md`](docs/OrangePi迁移部署.md)。
