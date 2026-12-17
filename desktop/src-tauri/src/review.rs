//! Local staging for the highest-permission review portal.
//! Review changes stay in the local cache until the reviewer explicitly uploads the batch.
use crate::db::{self, Store};
use crate::model::{err, now, Question, Result};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

#[derive(Serialize)]
pub struct PendingReview {
    pub bank_id: String,
    pub question_id: String,
    pub question: Question,
    pub note: String,
    pub created_at: String,
    pub expected_base_revision: u64,
    pub delete_requested: bool,
}

pub fn initialize(c: &Connection) -> Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS review_pending(bank_id TEXT NOT NULL,question_id TEXT NOT NULL,original TEXT NOT NULL,note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,delete_requested INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(bank_id,question_id));",
    )
    .map_err(err)?;
    let mut st = c.prepare("PRAGMA table_info(review_pending)").map_err(err)?;
    let mut has_delete = false;
    let rows = st.query_map([], |r| r.get::<_, String>(1)).map_err(err)?;
    for row in rows {
        if row.map_err(err)? == "delete_requested" {
            has_delete = true;
        }
    }
    drop(st);
    if !has_delete {
        c.execute_batch("ALTER TABLE review_pending ADD COLUMN delete_requested INTEGER NOT NULL DEFAULT 0;")
            .map_err(err)?;
    }
    Ok(())
}

fn status_line(status: &str) -> Result<&'static str> {
    match status {
        "verified" => Ok("复核状态：已核对。"),
        "needs_review" => Ok("复核状态：需人工审验。"),
        "unreviewed" => Ok("复核状态：未核对。"),
        _ => Err("审核状态无效".into()),
    }
}

fn normalized_title(title: Option<&str>) -> String {
    let collapsed = title
        .unwrap_or("")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed.chars().take(120).collect()
}

fn valid_reference_url(url: &str) -> bool {
    url.chars().count() <= 2000
        && !url.chars().any(char::is_whitespace)
        && (url.starts_with("http://") || url.starts_with("https://"))
}

pub fn stage_review(
    store: &Store,
    bank_id: &str,
    question_id: &str,
    status: &str,
    reference_url: Option<&str>,
    reference_title: Option<&str>,
    note: Option<&str>,
) -> Result<usize> {
    let line = status_line(status)?;
    let note_text = note.unwrap_or("").trim();
    if note_text.chars().count() > 500 {
        return Err("审核备注不能超过 500 字".into());
    }
    let bank = store.bank(bank_id)?;
    if !bank.read_only {
        return Err("仅云端题库可以进入审题待上传".into());
    }
    let mut c = store.conn()?;
    let tx = c.transaction().map_err(err)?;
    let row: Option<(i64, String)> = tx
        .query_row(
            "SELECT rowid,data FROM questions WHERE bank_id=?1 AND id=?2 AND deleted=0",
            params![bank_id, question_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let (rowid, data) = row.ok_or_else(|| "题目不存在或已删除".to_string())?;
    let mut q: Question = serde_json::from_str(&data).map_err(err)?;
    let original = q.clone();
    let mut explanation = q.explanation.clone();
    let marker = Regex::new(r"(?m)^\s*复核状态\s*[：:][^\n]*").map_err(err)?;
    if marker.is_match(&explanation) {
        explanation = marker.replace_all(&explanation, line).into_owned();
    }
    let url = reference_url.map(str::trim).filter(|value| !value.is_empty());
    if let Some(url) = url {
        if !valid_reference_url(url) {
            return Err("引用网页必须是 http/https 链接".into());
        }
        if !explanation.contains(url) {
            let title = normalized_title(reference_title);
            let reference = if title.is_empty() {
                url.to_string()
            } else {
                format!("{title}：{url}")
            };
            let prefix = explanation.trim_end();
            explanation = if prefix.is_empty() {
                format!("官方核对依据：\n{reference}")
            } else {
                format!("{prefix}\n\n官方核对依据：\n{reference}")
            };
        }
    }
    let issues = if status == "verified" {
        Vec::new()
    } else {
        q.issues.clone()
    };
    let changed = q.status != status || q.explanation != explanation || q.issues != issues;
    if changed {
        q.status = status.to_string();
        q.explanation = explanation;
        q.issues = issues;
        q.base_revision = q.base_revision.saturating_add(1);
        q.updated_at = Some(now());
        q.validate(true)?;
        db::remove_index(&tx, rowid)?;
        let data = serde_json::to_string(&q).map_err(err)?;
        tx.execute(
            "UPDATE questions SET kind=?1,status=?2,external_id=?3,data=?4 WHERE rowid=?5",
            params![q.kind, q.status, q.external_id, data, rowid],
        )
        .map_err(err)?;
        db::index(&tx, rowid, &q)?;
    }
    let existing: Option<String> = tx
        .query_row(
            "SELECT note FROM review_pending WHERE bank_id=?1 AND question_id=?2",
            params![bank_id, question_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    match existing {
        Some(old) => {
            let next_note = if note_text.is_empty() { old } else { note_text.to_string() };
            tx.execute(
                "UPDATE review_pending SET note=?1, delete_requested=0 WHERE bank_id=?2 AND question_id=?3",
                params![next_note, bank_id, question_id],
            )
            .map_err(err)?;
        }
        None => {
            if !changed {
                return Err("没有可审核的变化".into());
            }
            let original_json = serde_json::to_string(&original).map_err(err)?;
            tx.execute(
                "INSERT INTO review_pending(bank_id,question_id,original,note,created_at,delete_requested) VALUES(?1,?2,?3,?4,?5,0)",
                params![bank_id, question_id, original_json, note_text, now()],
            )
            .map_err(err)?;
        }
    }
    let count: i64 = tx
        .query_row(
            "SELECT count(*) FROM review_pending p JOIN questions q ON q.bank_id=p.bank_id AND q.id=p.question_id WHERE p.bank_id=?1 AND q.deleted=0",
            [bank_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(count as usize)
}

pub fn pending_reviews(store: &Store, bank_id: &str) -> Result<Vec<PendingReview>> {
    let c = store.conn()?;
    let mut st = c
        .prepare(
            "SELECT p.question_id,p.note,p.created_at,p.original,q.data,p.delete_requested FROM review_pending p JOIN questions q ON q.bank_id=p.bank_id AND q.id=p.question_id WHERE p.bank_id=?1 AND q.deleted=0 ORDER BY p.created_at,p.question_id",
        )
        .map_err(err)?;
    let rows = st
        .query_map([bank_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, bool>(5)?,
            ))
        })
        .map_err(err)?;
    let mut out = Vec::new();
    for row in rows {
        let (question_id, note, created_at, original, data, delete_requested) = row.map_err(err)?;
        let original: Question = serde_json::from_str(&original).map_err(err)?;
        let question: Question = serde_json::from_str(&data).map_err(err)?;
        out.push(PendingReview {
            bank_id: bank_id.to_string(),
            question_id,
            question,
            note,
            created_at,
            expected_base_revision: original.base_revision,
            delete_requested,
        });
    }
    Ok(out)
}

pub fn pending_count(store: &Store, bank_id: &str) -> Result<usize> {
    let c = store.conn()?;
    let count: i64 = c
        .query_row(
            "SELECT count(*) FROM review_pending p JOIN questions q ON q.bank_id=p.bank_id AND q.id=p.question_id WHERE p.bank_id=?1 AND q.deleted=0",
            [bank_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    Ok(count as usize)
}

pub fn stage_delete(store: &Store, bank_id: &str, question_id: &str, note: Option<&str>) -> Result<usize> {
    let note_text = note.unwrap_or("").trim();
    if note_text.chars().count() > 500 {
        return Err("审核备注不能超过 500 字".into());
    }
    let bank = store.bank(bank_id)?;
    if !bank.read_only {
        return Err("仅云端题库可以进入审题待上传".into());
    }
    let mut c = store.conn()?;
    let tx = c.transaction().map_err(err)?;
    let data: Option<String> = tx
        .query_row(
            "SELECT data FROM questions WHERE bank_id=?1 AND id=?2 AND deleted=0",
            params![bank_id, question_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let Some(data) = data else {
        return Err("题目不存在或已删除".into());
    };
    let existing: Option<String> = tx
        .query_row(
            "SELECT note FROM review_pending WHERE bank_id=?1 AND question_id=?2",
            params![bank_id, question_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    match existing {
        Some(old) => {
            let next_note = if note_text.is_empty() { old } else { note_text.to_string() };
            tx.execute(
                "UPDATE review_pending SET note=?1, delete_requested=1 WHERE bank_id=?2 AND question_id=?3",
                params![next_note, bank_id, question_id],
            )
            .map_err(err)?;
        }
        None => {
            tx.execute(
                "INSERT INTO review_pending(bank_id,question_id,original,note,created_at,delete_requested) VALUES(?1,?2,?3,?4,?5,1)",
                params![bank_id, question_id, data, note_text, now()],
            )
            .map_err(err)?;
        }
    }
    let count: i64 = tx
        .query_row(
            "SELECT count(*) FROM review_pending p JOIN questions q ON q.bank_id=p.bank_id AND q.id=p.question_id WHERE p.bank_id=?1 AND q.deleted=0",
            [bank_id],
            |r| r.get(0),
        )
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(count as usize)
}

pub fn cancel_pending_delete(store: &Store, bank_id: &str, question_id: &str) -> Result<()> {
    let mut c = store.conn()?;
    let tx = c.transaction().map_err(err)?;
    let pair: Option<(String, String)> = tx
        .query_row(
            "SELECT p.original,q.data FROM review_pending p JOIN questions q ON q.bank_id=p.bank_id AND q.id=p.question_id WHERE p.bank_id=?1 AND p.question_id=?2 AND q.deleted=0",
            params![bank_id, question_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let Some((original, current)) = pair else {
        return Err("没有待取消的删除".into());
    };
    let original: Question = serde_json::from_str(&original).map_err(err)?;
    let current: Question = serde_json::from_str(&current).map_err(err)?;
    if serde_json::to_string(&original).map_err(err)? == serde_json::to_string(&current).map_err(err)? {
        tx.execute(
            "DELETE FROM review_pending WHERE bank_id=?1 AND question_id=?2",
            params![bank_id, question_id],
        )
        .map_err(err)?;
    } else {
        tx.execute(
            "UPDATE review_pending SET delete_requested=0 WHERE bank_id=?1 AND question_id=?2",
            params![bank_id, question_id],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(())
}

pub fn clear_pending(store: &Store, bank_id: &str) -> Result<usize> {
    let c = store.conn()?;
    let count = c
        .execute("DELETE FROM review_pending WHERE bank_id=?1", [bank_id])
        .map_err(err)?;
    Ok(count)
}

pub fn discard_pending(store: &Store, bank_id: &str) -> Result<usize> {
    let mut c = store.conn()?;
    let tx = c.transaction().map_err(err)?;
    let mut st = tx
        .prepare(
            "SELECT p.question_id,p.original FROM review_pending p JOIN questions q ON q.bank_id=p.bank_id AND q.id=p.question_id WHERE p.bank_id=?1 AND q.deleted=0",
        )
        .map_err(err)?;
    let rows = st
        .query_map([bank_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?;
    let mut pending = Vec::new();
    for row in rows {
        pending.push(row.map_err(err)?);
    }
    drop(st);
    let mut count = 0usize;
    for (question_id, original) in pending {
        let row: Option<i64> = tx
            .query_row(
                "SELECT rowid FROM questions WHERE bank_id=?1 AND id=?2 AND deleted=0",
                params![bank_id, question_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let Some(rowid) = row else { continue };
        let q: Question = serde_json::from_str(&original).map_err(err)?;
        q.validate(true)?;
        db::remove_index(&tx, rowid)?;
        let data = serde_json::to_string(&q).map_err(err)?;
        tx.execute(
            "UPDATE questions SET kind=?1,status=?2,external_id=?3,data=?4 WHERE rowid=?5",
            params![q.kind, q.status, q.external_id, data, rowid],
        )
        .map_err(err)?;
        db::index(&tx, rowid, &q)?;
        tx.execute(
            "DELETE FROM review_pending WHERE bank_id=?1 AND question_id=?2",
            params![bank_id, question_id],
        )
        .map_err(err)?;
        count += 1;
    }
    tx.commit().map_err(err)?;
    Ok(count)
}
