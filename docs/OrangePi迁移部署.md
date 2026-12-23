# 题库服务迁移到 OrangePi（2026-12-12）

本文记录题库全部运行时服务从 PVE 容器 `101` 迁移到 OrangePi 5 Plus 的结果、验证证据、回滚方法和剩余手工步骤。迁移后的公网入口保持 `https://qbank.acharrystar.top:8013` 不变，客户端无需改配置。

## 1. 迁移后拓扑

```text
客户端 / 小程序 / GitHub Release
                │
                ▼
   8.141.124.97:8013（阿里云 frps）
                │  TCP
                ▼
   OrangePi 127.0.0.1:8444（sslh，用户级进程）
        ├── TLS  → 127.0.0.1:8443（Caddy）
        │            ├── /v1/*、/health          → qbank-auth 127.0.0.1:8080
        │            ├── /homework-timer/api/*   → qbank-homework-timer 127.0.0.1:8093
        │            ├── /dormitory*             → qbank-dormitory 127.0.0.1:8081
        │            ├── / 与其余静态请求         → ~/qbank/web（网页版）
        │            └── 静态下载页 / 更新源      → ~/qbank/desktop-updates
        └── SSH  → 127.0.0.1:22（仅 orangepi 用户）
```

- 公网 `8013` 不再指向 PVE 容器 `101`。现在 `ssh -p 8013 orangepi@8.141.124.97` 落到 OrangePi。
- TLS 证书由阿里云 HTTP-01 自动续期、OrangePi 每日拉取；当前证书到期 `2027-03-12`。
- PVE 容器 `101` 的题库服务已停止并移出默认 runlevel，仅作为回滚副本；PVE 主机管理入口为 `qbank-pve-lan`（`192.168.100.2:22`）或 `8.141.124.97:8012`。

## 2. OrangePi 目录与权限

全部在 `orangepi` 用户空间，不需要 root：

```text
/home/orangepi/qbank/
├── app/
│   ├── qbank-auth/                  # 0.2.56，含网页会话槽与按题库串行上传
│   ├── qbank-homework-timer/        # 作业计时 API
│   ├── qbank-homework-timer-web/    # 作业计时静态页
│   └── dormitory-rotation/          # 宿舍轮班
├── bin/
│   ├── caddy                        # v2.11.9 linux-arm64
│   ├── node                         # v22.24.0
│   ├── npm
│   ├── qbank-release-puller
│   └── qbank-install-desktop-update
├── certs/qbank.acharrystar.top/current/{fullchain.pem,key.pem}
├── config/
│   ├── Caddyfile
│   ├── sslh.conf
│   ├── frpc-qbank.toml
│   ├── qbank-auth.env               # 0600，含会话密钥与维护者摘要
│   ├── qbank-homework-timer.env
│   ├── dormitory-rotation.env
│   └── qbank-release-puller.env     # 0600，GitHub token 与 Clash 代理
├── data/
│   ├── qbank-auth/                  # 正式题库状态、上传、流水线
│   ├── qbank-homework-timer/csv/
│   └── dormitory-rotation/dormitory-state.json
├── web/                             # 网页端静态文件（Caddy 根路径）
├── desktop-updates/                 # latest.json、releases、staging
├── logs/
├── run/
├── runtime/node-v22.24.0-linux-arm64/
└── sslh/、sslh-libs/                # 解包的 sslh 与 libconfig
```

服务单元在 `/home/orangepi/.config/systemd/user/`：

| 单元 | 端口 | 说明 |
| --- | --- | --- |
| `qbank-auth.service` | `8080` | Node 22，`Restart=always` |
| `qbank-homework-timer.service` | `8093` | 8091 在 OrangePi 被其他服务占用，故改为 8093，Caddy 已同步 |
| `qbank-dormitory.service` | `8081` | 宿舍轮班 |
| `qbank-caddy.service` | `8443`、LAN `8013/8014` | 公网入口仅监听 `127.0.0.1:8443`，admin `127.0.0.1:2020`；另提供局域网/Tailscale 高速入口，见 `tools/self-host/orangepi/README.md` |
| `qbank-lan-dns.service` | Tailscale `5353` | 仅 Tailscale 接口；供 tailnet 分流域名解析原网址到 `100.77.5.123` |
| `qbank-sslh.service` | `8444` | TLS/SSH 协议分流 |
| `qbank-frpc.service` | 出站 | 连接阿里云 frps，申请远端 `8013` |

常用命令：

```sh
ssh orangepi
systemctl --user status qbank-auth qbank-caddy qbank-sslh qbank-frpc
systemctl --user restart qbank-auth
journalctl --user -u qbank-auth -n 100 --no-pager
tail -f ~/qbank/logs/qbank-auth.err
```

## 3. 切换时执行的操作

1. 在 OrangePi 复制并验证 `qbank-auth`、`qbank-homework-timer`、`qbank-dormitory`、静态下载页、更新源、证书和对应 env。
2. 用 `systemctl --user` 启动全部服务，并在 `127.0.0.1:8443` 上逐项验证 `/health`、`/v1/catalog`、两个题库文件、`/download`、`/homework-timer`、`/dormitory`。
3. 停掉 PVE 的 `qbank-auth`、`qbank-homework-timer`、`dormitory-rotation` 和 PVE 上的证书续期 watchdog。
4. 最终同步 `/var/lib/qbank-auth` 到 OrangePi，逐文件比对 274 个文件的 SHA-256 一致后原子替换数据目录。
5. 停掉 PVE 的 `frpc`、`sslh`、`caddy`，并执行 `rc-update del` 移出默认 runlevel。
6. 在 OrangePi 启动 `qbank-frpc`，占用阿里云 frps 的 `8013`；公网立即指向 OrangePi。
7. 验证公网 `/health`、`/v1/catalog`（迁移时为 HarmonyOS 初级 v34/1229 题、高级 v16/1141 题）、`POST /v1/uploads` 返回 JSON 401、下载页和 `ssh -p 8013 orangepi@8.141.124.97`。
8. 用非 root 用户在 OrangePi 完整跑了一遍 GitHub Release 0.2.29 拉取：GitHub API、资产 digest、`SHA256SUMS`、安装器、`https://127.0.0.1:8443/v1/desktop/latest.json` 校验全部通过。

## 4. 上传故障的根因与修复

**现象**：离线工作台上传报 `UploadError: 云端响应不是有效 JSON`，底部横幅同时显示云端同步失败。

**根因**：PVE 容器 `101` 的 `qbank-auth` 已停止，OpenRC 状态为 `crashed`，且 `/run/qbank-auth.pid` 是旧的 PID（`434`）。容器重启后 OpenRC 误判“already started”，没有拉起服务。Caddy 反向代理到 `127.0.0.1:8080` 失败，返回的 502 不是 JSON，桌面端 Rust 传输层按 JSON 解析后报错。

**已做修复**：

- 启动 `qbank-auth` 并验证 `/health` 与 `POST /v1/uploads` 返回 JSON。
- 在 PVE 上安装 `/usr/local/sbin/qbank-auth-healthcheck`，由 cron 每分钟检查 `/health`；失败时清掉 stale pidfile 并重启。该 watchdog 在切换时已从 PVE crontab 移除，PVE 服务已停用。
- 在 Caddy 的 qbank 站点增加 `handle_errors`：`/v1/*`、`/health`、`/dormitory*` 的上游 5xx 统一返回
  `{"error":{"code":"SERVICE_UNAVAILABLE","message":"题库云端服务暂时不可用，请稍后重试"}}`，
  避免客户端再拿到 HTML/空响应。
- OrangePi 上用 systemd `Restart=always` 替代 OpenRC `command_background`，服务崩溃或宿主重启后会自动拉起，不再依赖 pidfile 判断。

## 5. 回滚

PVE 容器 `101` 已停止（冷备），数据仍保留，但它**不包含切换后用户新上传的题目**。回滚时先启动容器，再按需同步 OrangePi 的新数据：

```sh
# 0. 启动 PVE 冷备容器
ssh qbank-pve-lan 'pct start 101'
```


```sh
# 1. 停 OrangePi 入口，避免继续写入
ssh orangepi 'systemctl --user stop qbank-frpc qbank-auth'

# 2. 从 OrangePi 把数据拉回 PVE（在 Mac 上执行，经 PVE 主机进入容器 101）
ssh orangepi 'tar -C ~/qbank/data/qbank-auth -cf - .' \
  | ssh qbank-pve-lan 'pct exec 101 -- sh -c "rm -rf /var/lib/qbank-auth.rollback && mkdir -p /var/lib/qbank-auth.rollback && tar -C /var/lib/qbank-auth.rollback -xf -"'

# 3. 在 PVE 容器 101 内替换数据并恢复服务
ssh qbank-pve-lan 'pct exec 101 -- sh -c "mv /var/lib/qbank-auth /var/lib/qbank-auth.orangepi-cutover && mv /var/lib/qbank-auth.rollback /var/lib/qbank-auth"'
ssh qbank-pve-lan 'pct exec 101 -- rc-service qbank-auth start'
ssh qbank-pve-lan 'pct exec 101 -- rc-service caddy start'
ssh qbank-pve-lan 'pct exec 101 -- rc-service sslh start'
ssh qbank-pve-lan 'pct exec 101 -- rc-service frpc start'
```

回滚要点：

- 容器 `101` 已停止，必须先 `pct start 101`；如果只是回退到冷备数据，可以跳过第 2 步的数据覆盖。
- 必须先停 OrangePi 的 `qbank-frpc`，否则阿里云 `8013` 会被占用，PVE `frpc` 起不来。
- 回滚后 PVE 的 `frpc` 会重新占用 `8013`；OrangePi 的 `qbank-frpc` 保持停止。
- 如果不需要保留切换后的新上传，直接启动 PVE 的 `frpc`、`sslh`、`caddy`、`qbank-auth` 即可，不必同步数据。

## 6. 剩余事项

### 6.1 证书自动续期（已配置，2026-12-12）

已改用 Let's Encrypt HTTP-01，不再依赖阿里云 DNS API：

- 阿里云 `qbank-frps` 的 nginx `:80` 增加 `/etc/nginx/conf.d/qbank-acme.conf`，为 `qbank.acharrystar.top` 提供 `/.well-known/acme-challenge/`，webroot 为 `/var/www/qbank-acme`；其他路径 301 到 `https://qbank.acharrystar.top:8013`。
- certbot 5.11（snap）已签发 `qbank.acharrystar.top`：当前为 ECDSA 证书，序列号 `05E2CAC73F65E6D9561ACBB9E8BF279ACB81`，到期 `2027-03-12`。`snap.certbot.renew.timer` 已启用，`certbot renew --dry-run --cert-name qbank.acharrystar.top` 已通过。
- OrangePi 用户级 `qbank-cert-pull.timer` 每日 04:20（随机延迟 30 分钟）运行 `~/qbank/bin/qbank-cert-pull`：通过受限 SSH 公钥（阿里云侧强制 `/usr/local/sbin/qbank-cert-export`）拉取证书，校验 SAN、有效期和公私钥匹配，原子切换 `~/qbank/certs/qbank.acharrystar.top/current`，再重启 `qbank-caddy`。Caddy 对 `tls` 指令加载的证书执行普通 reload 可能继续使用旧证书，因此脚本使用 restart；只在证书实际变化时执行，约每 60 天一次。
- 旧 PVE 的 `/root/.acme.sh` 和 2027-01-28 证书仅作历史保留，不再参与生产。
- 排查入口：`tail -f ~/qbank/logs/qbank-cert-pull.log`、`journalctl --user -u qbank-cert-pull`、`certbot certificates`。

### 6.2 GitHub Release

发布工作流已改为使用 `orangepi@8.141.124.97:8013` 和用户空间路径：

- 仓库：`.github/workflows/desktop-release.yml`
- 远端脚本：`~/qbank/bin/qbank-release-puller`、`~/qbank/bin/qbank-install-desktop-update`
- 配置：`~/qbank/config/qbank-release-puller.env`（代理改为 OrangePi 本机 Clash `127.0.0.1:7897`）
- 现有的 `QBANK_RELEASE_SSH_KEY` 私钥对应的公钥已追加到 OrangePi 的 `~/.ssh/authorized_keys`。
- `QBANK_RELEASE_KNOWN_HOSTS` 不再使用（8013 的 SSH 主机键已从 PVE 变为 OrangePi）；工作流使用 `accept-new` 首次记录 OrangePi 主机键。GitHub 变量保持 `QBANK_RELEASE_SSH_HOST=8.141.124.97`、`QBANK_RELEASE_SSH_PORT=8013`。

### 6.3 本机 SSH 配置

`~/.ssh/config` 里的 `qbank-pve` 仍写死 `8.141.124.97:8013`，现在会落到 OrangePi 且以 `root` 登录会失败。建议改为：

```sshconfig
Host qbank-orange
    HostName 100.77.5.123
    User orangepi
    IdentityFile ~/.ssh/orangepi_ed25519
    IdentitiesOnly yes

Host qbank-pve
    HostName 8.141.124.97
    Port 8012
    User root
    IdentityFile ~/.ssh/qbank_pve_ed25519
    IdentitiesOnly yes
```

`8.141.124.97` 的 `8013` 主机键已变化，首次连接前可删除旧条目：

```sh
ssh-keygen -R '[8.141.124.97]:8013'
```

### 6.4 PVE 冷备（2026-12-12 已完成）

- PVE 容器 `101` 已执行 `pct stop 101`，当前为 `stopped`；容器磁盘、数据和服务脚本都保留，回滚时 `pct start 101` 即可。
- `8012` 由容器 `100` 提供，和容器 `101` 无关，已验证仍然正常。
- 容器 `101` 的 `qbank-auth/qbank-homework-timer/dormitory-rotation/caddy/sslh/frpc` 已移出默认 runlevel，即使启动容器也不会自动拉起题库服务。
- 不要在 OrangePi 运行时手动启动容器 `101` 的 `frpc`，否则会和 OrangePi 争抢阿里云 `8013`。
- 彻底删除容器 `101` 前，先确认 OrangePi 的每日备份可用并已复制到异地。

### 6.5 数据备份（已配置，2026-12-12）

OrangePi 用户级 `qbank-backup.timer` 每天 03:30（随机延迟 15 分钟）执行 `~/qbank/bin/qbank-backup`：

- 打包 `~/qbank/data/qbank-auth`、`dormitory-rotation`、`qbank-homework-timer` 和 `desktop-updates/latest.json`；
- 写入 `~/qbank/backups/data/qbank-<UTC>.tar.gz`，权限 `0600`；
- 用 `tar -tzf` 校验归档可读，保留最近 14 份；
- 日志在 `~/qbank/logs/qbank-backup.log`。
- 2026-12-12 已把首份备份复制到 Mac 的 `~/Documents/题库备份/qbank/`；建议每周同步一次，长期应放到 NAS 或异地对象存储。

这是同机备份，能防误删和局部损坏，但不能替代异地备份。确认 PVE 可以下线前，建议把最近一份备份复制到 Mac 或另一台主机。

### 6.6 网页端（2026-12-14）

网页端源码在仓库 `web/`，由 Vite 构建为静态文件，发布到 `~/qbank/web`。Caddy 的根路径与其余静态请求从该目录读取，`/v1/*`、`/health`、下载页、作业计时、宿舍轮班和桌面更新源仍按原有路由处理。

- 公网地址：`https://qbank.acharrystar.top:8013/`
- 网页登录使用独立的 `web` 会话槽；同一账号重新登录只让旧网页会话失效，不影响桌面端和小程序。
- 登录后可以逐题粘贴大模型单题 JSON，复用桌面端 `parseModelReply` 校验并加入本机批次；按题库保存，最后整批一次性提交。
- 上传期间使用独占页面和同一浏览器的 Web Lock；`qbank-auth` 按题库串行合并，同一批次的并发提交只合并一次。
- 有导出权限的账号可从顶部「导出」按全部/录入时间/修订范围下载 Word、Excel、JSONL 或离线题库包。
- 网页题库读取增加工作量证明与 AES-GCM 加密响应，本机索引缓存加密，公开读取接口按 IP 限速；题目区域禁止复制并显示账号/访客水印。
- 账号、注册、密码重置、权限申请和 `maintainer:manage` 管理接口与桌面端完全同源，数据都在 `~/qbank/data/qbank-auth`。
- `qbank-auth` 已升级到 `0.2.56`，`QBANK_ALLOWED_ORIGINS` 为 `["https://qbank.acharrystar.top:8013"]`；单进程内按题库串行合并，同一批次并发提交只合并一次。
- Caddy 为网页端设置 CSP、`nosniff`、Referrer-Policy；`/assets/*` 使用一年 immutable 缓存，`index.html` 使用 no-cache。

发布网页端：

```sh
# 在 Mac 仓库根目录执行；需要 ~/.ssh/config 中已有的 orangepi 别名
pnpm deploy:web
```

验证：

```sh
curl -sk https://qbank.acharrystar.top:8013/ | head -c 300
curl -sk -o /dev/null -w '%{http_code} %{content_type}\n' \
  https://qbank.acharrystar.top:8013/v1/catalog
curl -sk -X OPTIONS https://qbank.acharrystar.top:8013/v1/auth/password-login \
  -H 'Origin: https://qbank.acharrystar.top:8013' \
  -H 'Access-Control-Request-Method: POST' \
  -o /dev/null -w '%{http_code}\n'
curl -sk https://qbank.acharrystar.top:8013/v1/desktop/latest.json | head -c 120
```

预期根路径返回 HTML，`/v1/catalog` 返回 JSON，带正确 Origin 的预检返回 `204`，桌面更新清单仍可读取。

回滚：

```sh
# 恢复网页端上线前的 Caddy 配置（文件在 ~/qbank/backups/config/）
ssh orangepi 'cp ~/qbank/backups/config/Caddyfile.<时间戳> ~/qbank/config/Caddyfile \
  && systemctl --user restart qbank-caddy'
```

若只是网页端文件有问题，可保留新 Caddy 配置，重新执行 `pnpm deploy:web`，或删除 `~/qbank/web` 让根路径返回 404；旧版桌面端、小程序和 API 不受影响。`qbank-auth` 升级前的目录保留为 `~/qbank/app/qbank-auth.pre-0.2.56-<时间戳>`。

## 7. 迁移后的验收清单

- [x] `https://qbank.acharrystar.top:8013/health` 返回 `qbank-auth 0.2.56` JSON
- [x] `/v1/catalog` 返回 v34/1229 与 v16/1141 两个题库
- [x] `POST /v1/uploads` 返回 JSON `401 LOGIN_REQUIRED`，不再是无效 JSON
- [x] `/download`、`/homework-timer/`、`/dormitory` 均 200
- [x] 274 个 `qbank-auth` 数据文件 SHA-256 与切换时 PVE 一致
- [x] OrangePi 用户级 systemd 全部 `enabled` 且 `active`
- [x] 公网 SSH `8013` 可登录 `orangepi`，GitHub Release 公钥已授权
- [x] 非 root 用户完整跑通 Release 0.2.29 的拉取、校验、安装、HTTPS 验证
- [x] 证书自动续期（见 6.1）
- [x] 每日同机数据备份（见 6.5）
- [x] 网页端 `https://qbank.acharrystar.top:8013/` 返回 HTML，`/v1/*` 同源 API 正常（见 6.6）
- [x] 网页登录 `client: "web"` 使用独立会话槽，Origin 预检返回 `204`
