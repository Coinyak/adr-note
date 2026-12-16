pub mod context_tagger;
pub mod segmenter;

use chrono::Utc;
use serde::{Deserialize, Serialize};

pub use context_tagger::{EmrEntity, EmrSpanAnnotation};
pub use segmenter::{EmrPageIndexNode, EmrSpan, PARSER_VERSION};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrSourceRecord {
    pub source_id: String,
    pub case_id: String,
    pub raw_text: String,
    pub char_len: usize,
    pub doc_count: usize,
    pub span_count: usize,
    pub indexed_at: String,
    pub parser_ver: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrCurationState {
    pub case_id: String,
    pub source_id: String,
    pub span_id: String,
    pub pool: String,
    pub reason_code: String,
    pub reason_label: String,
    pub promoted_by: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrIndexStats {
    pub source_id: String,
    pub char_len: usize,
    pub doc_count: usize,
    pub span_count: usize,
    pub active_count: usize,
    pub flagged_count: usize,
    pub folded_count: usize,
    pub parser_ver: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrIndexDocument {
    pub source: EmrSourceRecord,
    pub spans: Vec<EmrSpan>,
    pub annotations: Vec<EmrSpanAnnotation>,
    pub curation: Vec<EmrCurationState>,
    pub page_index: Vec<EmrPageIndexNode>,
    pub stats: EmrIndexStats,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrSpanSearchHit {
    pub span: EmrSpan,
    pub annotation: EmrSpanAnnotation,
    pub pool: String,
    pub snippet: String,
}

fn stable_source_id(case_id: &str, raw_text: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in case_id.bytes().chain([0u8]).chain(raw_text.bytes()) {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("emr_{hash:016x}")
}

fn drug_tokens(span: &EmrSpan, annotation: &EmrSpanAnnotation) -> Vec<String> {
    let mut tokens: Vec<String> = annotation
        .entities
        .iter()
        .filter(|entity| entity.kind == "drug")
        .map(|entity| entity.text.to_lowercase())
        .collect();
    let text = span.raw_excerpt.to_lowercase();
    for line in text.lines() {
        for token in line.split(|c: char| c.is_whitespace() || matches!(c, '(' | ')' | ',' | '/' | '[' | ']')) {
            let clean = token.trim_matches(|c: char| !c.is_alphanumeric() && c != '-');
            if clean.chars().count() >= 3
                && (clean.ends_with("정")
                    || clean.ends_with("주")
                    || clean.ends_with("주사")
                    || clean.ends_with("캡슐")
                    || clean.ends_with("tab")
                    || clean.ends_with("mg"))
            {
                tokens.push(clean.to_string());
            }
        }
    }
    tokens.sort();
    tokens.dedup();
    tokens
}

fn apply_mar_conflicts(spans: &[EmrSpan], annotations: &mut [EmrSpanAnnotation]) {
    let ordered: Vec<(usize, Vec<String>)> = spans
        .iter()
        .enumerate()
        .filter(|(idx, _)| annotations[*idx].admin_status == "ordered_only")
        .map(|(idx, span)| (idx, drug_tokens(span, &annotations[idx])))
        .collect();
    let non_admin: Vec<(usize, Vec<String>)> = spans
        .iter()
        .enumerate()
        .filter(|(idx, _)| {
            matches!(annotations[*idx].admin_status.as_str(), "held" | "not_administered")
        })
        .map(|(idx, span)| (idx, drug_tokens(span, &annotations[idx])))
        .collect();
    let mut changed = vec![false; spans.len()];
    for (mar_idx, mar_tokens) in &non_admin {
        for (order_idx, order_tokens) in &ordered {
            let overlap = mar_tokens.iter().any(|token| {
                order_tokens.iter().any(|other| {
                    token == other || token.contains(other) || other.contains(token)
                })
            });
            // 약물 토큰이 비어 있는 미투약 줄은 무관한 오더와 자동으로 짝지어 mar_conflict로 표시하지 않는다.
            if overlap {
                changed[*mar_idx] = true;
                changed[*order_idx] = true;
            }
        }
    }
    for (idx, flag) in changed.into_iter().enumerate() {
        if flag && !annotations[idx].risk_signals.iter().any(|s| s == "mar_conflict") {
            annotations[idx].risk_signals.push("mar_conflict".to_string());
        }
    }
}

/// 원문을 무손실 인덱싱해 스팬·주석·PageIndex·초기 가역 풀을 만든다.
pub fn index_emr(
    raw_text: &str,
    case_id: &str,
    source_id: Option<&str>,
    primary_dept: Option<&str>,
    reference_date: Option<&str>,
) -> EmrIndexDocument {
    let source_id = source_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| stable_source_id(case_id, raw_text));
    let (spans, page_index, doc_count) = segmenter::segment_emr(raw_text, &source_id, case_id);
    let mut annotations: Vec<EmrSpanAnnotation> = spans
        .iter()
        .map(|span| context_tagger::tag_span(span, primary_dept, reference_date))
        .collect();
    apply_mar_conflicts(&spans, &mut annotations);

    let now = Utc::now().to_rfc3339();
    let mut curation = Vec::with_capacity(spans.len());
    let mut active_count = 0usize;
    let mut flagged_count = 0usize;
    let mut folded_count = 0usize;
    for (span, annotation) in spans.iter().zip(annotations.iter()) {
        let (pool, reason_code, reason_label) = context_tagger::initial_pool(span, annotation);
        match pool {
            "flagged" => flagged_count += 1,
            "folded" => folded_count += 1,
            _ => active_count += 1,
        }
        curation.push(EmrCurationState {
            case_id: case_id.to_string(),
            source_id: source_id.clone(),
            span_id: span.span_id.clone(),
            pool: pool.to_string(),
            reason_code: reason_code.to_string(),
            reason_label: reason_label.to_string(),
            promoted_by: "auto".to_string(),
            updated_at: now.clone(),
        });
    }
    let char_len = raw_text.encode_utf16().count();
    let source = EmrSourceRecord {
        source_id: source_id.clone(),
        case_id: case_id.to_string(),
        raw_text: raw_text.to_string(),
        char_len,
        doc_count,
        span_count: spans.len(),
        indexed_at: now,
        parser_ver: PARSER_VERSION.to_string(),
    };
    let stats = EmrIndexStats {
        source_id,
        char_len,
        doc_count,
        span_count: spans.len(),
        active_count,
        flagged_count,
        folded_count,
        parser_ver: PARSER_VERSION.to_string(),
    };
    EmrIndexDocument {
        source,
        spans,
        annotations,
        curation,
        page_index,
        stats,
    }
}

pub fn concat_spans(spans: &[EmrSpan]) -> String {
    segmenter::concat_spans(spans)
}

pub fn default_source_id(case_id: &str, raw_text: &str) -> String {
    stable_source_id(case_id, raw_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_long_synthetic_emr_losslessly_with_gated_and_folded_pools() {
        let mut raw = String::new();
        let mut visit = 0usize;
        while raw.chars().count() < 100_000 {
            let day = (visit % 28) + 1;
            raw.push_str(&format!(
                "외래경과     작성과: 심장내과  (2026-11-{day:02})\n소견\nChest pain: visit {visit} stable\nBP 120/80 mmHg\nROS: 발진 없음\nAssessment(A])\n1. 고지혈증\nP]\n- 2026-11-{day:02} 합성약A 10mg 시작\n정규 오더 >\n  (1) 합성약A 10mg tab\n\n"
            ));
            visit += 1;
        }
        raw.push_str("MAR 08:00 합성약A 10mg X\n과거 페니실린 알레르기\nBP 80/35\n검사희망일 : 2027-01-25\n");
        assert!(raw.chars().count() > 100_000);
        let doc = index_emr(&raw, "case_long", Some("src_long"), Some("심장내과"), Some("2026-12-16"));
        assert_eq!(concat_spans(&doc.spans), raw);
        assert_eq!(doc.source.raw_text, raw);
        assert_eq!(doc.stats.span_count, doc.spans.len());
        assert!(doc.stats.flagged_count > 0);
        assert!(doc.stats.folded_count > 0);
        assert!(doc.annotations.iter().any(|a| a.risk_signals.iter().any(|s| s == "abnormal_vital")));
        assert!(doc.annotations.iter().any(|a| a.risk_signals.iter().any(|s| s == "allergy_hx")));
        assert!(doc.annotations.iter().any(|a| a.risk_signals.iter().any(|s| s == "mar_conflict")));
        assert!(!doc.page_index.is_empty());
    }
}
