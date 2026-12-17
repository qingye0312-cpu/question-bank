use question_bank::{
    db::{self, Query, Store},
    exchange,
    review,
    model::*,
};
use serde_json::json;
use std::io::{Cursor, Read};

#[test]
fn ordered_fts_matches_a_full_scan_with_mixed_terms_filters_and_cursors() {
    let (_dir, store) = setup();
    let banks = [store.create("甲").unwrap(), store.create("乙").unwrap()];
    let mut conn = store.conn().unwrap();
    let tx = conn.transaction().unwrap();
    let mut corpus = Vec::new();
    for i in 0..777 {
        let mut q = sample();
        q.prepare();
        q.stem = format!(
            "中文检索 service{:03} @Component {} {}",
            i % 19,
            if i % 7 == 0 { "Ωξ" } else { "常用" },
            if i % 11 == 0 {
                "连续 短语"
            } else {
                "短语 连续"
            }
        );
        let bank = banks[i % 2].clone();
        db::insert(&tx, &bank, &q).unwrap();
        let row = tx.last_insert_rowid();
        let deleted = i % 17 == 0;
        if deleted {
            tx.execute("UPDATE questions SET deleted=1 WHERE rowid=?1", [row])
                .unwrap();
        }
        corpus.push((row, bank, deleted, q.search_text()));
    }
    tx.commit().unwrap();
    for text in [
        "中",
        "中文",
        "Ωξ @Component",
        "中 service007",
        "罕 @Component",
        "中 不存在",
        "\"连续 短语\"",
        "中文 Ωξ service007",
        "@Component 短语",
        "=不存在",
    ] {
        for bank in ["", banks[0].as_str(), banks[1].as_str()] {
            let terms = db::query_terms(&normalize(text));
            let expected: Vec<_> = corpus
                .iter()
                .filter(|(_, b, d, t)| {
                    !*d && (bank.is_empty() || b == bank) && terms.iter().all(|s| t.contains(s))
                })
                .map(|(row, _, _, _)| *row)
                .collect();
            for loaded in [0, 50, 100] {
                let after_rowid = if loaded == 0 {
                    0
                } else {
                    expected.get(loaded - 1).copied().unwrap_or(i64::MAX)
                };
                let result = store
                    .search(&Query {
                        text: text.into(),
                        bank_id: bank.into(),
                        after_rowid,
                        ..Default::default()
                    })
                    .unwrap();
                assert_eq!(
                    result.items.iter().map(|h| h.rowid).collect::<Vec<_>>(),
                    expected
                        .iter()
                        .copied()
                        .skip(loaded)
                        .take(50)
                        .collect::<Vec<_>>(),
                    "{text} {bank} {after_rowid}"
                );
                assert_eq!(result.has_more, expected.len() > loaded + 50);
            }
        }
    }
}
fn sample() -> Question {
    serde_json::from_str::<Vec<Question>>(include_str!("../resources/examples.json"))
        .unwrap()
        .remove(0)
}
fn setup() -> (tempfile::TempDir, Store) {
    let dir = tempfile::tempdir().unwrap();
    let s = Store::open(dir.path().join("test.sqlite")).unwrap();
    (dir, s)
}
fn find(s: &Store, text: &str) -> Vec<String> {
    s.search(&Query {
        text: text.into(),
        ..Default::default()
    })
    .unwrap()
    .items
    .iter()
    .map(|h| h.question.stem.clone())
    .collect()
}

#[test]
fn migrated_sources_are_complete_and_searchable() {
    let (_dir, s) = setup();
    s.seed().unwrap();
    assert_eq!(s.banks().unwrap()[0].count, 914);
    s.seed().unwrap();
    assert_eq!(s.banks().unwrap()[0].count, 914);
    assert!(!find(&s, "onSaveState").is_empty());
    let qs = s.questions(&s.banks().unwrap()[0].id).unwrap();
    assert!(qs.iter().any(|q| q.external_id == "J-050"));
    assert!(qs.iter().all(|q| q.validate(true).is_ok()));
    for q in &qs {
        let ids: std::collections::HashSet<_> = q.options.iter().map(|o| &o.option_id).collect();
        assert_eq!(
            ids.len(),
            q.options.len(),
            "{} duplicate option ID",
            q.external_id
        )
    }
}

#[test]
fn search_cjk_short_substrings_symbols_and_atomic_edits() {
    let (_dir, s) = setup();
    let b = s.create("测试").unwrap();
    let mut q = sample();
    q.stem = "这是中文检索功能！使用 @Component.foo() 保留符号".into();
    let id = s.save(&b, q.clone()).unwrap();
    for term in [
        "中",
        "中文",
        "文检索",
        "@component.foo()",
        "！",
        "功能 @Component",
        "\"中文检索\"",
        "@",
    ] {
        assert_eq!(find(&s, term).len(), 1, "{term}");
    }
    assert!(find(&s, "不存在").is_empty());
    assert!(find(&s, "中文 @Entry").is_empty());
    q = s.questions(&b).unwrap().remove(0);
    q.stem = "更新后独特内容".into();
    s.save(&b, q.clone()).unwrap();
    assert!(find(&s, "@Component").is_empty());
    assert_eq!(find(&s, "独特").len(), 1);
    assert!(s.save(&b, q).is_err());
    let row = s.search(&Query::default()).unwrap().items[0].rowid;
    s.delete(row).unwrap();
    assert!(find(&s, "独特").is_empty());
    s.reindex().unwrap();
    assert!(find(&s, "独特").is_empty());
    let history = s.history(&b, &id).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0]["reason"], "删除");
    assert_eq!(history[1]["reason"], "编辑");
}

#[test]
fn explanation_is_preserved_but_not_searched_after_edits_reindex_or_package_export() {
    let (dir, s) = setup();
    let b = s.create("搜索范围").unwrap();
    let mut q = sample();
    q.stem = "跨端迁移场景".into();
    q.options[0].content = "手机视频聊天".into();
    q.explanation = "霜 雾露 银河系 解释专用值".into();
    s.save(&b, q).unwrap();
    let assert_scope = |store: &Store| {
        for term in ["霜", "雾露", "银河系", "解释专用值", "天 霜"] {
            assert!(find(store, term).is_empty(), "{term}");
        }
        assert_eq!(find(store, "天").len(), 1);
        assert_eq!(find(store, "视频聊天").len(), 1);
    };
    assert_scope(&s);
    let mut q = s.questions(&b).unwrap().remove(0);
    q.explanation.push_str(" 修改后的解析");
    s.save(&b, q).unwrap();
    s.reindex().unwrap();
    assert_scope(&s);
    assert!(find(&s, "修改后的解析").is_empty());
    let package = dir.path().join("search-scope.qbank.zip");
    exchange::export(&s, &b, &package, "package").unwrap();
    let mut archive = zip::ZipArchive::new(Cursor::new(std::fs::read(package).unwrap())).unwrap();
    let mut payload = String::new();
    archive
        .by_name("questions.jsonl")
        .unwrap()
        .read_to_string(&mut payload)
        .unwrap();
    let exported: Question = serde_json::from_str(payload.lines().next().unwrap()).unwrap();
    assert_eq!(
        exported.explanation,
        s.questions(&b).unwrap()[0].explanation
    );
}

fn put_legacy_index(store: &Store) {
    let c = store.conn().unwrap();
    let mut st = c.prepare("SELECT rowid,data FROM questions").unwrap();
    let rows = st
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
        .unwrap();
    for row in rows {
        let (id, data) = row.unwrap();
        let q: Question = serde_json::from_str(&data).unwrap();
        let text = format!("{}\n{}", q.search_text(), normalize(&q.explanation));
        db::remove_index(&c, id).unwrap();
        c.execute(
            "INSERT INTO search_tri(rowid,text) VALUES(?1,?2)",
            rusqlite::params![id, text],
        )
        .unwrap();
        c.execute(
            "INSERT INTO search_short(rowid,text) VALUES(?1,?2)",
            rusqlite::params![id, short_tokens(&text)],
        )
        .unwrap();
    }
    c.execute_batch("PRAGMA user_version=2;").unwrap();
}

#[test]
fn old_indexes_upgrade_once_without_changing_questions() {
    let (_dir, s) = setup();
    let b = s.create("旧索引").unwrap();
    let mut q = sample();
    q.stem = "保留题干内容".into();
    q.explanation = "霜 雾露 银河系".into();
    s.save(&b, q.clone()).unwrap();
    q.question_id.clear();
    q.stem = "删除题干内容".into();
    s.save(&b, q).unwrap();
    let deleted = s
        .search(&Query {
            text: "删除题干".into(),
            ..Default::default()
        })
        .unwrap()
        .items[0]
        .rowid;
    s.delete(deleted).unwrap();
    put_legacy_index(&s);
    assert_eq!(find(&s, "银河系").len(), 1);
    let stored_rows = |store: &Store| {
        store
            .conn()
            .unwrap()
            .prepare("SELECT data,deleted FROM questions ORDER BY rowid")
            .unwrap()
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap()
    };
    let before = stored_rows(&s);
    let version = s.bank(&b).unwrap().version;
    for _ in 0..2 {
        let upgraded = Store::open(&s.path).unwrap();
        assert_eq!(
            upgraded
                .conn()
                .unwrap()
                .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            4
        );
        for text in ["霜", "雾露", "银河系"] {
            assert!(upgraded
                .search(&Query {
                    text: text.into(),
                    ..Default::default()
                })
                .unwrap()
                .items
                .is_empty());
        }
        assert_eq!(
            upgraded
                .search(&Query {
                    text: "题干内容".into(),
                    ..Default::default()
                })
                .unwrap()
                .items
                .len(),
            1
        );
        assert_eq!(stored_rows(&upgraded), before);
        assert_eq!(upgraded.bank(&b).unwrap().version, version);
    }
}

#[test]
fn failed_index_upgrade_rolls_back_both_indexes_and_version_marker() {
    let (_dir, s) = setup();
    let b = s.create("迁移失败恢复").unwrap();
    let mut q = sample();
    q.explanation = "霜 银河系".into();
    s.save(&b, q).unwrap();
    put_legacy_index(&s);
    let c = s.conn().unwrap();
    let original: String = c
        .query_row("SELECT data FROM questions", [], |r| r.get(0))
        .unwrap();
    c.execute("UPDATE questions SET data='invalid json'", [])
        .unwrap();
    assert!(Store::open(&s.path).is_err());
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM search_tri WHERE search_tri MATCH ?",
            ["银河系"],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM search_short WHERE search_short MATCH ?",
            [short_query("霜")],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    c.execute("UPDATE questions SET data=?", [original])
        .unwrap();
    let upgraded = Store::open(&s.path).unwrap();
    assert!(find(&upgraded, "银河系").is_empty());
}

#[test]
fn offline_package_export_preserves_bank_identity_and_questions() {
    let (dir, store) = setup();
    let bank = store.create("离线发布").unwrap();
    store.save(&bank, sample()).unwrap();
    let path = dir.path().join("release.qbank.zip");
    assert_eq!(
        exchange::export(&store, &bank, &path, "package").unwrap(),
        1
    );
    let mut archive = zip::ZipArchive::new(Cursor::new(std::fs::read(path).unwrap())).unwrap();
    let mut manifest = String::new();
    archive
        .by_name("manifest.json")
        .unwrap()
        .read_to_string(&mut manifest)
        .unwrap();
    let manifest: serde_json::Value = serde_json::from_str(&manifest).unwrap();
    assert_eq!(manifest["bank_id"], bank);
    assert_eq!(manifest["question_count"], 1);
    let mut payload = String::new();
    archive
        .by_name("questions.jsonl")
        .unwrap()
        .read_to_string(&mut payload)
        .unwrap();
    let exported: Question = serde_json::from_str(payload.lines().next().unwrap()).unwrap();
    assert_eq!(exported.stem, store.questions(&bank).unwrap()[0].stem);
}

#[test]
fn supported_exports_write_package_jsonl_and_print_formats() {
    let (dir, store) = setup();
    let bank = store.create("导出格式").unwrap();
    store.save(&bank, sample()).unwrap();
    for format in [
        "package",
        "json",
        "jsonl",
        "docx",
        "xlsx",
        "docx-study",
        "docx-exam",
        "docx-answers",
    ] {
        let path = dir.path().join(format!("export-{format}"));
        assert_eq!(
            exchange::export(&store, &bank, &path, format).unwrap(),
            1,
            "{format}"
        );
        assert!(!std::fs::read(path).unwrap().is_empty(), "{format}");
    }
    let json_path = dir.path().join("export-json");
    let value: serde_json::Value = serde_json::from_slice(&std::fs::read(json_path).unwrap()).unwrap();
    assert!(value.is_array(), "json export must be an array");
}

#[test]
fn invalid_answer_types_are_rejected() {
    let mut q = sample();
    q.answer = json!(["Z"]);
    assert!(q.validate(false).is_err());
    q.answer = json!("B");
    assert!(q.validate(false).is_err());
}

#[test]
fn cursor_continuation_and_filtering_do_not_drop_records() {
    let (_dir, s) = setup();
    let b = s.create("连续读取").unwrap();
    let mut c = s.conn().unwrap();
    let tx = c.transaction().unwrap();
    for i in 0..123 {
        let mut q = sample();
        q.prepare();
        q.stem = format!("连续读取数据 {i}");
        db::insert(&tx, &b, &q).unwrap();
    }
    tx.commit().unwrap();
    let mut ids = std::collections::HashSet::new();
    let mut after_rowid = 0;
    for batch in 0..3 {
        let result = s
            .search(&Query {
                text: "连续读取".into(),
                bank_id: b.clone(),
                kind: "single".into(),
                after_rowid,
                ..Default::default()
            })
            .unwrap();
        after_rowid = result.items.last().unwrap().rowid;
        for h in result.items {
            assert!(ids.insert(h.rowid));
        }
        assert_eq!(result.has_more, batch < 2);
    }
    assert_eq!(ids.len(), 123);
    assert!(s
        .search(&Query {
            kind: "multiple".into(),
            ..Default::default()
        })
        .unwrap()
        .items
        .is_empty());
}

#[test]
fn migrated_bank_exports_all_supported_formats_without_losing_uncertain_answers() {
    let (dir, store) = setup();
    store.seed().unwrap();
    let bank = store.banks().unwrap()[0].id.clone();
    let original = store.questions(&bank).unwrap();
    assert_eq!(original.iter().filter(|q| q.answer.is_null()).count(), 3);
    for format in ["package", "jsonl", "docx", "xlsx"] {
        let path = dir.path().join(format!("seed.{format}"));
        assert_eq!(
            exchange::export(&store, &bank, &path, format).unwrap(),
            original.len()
        );
        assert!(!std::fs::read(path).unwrap().is_empty(), "{format}");
    }
}

#[test]
fn review_export_keeps_only_unverified_questions() {
    let (dir, store) = setup();
    let bank = store.create("待审核导出").unwrap();
    let mut verified = sample();
    verified.question_id = uid();
    verified.stem = "已核对题目".into();
    verified.status = "verified".into();
    store.save(&bank, verified).unwrap();
    let mut pending = sample();
    pending.question_id = uid();
    pending.stem = "待审核题目".into();
    pending.status = "needs_review".into();
    pending.issues = vec!["测试待审核".into()];
    store.save(&bank, pending).unwrap();
    let path = dir.path().join("review.json");
    assert_eq!(
        exchange::export_review_questions(&store, &[bank.clone()], &path).unwrap(),
        1
    );
    let value: serde_json::Value =
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let rows = value.as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["status"], "needs_review");
    assert_eq!(rows[0]["stem"], "待审核题目");
}

#[test]
fn unverified_search_filter_keeps_unreviewed_and_needs_review() {
    let (_dir, store) = setup();
    let bank = store.create("状态过滤").unwrap();
    for (stem, status) in [
        ("未核对题", "unreviewed"),
        ("此答案仅供参考题", "needs_review"),
        ("已核对题", "verified"),
    ] {
        let mut q = sample();
        q.question_id = uid();
        q.stem = stem.into();
        q.status = status.into();
        if status == "needs_review" { q.issues = vec!["待人工审验".into()]; }
        store.save(&bank, q).unwrap();
    }
    let hits = store.search(&db::Query { bank_id: bank, status: "unverified".into(), ..Default::default() }).unwrap();
    assert_eq!(hits.items.len(), 2);
    assert!(hits.items.iter().all(|hit| hit.question.status != "verified"));
}

#[test]
fn review_staging_updates_the_local_cache_and_holds_until_upload() {
    let (_dir, store) = setup();
    let bank = store.create("审题待上传测试").unwrap();
    let mut q = sample();
    q.question_id = uid();
    q.stem = "待人工审题的题目".into();
    q.status = "needs_review".into();
    q.issues = vec!["需要官方资料核验".into()];
    q.explanation = "解析：测试。\n\n复核状态：需人工审验。".into();
    let original_base = q.base_revision;
    let qid = q.question_id.clone();
    store.save(&bank, q).unwrap();
    store.conn().unwrap().execute("UPDATE banks SET read_only=1 WHERE id=?1", [&bank]).unwrap();
    let ref_url = "https://example.com/official-spec";
    let count = review::stage_review(&store, &bank, &qid, "needs_review", Some(ref_url), Some("官方规范"), Some("人工审题测试")).unwrap();
    assert_eq!(count, 1);
    let pending = review::pending_reviews(&store, &bank).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].expected_base_revision, original_base);
    assert_eq!(pending[0].question.status, "needs_review");
    assert!(pending[0].question.explanation.contains(ref_url));
    assert_eq!(pending[0].note, "人工审题测试");
    let unverified = store.search(&Query { bank_id: bank.clone(), status: "unverified".into(), ..Default::default() }).unwrap();
    assert!(unverified.items.is_empty(), "待上传题目不应继续留在未审核列表");
    let staged = store.search(&Query { bank_id: bank.clone(), status: "pending_review".into(), ..Default::default() }).unwrap();
    assert_eq!(staged.items.len(), 1);
    assert_eq!(staged.items[0].question.question_id, qid);
    assert!(staged.items[0].question.explanation.contains("复核状态：需人工审验。"));

    review::stage_review(&store, &bank, &qid, "verified", None, None, Some("人工审题测试")).unwrap();
    let pending = review::pending_reviews(&store, &bank).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].expected_base_revision, original_base);
    assert_eq!(pending[0].question.status, "verified");
    assert!(pending[0].question.issues.is_empty());
    assert!(pending[0].question.explanation.contains("复核状态：已核对。"));
    assert_eq!(pending[0].question.base_revision, original_base + 2);

    let discarded = review::discard_pending(&store, &bank).unwrap();
    assert_eq!(discarded, 1);
    assert_eq!(review::pending_count(&store, &bank).unwrap(), 0);
    let restored = store.search(&Query { bank_id: bank, status: "unverified".into(), ..Default::default() }).unwrap();
    assert_eq!(restored.items.len(), 1);
    assert_eq!(restored.items[0].question.status, "needs_review");
    assert_eq!(restored.items[0].question.base_revision, original_base);
}

#[test]
fn review_delete_staging_hides_the_question_and_can_be_cancelled() {
    let (_dir, store) = setup();
    let bank = store.create("审题删除测试").unwrap();
    let mut q = sample();
    q.question_id = uid();
    q.stem = "拟删除的题目".into();
    let qid = q.question_id.clone();
    store.save(&bank, q).unwrap();
    store.conn().unwrap().execute("UPDATE banks SET read_only=1 WHERE id=?1", [&bank]).unwrap();
    assert_eq!(review::stage_delete(&store, &bank, &qid, Some("重复题")).unwrap(), 1);
    let pending = review::pending_reviews(&store, &bank).unwrap();
    assert_eq!(pending.len(), 1);
    assert!(pending[0].delete_requested);
    let all = store.search(&Query { bank_id: bank.clone(), ..Default::default() }).unwrap();
    assert!(all.items.is_empty(), "待删除题目不应继续出现在普通题目列表中");
    let staged = store.search(&Query { bank_id: bank.clone(), status: "pending_review".into(), ..Default::default() }).unwrap();
    assert_eq!(staged.items.len(), 1);
    review::cancel_pending_delete(&store, &bank, &qid).unwrap();
    assert_eq!(review::pending_count(&store, &bank).unwrap(), 0);
    let restored = store.search(&Query { bank_id: bank.clone(), ..Default::default() }).unwrap();
    assert_eq!(restored.items.len(), 1);
    review::stage_delete(&store, &bank, &qid, None).unwrap();
    review::discard_pending(&store, &bank).unwrap();
    let restored = store.search(&Query { bank_id: bank, ..Default::default() }).unwrap();
    assert_eq!(restored.items.len(), 1);
}
