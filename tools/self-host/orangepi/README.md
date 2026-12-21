# OrangePi 题库运行配置

这些文件是 OrangePi 上生产配置的仓库副本，用于灾难恢复和重新部署。真实 secrets（`qbank-auth.env`、`qbank-release-puller.env`、证书私钥、FRP token）不在仓库内。

## 文件

| 文件 | 部署位置 |
| --- | --- |
| `Caddyfile` | `~/qbank/config/Caddyfile` |
| `sslh.conf` | `~/qbank/config/sslh.conf` |
| `frpc-qbank.toml` | `~/qbank/config/frpc-qbank.toml`，把占位 token 换成真实值 |
| `nginx-qbank-acme.conf` | 阿里云 `/etc/nginx/conf.d/qbank-acme.conf`，提供 HTTP-01 校验 |
| `qbank-cert-pull.sh` | `~/qbank/bin/qbank-cert-pull`，每日拉取证书并切换 |
| `qbank-backup.sh` | `~/qbank/bin/qbank-backup`，每日备份可变数据 |

`qbank-auth.env` 需要设置 `QBANK_DESKTOP_LATEST_PATH=/home/orangepi/qbank/desktop-updates/latest.json`。上传接口会读取其中的 `version`：客户端版本号不是最新版时拒绝接收题目。

公网入口的 Caddy 仍只监听 `127.0.0.1:8443`，sslh 监听 `127.0.0.1:8444`，frpc 把公网 `8013` 转到 sslh。不要把 `8443/8444` 暴露到公网。

## 局域网高速访问

OrangePi 还直接监听了局域网/Tailscale 地址（不经过公网 frpc）：

- **免配置下载**（HTTP，仅下载页和安装包）：<http://192.168.0.160:8014/download>，同一局域网内也可把 IP 换成 `192.168.0.220`。
- **网页、自动更新和题库同步**：在局域网设备的 hosts/DNS 里把 `qbank.acharrystar.top` 解析到 `192.168.0.160`（或 `192.168.0.220`），然后继续使用原来的 <https://qbank.acharrystar.top:8013/>。证书仍是同一个域名证书，网页、安装包下载、自动更新和题库同步都会走 8013 的局域网 TLS 直连。
  - 能改路由器 DNS 时优先在路由器里做域名重写，局域网设备不用逐台改 hosts。
  - macOS：向 `/etc/hosts` 加 `192.168.0.160 qbank.acharrystar.top` 后执行 `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`。
  - Windows（管理员 PowerShell）：向 `C:\Windows\System32\drivers\etc\hosts` 加 `192.168.0.160 qbank.acharrystar.top` 后执行 `ipconfig /flushdns`。
  - 离开该局域网后要删除这行 hosts，否则客户端仍会尝试连接这个内网地址。

8014 只暴露下载页和 `/v1/desktop/*` 文件，不代理 `/v1/*` API；API 走 8013 的 HTTPS 入口。LAN/Tailscale 的 8013 监听使用 `qbank.acharrystar.top` 的证书，因此客户端无需改动地址或信任设置。

### 保留原网址的 Tailscale 自动 P2P

设备已经在同一个 Tailscale 网络时，可以不改 hosts、不改网址：

1. OrangePi 的 `qbank-lan-dns.service`（配置文件 `qbank-lan-dnsmasq.conf`）在 Tailscale 地址 `100.77.5.123:5353` 上把 `qbank.acharrystar.top` 解析回 `100.77.5.123`。它只监听 Tailscale 接口。
2. 在 Tailscale 管理后台的 **DNS → Nameservers → Add nameserver → Custom** 添加 `100.77.5.123:5353`，勾选 **Restrict to domain** 并填写 `qbank.acharrystar.top`，保存。

之后所有 tailnet 设备继续访问原来的 <https://qbank.acharrystar.top:8013/>，流量会走 Tailscale 自动选择的直连/P2P 路径（打洞失败才使用中继），不需要设备处于同一个局域网。若管理后台不接受带端口的名字服务器，可退回到把 hosts 里的地址改为 `100.77.5.123`。

网页端静态文件放在 `~/qbank/web`，由 Caddy 根路径直接提供；`/v1/*`、`/health` 仍反向代理到 qbank-auth。网页端源码在仓库 `web/`，发布命令为 `pnpm deploy:web`（使用已配置的 `orangepi` SSH 别名）。

## systemd 用户单元

```ini
# ~/.config/systemd/user/qbank-auth.service
[Unit]
Description=QBank auth API
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
WorkingDirectory=/home/orangepi/qbank/app/qbank-auth
Environment=QBANK_ENV_FILE=/home/orangepi/qbank/config/qbank-auth.env
ExecStart=/home/orangepi/qbank/bin/node local-server.cjs
Restart=always
RestartSec=3
StandardOutput=append:/home/orangepi/qbank/logs/qbank-auth.log
StandardError=append:/home/orangepi/qbank/logs/qbank-auth.err
[Install]
WantedBy=default.target
```

```ini
# ~/.config/systemd/user/qbank-homework-timer.service
[Unit]
Description=QBank homework timer API
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
WorkingDirectory=/home/orangepi/qbank/app/qbank-homework-timer
EnvironmentFile=/home/orangepi/qbank/config/qbank-homework-timer.env
ExecStart=/home/orangepi/qbank/bin/node server.mjs
Restart=always
RestartSec=3
StandardOutput=append:/home/orangepi/qbank/logs/qbank-homework-timer.log
StandardError=append:/home/orangepi/qbank/logs/qbank-homework-timer.err
[Install]
WantedBy=default.target
```

```ini
# ~/.config/systemd/user/qbank-dormitory.service
[Unit]
Description=QBank dormitory rotation API
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
WorkingDirectory=/home/orangepi/qbank/app/dormitory-rotation
EnvironmentFile=/home/orangepi/qbank/config/dormitory-rotation.env
ExecStart=/home/orangepi/qbank/bin/node server.cjs
Restart=always
RestartSec=3
StandardOutput=append:/home/orangepi/qbank/logs/qbank-dormitory.log
StandardError=append:/home/orangepi/qbank/logs/qbank-dormitory.err
[Install]
WantedBy=default.target
```

```ini
# ~/.config/systemd/user/qbank-caddy.service
[Unit]
Description=QBank Caddy reverse proxy
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
ExecStart=/home/orangepi/qbank/bin/caddy run --config /home/orangepi/qbank/config/Caddyfile --adapter caddyfile
Restart=always
RestartSec=3
StandardOutput=append:/home/orangepi/qbank/logs/qbank-caddy.log
StandardError=append:/home/orangepi/qbank/logs/qbank-caddy.err
[Install]
WantedBy=default.target
```

```ini
# ~/.config/systemd/user/qbank-sslh.service
[Unit]
Description=QBank TLS/SSH multiplexer
After=network-online.target qbank-caddy.service
Wants=network-online.target
[Service]
Type=simple
Environment=LD_LIBRARY_PATH=/home/orangepi/qbank/sslh-libs/usr/lib/aarch64-linux-gnu
ExecStart=/home/orangepi/qbank/sslh/usr/sbin/sslh -F /home/orangepi/qbank/config/sslh.conf -f
Restart=always
RestartSec=3
StandardOutput=append:/home/orangepi/qbank/logs/qbank-sslh.log
StandardError=append:/home/orangepi/qbank/logs/qbank-sslh.err
[Install]
WantedBy=default.target
```

```ini
# ~/.config/systemd/user/qbank-frpc.service
[Unit]
Description=QBank public frp tunnel (8013)
After=network-online.target qbank-caddy.service qbank-sslh.service
Wants=network-online.target
[Service]
Type=simple
ExecStart=/usr/local/bin/frpc -c /home/orangepi/qbank/config/frpc-qbank.toml
Restart=always
RestartSec=5
StandardOutput=append:/home/orangepi/qbank/logs/qbank-frpc.out
StandardError=append:/home/orangepi/qbank/logs/qbank-frpc.err
[Install]
WantedBy=default.target
```

启用的顺序：`qbank-caddy`、`qbank-sslh`、`qbank-auth`、`qbank-homework-timer`、`qbank-dormitory`、`qbank-frpc`。

```sh
systemctl --user daemon-reload
systemctl --user enable --now qbank-caddy qbank-sslh qbank-auth \
  qbank-homework-timer qbank-dormitory qbank-frpc
loginctl enable-linger orangepi
```

证书拉取使用两个额外的用户单元：

```ini
# ~/.config/systemd/user/qbank-cert-pull.service
[Unit]
Description=QBank certificate pull from Aliyun
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/home/orangepi/qbank/bin/qbank-cert-pull
Nice=10
IOSchedulingClass=idle
```

```ini
# ~/.config/systemd/user/qbank-cert-pull.timer
[Unit]
Description=Daily QBank certificate pull
[Timer]
OnCalendar=*-*-* 04:20:00
RandomizedDelaySec=30m
Persistent=true
[Install]
WantedBy=timers.target
```

`qbank-cert-pull` 通过 `~/qbank/ssh/qbank-cert-pull` 连接阿里云的受限 `authorized_keys` 条目（强制运行 `qbank-cert-export`），校验证书后原子切换 `current` 并重启 Caddy。阿里云侧由 certbot 的 snap timer 自动续期，HTTP-01 校验目录由 `nginx-qbank-acme.conf` 提供。

数据备份使用两个用户单元：

```ini
# ~/.config/systemd/user/qbank-backup.service
[Unit]
Description=QBank daily data backup
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/home/orangepi/qbank/bin/qbank-backup
Nice=10
IOSchedulingClass=idle
```

```ini
# ~/.config/systemd/user/qbank-backup.timer
[Unit]
Description=Daily QBank data backup
[Timer]
OnCalendar=*-*-* 03:30:00
RandomizedDelaySec=15m
Persistent=true
[Install]
WantedBy=timers.target
```

备份写入 `~/qbank/backups/data/qbank-<UTC>.tar.gz`，包含 `qbank-auth`、`dormitory-rotation`、`qbank-homework-timer` 和更新清单 `latest.json`，保留最近 14 份。它是同机备份，不能替代异地备份。

## 端口

| 服务 | 端口 |
| --- | --- |
| qbank-auth | `127.0.0.1:8080` |
| qbank-dormitory | `127.0.0.1:8081` |
| qbank-homework-timer | `127.0.0.1:8093` |
| Caddy | `127.0.0.1:8443` |
| sslh | `127.0.0.1:8444` |
| Caddy admin | `127.0.0.1:2020` |

## 验收

```sh
curl -s http://127.0.0.1:8080/health
curl -sk --resolve qbank.acharrystar.top:8443:127.0.0.1 \
  https://qbank.acharrystar.top:8443/ | head -c 200
curl -sk --resolve qbank.acharrystar.top:8443:127.0.0.1 \
  https://qbank.acharrystar.top:8443/health
curl -sk https://qbank.acharrystar.top:8013/health
curl -sk -X POST https://qbank.acharrystar.top:8013/v1/uploads \
  -H 'content-type: application/json' -d '{}'
```

最后一条在没有登录时应返回 JSON `401 LOGIN_REQUIRED`；如果返回 HTML 或空响应，说明 Caddy 的 JSON 错误兜底或 qbank-auth 异常。
