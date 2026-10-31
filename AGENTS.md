# 项目协作约定

## 每轮开始前保存本地版本

- 每一轮新请求开始时先检查仓库、分支和 `git status`。
- 有未提交工作时先做一次本地快照提交，说明中写明本轮开始前快照和范围；工作区干净时不创建空提交。
- 遵守 `.gitignore`，不提交数据库、密钥、依赖、构建缓存、发布包和本机证据。
- 仅允许本地提交；不自动 push、不改写历史、不用重置或清理用户文件解决冲突。

## 目录和产物

- 桌面端源代码统一放在 `desktop/`：`desktop/src/` 是前端，`desktop/shared/` 是跨桌面/小程序共享层，`desktop/src-tauri/` 是 Rust/Tauri 层。平台专用代码仍在根目录 `mac/` 与 `windows/`。
- 普通 macOS App 的唯一输出是仓库根目录 `build/题库.app`，命令为 `sh mac/scripts/env.sh pnpm tauri build --bundles app`。
- 临时前端与 Rust 缓存只放在 `build/` 或被忽略的 `desktop/src-tauri/target/`，完成后清理；`build/` 不放说明文件。
- `pnpm release:mac` 是独立的更新发布流程，不作为普通 App 构建出口。

## 代理使用

GitHub 相关活动通过已配置的 Clash Verge `7897` 端口执行，不自动推送。

## SSH 主机拓扑

| SSH 入口 | 地址 | 角色 | 说明 |
| --- | --- | --- | --- |
| `qbank-frps` | `8.141.124.97:22` | 公网转发机 | 公网入口和转发主机，不承载题库服务，不作为 `qbank-auth` 部署目标。 |
| `qbank-pve` | `8.141.124.97:8013` | 公网服务入口 | 经公网转发进入 PVE 容器 `101`；登录后位于 `frpc-ssh-8013`，题库服务和 `/opt/qbank-auth` 在此容器内。 |
| `qbank-pve-admin` | `8.141.124.97:8012` | 公网 PVE 管理入口 | 经公网转发机进入 PVE 容器 `100`（`frpc-ssh`），再转发到 PVE 主机 `192.168.100.2:22`；登录后位于 Proxmox 主机 `star`。 |
| `qbank-pve-lan` | `192.168.100.2:22` | 局域网 PVE 主机 | Proxmox 主机 `star`；容器 `101` 的局域网地址为 `192.168.100.250`。 |

- 拓扑关系：公网转发机将 `8.141.124.97:8013` 转发到 PVE 主机上的容器 `101`；`qbank-auth` 只部署在容器 `101` 内。
- 容器 `100`（`frpc-ssh`）只负责 SSH 公网转发：把 `8.141.124.97:8012` 转发到 PVE 主机 `192.168.100.2:22`，因此 `8012` 登录后是 PVE 主机 `star`，不是容器 `100`。
- 公网 SSH 入口受限时，可通过 `qbank-pve-lan` 登录 PVE 主机，再使用 `pct exec 101 -- ...` 管理容器；不要改用 `qbank-frps` 的 `22` 端口部署题库服务。

## PVE 容器职责

| 容器 | 名称 | 地址 | 职责 |
| --- | --- | --- | --- |
| `100` | `frpc-ssh` | DHCP | 仅作 SSH 公网转发，将 `8.141.124.97:8012` 转发到 PVE 主机 `192.168.100.2:22`；不承载题库服务。 |
| `101` | `frpc-ssh-8013` | `192.168.100.250` | 题库服务容器；`qbank-auth` 与 `/opt/qbank-auth` 部署在此，公网入口为 `8.141.124.97:8013`。 |
| `102` | `qbank-proxy` | `192.168.100.251` | 代理容器；Mihomo `7890` 端口供容器 `101` 拉取 GitHub Release，网页控制台为 `http://192.168.100.251:9090/ui/`，订阅每 3 小时自动刷新。 |

- 管理容器时从 PVE 主机使用 `pct exec <容器号> -- ...`；不要进入 `100` 找题库服务，也不要把 `102` 的代理端口直接暴露到公网。

## 宿舍轮班独立项目

- 宿舍卫生确定性轮班网页的源码归属 `/Users/star/GitHubProjects/宿舍轮班/`：网页在 `web/`，轮班处理器和默认数据在 `src/`，本地状态在被忽略的 `data/`。
- 题库仓库不再跟踪宿舍轮班网页、默认数据和状态处理器源码。`scripts/build-self-host.mjs` 只在构建时从该项目读取并打包到发布包的 `dormitory/` 目录。
- 默认读取路径是题库仓库的同级目录；位置变化时使用 `QBANK_DORMITORY_PROJECT=/path/to/宿舍轮班`。不要把源码复制回 `cloud/qbank-auth/` 或 `tools/self-host/`。
- 新项目的本地说明和协作约定见 `/Users/star/GitHubProjects/宿舍轮班/README.md` 与 `/Users/star/GitHubProjects/宿舍轮班/AGENTS.md`。
- 生产入口仍为 `https://qbank.acharrystar.top:8013/dormitory`，部署目标仍是 `qbank-pve` 的容器 `101`；不要改用 `qbank-frps` 的 `22` 端口或 `qbank-proxy` 容器。
