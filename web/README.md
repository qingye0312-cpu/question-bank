# 题库网页版

`web/` 是部署在 OrangePi 上的浏览器客户端，入口为 `https://qbank.acharrystar.top:8013/`。

它和桌面端、微信小程序共用 `cloud/qbank-auth` 的手机号账号、会话和权限；不另建账号体系。网页端只发布静态文件，不保存题库业务数据，也不持有服务端密钥。

## 功能边界

已提供：

- 云端正式题库的目录、切换、搜索、题目详情、答案与解析；首次打开下载正式快照，之后复用本机准备缓存。
- 手机号登录、注册、密码重置；登录续期凭证只保存在本机，退出登录后失效。
- 登录后逐题粘贴大模型单题 JSON，复用桌面端 `parseModelReply` 和标准题目校验，加入本机批次；核对后一次性提交整批到有上传权限的云端题库。录题窗口提供「复制提示词」和可展开的完整提示词。
- 提交后进入独占上传页，按“校验打包 → 获取通道 → 提交 → 云端合并 → 完成”展示进度；完成页明确显示题库、新增/已存在、正式版本和题目内容，失败时可用同一批次重试。
- 查看自己的题库上传权限、Word 导出权限和待审批申请，并申请更多权限。
网页题库读取走浏览器工作量证明和 AES-256-GCM 加密响应；本机搜索缓存也以不可导出的 AES-GCM 密钥加密保存。上传遇到答案冲突时，失败页会列出冲突题及两边答案，并可一键从本机批次删除后重传；题目区域禁止复制、剪切、右键、保存和打印，并显示当前账号/访客水印；题干、选项、答案和解析用 Canvas 绘制，结果列表的摘要和答案也使用 Canvas，不在 DOM 生成题目文本节点；解析中的 URL 用透明链接层覆盖在对应文字上，可直接点击跳转，来源块内的多个 URL 也逐条可点。

- 有导出权限时，顶部「录题」左侧显示「导出」：支持全部/按录入时间/按修订版本，结果列表滚动到底部附近会自动加载下一批，不需要手动点按钮；导出与桌面端「导出题目」一致的 Word 题目文档、Word 学习版/试卷版/独立答案版、Excel、JSONL 和离线题库包，浏览器直接下载；日期时间使用与桌面端相同的日历/时间选择器；导出框锁定 16:9 比例，切换范围不会跳动。
- 具备 `maintainer:manage` 的账号可以直接审批维护者申请、分配题库上传和 Word 导出权限、撤销账号、发放一次性密码重置码。

移动端为单列结果页，点题后进入全屏详情，返回按钮回到原列表位置；登录、账号、权限管理和录题弹窗使用全屏或近全屏布局，并适配刘海与底部安全区。表单控件在移动端使用 16px 字号，避免 iOS 聚焦时自动缩放。

账号和权限管理页统一从左上角「退出」返回；权限管理的待审批申请与已授权账号在桌面端也改为上下排布并居中。弹窗、抽屉、上传页和移动端详情关闭时先播放退出动画再卸载；题目切换、答案展开和提示条也有轻量过渡动画，并遵循系统的“减少动态效果”设置。

尚未提供（继续使用桌面端或小程序）：

- 桌面式草稿修订历史、批量 JSON 文件导入和离线录题。
- OCR、完整修订历史页面与版本回退。

网页登录使用独立的 `web` 会话槽。同一账号在网页重新登录只会让旧网页会话失效，不会挤掉桌面端或小程序会话。网页按题库把待上传题目保存在本机浏览器，关闭页面后可继续，最多 1000 题；整批提交成功后清空，失败时保留批次供重试。

上传使用 Web Locks 在同一浏览器的多个标签页之间串行化；服务端再按题库串行合并。不同批次同时上传会依次写入新修订，同一批次并发提交只会合并一次并返回重复回执。

## 本地开发

```sh
pnpm dev:web
pnpm check:web
pnpm build:web
```

`dev:web` 在 `127.0.0.1:4173` 启动 Vite，并把 `/v1` 代理到生产服务用于读题库。需要验证登录和管理流程时，可把 `VITE_QBANK_API_ORIGIN` 指向本地 qbank-auth（该服务必须把 `http://127.0.0.1:4174` 加入 `QBANK_ALLOWED_ORIGINS`）：

```sh
VITE_QBANK_API_ORIGIN=http://127.0.0.1:8099 \
  pnpm exec vite --config web/vite.config.ts --port 4174
```

## 发布

```sh
pnpm deploy:web
```

脚本会先构建，再用 `rsync` 把 `web/dist/` 同步到 `orangepi:/home/orangepi/qbank/web/`。Caddy 的站点配置把根路径指向该目录；API 仍然走同一主机的 `/v1/*` 和 `/health`，所以不需要改客户端地址、DNS 或证书。

发布后至少检查：

```sh
curl -sk https://qbank.acharrystar.top:8013/ | head
curl -sk https://qbank.acharrystar.top:8013/v1/catalog | head -c 200
curl -sk -X OPTIONS https://qbank.acharrystar.top:8013/v1/auth/password-login \
  -H 'Origin: https://qbank.acharrystar.top:8013' \
  -H 'Access-Control-Request-Method: POST' -o /dev/null -w '%{http_code}\n'
```

## 源文件关系

- `src/`：页面、登录与权限管理、网页云同步、单题校验与多题批次上传、浏览器导出、样式。
- `desktop/shared/`：题目校验、压缩快照和答案展示，与桌面端共用 canonical source。
- `templates/大模型拍照识题_单题输出提示词_v1_草案.txt`：模型提示词 canonical source；由 `node scripts/sync-client-assets.mjs` 生成到 `desktop/src/generated/client-assets.ts`，网页端直接复用。
- `miniprogram/miniprogram/core/search.ts`：纯搜索索引与摘录逻辑，与小程序共用。
- `cloud/qbank-auth/`：会话、权限和管理接口。

不要在本目录复制题库数据、会话密钥或证书。
