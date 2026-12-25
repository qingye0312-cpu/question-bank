//! Local model intake and additive packages. Neither export nor sharing is an upload.
use crate::{
    db::{self, Store},
    exchange,
    model::*,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Metadata {
    pub chapter: String,
    pub tags: Vec<String>,
    pub difficulty: String,
    pub applicable_version: String,
    pub external_id: String,
}
impl Metadata {
    pub(crate) fn apply(self, q: &mut Question) -> Result<()> {
        if [&self.chapter, &self.applicable_version, &self.external_id]
            .iter()
            .any(|s| s.chars().count() > 1000)
            || !["", "easy", "medium", "hard"].contains(&self.difficulty.as_str())
            || self.tags.len() > 50
            || self.tags.iter().any(|s| s.chars().count() > 100)
        {
            return Err("章节、标签或难度等补充信息无效".into());
        }
        q.chapter = self.chapter;
        let mut seen = HashSet::new();
        q.tags = self
            .tags
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && seen.insert(s.clone()))
            .collect();
        q.difficulty = self.difficulty;
        q.applicable_version = self.applicable_version;
        q.external_id = self.external_id;
        q.validate(false)
    }
}

pub fn initialize(c: &Connection) -> Result<()> {
    c.execute_batch("CREATE TABLE IF NOT EXISTS intake_batches(id TEXT PRIMARY KEY,bank_id TEXT NOT NULL REFERENCES banks(id),created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS intake_entries(bank_id TEXT NOT NULL,question_id TEXT NOT NULL,batch_id TEXT NOT NULL REFERENCES intake_batches(id),created_at TEXT NOT NULL,upload_status TEXT NOT NULL DEFAULT 'pending',uploaded_at TEXT NOT NULL DEFAULT '',exported_at TEXT NOT NULL DEFAULT '',PRIMARY KEY(bank_id,question_id));
      CREATE INDEX IF NOT EXISTS intake_by_batch ON intake_entries(batch_id);
      CREATE TABLE IF NOT EXISTS delta_imports(fingerprint TEXT NOT NULL,bank_id TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(fingerprint,bank_id));").map_err(err)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplyChoice {
    key: String,
    content: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Model {
    name: String,
    version: String,
    version_source: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    format: String,
    #[serde(rename = "type")]
    kind: Option<String>,
    stem: String,
    options: Vec<ReplyChoice>,
    answer: Value,
    answer_origin: String,
    explanation: String,
    source_url: String,
    model: Model,
    warnings: Vec<String>,
}
fn valid_audit_url(value: &str) -> bool {
    let text = value.trim();
    if text.is_empty() || text.chars().count() > 2048 || text.chars().any(char::is_whitespace) {
        return false;
    }
    reqwest::Url::parse(text).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.host_str().is_some_and(|host| host.contains('.'))
    })
}
pub fn question_audit_url(q: &Question) -> String {
    for source in &q.sources {
        for key in ["source_url", "url", "link", "href"] {
            if let Some(value) = source.get(key).and_then(Value::as_str) {
                if valid_audit_url(value) {
                    return value.trim().to_string();
                }
            }
        }
    }
    for line in q.explanation.lines() {
        let line = line.trim();
        let value = line
            .strip_prefix("审核依据：")
            .or_else(|| line.strip_prefix("审核依据:"));
        if let Some(value) = value {
            let value = value.trim();
            if valid_audit_url(value) {
                return value.to_string();
            }
        }
    }
    String::new()
}
pub fn parse_reply(text: &str) -> Result<Question> {
    if text.len() > 1_000_000 {
        return Err("回复过长，请每次粘贴一道文字题".into());
    }
    let mut text = text.trim().trim_start_matches('\u{feff}');
    if text.starts_with("```") {
        let (header, rest) = text.split_once('\n').ok_or("请复制完整的 JSON 代码块")?;
        if !["```", "```json"].contains(&header.trim().to_ascii_lowercase().as_str()) {
            return Err("只支持 JSON 代码块".into());
        }
        text = rest
            .trim_end()
            .strip_suffix("```")
            .ok_or("代码块没有结束，请完整复制")?
            .trim();
    }
    let r: Reply = serde_json::from_str(text).map_err(|e| format!("单题 JSON 无效：{e}"))?;
    if r.format != "qbank-photo-question-1" {
        return Err("请使用大模型单题输出规范".into());
    }
    let programming = r.kind.as_deref() == Some("programming");
    if r.answer_origin != "inferred" || (!programming && r.answer.is_null()) {
        return Err("模型尚未给出答案，请核对后再录入".into());
    }
    if programming && (!r.options.is_empty() || !r.answer.is_null()) {
        return Err("编程题不应包含选项或标准答案".into());
    }
    if r.model.name.trim().is_empty()
        || r.model.version.trim().is_empty()
        || !["platform", "user", "unknown"].contains(&r.model.version_source.as_str())
    {
        return Err("请保留实际模型名称和版本，无法确认时填未知".into());
    }
    if !valid_audit_url(&r.source_url) {
        return Err("缺少审核依据网页链接：source_url 必须是 http(s) 网页地址（这道题选项的依据），否则不能进入待上传".into());
    }
    if r.options
        .iter()
        .map(|o| clean(&o.content))
        .collect::<HashSet<_>>()
        .len()
        != r.options.len()
    {
        return Err("选项内容重复，请核对后修改".into());
    }
    if std::iter::once(r.stem.as_str())
        .chain(r.options.iter().map(|o| o.content.as_str()))
        .any(|s| s.contains("【看不清】"))
    {
        return Err("请补全看不清的题目内容后再录入".into());
    }
    let source_url = r.source_url.trim().to_string();
    let base_explanation = r.explanation.trim();
    let explanation = if base_explanation.is_empty() {
        format!("审核依据：{source_url}")
    } else if base_explanation.contains(&source_url) {
        base_explanation.to_string()
    } else {
        format!("{base_explanation}\n\n审核依据：{source_url}")
    };
    let mut q: Question = serde_json::from_value(json!({
        "type":r.kind.ok_or("题型未确定")?,"stem":r.stem,
        "options":r.options.into_iter().map(|o|json!({"key":o.key,"content":o.content})).collect::<Vec<_>>(),
        "answer":r.answer,"explanation":explanation,"issues":r.warnings,
        "source_note":format!("{} · {} / {}",if r.warnings.iter().any(|w|w=="录入者已人工修改，请复核答案；模型信息仅记录原始作答来源。") {"人工修改，原始模型"} else {"大模型作答"},r.model.name,r.model.version),
        "sources":[{"kind":"model_reply","model":r.model,"answer_origin":r.answer_origin,"warnings":r.warnings,"recorded_at":now()}]
    })).map_err(err)?;
    q.validate(false)?;
    q.prepare();
    Ok(q)
}
fn clean(s: &str) -> String {
    s.replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_string()
}
pub fn identity(q: &Question) -> String {
    let mut options: Vec<_> = q.options.iter().map(|o| clean(&o.content)).collect();
    if options.iter().collect::<HashSet<_>>().len() == options.len() {
        options.sort();
    }
    // Use a tuple, not a delimiter, so embedded punctuation cannot cause collisions.
    hash(
        serde_json::to_string(&(&q.kind, clean(&q.stem), options))
            .unwrap()
            .as_bytes(),
    )
}
pub fn same_answer(a: &Question, b: &Question) -> bool {
    fn signature(q: &Question) -> Value {
        let Some(keys) = q.answer.as_array() else {
            return q.answer.clone();
        };
        let repeated = q
            .options
            .iter()
            .map(|o| clean(&o.content))
            .collect::<HashSet<_>>()
            .len()
            != q.options.len();
        let mut values: Vec<String> = keys
            .iter()
            .map(|k| {
                if repeated {
                    k.as_str().unwrap_or("").into()
                } else {
                    q.options
                        .iter()
                        .find(|o| Some(o.key.as_str()) == k.as_str())
                        .map(|o| clean(&o.content))
                        .unwrap_or_default()
                }
            })
            .collect();
        values.sort();
        json!(values)
    }
    signature(a) == signature(b)
}
#[derive(Serialize)]
pub struct Match {
    pub question: Question,
    pub same_answer: bool,
    pub deleted: bool,
}
#[derive(Serialize)]
pub struct Comparison {
    pub question: Question,
    pub status: String,
    pub matches: Vec<Match>,
}
pub(crate) fn all_questions(c: &Connection, bank_id: &str) -> Result<Vec<(Question, bool)>> {
    let mut s = c
        .prepare("SELECT data,deleted FROM questions WHERE bank_id=?1 ORDER BY rowid")
        .map_err(err)?;
    let rows = s
        .query_map([bank_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
        })
        .map_err(err)?;
    rows.map(|r| {
        let (text, deleted) = r.map_err(err)?;
        Ok((serde_json::from_str(&text).map_err(err)?, deleted))
    })
    .collect()
}
fn compare(c: &Connection, bank_id: &str, q: Question) -> Result<Comparison> {
    let key = identity(&q);
    let matches: Vec<_> = all_questions(c, bank_id)?
        .into_iter()
        .filter(|(old, _)| identity(old) == key)
        .map(|(old, deleted)| Match {
            same_answer: same_answer(&q, &old),
            question: old,
            deleted,
        })
        .collect();
    let status = if matches.is_empty() {
        "new"
    } else if matches.iter().any(|m| !m.same_answer) {
        "conflict"
    } else if matches.iter().all(|m| m.deleted) {
        "deleted"
    } else {
        "duplicate"
    };
    Ok(Comparison {
        question: q,
        status: status.into(),
        matches,
    })
}
pub fn preview(store: &Store, bank_id: &str, text: &str) -> Result<Comparison> {
    let b = store.bank(bank_id)?;
    let mut q = parse_reply(text)?;
    q.bank = b.name;
    compare(&store.conn()?, bank_id, q)
}
#[derive(Serialize)]
pub struct Saved {
    pub batch_id: String,
    pub comparison: Comparison,
    pub added: bool,
}
pub(crate) fn add_batch(c: &Connection, id: &str, bank_id: &str) -> Result<()> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err("录入批次 ID 无效".into());
    }
    let existing: Option<String> = c
        .query_row(
            "SELECT bank_id FROM intake_batches WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    if existing.is_some_and(|b| b != bank_id) {
        return Err("该批次属于另一题库，请新建录入批次".into());
    }
    c.execute(
        "INSERT OR IGNORE INTO intake_batches VALUES(?1,?2,?3)",
        params![id, bank_id, now()],
    )
    .map_err(err)?;
    Ok(())
}
fn add_entry(c: &Connection, bank: &str, batch: &str, q: &Question) -> Result<()> {
    // A cloud rollback can remove the searchable projection while retaining a
    // pending waiting-upload row and its draft. Re-importing that package must
    // reconcile the existing row instead of attempting a second primary-key
    // insert. Frozen transfers are immutable and must remain retryable.
    let existing_entry: Option<(String, String, String)> = c
        .query_row(
            "SELECT e.batch_id,e.upload_status,COALESCE(t.endpoint,'')
             FROM intake_entries e
             LEFT JOIN intake_transfers t ON t.batch_id=e.batch_id
             WHERE e.bank_id=?1 AND e.question_id=?2",
            params![bank, q.question_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(err)?;
    if existing_entry
        .as_ref()
        .is_some_and(|(_, _, endpoint)| !endpoint.is_empty())
    {
        return Err("原提交结果尚待确认，保留内容用于重试".into());
    }

    // A deleted projection is safe to replace. An active projection should
    // already have been classified as a duplicate by the caller.
    let existing_question: Option<(i64, bool)> = c
        .query_row(
            "SELECT rowid,deleted FROM questions WHERE bank_id=?1 AND id=?2",
            params![bank, q.question_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    if let Some((rowid, deleted)) = existing_question {
        if !deleted {
            return Err("题目身份已存在，不能重复录入".into());
        }
        db::remove_index(c, rowid)?;
        c.execute("DELETE FROM questions WHERE rowid=?1", [rowid])
            .map_err(err)?;
    }
    db::insert(c, bank, q)?;
    c.execute(
        "INSERT OR REPLACE INTO intake_originals(bank_id,question_id,data) VALUES(?1,?2,?3)",
        params![bank, q.question_id, serde_json::to_string(q).map_err(err)?],
    )
    .map_err(err)?;
    if let Some((old_batch, status, _)) = existing_entry {
        if status != "pending" {
            c.execute(
                "DELETE FROM intake_entries WHERE bank_id=?1 AND question_id=?2",
                params![bank, q.question_id],
            )
            .map_err(err)?;
        } else {
            c.execute(
                "UPDATE intake_entries SET batch_id=?1,created_at=?2 WHERE bank_id=?3 AND question_id=?4",
                params![batch, now(), bank, q.question_id],
            )
            .map_err(err)?;
            if old_batch != batch {
                c.execute(
                    "DELETE FROM intake_transfers WHERE batch_id=?1 AND NOT EXISTS(SELECT 1 FROM intake_entries WHERE batch_id=?1)",
                    [&old_batch],
                )
                .map_err(err)?;
                c.execute(
                    "DELETE FROM intake_batches WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM intake_entries WHERE batch_id=?1) AND NOT EXISTS(SELECT 1 FROM intake_transfers WHERE batch_id=?1)",
                    [&old_batch],
                )
                .map_err(err)?;
            }
            return Ok(());
        }
    }
    c.execute(
        "INSERT INTO intake_entries(bank_id,question_id,batch_id,created_at) VALUES(?1,?2,?3,?4)",
        params![bank, q.question_id, batch, now()],
    )
    .map_err(err)?;
    Ok(())
}

pub(crate) fn remove_uploaded_entries(
    c: &Connection,
    bank_id: &str,
    entries: &[(String, String)],
) -> Result<()> {
    let mut batches = HashSet::new();
    for (question_id, batch_id) in entries {
        batches.insert(batch_id.clone());
        c.execute(
            "DELETE FROM intake_entries WHERE bank_id=?1 AND question_id=?2 AND upload_status IN ('uploaded','uploaded_manual')",
            params![bank_id, question_id],
        )
        .map_err(err)?;
        c.execute(
            "DELETE FROM intake_originals WHERE bank_id=?1 AND question_id=?2 AND NOT EXISTS(SELECT 1 FROM intake_entries WHERE bank_id=?1 AND question_id=?2)",
            params![bank_id, question_id],
        )
        .map_err(err)?;
        c.execute(
            "DELETE FROM draft_records WHERE bank_id=?1 AND id=?2",
            params![bank_id, question_id],
        )
        .map_err(err)?;
    }
    for batch_id in batches {
        c.execute(
            "DELETE FROM intake_transfers WHERE batch_id=?1 AND NOT EXISTS(SELECT 1 FROM intake_entries WHERE batch_id=?1)",
            [&batch_id],
        )
        .map_err(err)?;
        c.execute(
            "DELETE FROM intake_batches WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM intake_entries WHERE batch_id=?1) AND NOT EXISTS(SELECT 1 FROM intake_transfers WHERE batch_id=?1)",
            [&batch_id],
        )
        .map_err(err)?;
    }
    Ok(())
}

fn clear_orphaned_uploaded_entries(
    c: &Connection,
    bank_id: &str,
    incoming_ids: &HashSet<String>,
) -> Result<()> {
    if incoming_ids.is_empty() {
        return Ok(());
    }
    let mut stmt = c
        .prepare("SELECT e.question_id,e.batch_id FROM intake_entries e WHERE e.bank_id=?1 AND e.upload_status IN ('uploaded','uploaded_manual') AND NOT EXISTS(SELECT 1 FROM questions q WHERE q.bank_id=e.bank_id AND q.id=e.question_id)")
        .map_err(err)?;
    let orphaned: Vec<(String, String)> = stmt
        .query_map([bank_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(err)?
        .filter_map(|row| match row {
            Ok(entry) if incoming_ids.contains(&entry.0) => Some(Ok(entry)),
            Ok(_) => None,
            Err(error) => Some(Err(error)),
        })
        .collect::<std::result::Result<_, _>>()
        .map_err(err)?;
    drop(stmt);
    remove_uploaded_entries(c, bank_id, &orphaned)
}

pub fn save(store: &Store, bank_id: &str, batch_id: &str, text: &str) -> Result<Saved> {
    save_with_metadata(store, bank_id, batch_id, text, Metadata::default())
}
pub fn save_with_metadata(
    store: &Store,
    bank_id: &str,
    batch_id: &str,
    text: &str,
    metadata: Metadata,
) -> Result<Saved> {
    let mut c = store.conn()?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let b = db::get_bank(&tx, bank_id)?;
    let mut q = parse_reply(text)?;
    q.recover_recorded_at(None);
    q.recorded_at = Some(now());
    q.recorded_at_source = Some("local".into());
    q.updated_at = q.recorded_at.clone();
    for source in &mut q.sources {
        source["recorded_at"] = json!(q.recorded_at);
    }
    q.bank = b.name;
    metadata.apply(&mut q)?;
    let comparison = compare(&tx, bank_id, q)?;
    if comparison.status != "new" {
        return Ok(Saved {
            batch_id: batch_id.into(),
            comparison,
            added: false,
        });
    }
    let frozen: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM intake_transfers WHERE batch_id=?1)",
            [batch_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !batch_id.is_empty() {
        let bank: Option<String> = tx
            .query_row(
                "SELECT bank_id FROM intake_batches WHERE id=?1",
                [batch_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if bank.as_deref().is_some_and(|b| b != bank_id) {
            return Err("该批次属于另一题库".into());
        }
    }
    let batch = if batch_id.is_empty() || frozen {
        uid()
    } else {
        batch_id.into()
    };
    add_batch(&tx, &batch, bank_id)?;
    add_entry(&tx, bank_id, &batch, &comparison.question)?;
    db::touch(&tx, bank_id)?;
    tx.commit().map_err(err)?;
    Ok(Saved {
        batch_id: batch,
        comparison,
        added: true,
    })
}
pub fn edit_entry(
    store: &Store,
    bank_id: &str,
    question_id: &str,
    text: &str,
    metadata: Metadata,
) -> Result<()> {
    let mut c = store.conn()?;
    let tx = c.transaction().map_err(err)?;
    let frozen:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM intake_entries e JOIN intake_transfers t ON e.batch_id=t.batch_id WHERE e.bank_id=?1 AND e.question_id=?2)",params![bank_id,question_id],|r|r.get(0)).map_err(err)?;
    if frozen {
        return Err("本批次已冻结，修改请另存为新批次".into());
    }
    let raw: String = tx
        .query_row(
            "SELECT data FROM intake_originals WHERE bank_id=?1 AND question_id=?2",
            params![bank_id, question_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let old: Question = serde_json::from_str(&raw).map_err(err)?;
    let mut q = parse_reply(text)?;
    metadata.apply(&mut q)?;
    q.bank = old.bank.clone();
    q.question_id = old.question_id.clone();
    q.base_revision = old.base_revision + 1;
    q.recorded_at = old.recorded_at.clone();
    q.recorded_at_source = old.recorded_at_source.clone();
    q.sources[0]["recorded_at"] = old
        .sources
        .first()
        .map(|s| s["recorded_at"].clone())
        .unwrap_or(Value::Null);
    q.recover_recorded_at(None);
    q.updated_at = Some(now());
    for (other, _) in all_questions(&tx, bank_id)? {
        if other.question_id != question_id && identity(&other) == identity(&q) {
            return Err("修改后与已有题目重复，请保留现有题目".into());
        }
    }
    db::record(&tx, bank_id, &old, "录入编辑")?;
    let row: i64 = tx
        .query_row(
            "SELECT rowid FROM questions WHERE bank_id=?1 AND id=?2",
            params![bank_id, question_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    db::remove_index(&tx, row)?;
    tx.execute("DELETE FROM questions WHERE rowid=?1", [row])
        .map_err(err)?;
    db::insert(&tx, bank_id, &q)?;
    tx.execute(
        "UPDATE intake_originals SET data=?1 WHERE bank_id=?2 AND question_id=?3",
        params![
            serde_json::to_string(&q).map_err(err)?,
            bank_id,
            question_id
        ],
    )
    .map_err(err)?;
    db::touch(&tx, bank_id)?;
    tx.commit().map_err(err)
}
#[derive(Serialize)]
pub struct Batch {
    pub id: String,
    pub bank_id: String,
    pub bank_name: String,
    pub created_at: String,
    pub count: i64,
    pub pending: i64,
}
#[derive(Serialize)]
pub struct Entry {
    pub question: Question,
    pub upload_status: String,
    pub merge_status: String,
    pub uploaded_at: String,
    pub exported_at: String,
}
pub fn batches(store: &Store) -> Result<Vec<Batch>> {
    let c = store.conn()?;
    let mut s=c.prepare("SELECT b.id,b.bank_id,k.name,b.created_at,COUNT(e.question_id),COALESCE(SUM(e.question_id IS NOT NULL AND e.upload_status='pending'),0) FROM intake_batches b JOIN banks k ON k.id=b.bank_id LEFT JOIN (SELECT e.* FROM intake_entries e LEFT JOIN questions q ON q.bank_id=e.bank_id AND q.id=e.question_id LEFT JOIN intake_originals o ON o.bank_id=e.bank_id AND o.question_id=e.question_id WHERE COALESCE(o.deleted,q.deleted,0)=0 AND COALESCE(o.data,q.data) IS NOT NULL) e ON e.batch_id=b.id GROUP BY b.id ORDER BY b.created_at DESC").map_err(err)?;
    let rows = s
        .query_map([], |r| {
            Ok(Batch {
                id: r.get(0)?,
                bank_id: r.get(1)?,
                bank_name: r.get(2)?,
                created_at: r.get(3)?,
                count: r.get(4)?,
                pending: r.get(5)?,
            })
        })
        .map_err(err)?;
    rows.collect::<std::result::Result<_, _>>().map_err(err)
}
pub fn entries(store: &Store, batch_id: &str) -> Result<Vec<Entry>> {
    entries_conn(&store.conn()?, batch_id)
}
pub fn entries_conn(c: &Connection, batch_id: &str) -> Result<Vec<Entry>> {
    let snapshot: Option<String> = c.query_row("SELECT s.payload FROM cloud_snapshots s JOIN intake_batches b ON b.bank_id=s.bank_id WHERE b.id=?1", [batch_id], |r| r.get(0)).optional().map_err(err)?;
    let mut merge_states = HashMap::new();
    if let Some(raw) = snapshot {
        let value: Value = serde_json::from_str(&raw).map_err(err)?;
        if let Some(removed) = value["removed"].as_array() {
            for r in removed {
                if let (Some(id), Some(status)) = (r["question_id"].as_str(), r["status"].as_str())
                {
                    merge_states.insert(id.to_string(), status.to_string());
                }
            }
        }
    }
    let mut s=c.prepare("SELECT COALESCE(o.data,q.data),e.upload_status,e.uploaded_at,e.exported_at FROM intake_entries e LEFT JOIN questions q ON q.bank_id=e.bank_id AND q.id=e.question_id LEFT JOIN intake_originals o ON o.bank_id=e.bank_id AND o.question_id=e.question_id WHERE e.batch_id=?1 AND COALESCE(o.deleted,q.deleted,0)=0 AND COALESCE(o.data,q.data) IS NOT NULL ORDER BY e.created_at,e.question_id").map_err(err)?;
    let rows = s
        .query_map([batch_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(err)?;
    rows.map(|r| {
        let (data, upload_status, uploaded_at, exported_at) = r.map_err(err)?;
        let question: Question = serde_json::from_str(&data).map_err(err)?;
        Ok(Entry {
            merge_status: merge_states
                .get(&question.question_id)
                .cloned()
                .unwrap_or_default(),
            question,
            upload_status,
            uploaded_at,
            exported_at,
        })
    })
    .collect()
}
pub fn mark_upload(store: &Store, bank_id: &str, question_id: &str, uploaded: bool) -> Result<()> {
    let locked:bool=store.conn()?.query_row("SELECT EXISTS(SELECT 1 FROM intake_entries e JOIN intake_transfers t ON t.batch_id=e.batch_id WHERE e.bank_id=?1 AND e.question_id=?2 AND t.endpoint<>'')",params![bank_id,question_id],|r|r.get(0)).map_err(err)?;
    if locked {
        return Err("云端上传状态只能由回执确认".into());
    }
    let n=store.conn()?.execute("UPDATE intake_entries SET upload_status=?1,uploaded_at=?2 WHERE bank_id=?3 AND question_id=?4",params![if uploaded{"uploaded_manual"}else{"pending"},if uploaded{now()}else{String::new()},bank_id,question_id]).map_err(err)?;
    if n != 1 {
        return Err("找不到这条本地录入记录".into());
    }
    Ok(())
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Delta {
    pub format: String,
    pub bank_id: String,
    pub name: String,
    pub batch_id: String,
    pub created_at: String,
    pub question_count: usize,
    pub payload: String,
    pub sha256: String,
}
pub fn export(store: &Store, batch_id: &str, path: &Path) -> Result<usize> {
    let transfer = crate::cloud::transfer(store, batch_id, "")?;
    let raw = transfer["raw"].as_str().ok_or("批次无效")?;
    let mut delta: Delta = serde_json::from_str(raw).map_err(err)?;
    let frozen: bool = store
        .conn()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM intake_transfers WHERE batch_id=?1)",
            [batch_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !frozen {
        delta.batch_id = uid();
        delta.created_at = now();
    }
    let raw = if frozen {
        raw.to_string()
    } else {
        serde_json::to_string(&delta).map_err(err)?
    };
    let bytes = if path.to_string_lossy().ends_with(".qbank-upload.json") {
        serde_json::to_vec_pretty(&crate::cloud::encode(&raw)?).map_err(err)?
    } else {
        raw.as_bytes().to_vec()
    };
    exchange::atomic_write(path, &bytes)?;
    store
        .conn()?
        .execute(
            "UPDATE intake_entries SET exported_at=?1 WHERE batch_id=?2",
            params![now(), batch_id],
        )
        .map_err(err)?;
    Ok(delta.question_count)
}

pub fn read_delta(path: &Path) -> Result<(Delta, Vec<Question>)> {
    read_delta_bytes(&exchange::read_file(path)?)
}
fn read_delta_bytes(input: &[u8]) -> Result<(Delta, Vec<Question>)> {
    let bytes = crate::cloud::decode(input)?;
    let delta: Delta =
        serde_json::from_slice(&bytes).map_err(|e| format!("增量包格式无效：{e}"))?;
    if delta.format != "qbank-delta-1"
        || uuid::Uuid::parse_str(&delta.bank_id).is_err()
        || uuid::Uuid::parse_str(&delta.batch_id).is_err()
        || delta.name.trim().is_empty()
        || delta.name.chars().count() > 100
        || delta.question_count == 0
        || delta.question_count > 100_000
    {
        return Err("增量包题库身份、批次或数量无效".into());
    }
    if hash(delta.payload.as_bytes()) != delta.sha256 {
        return Err("增量包校验失败，文件可能不完整".into());
    }
    let mut qs = vec![];
    let mut ids = HashSet::new();
    for line in delta.payload.lines().filter(|s| !s.trim().is_empty()) {
        if line.len() > 1_000_000 {
            return Err("单题内容超过 1 MB".into());
        }
        let q: Question = serde_json::from_str(line).map_err(err)?;
        q.validate(false)?;
        if q.question_id.is_empty() || !ids.insert(q.question_id.clone()) {
            return Err("增量包含缺失或重复的题目 ID".into());
        }
        qs.push(q);
    }
    if qs.len() != delta.question_count {
        return Err("增量包题目数量不一致".into());
    }
    Ok((delta, qs))
}
#[derive(Serialize)]
pub struct Imported {
    pub bank_id: String,
    pub name: String,
    pub added: usize,
    pub skipped: usize,
    pub conflicts: usize,
    pub batch_id: String,
}
pub fn import(store: &Store, path: &Path) -> Result<Imported> {
    let source = exchange::read_file(path)?;
    let (d, qs) = read_delta_bytes(&source)?;
    let mut c = store.conn()?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let existing: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM banks WHERE id=?1)",
            [&d.bank_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !existing {
        tx.execute(
            "INSERT INTO banks VALUES(?1,?2,0,1,?3,'','从增量包建立的题库')",
            params![d.bank_id, d.name, now()],
        )
        .map_err(err)?;
    }
    let b = db::get_bank(&tx, &d.bank_id)?;
    let seen: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM delta_imports WHERE fingerprint=?1 AND bank_id=?2)",
            params![d.sha256, d.bank_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    let mut result = Imported {
        bank_id: d.bank_id.clone(),
        name: b.name.clone(),
        added: 0,
        skipped: 0,
        conflicts: 0,
        batch_id: d.batch_id.clone(),
    };
    if seen {
        result.skipped = qs.len();
        return Ok(result);
    }
    let old = all_questions(&tx, &d.bank_id)?;
    let incoming_ids: HashSet<_> = qs.iter().map(|q| q.question_id.clone()).collect();
    clear_orphaned_uploaded_entries(&tx, &d.bank_id, &incoming_ids)?;
    let mut by_id: HashMap<String, Question> = old
        .iter()
        .map(|(q, _)| (q.question_id.clone(), q.clone()))
        .collect();
    let mut by_content: HashMap<String, Vec<Question>> = HashMap::new();
    for (q, _) in old {
        by_content.entry(identity(&q)).or_default().push(q);
    }
    let total = qs.len();
    let mut accepted = vec![];
    for mut q in qs {
        let key = identity(&q);
        let found = by_content.get(&key);
        if let Some(previous) = by_id.get(&q.question_id) {
            if identity(previous) != key || !same_answer(previous, &q) {
                result.conflicts += 1;
            } else {
                result.skipped += 1;
            }
            continue;
        }
        if let Some(previous) = found {
            if previous.iter().any(|p| !same_answer(p, &q)) {
                result.conflicts += 1;
            } else {
                result.skipped += 1;
            }
            continue;
        }
        q.bank = b.name.clone();
        // 手动导入的题目一律先进入“未核对”，由人工复核后再改为已核对或此答案仅供参考。
        q.status = "unreviewed".into();
        q.prepare();
        accepted.push(q.clone());
        by_id.insert(q.question_id.clone(), q.clone());
        by_content.entry(key).or_default().push(q);
        result.added += 1;
    }
    if !accepted.is_empty() {
        let batch_exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM intake_batches WHERE id=?1)",
                [&d.batch_id],
                |r| r.get(0),
            )
            .map_err(err)?;
        let complete = !batch_exists && accepted.len() == total;
        result.batch_id = if complete {
            d.batch_id.clone()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        add_batch(&tx, &result.batch_id, &d.bank_id)?;
        for q in &accepted {
            add_entry(&tx, &d.bank_id, &result.batch_id, q)?;
        }
        // Preserve exact sender bytes for an intact import and future retries.
        if complete && accepted.iter().all(|q| q.bank == d.name) {
            let raw = String::from_utf8(crate::cloud::decode(&source)?).map_err(err)?;
            tx.execute(
                "INSERT INTO intake_transfers(batch_id,raw) VALUES(?1,?2)",
                params![result.batch_id, raw],
            )
            .map_err(err)?;
        }
    }
    // A conflicting package must remain retryable after the user corrects the bank.
    if result.conflicts == 0 {
        tx.execute(
            "INSERT INTO delta_imports VALUES(?1,?2,?3)",
            params![d.sha256, d.bank_id, now()],
        )
        .map_err(err)?;
    }
    if result.added > 0 {
        db::touch(&tx, &d.bank_id)?;
        db::record_result(&tx, &d.bank_id, Some(&now()), "合并")?;
    }
    tx.commit().map_err(err)?;
    Ok(result)
}
// Preserve local additions during a later full release. A publisher can absorb
// an addition under another UUID; keep its original intake identity and receipt.
pub fn preserve_additions(
    c: &Connection,
    bank_id: &str,
    incoming: &[Question],
) -> Result<Vec<Question>> {
    let incoming_keys: HashMap<_, _> = incoming.iter().map(|q| (identity(q), q)).collect();
    let incoming_ids: HashSet<_> = incoming.iter().map(|q| q.question_id.as_str()).collect();
    let mut kept = vec![];
    let local_ids = local_question_ids(c, bank_id)?;
    for (q, deleted) in all_questions(c, bank_id)? {
        if !local_ids.contains(&q.question_id)
            || deleted
            || incoming_ids.contains(q.question_id.as_str())
        {
            continue;
        }
        if let Some(published) = incoming_keys.get(&identity(&q)) {
            let _ = published; // Original draft and receipt remain under their original identity.
        } else {
            kept.push(q);
        }
    }
    Ok(kept)
}
pub fn local_question_ids(c: &Connection, bank_id: &str) -> Result<HashSet<String>> {
    let mut s = c
        .prepare("SELECT question_id FROM intake_entries WHERE bank_id=?1")
        .map_err(err)?;
    let rows = s.query_map([bank_id], |r| r.get(0)).map_err(err)?;
    rows.collect::<std::result::Result<_, _>>().map_err(err)
}
