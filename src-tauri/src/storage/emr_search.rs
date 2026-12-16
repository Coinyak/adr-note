use super::emr_store::{ensure_schema, load_annotations};
use crate::clinical::emr_index::{EmrSpan, EmrSpanAnnotation, EmrSpanSearchHit};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;

fn escape_like(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn make_snippet(text: &str, query: &str, limit: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    let lower: String = chars.iter().collect::<String>().to_lowercase();
    let needle = query.to_lowercase();
    let char_pos = lower
        .find(&needle)
        .map(|byte_pos| lower[..byte_pos].chars().count())
        .unwrap_or(0);
    let start = char_pos.saturating_sub(60);
    let end = (char_pos + query.chars().count() + 80).min(chars.len());
    chars[start..end].iter().collect::<String>().trim().chars().take(limit).collect()
}

/// FTS5 trigram 검색(3자 미만·FTS 오류 시 LIKE 폴백)으로 접힌 스팬까지 재조회한다.
pub fn search_emr_spans(
    conn: &Connection,
    case_id: &str,
    query: &str,
    pool_filter: Option<&str>,
    limit: usize,
) -> Result<Vec<EmrSpanSearchHit>, String> {
    ensure_schema(conn)?;
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.clamp(1, 100);
    let mut hit_pairs: Vec<(String, String)> = Vec::new();
    if q.chars().count() >= 3 {
        let escaped_fts = q.replace('"', "\"\"");
        let fts_query = format!("\"{escaped_fts}\"");
        if let Ok(mut stmt) = conn.prepare(
            "SELECT source_id, span_id FROM emr_spans_fts WHERE emr_spans_fts MATCH ?1 AND case_id = ?2 LIMIT ?3",
        ) {
            let map_row = |row: &rusqlite::Row<'_>| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            };
            if let Ok(rows) = stmt.query_map(params![fts_query, case_id, (limit * 4) as i64], map_row) {
                for row in rows.flatten() {
                    hit_pairs.push(row);
                }
            }
        }
    }
    if hit_pairs.is_empty() {
        let like = format!("%{}%", escape_like(q));
        let mut stmt = conn
            .prepare(
                "SELECT source_id, span_id FROM emr_spans
                 WHERE case_id = ?1 AND raw_excerpt LIKE ?2 ESCAPE '\\'
                 ORDER BY seq ASC LIMIT ?3",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![case_id, like, (limit * 4) as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            hit_pairs.push(row.map_err(|e| e.to_string())?);
        }
    }
    let mut annotation_cache: HashMap<String, Vec<EmrSpanAnnotation>> = HashMap::new();
    let mut out = Vec::new();
    for (source_id, span_id) in hit_pairs {
        let span: Option<EmrSpan> = conn
            .query_row(
                "SELECT span_id, source_id, case_id, seq, parent_id, node_level, doc_type, event_date,
                        event_time, dept, section_kind, char_start, char_end, line_start, line_end, raw_excerpt
                 FROM emr_spans WHERE source_id = ?1 AND span_id = ?2",
                params![source_id, span_id],
                |row| {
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
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(span) = span else { continue; };
        annotation_cache
            .entry(span.source_id.clone())
            .or_insert_with(|| load_annotations(conn, &span.source_id).unwrap_or_default());
        let annotation = annotation_cache
            .get(&span.source_id)
            .and_then(|list| list.iter().find(|a| a.span_id == span.span_id).cloned())
            .unwrap_or_else(|| EmrSpanAnnotation {
                source_id: span.source_id.clone(),
                span_id: span.span_id.clone(),
                polarity: "affirmed".into(),
                temporality: "unknown".into(),
                admin_status: "unknown".into(),
                experiencer: "patient".into(),
                entities: Vec::new(),
                risk_signals: Vec::new(),
            });
        let pool: String = conn
            .query_row(
                "SELECT pool FROM emr_curation_state WHERE case_id = ?1 AND source_id = ?2 AND span_id = ?3",
                params![case_id, span.source_id, span.span_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| "active".to_string());
        if let Some(filter) = pool_filter {
            if !filter.is_empty() && filter != "all" && pool != filter {
                continue;
            }
        }
        let snippet = make_snippet(&span.raw_excerpt, q, 180);
        out.push(EmrSpanSearchHit { span, annotation, pool, snippet });
        if out.len() >= limit {
            break;
        }
    }
    Ok(out)
}

