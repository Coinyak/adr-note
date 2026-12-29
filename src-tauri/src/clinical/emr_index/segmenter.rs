use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

pub const PARSER_VERSION: &str = "emr-index-v1";
const MAX_SPAN_CHARS: usize = 2000;

static RE_DATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d{4}[-/.]\d{1,2}[-/.]\d{1,2}").unwrap());
static RE_HEADER_DATE_LABEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:(?:작성|기록|진료|보고|검사)일(?:시|자)?|Date)\s*[:：]").unwrap()
});
static RE_HISTORY_SECTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:past\s+(?:medical\s+|surgical\s+)?history|family\s+history|social\s+history|pmhx?|pshx?|fhx|shx|과거(?:병)?력|기왕력|가족력|사회력)(?:\s*[:：]|\s*\([^)]*\)\s*$|$)").unwrap()
});
static RE_STANDALONE_HEADER_DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:(?:#\s*)?(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})(?:\s+(?:[01]?\d|2[0-3]):[0-5]\d)?|\[(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})(?:\s+(?:[01]?\d|2[0-3]):[0-5]\d)?\])(?:\s*\([^)]*\))?\s*$").unwrap()
});
static RE_HASH_DATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^#\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b").unwrap());
static RE_TIMESTAMPED_DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s+(?:[01]?\d|2[0-3]):[0-5]\d\b").unwrap()
});
static RE_LEADING_BLOCK_DATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[-*·]\s*)?(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b").unwrap());
static RE_TIME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b(?:[01]?\d|2[0-3]):[0-5]\d\b").unwrap());
static RE_DEPT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"작성과\s*[:：]\s*([^\n(]+)").unwrap());
static RE_TITLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*(?:#+\s*)?([^\n]{1,120})").unwrap());

fn extract_header_date(
    trimmed: &str,
    starts_doc: bool,
    has_dept: bool,
    starts_block: bool,
    in_history_section: bool,
) -> Option<String> {
    if starts_doc || has_dept || RE_HEADER_DATE_LABEL.is_match(trimmed) {
        return RE_DATE.find(trimmed).map(|m| normalize_date(m.as_str()));
    }
    if in_history_section {
        return None;
    }
    RE_STANDALONE_HEADER_DATE
        .captures(trimmed)
        .or_else(|| RE_HASH_DATE.captures(trimmed))
        .or_else(|| RE_TIMESTAMPED_DATE.captures(trimmed))
        .or_else(|| {
            if starts_block {
                RE_LEADING_BLOCK_DATE.captures(trimmed)
            } else {
                None
            }
        })
        .and_then(|caps| caps.get(1).or_else(|| caps.get(2)))
        .map(|m| normalize_date(m.as_str()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrSpan {
    pub span_id: String,
    pub source_id: String,
    pub case_id: String,
    pub seq: usize,
    pub parent_id: Option<String>,
    pub node_level: u8,
    pub doc_type: String,
    pub event_date: Option<String>,
    pub event_time: Option<String>,
    pub dept: Option<String>,
    pub section_kind: String,
    pub char_start: usize,
    pub char_end: usize,
    pub line_start: usize,
    pub line_end: usize,
    pub raw_excerpt: String,
    /// 이 스팬이 새 문서(머리글)로 시작하는지 여부. DB 재로딩 후 PageIndex 복원에 쓴다.
    #[serde(default)]
    pub starts_doc: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrPageIndexNode {
    pub span_id: String,
    pub title: String,
    pub kind: String,
    pub char_start: usize,
    pub char_end: usize,
    pub children: Vec<EmrPageIndexNode>,
}

#[derive(Debug, Clone)]
struct LineInfo {
    line_no: usize,
    start_char: usize,
    end_char: usize,
    doc_type: String,
    section_kind: String,
    dept: Option<String>,
    event_date: Option<String>,
    event_time: Option<String>,
    starts_doc: bool,
    starts_section: bool,
    blank: bool,
}

fn normalize_date(raw: &str) -> String {
    let parts: Vec<&str> = raw.split(['-', '/', '.']).collect();
    if parts.len() != 3 {
        return raw.trim().to_string();
    }
    let Ok(month) = parts[1].parse::<u32>() else { return raw.trim().into(); };
    let Ok(day) = parts[2].parse::<u32>() else { return raw.trim().into(); };
    format!("{}-{month:02}-{day:02}", parts[0])
}

fn detect_doc_header(line: &str) -> Option<&'static str> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains("퇴원요약") || trimmed.contains("퇴원 요약") {
        return Some("discharge");
    }
    if trimmed.contains("외래경과") {
        return Some("outpatient");
    }
    if trimmed.contains("입원경과") || trimmed.contains("입원 기록") {
        return Some("inpatient");
    }
    if trimmed.contains("초진") {
        return Some("outpatient");
    }
    if trimmed.contains("응급실") {
        return Some("emergency");
    }
    if trimmed.contains("간호일지") || trimmed.contains("투약기록") || trimmed.starts_with("MAR") {
        return Some("nursing_mar");
    }
    if trimmed.contains("협진 회신") || trimmed.contains("협진회신") {
        return Some("consult");
    }
    if trimmed.contains("검사결과") || trimmed.starts_with("Lab") || trimmed.starts_with("LAB") {
        return Some("lab");
    }
    None
}

fn detect_section(line: &str) -> Option<&'static str> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("정규 오더") || trimmed.starts_with("추가 오더") || trimmed.starts_with("오더") {
        return Some("order");
    }
    if RE_HISTORY_SECTION.is_match(trimmed) {
        return Some("history");
    }
    if trimmed.starts_with("Assessment")
        || trimmed == "A]"
        || trimmed.starts_with("A]")
        || trimmed.starts_with("A])")
    {
        return Some("assessment");
    }
    if trimmed == "P]" || trimmed.starts_with("P]") || trimmed.starts_with("Plan") {
        return Some("plan");
    }
    if trimmed == "소견" || trimmed.starts_with("Progress note") || trimmed.starts_with("경과") {
        return Some("note");
    }
    if trimmed.starts_with("검사명") || trimmed == "Lab" || trimmed.starts_with("LAB") {
        return Some("lab_table");
    }
    if trimmed.starts_with("ROS") || trimmed.starts_with("Review of Systems") {
        return Some("ros");
    }
    if trimmed.starts_with("Vital") || trimmed == "V/S" {
        return Some("vital");
    }
    if trimmed.starts_with("MAR") || trimmed.contains("투약기록") {
        return Some("mar");
    }
    if trimmed.starts_with("처방") {
        return Some("medication");
    }
    None
}

fn title_of(text: &str, fallback: &str) -> String {
    let first = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or(fallback);
    first.chars().take(84).collect()
}

/// 원문을 줄 경계에서 무손실 스팬으로 분절한다. 각 스팬은 서로 겹치지 않으며
/// `concat(spans)`는 원문과 문자 단위로 정확히 같다.
pub fn segment_emr(
    raw_text: &str,
    source_id: &str,
    case_id: &str,
) -> (Vec<EmrSpan>, Vec<EmrPageIndexNode>, usize) {
    if raw_text.is_empty() {
        return (Vec::new(), Vec::new(), 0);
    }
    let mut lines: Vec<LineInfo> = Vec::new();
    let mut char_pos = 0usize;
    let mut current_doc = "note".to_string();
    let mut current_section = "other".to_string();
    let mut current_dept: Option<String> = None;
    let mut current_date: Option<String> = None;
    let mut current_time: Option<String> = None;

    let mut prev_blank = true;
    for (idx, raw_line) in raw_text.split_inclusive('\n').enumerate() {
        let line_no = idx + 1;
        // TS/JS의 UTF-16 `.length` 오프셋과 호환되도록 UTF-16 코드 단위로 누적한다.
        let line_chars = raw_line.encode_utf16().count();
        let start_char = char_pos;
        let end_char = char_pos + line_chars;
        char_pos = end_char;
        let trimmed = raw_line.trim_end_matches(['\r', '\n']);
        let trimmed = trimmed.trim();
        let starts_block = idx == 0 || prev_blank;
        prev_blank = trimmed.is_empty();

        let doc_header = detect_doc_header(trimmed);
        let section_header = detect_section(trimmed);
        let starts_doc = doc_header.is_some();
        let starts_section = starts_doc || section_header.is_some();
        if let Some(doc_type) = doc_header {
            current_doc = doc_type.to_string();
            current_section = if doc_type == "outpatient" || doc_type == "inpatient" || doc_type == "discharge" {
                "header".to_string()
            } else {
                "note".to_string()
            };
        } else if let Some(section) = section_header {
            current_section = section.to_string();
        }
        let mut has_dept = false;
        if let Some(caps) = RE_DEPT.captures(trimmed) {
            let dept = caps[1].trim().to_string();
            if !dept.is_empty() {
                current_dept = Some(dept);
                has_dept = true;
            }
        }
        let in_history_section = current_section == "history";
        if let Some(header_date) = extract_header_date(
            trimmed,
            starts_doc,
            has_dept,
            starts_block,
            in_history_section,
        ) {
            let date_changed = current_date.as_deref() != Some(header_date.as_str());
            current_date = Some(header_date);
            current_time = RE_TIME
                .find(trimmed)
                .map(|m| m.as_str().to_string())
                .or_else(|| {
                    if starts_doc || date_changed {
                        None
                    } else {
                        current_time.clone()
                    }
                });
        } else if starts_doc {
            current_time = RE_TIME.find(trimmed).map(|m| m.as_str().to_string());
        } else if !in_history_section {
            if let Some(clock) = RE_TIME.find(trimmed).filter(|m| m.start() == 0) {
                current_time = Some(clock.as_str().to_string());
            }
        }
        lines.push(LineInfo {
            line_no,
            start_char,
            end_char,
            doc_type: current_doc.clone(),
            section_kind: current_section.clone(),
            dept: current_dept.clone(),
            event_date: current_date.clone(),
            event_time: current_time.clone(),
            starts_doc,
            starts_section,
            blank: trimmed.is_empty(),
        });
    }

    let utf16: Vec<u16> = raw_text.encode_utf16().collect();
    let make_excerpt = |start: usize, end: usize| -> String {
        utf16
            .get(start..end)
            .map(String::from_utf16_lossy)
            .unwrap_or_default()
    };

    let mut spans: Vec<EmrSpan> = Vec::new();
    let mut doc_starts: Vec<usize> = Vec::new();
    let mut block_start_line = 0usize;
    let mut block_chars = 0usize;

    let flush_block = |spans: &mut Vec<EmrSpan>, start_idx: usize, end_idx: usize| {
        if start_idx > end_idx || start_idx >= lines.len() {
            return;
        }
        let first = &lines[start_idx];
        let last = &lines[end_idx];
        let seq = spans.len() + 1;
        spans.push(EmrSpan {
            span_id: format!("S{seq:04}"),
            source_id: source_id.to_string(),
            case_id: case_id.to_string(),
            seq,
            parent_id: None,
            node_level: 0,
            doc_type: first.doc_type.clone(),
            event_date: first.event_date.clone(),
            event_time: first.event_time.clone(),
            dept: first.dept.clone(),
            section_kind: first.section_kind.clone(),
            char_start: first.start_char,
            char_end: last.end_char,
            line_start: first.line_no,
            line_end: last.line_no,
            raw_excerpt: make_excerpt(first.start_char, last.end_char),
            starts_doc: first.starts_doc,
        });
    };

    for i in 0..lines.len() {
        let line_len = lines[i].end_char - lines[i].start_char;
        let should_split = i > block_start_line
            && (lines[i].starts_doc
                || lines[i].starts_section
                || lines[i - 1].blank
                || block_chars + line_len > MAX_SPAN_CHARS);
        if should_split {
            flush_block(&mut spans, block_start_line, i - 1);
            block_start_line = i;
            block_chars = 0;
            if lines[i].starts_doc {
                doc_starts.push(spans.len());
            }
        } else if i == 0 && lines[i].starts_doc {
            doc_starts.push(0);
        }
        block_chars += line_len;
    }
    flush_block(&mut spans, block_start_line, lines.len() - 1);
    if doc_starts.is_empty() {
        doc_starts.push(0);
    }
    doc_starts.sort_unstable();
    doc_starts.dedup();

    // PageIndex 목차 트리: 문서 -> 섹션 -> 리프 스팬.
    let mut page_index: Vec<EmrPageIndexNode> = Vec::new();
    for (doc_idx, &doc_start) in doc_starts.iter().enumerate() {
        if doc_start >= spans.len() {
            continue;
        }
        let doc_end = doc_starts
            .get(doc_idx + 1)
            .copied()
            .unwrap_or(spans.len())
            .min(spans.len());
        if doc_end <= doc_start {
            continue;
        }
        let doc_spans = &spans[doc_start..doc_end];
        let mut section_children: Vec<EmrPageIndexNode> = Vec::new();
        let mut section_start = 0usize;
        while section_start < doc_spans.len() {
            let kind = doc_spans[section_start].section_kind.clone();
            let mut section_end = section_start + 1;
            while section_end < doc_spans.len() && doc_spans[section_end].section_kind == kind {
                section_end += 1;
            }
            let section_slice = &doc_spans[section_start..section_end];
            let leaf_children = section_slice
                .iter()
                .map(|span| EmrPageIndexNode {
                    span_id: span.span_id.clone(),
                    title: title_of(&span.raw_excerpt, &span.section_kind),
                    kind: span.section_kind.clone(),
                    char_start: span.char_start,
                    char_end: span.char_end,
                    children: Vec::new(),
                })
                .collect::<Vec<_>>();
            let first = &section_slice[0];
            section_children.push(EmrPageIndexNode {
                span_id: first.span_id.clone(),
                title: title_of(&first.raw_excerpt, &kind),
                kind,
                char_start: first.char_start,
                char_end: section_slice.last().map(|s| s.char_end).unwrap_or(first.char_end),
                children: leaf_children,
            });
            section_start = section_end;
        }
        let first_doc = &doc_spans[0];
        let title = RE_TITLE
            .captures(&first_doc.raw_excerpt)
            .and_then(|caps| caps.get(1))
            .map(|m| m.as_str().trim().chars().take(84).collect::<String>())
            .filter(|title| !title.is_empty())
            .unwrap_or_else(|| format!("문서 {}", doc_idx + 1));
        page_index.push(EmrPageIndexNode {
            span_id: first_doc.span_id.clone(),
            title,
            kind: first_doc.doc_type.clone(),
            char_start: first_doc.char_start,
            char_end: doc_spans.last().map(|s| s.char_end).unwrap_or(first_doc.char_end),
            children: section_children,
        });
    }
    let doc_count = doc_starts.len();
    (spans, page_index, doc_count)
}

pub fn build_page_index(spans: &[EmrSpan]) -> Vec<EmrPageIndexNode> {
    let mut roots: Vec<EmrPageIndexNode> = Vec::new();
    if spans.is_empty() {
        return roots;
    }
    let mut doc_start = 0usize;
    while doc_start < spans.len() {
        let doc_type = spans[doc_start].doc_type.clone();
        // 같은 유형의 외래기록이 연속되어도 `starts_doc`가 표시된 머리글 스팬부터 새 문서로 나눈다.
        let mut doc_end = doc_start + 1;
        while doc_end < spans.len()
            && spans[doc_end].doc_type == doc_type
            && !spans[doc_end].starts_doc
        {
            doc_end += 1;
        }
        let doc_spans = &spans[doc_start..doc_end];
        let mut section_children: Vec<EmrPageIndexNode> = Vec::new();
        let mut section_start = 0usize;
        while section_start < doc_spans.len() {
            let kind = doc_spans[section_start].section_kind.clone();
            let mut section_end = section_start + 1;
            while section_end < doc_spans.len() && doc_spans[section_end].section_kind == kind {
                section_end += 1;
            }
            let section_slice = &doc_spans[section_start..section_end];
            let leaves = section_slice
                .iter()
                .map(|span| EmrPageIndexNode {
                    span_id: span.span_id.clone(),
                    title: title_of(&span.raw_excerpt, &span.section_kind),
                    kind: span.section_kind.clone(),
                    char_start: span.char_start,
                    char_end: span.char_end,
                    children: Vec::new(),
                })
                .collect::<Vec<_>>();
            let first = &section_slice[0];
            section_children.push(EmrPageIndexNode {
                span_id: first.span_id.clone(),
                title: title_of(&first.raw_excerpt, &kind),
                kind,
                char_start: first.char_start,
                char_end: section_slice.last().map(|s| s.char_end).unwrap_or(first.char_end),
                children: leaves,
            });
            section_start = section_end;
        }
        let first = &doc_spans[0];
        roots.push(EmrPageIndexNode {
            span_id: first.span_id.clone(),
            title: title_of(&first.raw_excerpt, &doc_type),
            kind: doc_type,
            char_start: first.char_start,
            char_end: doc_spans.last().map(|s| s.char_end).unwrap_or(first.char_end),
            children: section_children,
        });
        doc_start = doc_end;
    }
    roots
}

/// 스팬을 순서대로 이어 붙인다. 무손실 불변식 검증과 저장 후 재구성에 쓴다.
pub fn concat_spans(spans: &[EmrSpan]) -> String {
    let mut out = String::new();
    for span in spans {
        out.push_str(&span.raw_excerpt);
    }
    out
}

#[cfg(test)]
#[path = "segmenter_date_tests.rs"]
mod segmenter_date_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lossless_segmentation_preserves_assessment_and_nonempty_plan_lines() {
        let raw = "외래경과     작성과: 심장내과  (2026-11-27)\r\n소견\n흉통 없음\nAssessment(A])\n1. 고지혈증\n2. 녹내장\nP]\n- 2026-11-27 합성약 시작\n- 비날짜 계획 줄\n정규 오더 >\n  (1) 합성약 10mg\n";
        let (spans, index, docs) = segment_emr(raw, "src_test", "case_test");
        assert!(!spans.is_empty());
        assert_eq!(concat_spans(&spans), raw);
        assert_eq!(docs, 1);
        assert_eq!(spans[0].char_start, 0);
        assert_eq!(spans.last().unwrap().char_end, raw.encode_utf16().count());
        for pair in spans.windows(2) {
            assert_eq!(pair[0].char_end, pair[1].char_start);
        }
        assert!(spans.iter().any(|s| s.raw_excerpt.contains("Assessment(A])") || s.raw_excerpt.contains("고지혈증")));
        assert!(!index.is_empty());
        assert!(index[0].children.iter().any(|node| node.kind == "assessment"));
    }

    #[test]
    fn utf16_offsets_match_js_length_with_emoji_and_multiple_same_type_docs() {
        let raw = "외래경과 작성과: 심장내과 (2026-12-01)\n소견\n😀 발진 발생\n\n외래경과 작성과: 심장내과 (2026-12-08)\n소견\n😀😀 호전\n";
        let (spans, page_index, docs) = segment_emr(raw, "src", "case");
        assert_eq!(docs, 2);
        assert_eq!(concat_spans(&spans), raw);
        assert_eq!(spans[0].char_start, 0);
        assert_eq!(spans.last().unwrap().char_end, raw.encode_utf16().count());
        assert_ne!(spans.last().unwrap().char_end, raw.chars().count());
        for pair in spans.windows(2) {
            assert_eq!(pair[0].char_end, pair[1].char_start);
        }
        for span in &spans {
            let start = span.char_start;
            let end = span.char_end;
            let utf16: Vec<u16> = raw.encode_utf16().collect();
            assert_eq!(span.raw_excerpt, String::from_utf16_lossy(&utf16[start..end]));
        }
        let rebuilt = build_page_index(&spans);
        assert_eq!(rebuilt.len(), 2);
        assert_eq!(page_index.len(), 2);
        assert!(spans.iter().filter(|span| span.starts_doc).count() >= 2);
    }

    #[test]
    fn empty_input_has_no_spans_and_concat_matches() {
        let (spans, index, docs) = segment_emr("", "s", "c");
        assert!(spans.is_empty());
        assert!(index.is_empty());
        assert_eq!(docs, 0);
        assert_eq!(concat_spans(&spans), "");
    }

    #[test]
    fn inline_past_date_does_not_override_document_header_date() {
        let raw = "입원초진 작성과: 합성내과 (2026-09-08)\n\nPast History\n합성질환, s/p 합성시술(2026.03.17)\n\nFamily History\n없음\n\nAssessment\n#합성질환\n";
        let (spans, _, _) = segment_emr(raw, "src_synth", "case_synth");
        let family = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("Family History"))
            .unwrap();
        let assessment = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("Assessment"))
            .unwrap();
        assert_eq!(family.event_date.as_deref(), Some("2026-09-08"));
        assert_eq!(assessment.event_date.as_deref(), Some("2026-09-08"));
    }

    #[test]
    fn multiple_document_headers_update_event_date_only_at_headers() {
        let raw = "외래경과 작성과: 합성내과 (2026-12-01)\n소견\n2024-05-10 과거 시술 이력 확인.\n\n외래경과 작성과: 합성내과 (2026-12-08)\n소견\n발진 호전.\n";
        let (spans, _, docs) = segment_emr(raw, "src_multi", "case_multi");
        assert_eq!(docs, 2);
        let first = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("과거 시술"))
            .unwrap();
        let second = spans
            .iter()
            .find(|s| s.raw_excerpt.contains("발진 호전"))
            .unwrap();
        assert_eq!(first.event_date.as_deref(), Some("2026-12-01"));
        assert_eq!(second.event_date.as_deref(), Some("2026-12-08"));
    }
}
