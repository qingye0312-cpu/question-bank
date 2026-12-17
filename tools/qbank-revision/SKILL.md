---
name: qbank-revision
description: Use when revising this HarmonyOS 题库 (初级/高级) by 录入时间 cutoff, when answer conflicts must be replaced from official sources, when the revision must appear in 版本历史/图二 under a specific 修订人, or when publishing a formal cloud revision to the self-hosted qbank service.
---

# 题库批量修订与正式发布

把「某时间之后录入的题目」逐题按官方资料复核答案、补全解析与来源，并以指定修订人发布成新的正式版本；版本历史（图二）应出现一条可回退、可"导出此次修订变更题目"的记录。

## 0. 生产事实（2026-12）

| 项 | 值 |
| --- | --- |
| 生产主机 | `ssh -p 8013 orangepi@8.141.124.97`（Tailscale：`orangepi` / `100.77.5.123`） |
| 数据根 | `/home/orangepi/qbank/data/qbank-auth` |
| 运行代码 | `/home/orangepi/qbank/app/qbank-auth`（`systemctl --user qbank-auth`） |
| 公网 | `https://qbank.acharrystar.top:8013` |
| 本地桌面库 | `~/Library/Application Support/local.questionbank.desktop/question-bank.sqlite` |
| 初级 bank_id | `ad50971f-66af-51c2-bb0e-dc798b03b369` |
| 高级 bank_id | `c86104f7-4570-4089-9338-7989ce528a9d` |

- 状态文件：`states/<bank_id>/<999999999999-revision>.json`，`qbank-cloud-file-1`（gzip+base64）。
- 修订流水：`operations/<bank_id>/pipeline.json`，`qbank-operations-2`。
- 新状态必须满足 `state.revision === pipeline.current_revision + 1`；`createState` 只新建、不覆盖。
- 图二「版本历史」按 `release_version_label` 聚合流水；`kind:'state'` 显示为「状态更新」，带操作人、新增/修改题数，并可导出该修订题目。
- projection 的 `safeQuestion` 只保留 `sources` 里的 `model_reply`，所以**官方来源必须写进 `explanation`**，不能只放结构化 `sources`。
- 单题库状态上限 **4 MiB**（`MAX_STATE_BYTES`）。2026-12-12 初级修订后为 4,039,999 字节，只剩约 150 KB 余量；再合并前需要归档或拆分。

## 1. 开工

1. `git status`；有未提交工作先本地快照提交（不 push）。数据库、密钥、`.local/` 不提交。
2. 复制线上桌面库再读：`cp "<desktop-库>" .local/analysis/live.sqlite`。
3. 拉取状态与流水（只读）：
   ```sh
   scp -P 8013 "orangepi@8.141.124.97:~/qbank/data/qbank-auth/operations/<bank>/pipeline.json" .local/analysis/server/<bank>.pipeline.json
   scp -P 8013 "orangepi@8.141.124.97:~/qbank/data/qbank-auth/states/<bank>/<999999999999-rev>.json" .local/analysis/server/<bank>.state.<rev>.json
   ```
   用 `json.loads(gzip.decompress(base64.b64decode(file['data'])))` 解码。

## 2. 划定范围（最容易出错）

「11月1号之后录入」以题目详情的**录入时间**（`recorded_at`）为准，不是上传时间：

1. 取流水 `operated_at >= 截止时间` 的每个 revision 的 `added` ID。
2. 与本地库 `recorded_at >= 截止时间` 取交集。
3. 排除 `recorded_at` 早于截止的题（例如 10-31 录入、11-02 上传的 12 题）。
4. 只改这些 ID；范围外题目逐字节不变。

## 3. 分批

按流水 revision 分批（同批通常同主题），每批 10~22 题；小批合并。批次 JSON：

```json
{"batch":"basic-01","bank":"HarmonyOS 初级认证","count":13,
 "questions":[{"question_id":"...","type":"single","stem":"...","options":[{"key":"A","content":"..."}],"answer":["C"],"explanation":"..."}]}
```

## 4. 双代理修订 + 独立复核

每个批次两个代理，均写文件、只回一行摘要：

- **修订代理**：读批次文件，输出 `results/<batch>.json`：
  `{"question_id","answer","old_answer","answer_changed","confidence","explanation","sources":[{"title","url","evidence"}],"note"}`
- **独立复核代理**：只读批次文件，不看修订结果，输出 `verify/<batch>.json`：
  `{"question_id","independent_answer","current_answer","agrees","evidence","source_url","confidence","note"}`

**并发上限是 8 个子代理**。一个 workflow 里最多 4 个批次（4 修订 + 4 复核）；一次启动 7 个批次会让第 9 个 agent 启动失败。串行跑 4 批/波最稳。个别批次失败时，直接用 `subagent` 单发重跑，不要嵌套多个 workflow。

### 资料来源规则

1. 首选 OpenHarmony 官方文档固定提交 `e771923d996724968a5ca0ee364feafe8eff08d7`（OpenHarmony-5.0.0-Release）：
   - 读：`https://raw.githubusercontent.com/openharmony/docs/<commit>/zh-cn/<path>.md`
   - 引用：`https://github.com/openharmony/docs/blob/<commit>/zh-cn/<path>.md`
2. 华为官方文档 `developer.huawei.com`：页面带 `<link rel="alternate" type="text/markdown">` 时读 `.md` 正文；没有时页面需真实可达。
3. `device.harmonyos.com` 仅作归档官方来源。
4. 禁止 CSDN、知乎、博客、论坛、聚合站；禁止编造 URL。
5. 5.0 文档没有的 API 20+/HarmonyOS 6 特性，引用华为当前官方文档。

### 解析格式（固定）

```
核对答案：C。

解析：……

复核状态：已核对。

[答案冲突：原答案“A、B、C”与资料来源“A、B”不同，已按资料替换。]

官方核对依据：

<资料标题>：<URL>

OpenHarmony固定资料版本：OpenHarmony-5.0.0-Release / e771923d9967。
```

判断题写「正确 / 错误」；选择题写「A」「A、B」。

### 答案冲突与待核对

- 冲突时**以资料为准替换**，解析记录旧答案，标签加「答案冲突」。
- 事实核查案例：华为账号细则要求元服务用「华为账号**静默登录**」，不是「一键登录」，含「一键登录」的选项判错（A、B、C → A、B）。
- 复核代理标 `low`、或答案数量与题型不符（如多选题只有 1 个正确项）、或题干/截图缺失时：**保留 `needs_review`**，`issues` 写原因，解析写「复核状态：需人工审验。」，不要强行 verified。

### 只有三个状态

客户端状态标签固定为：`verified` = **已核对**，`unreviewed` = **未核对**，`needs_review` = **此答案仅供参考**（内部状态值仍是 `needs_review`）。

- 导入（含 JSON 导入、录题）默认 `unreviewed`（未核对）；只有人工复核后才改为已核对或此答案仅供参考。
- 不再使用「按来源录入」「已核对正确」「留待核对」「待核对」这些旧称。
- 复核后仍无法确认的，解析写「复核状态：需人工审验。」，issues 写明原因；这是历史题目正文措辞，界面标签已显示为「此答案仅供参考」，不要为此重写历史正文。

## 5. 校验与裁决

1. `compare.py` 对比修订与独立复核；不一致的题进入裁决（第三个代理或人工打开双方 URL）。
2. 裁决结果写到 `adjudicated/*.json`，字段同修订结果，`collect.py` 会覆盖原结果。
3. `check_sources.py`：OpenHarmony 链接转 raw，`evidence` 原文必须真实存在；华为页面优先校验 `.md`；非官方域名失败。
4. 检查解析结构关键字、答案在选项内、单选 1 项、多选 ≥2 项、判断题布尔。
5. `check_state_links.py`（可选）：把最终解析里的所有 URL 跑一遍 HTTP 200。

## 6. 构建状态

`build_state.mjs` 只改范围内题目：
- `answer`、`explanation`、`status`（默认 verified；low/题型不符 → needs_review）、`issues`、`tags`（答案复核/答案解析补充[/答案冲突]）；移除旧的状态类标签「待核对答案」「未核对答案」。
- 华为 `.md` 链接在解析里改写成正常页面地址（去掉 `.md`），方便点击。
- `base_revision += 1`，`updated_at = now`。
- `state.revision += 1`、`release_version += 1`、`release_version_label = v<n>`。
- `release_id = sha256(JSON.stringify(formal))`、`release_name = releaseName(..., '答案与解析复核', ...)`。
- `operation_event = {kind:'state', operator:{real_name:'令星煜'}, note, added:[], revised:[范围 ID], removed:[], question_count, duplicate_count:0}`。
- 用服务端同版本 `intake.cjs` 的 `validateStandardQuestion` 全量校验；状态 < 4 MiB。
- 校验：范围外题目逐字节未变；revised 数 = 范围数。

## 7. 发布

1. 备份：
   ```sh
   ssh -p 8013 orangepi@8.141.124.97 'cd ~/qbank/data/qbank-auth && tar czf ~/qbank/backups/qbank-revision-$(date +%Y%m%d-%H%M%S).tgz states operations'
   ```
2. 上传 `state.json` 与 `publish_state.cjs` 到 `/tmp/qbank-revise/`。
3. `~/qbank/bin/node publish_state.cjs <state.json> <expected-revision>`：
   - CAS 校验 `current.revision == expected`；
   - `createState(next)`；
   - 回读校验 `release_id`；
   - `appendOperation(pipeline, verified, verified.operation_event)`；
   - 校验 `pipeline.current_revision == state.revision`。
4. 校验目录：`curl https://qbank.acharrystar.top:8013/v1/catalog`，确认 revision/version/question_count。
5. 校验内容：GET `/v1/banks/<id>/question-file`，解码后抽查改答案的题。
6. 图二：客户端「题库管理 → 云端同步与版本」，应看到新正式版、操作人「令星煜」、「新增/修改 N 题」，可导出该修订题目。

## 8. 回滚

- 不要删除状态文件；用云端「回退到此版本」或 `POST /v1/banks/<id>/rollback` 生成新的回退修订。
- 备份保留到验收完成。

## 9. 本次结果（2026-12-12）

- 范围：初级 200 题、高级 144 题（录入时间 ≥ 2026-11-01；排除 10-31 录入的 12 题）。
- 初级：v34 → **v35**（revision 46 → 47），修改 200 题，改答案 16 题，1 题 needs_review。
- 高级：v16 → **v17**（revision 16 → 17），修改 144 题，改答案 18 题，7 题 needs_review。
- 操作人：令星煜；备注：`11月1日后录入题目答案与解析复核（200题）/（144题）`。
- 全部 344 题补充官方来源；291 个解析链接 HTTP 200。
- 已知歧义：高级 `6ed0bcc0-77f5-4b42-92f4-7d1fab20c836`（Grid 捏合/滚动）复核代理倾向 A，修订保留原 A、D；题干含 `xxxx?` 乱码。

## 9.1 本次结果（2026-12-16 全量待核对复核）

- 范围：题库中全部未核对/待核对题目，初级 74 题、高级 519 题（另有 5 道编程题无标准答案，保留需人工审验）。
- 初级：v36 → **v37**（revision 48 → 49），修改 74 题，改答案 11 题，最终 1233 已核对 / 3 需人工审验。
- 高级：v17 → **v18**（revision 17 → 18），修改 519 题，改答案 69 题，最终 1072 已核对 / 69 需人工审验。
- 操作人：令星煜；备注：`未核对与待核对题目全量复核（74题）` / `（519题；5道编程题保留需人工审验）`。
- 状态只保留：`verified`=已核对、`unreviewed`=未核对、`needs_review`=需人工审验；导入默认未核对。
- 客户端：桌面端重新构建并安装（v0.2.29），网页端已部署；状态标签、导出中的“需人工审验”均已更新。
- 已知歧义：Deep Linking 题按官方示例保留 A、D；EmbeddedUIExtensionAbility 题按开发步骤改为 A、B、C、D；动画类型题保留 A、B、C、D。

## 10. 复用脚本

`scripts/`：`check_sources.py`、`compare.py`、`build_state.mjs`、`publish_state.cjs`、`summarize.py`。
脚本按仓库根目录的相对路径运行；先 `pnpm build:self-host` 生成 `artifacts/self-host/qbank-auth/{intake,projection}.cjs`。
