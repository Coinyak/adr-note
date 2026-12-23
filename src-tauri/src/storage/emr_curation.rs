//! 평가자가 고른 원문 제외·포함 상태.

use super::emr_store::ensure_schema;
use crate::clinical::emr_index::{EmrCurationState, EmrIndexDocument};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, VecDeque};

/// 예전 버전이 단어로 추측해 숨긴 문단을 되살린다. 평가자가 직접 제외한 문단은 그대로 둔다.
pub(super) fn restore_auto_folded(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "UPDATE emr_curation_state SET pool = 'active', reason_code = 'ACTIVE', reason_label = '핵심 임상 기록'
         WHERE pool = 'folded' AND promoted_by = 'auto'",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 다시 인덱싱한 문서에 평가자가 고른 제외·포함을 이어받는다.
///
/// 원문이 바뀌면 문단 번호가 밀리므로 번호가 아니라 문단 내용으로 찾는다. 같은 내용이 반복되면 나온 순서로 맞추고,
/// 내용이 바뀐 문단에는 이어받지 않는다. 앱의 `keepUserChoices`와 같은 기준이다.
pub(super) fn keep_user_choices(conn: &Connection, doc: &mut EmrIndexDocument) -> Result<(), String> {
    let mut stmt = conn
        .prepare(
            "SELECT emr_spans.raw_excerpt, choice.pool, choice.reason_code, choice.reason_label, choice.promoted_by, choice.updated_at
             FROM emr_spans
             LEFT JOIN emr_curation_state AS choice ON choice.source_id = emr_spans.source_id
               AND choice.span_id = emr_spans.span_id AND choice.promoted_by <> 'auto'
             WHERE emr_spans.source_id = (
               SELECT source_id FROM emr_sources WHERE case_id = ?1 ORDER BY indexed_at DESC, rowid DESC LIMIT 1)
             ORDER BY emr_spans.seq",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![doc.source.case_id], |row| {
            let choice = match row.get::<_, Option<String>>(1)? {
                Some(pool) => Some(EmrCurationState {
                    case_id: String::new(),
                    source_id: String::new(),
                    span_id: String::new(),
                    pool,
                    reason_code: row.get(2)?,
                    reason_label: row.get(3)?,
                    promoted_by: row.get(4)?,
                    updated_at: row.get(5)?,
                }),
                None => None,
            };
            Ok((row.get::<_, String>(0)?, choice))
        })
        .map_err(|e| e.to_string())?;
    let mut previous: HashMap<String, VecDeque<Option<EmrCurationState>>> = HashMap::new();
    for row in rows {
        let (text, choice) = row.map_err(|e| e.to_string())?;
        previous.entry(text.trim().to_string()).or_default().push_back(choice);
    }
    for (span, item) in doc.spans.iter().zip(doc.curation.iter_mut()) {
        let choice = previous.get_mut(span.raw_excerpt.trim()).and_then(VecDeque::pop_front).flatten();
        if let Some(choice) = choice {
            *item = EmrCurationState {
                case_id: item.case_id.clone(),
                source_id: item.source_id.clone(),
                span_id: item.span_id.clone(),
                ..choice
            };
        }
    }
    let count = |pool: &str| doc.curation.iter().filter(|item| item.pool == pool).count();
    let (active, flagged, folded) = (count("active"), count("flagged"), count("folded"));
    doc.stats.active_count = active;
    doc.stats.flagged_count = flagged;
    doc.stats.folded_count = folded;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn update_span_pool(
    conn: &Connection,
    case_id: &str,
    source_id: &str,
    span_id: &str,
    pool: &str,
    reason_code: &str,
    reason_label: &str,
    promoted_by: &str,
) -> Result<(), String> {
    ensure_schema(conn)?;
    if !matches!(pool, "active" | "flagged" | "folded") {
        return Err(format!("허용되지 않은 원문 풀입니다: {pool}"));
    }
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM emr_spans WHERE case_id = ?1 AND source_id = ?2 AND span_id = ?3",
            params![case_id, source_id, span_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if exists.is_none() {
        return Err("해당 원문 스팬을 찾을 수 없습니다.".into());
    }
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO emr_curation_state
            (case_id, source_id, span_id, pool, reason_code, reason_label, promoted_by, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(case_id, source_id, span_id) DO UPDATE SET
            pool=excluded.pool, reason_code=excluded.reason_code, reason_label=excluded.reason_label,
            promoted_by=excluded.promoted_by, updated_at=excluded.updated_at",
        params![case_id, source_id, span_id, pool, reason_code, reason_label, promoted_by, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::emr_store::{load_emr_index, persist_emr_index, search_emr_spans};
    use super::*;
    use crate::clinical::emr_index::index_emr;

    #[test]
    fn restores_paragraphs_hidden_by_older_versions_but_keeps_user_exclusions() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        let raw = "2026-12-04 간호기록 작성과: 간호부\nBP 120/80. 전신 발진 발생함.\n\n2026-12-05 간호기록 작성과: 간호부\n상태 안정적임.\n";
        let mut doc = index_emr(raw, "case_hidden", Some("src_hidden"), None, None);
        persist_emr_index(&conn, &mut doc).expect("persist");
        let ids: Vec<String> = doc.spans.iter().map(|span| span.span_id.clone()).collect();
        assert!(ids.len() >= 2);
        update_span_pool(&conn, "case_hidden", "src_hidden", &ids[0], "folded", "NORMAL_VITAL", "정상 반복 활력징후", "auto").expect("old auto fold");
        update_span_pool(&conn, "case_hidden", "src_hidden", &ids[1], "folded", "USER_FOLD", "사용자 접기", "user").expect("user fold");
        ensure_schema(&conn).expect("reopen");
        let loaded = load_emr_index(&conn, "case_hidden").expect("load").expect("document");
        let pool_of = |id: &str| loaded.curation.iter().find(|item| item.span_id == id).map(|item| item.pool.clone());
        assert_eq!(pool_of(&ids[0]).as_deref(), Some("active"));
        assert_eq!(pool_of(&ids[1]).as_deref(), Some("folded"));
    }

    #[test]
    fn reindexing_keeps_user_exclusions_on_the_same_paragraph() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        let other = "2026-12-01 외래경과 작성과: 정형외과\n무릎 물리치료 시행함.\n\n";
        let drug = "2026-12-04 간호기록 작성과: 간호부\n합성정 10mg 복용 후 전신 발진 발생함.\n\n";
        let added = "2026-11-20 외래경과 작성과: 내과\n정기 방문.\n\n";
        let mut before = index_emr(&format!("{other}{drug}"), "case_shift", Some("src_a"), None, None);
        persist_emr_index(&conn, &mut before).expect("persist");
        let excluded = before.spans.iter().find(|span| span.raw_excerpt.contains("물리치료")).expect("span");
        update_span_pool(&conn, "case_shift", "src_a", &excluded.span_id, "folded", "USER_FOLD", "사용자 접기", "user").expect("fold");
        for source_id in ["src_a", "src_b"] {
            let mut after = index_emr(&format!("{added}{other}{drug}"), "case_shift", Some(source_id), None, None);
            persist_emr_index(&conn, &mut after).expect("reindex");
            let stored = load_emr_index(&conn, "case_shift").expect("load").expect("document");
            for doc in [&after, &stored] {
                let hidden: Vec<&str> = doc.spans.iter().zip(&doc.curation).filter(|(_, item)| item.pool == "folded").map(|(span, _)| span.raw_excerpt.trim()).collect();
                assert_eq!(hidden, vec![other.trim()], "{source_id}");
                assert_eq!(doc.stats.folded_count, 1);
            }
            let found = |pool| search_emr_spans(&conn, "case_shift", "물리치료", pool, 5).expect("search").len();
            assert_eq!((found(None), found(Some("included"))), (1, 0));
            assert_eq!(search_emr_spans(&conn, "case_shift", "발진", Some("included"), 1).expect("search").len(), 1);
        }
    }
}
