use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

use super::segmenter::EmrSpan;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrEntity {
    pub kind: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normalized: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EmrSpanAnnotation {
    pub source_id: String,
    pub span_id: String,
    pub polarity: String,
    pub temporality: String,
    pub admin_status: String,
    pub experiencer: String,
    pub entities: Vec<EmrEntity>,
    pub risk_signals: Vec<String>,
}

static RE_DRUG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)([가-힣A-Za-z][가-힣A-Za-z0-9-]{1,}(?:정|주사?|캡슐|시럽|연고|패치|tab|cap|inj))\b").unwrap()
});
static RE_LAB: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(AST|ALT|ALP|GGT|CK|CPK|ANC|WBC|PLT|Hgb?|SCr|Cr|LDL|CRP|INR|T\.?Bil)\b\s*[:=]?\s*[<≤>≥]?\s*(\d+(?:\.\d+)?)").unwrap()
});
static RE_BP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:\bBP\b|혈압)\s*[:=]?\s*(\d{2,3})\s*/\s*(\d{2,3})").unwrap()
});
static RE_HR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:\bHR\b|\bPR\b|맥박|심박수)\s*[:=]?\s*(\d{2,3})").unwrap());
static RE_RR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:\bRR\b|호흡수)\s*[:=]?\s*(\d{1,2})").unwrap());
static RE_BT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:\bBT\b|체온)\s*[:=]?\s*(3\d(?:\.\d)?|4[0-2](?:\.\d)?)").unwrap());
static RE_SPO2: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:\bSpO2\b|산소포화도)\s*[:=]?\s*(\d{2,3})").unwrap());
static RE_DATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d{4}[-/.]\d{1,2}[-/.]\d{1,2}").unwrap());
static RE_TIME_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:^|\s)((?:[01]?\d|2[0-3]):[0-5]\d)\b").unwrap());
/// `[처방 14:00] …`처럼 줄 머리표가 처방인 줄. 시각과 경로가 함께 적혀 있어도 투여한 기록은 아니다.
static RE_ORDER_LABEL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^[\s\[<(【*#-]*(?:정규|추가)?\s*(?:처방|오더|order)(?:[\s:\]>)】]|$)").unwrap()
});
static RE_TRAILING_X: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|\s)(?:[A-Za-z가-힣0-9() .-]{2,})?\s+[xX]\s*(?:$|[,;/])").unwrap()
});
static RE_SAE_NEGATED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:사망|입원|중대|장애|기형|icu|중환자실)[^.\n]{0,8}(?:없음|없다|부인|아님)").unwrap()
});

fn has_any(text: &str, needles: &[&str]) -> bool {
    let lower = text.to_lowercase();
    needles.iter().any(|needle| lower.contains(&needle.to_lowercase()))
}

fn classify_polarity(text: &str) -> &'static str {
    let lower = text.to_lowercase();
    if lower.contains("r/o") || lower.contains("rule out") || text.contains("의심") {
        return "conditional";
    }
    if has_any(
        &lower,
        &["가능성", "미상", "불명", "확인 필요", "unknown", "suspected?"],
    ) || text.contains('?')
    {
        return "uncertain";
    }
    // 일반 불릿 줄("- 전신 발진 발생")은 부정이 아니다. 실제 음성 소견 표현만 negated로 본다.
    if has_any(
        &lower,
        &["(-)", "부인", "배제", "없음", "없다", "없었", "denies", "denied", "negative", "no "],
    ) {
        return "negated";
    }
    "affirmed"
}

fn classify_temporality(
    text: &str,
    span: &EmrSpan,
    reference_date: Option<&str>,
) -> &'static str {
    let lower = text.to_lowercase();
    if has_any(
        &lower,
        &["검사희망일", "예약일", "시행 예정", "예정 오더", "scheduled", "planned", "future order"],
    ) {
        return "scheduled_future";
    }
    // 예정일이 기준일 이후면 미래 오더/계획으로 본다.
    if let Some(reference) = reference_date {
        for m in RE_DATE.find_iter(text) {
            let candidate = m.as_str().replace(['/', '.'], "-");
            let normalized: Vec<String> = candidate
                .split('-')
                .enumerate()
                .map(|(idx, part)| {
                    if idx == 0 {
                        part.to_string()
                    } else {
                        part.parse::<u32>()
                            .map(|n| format!("{n:02}"))
                            .unwrap_or_else(|_| part.to_string())
                    }
                })
                .collect();
            if normalized.join("-").as_str() > reference
                && has_any(&lower, &["예정", "희망", "plan", "order", "처방"])
            {
                return "scheduled_future";
            }
        }
    }
    // "이전 방문 대비 악화" 같은 현재 경과는 과거력이 아니다. 과거력 맥락일 때만 historical로 본다.
    if has_any(
        &lower,
        &[
            "과거력",
            "기왕력",
            "이전 복용력",
            "과거에",
            "phx",
            "s/p",
            "past history",
            "history of",
            "prior history",
        ],
    ) || span.section_kind == "past_history"
    {
        return "historical";
    }
    if text.trim().is_empty() {
        return "unknown";
    }
    "current"
}

fn classify_admin_status(text: &str, span: &EmrSpan) -> &'static str {
    let lower = text.to_lowercase();
    let trimmed = text.trim();
    if has_any(&lower, &["hold", "보류", "held"]) {
        return "held";
    }
    if lower.contains("->") && has_any(&lower, &["전환", "교체", "switch", "변경"]) {
        return "switched";
    }
    if has_any(&lower, &["dc", "중단", "discontinued"]) && !has_any(&lower, &["중단 후", "after stop"]) {
        return "discontinued";
    }
    let trailing_x = text
        .lines()
        .any(|line| RE_TRAILING_X.is_match(line.trim()));
    if has_any(
        &lower,
        &["미투약", "복용 거부", "투약 거부", "누락", "not administered", "missed dose", "refused"],
    ) || trailing_x
    {
        return "not_administered";
    }
    if span.section_kind == "order"
        || span.doc_type == "order"
        || trimmed.starts_with("정규 오더")
        || trimmed.starts_with("추가 오더")
        || (!trimmed.is_empty()
            && trimmed
                .lines()
                .all(|line| line.trim().is_empty() || RE_ORDER_LABEL.is_match(line)))
    {
        return "ordered_only";
    }
    let has_clock = RE_TIME_LINE.is_match(trimmed);
    // 투여 경로(PO·IV·SC)는 처방에도 똑같이 적히므로 투여했다는 근거로 쓰지 않는다.
    if has_clock
        && (has_any(&lower, &["투여", "복용", "admin", "given"])
            || span.doc_type == "nursing_mar"
            || span.section_kind == "mar")
    {
        return "administered";
    }
    if lower.contains("mar") && has_any(&lower, &["투여", "복용", "admin"]) {
        return "administered";
    }
    "unknown"
}

fn extract_entities(text: &str) -> Vec<EmrEntity> {
    let mut entities: Vec<EmrEntity> = Vec::new();
    let mut push = |kind: &str, value: String, extra: Option<String>| {
        if value.trim().is_empty() {
            return;
        }
        if entities.iter().any(|item| item.kind == kind && item.text == value) {
            return;
        }
        entities.push(EmrEntity {
            kind: kind.to_string(),
            text: value,
            value: extra.clone(),
            normalized: extra.map(|v| v.to_lowercase()),
        });
    };
    for caps in RE_DRUG.captures_iter(text) {
        push("drug", caps[1].trim().to_string(), None);
    }
    for caps in RE_LAB.captures_iter(text) {
        push("lab", format!("{} {}", &caps[1], &caps[2]), Some(caps[2].to_string()));
    }
    for caps in RE_BP.captures_iter(text) {
        push("vital", format!("BP {}/{}", &caps[1], &caps[2]), Some(format!("{}/{}", &caps[1], &caps[2])));
    }
    for caps in RE_HR.captures_iter(text) {
        push("vital", format!("HR {}", &caps[1]), Some(caps[1].to_string()));
    }
    for caps in RE_RR.captures_iter(text) {
        push("vital", format!("RR {}", &caps[1]), Some(caps[1].to_string()));
    }
    for caps in RE_BT.captures_iter(text) {
        push("vital", format!("BT {}", &caps[1]), Some(caps[1].to_string()));
    }
    for caps in RE_SPO2.captures_iter(text) {
        push("vital", format!("SpO2 {}", &caps[1]), Some(caps[1].to_string()));
    }
    for m in RE_DATE.find_iter(text) {
        push("date", m.as_str().to_string(), None);
    }
    entities
}

fn abnormal_lab(text: &str) -> bool {
    for caps in RE_LAB.captures_iter(text) {
        let analyte = caps[1].to_uppercase();
        let Ok(value) = caps[2].parse::<f64>() else { continue; };
        let abnormal = match analyte.as_str() {
            "AST" | "ALT" => value > 40.0,
            "ALP" => value > 120.0,
            "GGT" => value > 60.0,
            "CK" | "CPK" => value > 300.0,
            "ANC" => value < 1500.0,
            "WBC" => value < 3000.0 || value > 12000.0,
            "PLT" => value < 150_000.0 || value > 450_000.0,
            "HB" | "HGB" => value < 12.0,
            "CR" | "SCR" => value > 1.3,
            "LDL" => value > 130.0,
            "CRP" => value > 3.0,
            "INR" => value > 1.1,
            "T.BIL" | "TBIL" => value > 1.2,
            _ => false,
        };
        if abnormal {
            return true;
        }
    }
    false
}

fn abnormal_vital(text: &str) -> bool {
    for caps in RE_BP.captures_iter(text) {
        let Ok(sys) = caps[1].parse::<i32>() else { continue; };
        let Ok(dia) = caps[2].parse::<i32>() else { continue; };
        if !(90..=180).contains(&sys) || !(60..=120).contains(&dia) {
            return true;
        }
    }
    for caps in RE_HR.captures_iter(text) {
        if let Ok(hr) = caps[1].parse::<i32>() {
            if !(50..=120).contains(&hr) {
                return true;
            }
        }
    }
    for caps in RE_RR.captures_iter(text) {
        if let Ok(rr) = caps[1].parse::<i32>() {
            if !(10..=24).contains(&rr) {
                return true;
            }
        }
    }
    for caps in RE_BT.captures_iter(text) {
        if let Ok(bt) = caps[1].parse::<f64>() {
            if bt >= 38.0 || bt < 35.0 {
                return true;
            }
        }
    }
    for caps in RE_SPO2.captures_iter(text) {
        if let Ok(spo2) = caps[1].parse::<i32>() {
            if spo2 < 94 {
                return true;
            }
        }
    }
    false
}

fn has_drug_entity(entities: &[EmrEntity]) -> bool {
    entities.iter().any(|entity| entity.kind == "drug")
}

fn risk_signals(text: &str, span: &EmrSpan, primary_dept: Option<&str>, entities: &[EmrEntity]) -> Vec<String> {
    let lower = text.to_lowercase();
    let mut out: Vec<String> = Vec::new();
    let mut push = |signal: &str| {
        if !out.iter().any(|item| item == signal) {
            out.push(signal.to_string());
        }
    };
    let has_drug = has_drug_entity(entities) || has_any(&lower, &["mg", "정", "주사", "캡슐", "tab"]);
    let other_dept = has_drug
        && (has_any(&lower, &["타과", "협진 처방", "협진처방"])
            || match (primary_dept, span.dept.as_deref()) {
                (Some(primary), Some(dept)) if !primary.trim().is_empty() && !dept.trim().is_empty() => {
                    !dept.contains(primary.trim()) && !primary.contains(dept.trim())
                }
                _ => false,
            });
    if other_dept {
        push("other_dept_rx");
    }
    if has_any(&lower, &["알레르기", "아나필락시스", "allergy", "anaphyla"]) {
        push("allergy_hx");
    }
    if abnormal_lab(text) {
        push("abnormal_lab");
    }
    if abnormal_vital(text) {
        push("abnormal_vital");
    }
    let sae_text = lower.replace("비중대", " ");
    if has_any(
        &sae_text,
        &["사망", "생명 위협", "생명위협", "입원", "재입원", "중환자실", "icu", "영구적 장애", "선천성 기형", "중대한 이상사례", "fatal", "death", "life-threatening"],
    ) && !RE_SAE_NEGATED.is_match(&sae_text)
    {
        push("sae_cue");
    }
    let admin = classify_admin_status(text, span);
    if (admin == "held" || admin == "not_administered") && (has_drug || has_any(&lower, &["mar"])) {
        push("mar_conflict");
    }
    out
}

pub fn tag_span(
    span: &EmrSpan,
    primary_dept: Option<&str>,
    reference_date: Option<&str>,
) -> EmrSpanAnnotation {
    let text = span.raw_excerpt.trim();
    let polarity = classify_polarity(text);
    let temporality = classify_temporality(text, span, reference_date);
    let admin_status = classify_admin_status(text, span);
    let experiencer = if has_any(text, &["가족", "보호자", "부인", "남편", "아들", "딸", "mother", "father", "family"]) {
        "family"
    } else {
        "patient"
    };
    let entities = extract_entities(text);
    let risk_signals = risk_signals(text, span, primary_dept, &entities);
    EmrSpanAnnotation {
        source_id: span.source_id.clone(),
        span_id: span.span_id.clone(),
        polarity: polarity.to_string(),
        temporality: temporality.to_string(),
        admin_status: admin_status.to_string(),
        experiencer: experiencer.to_string(),
        entities,
        risk_signals,
    }
}

/// 초기 풀 분류. 위험 신호가 있으면 Flagged로 표시한다.
/// 문단을 숨길지는 평가자만 정한다. 단어로 추측해 접으면 'BP 120/80. 전신 발진 발생함.' 같은 문단이 AI에게 가지 않는다.
pub fn initial_pool(annotation: &EmrSpanAnnotation) -> (&'static str, &'static str, &'static str) {
    if let Some(signal) = annotation.risk_signals.first() {
        let (code, label) = match signal.as_str() {
            "other_dept_rx" => ("OTHER_DEPT_RX", "타과 신규·변경 처방약"),
            "allergy_hx" => ("ALLERGY_HX", "과거 알레르기·아나필락시스력"),
            "abnormal_lab" => ("ABNORMAL_LAB", "이상 검사치"),
            "abnormal_vital" => ("ABNORMAL_VITAL", "이상 활력징후"),
            "sae_cue" => ("SAE_CUE", "SAE 단서"),
            "mar_conflict" => ("MAR_CONFLICT", "처방-MAR 불일치"),
            _ => ("RISK_SIGNAL", "자동 검토 후보"),
        };
        return ("flagged", code, label);
    }
    ("active", "ACTIVE", "핵심 임상 기록")
}

pub fn risk_signal_label(signal: &str) -> (&'static str, &'static str) {
    match signal {
        "other_dept_rx" => ("OTHER_DEPT_RX", "타과 신규·변경 처방약"),
        "allergy_hx" => ("ALLERGY_HX", "과거 알레르기·아나필락시스력"),
        "abnormal_lab" => ("ABNORMAL_LAB", "이상 검사치"),
        "abnormal_vital" => ("ABNORMAL_VITAL", "이상 활력징후"),
        "sae_cue" => ("SAE_CUE", "SAE 단서"),
        "mar_conflict" => ("MAR_CONFLICT", "처방-MAR 불일치"),
        _ => ("RISK_SIGNAL", "자동 검토 후보"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clinical::emr_index::segmenter::segment_emr;

    fn span_of(raw: &str, idx: usize) -> EmrSpan {
        let (spans, _, _) = segment_emr(raw, "s", "c");
        spans[idx].clone()
    }

    #[test]
    fn tags_negative_ros_scheduled_orders_and_mar_status() {
        let neg = span_of("ROS: 발진 없음, 오심 부인, no rash", 0);
        let ann = tag_span(&neg, None, Some("2026-12-16"));
        assert_eq!(ann.polarity, "negated");
        assert_eq!(initial_pool(&ann).0, "active");

        let scheduled = span_of("검사희망일 : 2027-01-25\n시행 예정", 0);
        let ann = tag_span(&scheduled, None, Some("2026-12-16"));
        assert_eq!(ann.temporality, "scheduled_future");
        assert_eq!(initial_pool(&ann).0, "active");

        let mar = span_of("08:00 합성약A 10mg PO X", 0);
        let ann = tag_span(&mar, None, Some("2026-12-16"));
        assert_eq!(ann.admin_status, "not_administered");
        assert!(ann.risk_signals.iter().any(|s| s == "mar_conflict"));
        assert_eq!(initial_pool(&ann).0, "flagged");
    }

    #[test]
    fn flags_abnormal_lab_vital_allergy_and_other_department_drugs() {
        let lab = span_of("AST 412 / ALT 538", 0);
        let ann = tag_span(&lab, None, Some("2026-12-16"));
        assert!(ann.risk_signals.iter().any(|s| s == "abnormal_lab"));

        let vital = span_of("BP 80/35 mmHg", 0);
        let ann = tag_span(&vital, None, Some("2026-12-16"));
        assert!(ann.risk_signals.iter().any(|s| s == "abnormal_vital"));

        let normal = span_of("BP 120/80 mmHg", 0);
        let ann = tag_span(&normal, None, Some("2026-12-16"));
        assert!(!ann.risk_signals.iter().any(|s| s == "abnormal_vital"));
        assert_eq!(initial_pool(&ann).0, "active");

        let allergy = span_of("과거 페니실린 알레르기 아나필락시스력", 0);
        let ann = tag_span(&allergy, None, Some("2026-12-16"));
        assert!(ann.risk_signals.iter().any(|s| s == "allergy_hx"));
        assert_eq!(initial_pool(&ann).0, "flagged");

        let other = span_of("외래경과 작성과: 호흡기내과 (2026-12-01)\n합성약B 5mg", 0);
        let ann = tag_span(&other, Some("심장내과"), Some("2026-12-16"));
        assert!(ann.risk_signals.iter().any(|s| s == "other_dept_rx"));
    }

    #[test]
    fn bullet_adverse_reaction_is_not_negated_and_prior_visit_worsening_stays_current() {
        let bullet = span_of("- 전신 발진 발생", 0);
        let ann = tag_span(&bullet, None, Some("2026-12-16"));
        assert_eq!(ann.polarity, "affirmed");
        assert_eq!(initial_pool(&ann).0, "active");

        let negative = span_of("- 발진 없음", 0);
        let ann = tag_span(&negative, None, Some("2026-12-16"));
        assert_eq!(ann.polarity, "negated");

        let worsening = span_of("이전 방문 대비 악화", 0);
        let ann = tag_span(&worsening, None, Some("2026-12-16"));
        assert_eq!(ann.temporality, "current");

        let history = span_of("과거력: 2024년 고혈압 진단", 0);
        let ann = tag_span(&history, None, Some("2026-12-16"));
        assert_eq!(ann.temporality, "historical");
    }

    #[test]
    fn mar_line_without_drug_tokens_does_not_pair_with_unrelated_order() {
        let raw = "08:00 미투약\n\n정규 오더 >\n  (1) 합성약B 5mg tab\n";
        let (spans, _, _) = segment_emr(raw, "s", "c");
        let doc = crate::clinical::emr_index::index_emr(raw, "c", Some("s"), None, Some("2026-12-16"));
        assert_eq!(spans.len(), doc.spans.len());
        let mar = doc.spans.iter().position(|span| span.raw_excerpt.contains("미투약")).unwrap();
        let order = doc.spans.iter().position(|span| span.raw_excerpt.contains("정규 오더")).unwrap();
        assert_eq!(doc.annotations[mar].admin_status, "not_administered");
        assert_eq!(doc.annotations[order].admin_status, "ordered_only");
        assert!(!doc.annotations[mar].risk_signals.iter().any(|s| s == "mar_conflict"));
        assert!(!doc.annotations[order].risk_signals.iter().any(|s| s == "mar_conflict"));
    }

    #[test]
    fn an_order_line_with_a_clock_and_route_is_not_an_administration_record() {
        for (raw, status) in [
            ("[처방 11:00] synthalpha 10mg IV once", "ordered_only"),
            ("<Order> 10:00 Synthalpha 1g IV q12h", "ordered_only"),
            ("[처방 10:00] Synthalpha 1g IV\n[간호 10:30] 연결 부위 이상 없음.", "unknown"),
            ("14:00 active bleeding 없음. report 작성함.", "unknown"),
            ("처방받은 약 10:00 복용함.", "administered"),
            ("[간호 10:30] Synthalpha 1g IV 투여함.", "administered"),
        ] {
            assert_eq!(tag_span(&span_of(raw, 0), None, None).admin_status, status, "{raw}");
        }
    }

    #[test]
    fn never_hides_a_paragraph_by_guessing_from_words() {
        for raw in [
            "BP 120/80 HR 80. 합성약A 투약 중 전신 발진 발생하여 중단함.",
            "전신 발진 발생함. 호흡곤란 부인.",
            "합성약A 투여함\n다음 방문일 시행 예정",
            "전신 발진 발생함.\n서명: 합성",
            "작성자: 합성의사\n서명: 합성",
        ] {
            let ann = tag_span(&span_of(raw, 0), None, Some("2026-12-16"));
            assert_ne!(initial_pool(&ann).0, "folded", "{raw}");
        }
    }
}
