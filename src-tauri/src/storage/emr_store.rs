use crate::clinical::emr_index::{
    segmenter::build_page_index, EmrIndexDocument, EmrIndexStats, EmrPageIndexNode,
    EmrSourceRecord, EmrSpan, EmrSpanAnnotation,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;

const EMR_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS emr_sources (
    source_id     TEXT PRIMARY KEY,
    case_id       TEXT NOT NULL,
    raw_text      TEXT NOT NULL,
    char_len      INTEGER NOT NULL,
    doc_count     INTEGER NOT NULL,
    span_count    INTEGER NOT NULL,
    indexed_at    TEXT NOT NULL,
    parser_ver    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emr_sources_case ON emr_sources(case_id);

CREATE TABLE IF NOT EXISTS emr_spans (
    span_id       TEXT NOT NULL,
    source_id     TEXT NOT NULL,
    case_id       TEXT NOT NULL,
    seq           INTEGER NOT NULL,
    parent_id     TEXT,
    node_level    INTEGER NOT NULL,
    doc_type      TEXT NOT NULL,
    event_date    TEXT,
    event_time    TEXT,
    dept          TEXT,
    section_kind  TEXT NOT NULL,
    char_start    INTEGER NOT NULL,
    char_end      INTEGER NOT NULL,
    line_start    INTEGER NOT NULL,
    line_end      INTEGER NOT NULL,
    raw_excerpt   TEXT NOT NULL,
    PRIMARY KEY (source_id, span_id)
);
CREATE INDEX IF NOT EXISTS idx_emr_spans_case_date ON emr_spans(case_id, event_date, seq);

CREATE TABLE IF NOT EXISTS emr_span_annotations (
    source_id     TEXT NOT NULL,
    span_id       TEXT NOT NULL,
    polarity      TEXT NOT NULL,
    temporality   TEXT NOT NULL,
    admin_status  TEXT,
    experiencer   TEXT NOT NULL,
    entities_json TEXT NOT NULL,
    risk_signals  TEXT NOT NULL,
    PRIMARY KEY (source_id, span_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS emr_spans_fts USING fts5(
    source_id UNINDEXED,
    span_id   UNINDEXED,
    case_id   UNINDEXED,
    dept,
    section_kind,
    raw_excerpt,
    tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS emr_curation_state (
    case_id       TEXT NOT NULL,
    source_id     TEXT NOT NULL,
    span_id       TEXT NOT NULL,
    pool          TEXT NOT NULL,
    reason_code   TEXT NOT NULL,
    reason_label  TEXT NOT NULL,
    promoted_by   TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (case_id, source_id, span_id)
);
";

/// 기존 cases/meddra 스키마에 EMR 원문 5개 테이블을 추가한다.
pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(EMR_SCHEMA_SQL).map_err(|e| e.to_string())
}

pub fn persist_emr_index(conn: &Connection, doc: &EmrIndexDocument) -> Result<(), String> {
    ensure_schema(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let existing_curation: HashMap<String, (String, String, String, String, String)> = {
        let mut stmt = tx
            .prepare("SELECT span_id, pool, reason_code, reason_label, promoted_by, updated_at FROM emr_curation_state WHERE source_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![doc.source.source_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    (
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                    ),
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut map = HashMap::new();
        for row in rows {
            let (span_id, value) = row.map_err(|e| e.to_string())?;
            map.insert(span_id, value);
        }
        map
    };
    tx.execute(
        "INSERT INTO emr_sources (source_id, case_id, raw_text, char_len, doc_count, span_count, indexed_at, parser_ver)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(source_id) DO UPDATE SET
           case_id=excluded.case_id, raw_text=excluded.raw_text, char_len=excluded.char_len,
           doc_count=excluded.doc_count, span_count=excluded.span_count,
           indexed_at=excluded.indexed_at, parser_ver=excluded.parser_ver",
        params![
            doc.source.source_id,
            doc.source.case_id,
            doc.source.raw_text,
            doc.source.char_len as i64,
            doc.source.doc_count as i64,
            doc.source.span_count as i64,
            doc.source.indexed_at,
            doc.source.parser_ver,
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM emr_spans WHERE source_id = ?1", params![doc.source.source_id])
        .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM emr_span_annotations WHERE source_id = ?1",
        params![doc.source.source_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM emr_spans_fts WHERE source_id = ?1", params![doc.source.source_id])
        .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM emr_curation_state WHERE source_id = ?1",
        params![doc.source.source_id],
    )
    .map_err(|e| e.to_string())?;
    for span in &doc.spans {
        tx.execute(
            "INSERT INTO emr_spans (span_id, source_id, case_id, seq, parent_id, node_level, doc_type,
                event_date, event_time, dept, section_kind, char_start, char_end, line_start, line_end, raw_excerpt)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                span.span_id,
                span.source_id,
                span.case_id,
                span.seq as i64,
                span.parent_id,
                i64::from(span.node_level),
                span.doc_type,
                span.event_date,
                span.event_time,
                span.dept,
                span.section_kind,
                span.char_start as i64,
                span.char_end as i64,
                span.line_start as i64,
                span.line_end as i64,
                span.raw_excerpt,
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO emr_spans_fts (source_id, span_id, case_id, dept, section_kind, raw_excerpt)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                span.source_id,
                span.span_id,
                span.case_id,
                span.dept,
                span.section_kind,
                span.raw_excerpt,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for annotation in &doc.annotations {
        tx.execute(
            "INSERT INTO emr_span_annotations (source_id, span_id, polarity, temporality, admin_status, experiencer, entities_json, risk_signals)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                annotation.source_id,
                annotation.span_id,
                annotation.polarity,
                annotation.temporality,
                annotation.admin_status,
                annotation.experiencer,
                serde_json::to_string(&annotation.entities).map_err(|e| e.to_string())?,
                serde_json::to_string(&annotation.risk_signals).map_err(|e| e.to_string())?,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    for curation in &doc.curation {
        let (pool, reason_code, reason_label, promoted_by, updated_at) = existing_curation
            .get(&curation.span_id)
            .cloned()
            .unwrap_or_else(|| {
                (
                    curation.pool.clone(),
                    curation.reason_code.clone(),
                    curation.reason_label.clone(),
                    curation.promoted_by.clone(),
                    curation.updated_at.clone(),
                )
            });
        tx.execute(
            "INSERT OR REPLACE INTO emr_curation_state
                (case_id, source_id, span_id, pool, reason_code, reason_label, promoted_by, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                curation.case_id,
                curation.source_id,
                curation.span_id,
                pool,
                reason_code,
                reason_label,
                promoted_by,
                updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

fn load_spans(conn: &Connection, source_id: &str) -> Result<Vec<EmrSpan>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT span_id, source_id, case_id, seq, parent_id, node_level, doc_type, event_date,
                    event_time, dept, section_kind, char_start, char_end, line_start, line_end, raw_excerpt
             FROM emr_spans WHERE source_id = ?1 ORDER BY seq ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![source_id], |row| {
            Ok(EmrSpan {
                span_id: row.get(0)?,
                source_id: row.get(1)?,
                case_id: row.get(2)?,
                seq: row.get::<_, i64>(3)? as usize,
                parent_id: row.get(4)?,
                node_level: row.get::<_, i64>(5)? as u8,
                doc_type: row.get(6)?,
                event_date: row.get(7)?,
                event_time: row.get(8)?,
                dept: row.get(9)?,
                section_kind: row.get(10)?,
                char_start: row.get::<_, i64>(11)? as usize,
                char_end: row.get::<_, i64>(12)? as usize,
                line_start: row.get::<_, i64>(13)? as usize,
                line_end: row.get::<_, i64>(14)? as usize,
                raw_excerpt: row.get(15)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub(super) fn load_annotations(conn: &Connection, source_id: &str) -> Result<Vec<EmrSpanAnnotation>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT source_id, span_id, polarity, temporality, admin_status, experiencer, entities_json, risk_signals
             FROM emr_span_annotations WHERE source_id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![source_id], |row| {
            let entities_json: String = row.get(6)?;
            let risk_json: String = row.get(7)?;
            Ok(EmrSpanAnnotation {
                source_id: row.get(0)?,
                span_id: row.get(1)?,
                polarity: row.get(2)?,
                temporality: row.get(3)?,
                admin_status: row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                experiencer: row.get(5)?,
                entities: serde_json::from_str(&entities_json).unwrap_or_default(),
                risk_signals: serde_json::from_str(&risk_json).unwrap_or_default(),
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

struct CurationRow {
    case_id: String,
    source_id: String,
    span_id: String,
    pool: String,
    reason_code: String,
    reason_label: String,
    promoted_by: String,
    updated_at: String,
}

fn load_curation(conn: &Connection, source_id: &str) -> Result<Vec<CurationRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT case_id, source_id, span_id, pool, reason_code, reason_label, promoted_by, updated_at
             FROM emr_curation_state WHERE source_id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![source_id], |row| {
            Ok(CurationRow {
                case_id: row.get(0)?,
                source_id: row.get(1)?,
                span_id: row.get(2)?,
                pool: row.get(3)?,
                reason_code: row.get(4)?,
                reason_label: row.get(5)?,
                promoted_by: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn load_emr_index(conn: &Connection, case_id: &str) -> Result<Option<EmrIndexDocument>, String> {
    ensure_schema(conn)?;
    let source: Option<EmrSourceRecord> = conn
        .query_row(
            "SELECT source_id, case_id, raw_text, char_len, doc_count, span_count, indexed_at, parser_ver
             FROM emr_sources WHERE case_id = ?1 ORDER BY indexed_at DESC LIMIT 1",
            params![case_id],
            |row| {
                Ok(EmrSourceRecord {
                    source_id: row.get(0)?,
                    case_id: row.get(1)?,
                    raw_text: row.get(2)?,
                    char_len: row.get::<_, i64>(3)? as usize,
                    doc_count: row.get::<_, i64>(4)? as usize,
                    span_count: row.get::<_, i64>(5)? as usize,
                    indexed_at: row.get(6)?,
                    parser_ver: row.get(7)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(source) = source else { return Ok(None); };
    let spans = load_spans(conn, &source.source_id)?;
    let annotations = load_annotations(conn, &source.source_id)?;
    let curation_rows = load_curation(conn, &source.source_id)?;
    let curation: Vec<crate::clinical::emr_index::EmrCurationState> = curation_rows
        .into_iter()
        .map(|row| crate::clinical::emr_index::EmrCurationState {
            case_id: row.case_id,
            source_id: row.source_id,
            span_id: row.span_id,
            pool: row.pool,
            reason_code: row.reason_code,
            reason_label: row.reason_label,
            promoted_by: row.promoted_by,
            updated_at: row.updated_at,
        })
        .collect();
    let active_count = curation.iter().filter(|c| c.pool == "active").count();
    let flagged_count = curation.iter().filter(|c| c.pool == "flagged").count();
    let folded_count = curation.iter().filter(|c| c.pool == "folded").count();
    let page_index: Vec<EmrPageIndexNode> = build_page_index(&spans);
    let stats = EmrIndexStats {
        source_id: source.source_id.clone(),
        char_len: source.char_len,
        doc_count: source.doc_count,
        span_count: spans.len(),
        active_count,
        flagged_count,
        folded_count,
        parser_ver: source.parser_ver.clone(),
    };
    Ok(Some(EmrIndexDocument {
        source,
        spans,
        annotations,
        curation,
        page_index,
        stats,
    }))
}

pub use super::emr_search::search_emr_spans;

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

pub fn delete_emr_for_case(conn: &Connection, case_id: &str) -> Result<(), String> {
    ensure_schema(conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let sources: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT source_id FROM emr_sources WHERE case_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![case_id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
    };
    for source_id in sources {
        tx.execute("DELETE FROM emr_spans_fts WHERE source_id = ?1", params![source_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM emr_spans WHERE source_id = ?1", params![source_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM emr_span_annotations WHERE source_id = ?1", params![source_id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM emr_curation_state WHERE source_id = ?1", params![source_id])
            .map_err(|e| e.to_string())?;
    }
    tx.execute("DELETE FROM emr_sources WHERE case_id = ?1", params![case_id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clinical::emr_index::index_emr;

    #[test]
    fn persists_loads_searches_and_reversibly_updates_emr_pools() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        let raw = "외래경과 작성과: 심장내과 (2026-12-01)\n소견\n흉통 없음\nBP 120/80\nBP 80/35\nAST 412\n과거 페니실린 알레르기\n검사희망일 : 2027-01-25\n정규 오더 >\n  (1) 합성약A 10mg tab\nMAR 08:00 합성약A 10mg X\n";
        let doc = index_emr(raw, "case_store", Some("src_store"), Some("호흡기내과"), Some("2026-12-16"));
        persist_emr_index(&conn, &doc).expect("persist index");
        let loaded = load_emr_index(&conn, "case_store").expect("load").expect("document");
        assert_eq!(crate::clinical::emr_index::concat_spans(&loaded.spans), raw);
        assert_eq!(loaded.stats.flagged_count, doc.stats.flagged_count);
        assert!(!loaded.page_index.is_empty());
        let hits = search_emr_spans(&conn, "case_store", "합성약A", None, 20).expect("search");
        assert!(!hits.is_empty());
        let hit = &hits[0];
        update_span_pool(&conn, "case_store", &hit.span.source_id, &hit.span.span_id, "active", "USER_PROMOTE", "사용자 편입", "user")
            .expect("promote");
        let hits2 = search_emr_spans(&conn, "case_store", "합성약A", Some("active"), 20).expect("search active");
        assert!(hits2.iter().any(|item| item.span.span_id == hit.span.span_id));
    }
}
