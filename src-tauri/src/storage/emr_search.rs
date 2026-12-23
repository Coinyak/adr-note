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
    // 유니코드 소문자 변환은 문자 수를 바꿀 수 있으므로(예: ß→ss) 위치 계산과
    // 슬라이스 경계를 원본 문자 수 안으로 안전하게 클램핑한다.
    let lowered: Vec<char> = chars.iter().flat_map(|ch| ch.to_lowercase()).collect();
    let needle: Vec<char> = query.to_lowercase().chars().collect();
    let char_pos = if needle.is_empty() || lowered.len() < needle.len() {
        0
    } else {
        lowered
            .windows(needle.len())
            .position(|window| window == needle.as_slice())
            .unwrap_or(0)
    };
    let start = char_pos.saturating_sub(60).min(chars.len());
    let end = char_pos
        .saturating_add(needle.len())
        .saturating_add(80)
        .min(chars.len())
        .max(start);
    chars[start..end]
        .iter()
        .collect::<String>()
        .trim()
        .chars()
        .take(limit)
        .collect()
}

fn latest_source_id(conn: &Connection, case_id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT source_id FROM emr_sources WHERE case_id = ?1 ORDER BY indexed_at DESC, rowid DESC LIMIT 1",
        params![case_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// FTS5 trigram 검색(3자 미만·FTS 오류 시 LIKE 폴백)으로 접힌 스팬까지 재조회한다.
/// `included`는 평가자가 제외하지 않은 문단 전체다. 최신 `source_id`와 풀 필터를 SQL 단계에 적용해 구버전 누수와 `LIMIT` 절단을 막는다.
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
    let Some(latest_source) = latest_source_id(conn, case_id)? else {
        return Ok(Vec::new());
    };
    let pool = pool_filter
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "all");
    let limit = limit.clamp(1, 100);
    let mut hit_pairs: Vec<(String, String)> = Vec::new();
    if q.chars().count() >= 3 {
        let escaped_fts = q.replace('"', "\"\"");
        let fts_query = format!("\"{escaped_fts}\"");
        if let Ok(mut stmt) = conn.prepare(
            "SELECT emr_spans_fts.source_id, emr_spans_fts.span_id
             FROM emr_spans_fts
             JOIN emr_spans ON emr_spans.source_id = emr_spans_fts.source_id
               AND emr_spans.span_id = emr_spans_fts.span_id
             LEFT JOIN emr_curation_state ON emr_curation_state.case_id = emr_spans.case_id
               AND emr_curation_state.source_id = emr_spans.source_id
               AND emr_curation_state.span_id = emr_spans.span_id
             WHERE emr_spans_fts MATCH ?1
               AND emr_spans_fts.case_id = ?2
               AND emr_spans_fts.source_id = ?3
               AND (?4 IS NULL OR COALESCE(emr_curation_state.pool, 'active') = ?4
                 OR (?4 = 'included' AND COALESCE(emr_curation_state.pool, 'active') <> 'folded'))
             LIMIT ?5",
        ) {
            let map_row = |row: &rusqlite::Row<'_>| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            };
            if let Ok(rows) = stmt.query_map(
                params![fts_query, case_id, latest_source, pool, limit as i64],
                map_row,
            ) {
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
                "SELECT emr_spans.source_id, emr_spans.span_id
                 FROM emr_spans
                 LEFT JOIN emr_curation_state ON emr_curation_state.case_id = emr_spans.case_id
                   AND emr_curation_state.source_id = emr_spans.source_id
                   AND emr_curation_state.span_id = emr_spans.span_id
                 WHERE emr_spans.case_id = ?1
                   AND emr_spans.source_id = ?2
                   AND emr_spans.raw_excerpt LIKE ?3 ESCAPE '\\'
                   AND (?4 IS NULL OR COALESCE(emr_curation_state.pool, 'active') = ?4
                 OR (?4 = 'included' AND COALESCE(emr_curation_state.pool, 'active') <> 'folded'))
                 ORDER BY emr_spans.seq ASC LIMIT ?5",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                params![case_id, latest_source, like, pool, limit as i64],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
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
                        event_time, dept, section_kind, char_start, char_end, line_start, line_end, raw_excerpt, starts_doc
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
                        starts_doc: row.get::<_, i64>(16)? != 0,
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
        let current_pool: String = conn
            .query_row(
                "SELECT pool FROM emr_curation_state WHERE case_id = ?1 AND source_id = ?2 AND span_id = ?3",
                params![case_id, span.source_id, span.span_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_else(|| "active".to_string());
        let snippet = make_snippet(&span.raw_excerpt, q, 180);
        out.push(EmrSpanSearchHit { span, annotation, pool: current_pool, snippet });
        if out.len() >= limit {
            break;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snippet_clamps_when_unicode_lowercase_expands_char_count() {
        // 'İ'는 소문자로 바꾸면 2코드포인트가 되어 원본 문자 수와 달라진다.
        let text = "İİİ 합성 발진 발생 병력";
        let snippet = make_snippet(text, "발진", 180);
        assert!(snippet.contains("발진"));
        assert!(snippet.chars().count() <= 180);
    }
}
