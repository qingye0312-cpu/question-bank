# tests

测试按跨层边界组织：

- `intake.test.mjs`、`draft-codec.test.mjs`：共享题目协议、草稿、压缩和队列。
- `desktop-cloud.test.mjs`、`appearance.test.mjs`、`search-presentation.test.mjs`、`ocr-client.test.mjs`：桌面逻辑和展示。
- `cloud-auth.test.mjs`、`cloud-workflow.test.mjs`、`password-maintainer.test.mjs`、`self-host.test.mjs`：云端认证、合并、回退、上传、并发串行化和部署协议。
- `web.test.mjs`、`web-intake.test.mjs`、`web-export.test.mjs`：网页端静态入口、Caddy 同源路由、发布脚本、上传包、Word/Excel/JSONL/离线包导出协议、防爬验证和加密读取。
- `miniprogram*.test.mjs`：小程序生成副本、服务和索引。
- `platform-build.test.mjs`：平台配置合并、图标、NSIS 和 Tauri 参数。

测试应验证边界行为，而不是复制实现细节。修改路径或生成关系后，先运行平台和同步检查，再运行对应功能套件。
