use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhiMaskItem {
    pub token: String,
    pub category: String,
    pub label: String,
    pub original: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhiMaskResult {
    pub masked_text: String,
    pub tokens: HashMap<String, String>,
    #[serde(default)]
    pub items: Vec<PhiMaskItem>,
}

struct MaskSpec {
    prefix: &'static str,
    category: &'static str,
    label: &'static str,
}

struct MaskState {
    masked: String,
    tokens: HashMap<String, String>,
    items: Vec<PhiMaskItem>,
}

static RE_RRN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d{6}-?[1-8]\d{6}").unwrap());
static RE_EMAIL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}").unwrap());
static RE_MOBILE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"01[016789](?:[-.\s]\d{3,4}[-.\s]\d{4}|\d{7,8})").unwrap());
static RE_LANDLINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:02|0[3-6][1-5]|070)[-.\s]\d{3,4}[-.\s]\d{4}").unwrap());
static RE_DOB: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:생년월일|출생일|출생연월일|DOB|Birth(?:\s*Date)?|Date\s+of\s+Birth)\s*[:：=]?\s*(\d{4}[-./년]\s*\d{1,2}[-./월]\s*\d{1,2}일?|\d{6,8})",
    )
    .unwrap()
});
static RE_LABELED_MRN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:환자\s*등록번호|등록번호|병록번호|차트번호|환자번호|의무기록번호|MRN|Chart\s*(?:No\.?|#)|Hospital\s*(?:ID|No\.?))\s*[:：=#]?\s*([A-Za-z]?\d{2,4}-\d{4,6}|[A-Za-z]?\d{6,10})",
    )
    .unwrap()
});
static RE_STANDALONE_REG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d{4}-\d{4}").unwrap());
static RE_LABELED_PATIENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:[Pp]atient(?:[ \t]*[Nn]ame)?|환자(?:성명|명)?|성명)\s*[:：=]\s*([가-힣]{2,4}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})").unwrap()
});
static RE_LABELED_REPORTER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:[Rr]eporter|[Aa]uthor|[Pp]harmacist|[Pp]hysician|보고자|작성자|평가자|담당자|담당의|주치의|처방의|진료의|담당약사|평가약사|보고약사|간호사)(?:[ \t]*(?:[Nn]ame|성명|이름))?\s*[:：=]\s*([가-힣]{2,4}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})",
    )
    .unwrap()
});

const GENERIC_NON_NAMES: &[&str] = &[
    "미상",
    "불명",
    "없음",
    "환자",
    "성명",
    "이름",
    "익명",
    "해당없음",
    "남성",
    "여성",
    "소아",
    "성인",
    "약사",
    "의사",
    "간호사",
    "전문의",
    "전공의",
    "교수",
    "본인",
    "보호자",
    "의료진",
    "약제부",
    "약제팀",
    "원내",
    "외래",
    "병동",
    "담당약사",
    "담당의",
    "주치의",
    "확인되지",
    "보고서에",
    "기록됨",
    "기재됨",
    "미기재",
    "확인중",
    "미확인",
    "입력됨",
    "미입력",
];

const GENERIC_NON_NAMES_ASCII: &[&str] = &[
    "unknown",
    "none",
    "na",
    "anonymous",
    "patient",
    "reporter",
    "author",
    "pharmacist",
    "physician",
    "doctor",
    "nurse",
    "female",
    "male",
    "adult",
    "child",
    "normal",
    "negative",
    "positive",
    "rash",
    "fever",
    "diagnosis",
];

fn is_generic_non_name(val: &str) -> bool {
    GENERIC_NON_NAMES.contains(&val.trim())
}

fn is_auto_extracted_non_name(val: &str) -> bool {
    let trimmed = val.trim();
    if is_generic_non_name(trimmed) {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    GENERIC_NON_NAMES_ASCII.contains(&lower.as_str())
}

fn is_valid_rrn_yymmdd(s: &str) -> bool {
    let digits: Vec<u8> = s.bytes().filter(|b| b.is_ascii_digit()).collect();
    if digits.len() != 13 {
        return false;
    }
    let mm = (digits[2] - b'0') * 10 + (digits[3] - b'0');
    let dd = (digits[4] - b'0') * 10 + (digits[5] - b'0');
    (1..=12).contains(&mm) && (1..=31).contains(&dd)
}

fn has_digit_boundary(text: &str, start: usize, end: usize) -> bool {
    let prev_digit = start > 0
        && text[..start]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_digit());
    let next_digit = end < text.len()
        && text[end..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_digit());
    !prev_digit && !next_digit
}

fn has_hangul_suffix(text: &str, end: usize) -> bool {
    end < text.len()
        && text[end..]
            .chars()
            .next()
            .is_some_and(|c| ('가'..='힣').contains(&c))
}

fn has_ascii_alpha_suffix(text: &str, end: usize) -> bool {
    end < text.len()
        && text[end..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
}

fn preceded_by_issn_or_isbn(text: &str, start: usize) -> bool {
    let before = text[..start]
        .trim_end()
        .trim_end_matches([':', '：'])
        .trim_end();
    if before.len() < 4 {
        return false;
    }
    let tail = &before[before.len().saturating_sub(4)..];
    tail.eq_ignore_ascii_case("ISSN") || tail.eq_ignore_ascii_case("ISBN")
}

fn replace_with_digit_boundary(text: &mut String, needle: &str, replacement: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut count = 0;
    for (idx, _) in text.match_indices(needle) {
        if idx < last {
            continue;
        }
        let end = idx + needle.len();
        if has_digit_boundary(text, idx, end) {
            out.push_str(&text[last..idx]);
            out.push_str(replacement);
            last = end;
            count += 1;
        }
    }
    if count > 0 {
        out.push_str(&text[last..]);
        *text = out;
    }
    count
}

fn has_ascii_word_boundary(text: &str, start: usize, end: usize) -> bool {
    let prev_alpha = start > 0
        && text[..start]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphabetic());
    let next_alpha = end < text.len()
        && text[end..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic());
    !prev_alpha && !next_alpha
}

fn replace_with_ascii_word_boundary(text: &mut String, needle: &str, replacement: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut count = 0;
    for (idx, _) in text.match_indices(needle) {
        if idx < last {
            continue;
        }
        let end = idx + needle.len();
        if has_ascii_word_boundary(text, idx, end) {
            out.push_str(&text[last..idx]);
            out.push_str(replacement);
            last = end;
            count += 1;
        }
    }
    if count > 0 {
        out.push_str(&text[last..]);
        *text = out;
    }
    count
}

fn replace_exact(text: &mut String, needle: &str, replacement: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let count = text.matches(needle).count();
    if count > 0 {
        *text = text.replace(needle, replacement);
    }
    count
}

impl MaskState {
    fn new(text: &str) -> Self {
        Self {
            masked: text.to_string(),
            tokens: HashMap::new(),
            items: Vec::new(),
        }
    }

    fn record(&mut self, spec: &MaskSpec, val: &str, digit_boundary: bool) {
        if val.is_empty() || self.tokens.values().any(|v| v == val) {
            return;
        }
        let prefix_head = format!("[{}_", spec.prefix);
        let existing = self
            .tokens
            .keys()
            .filter(|k| k.starts_with(&prefix_head))
            .count();
        let tok = format!("[{}_{}]", spec.prefix, existing + 1);
        let replaced = if digit_boundary {
            replace_with_digit_boundary(&mut self.masked, val, &tok)
        } else if val.chars().any(|c| c.is_ascii_alphabetic()) && val.is_ascii() {
            replace_with_ascii_word_boundary(&mut self.masked, val, &tok)
        } else {
            replace_exact(&mut self.masked, val, &tok)
        };
        if replaced > 0 {
            self.tokens.insert(tok.clone(), val.to_string());
            self.items.push(PhiMaskItem {
                token: tok,
                category: spec.category.to_string(),
                label: spec.label.to_string(),
                original: val.to_string(),
                count: replaced,
            });
        }
    }

    fn mask_regex(
        &mut self,
        re: &Regex,
        spec: &MaskSpec,
        digit_boundary: bool,
        filter: fn(&str, usize, usize) -> bool,
    ) {
        let matches: Vec<String> = re
            .find_iter(&self.masked)
            .filter(|m| {
                (!digit_boundary || has_digit_boundary(&self.masked, m.start(), m.end()))
                    && filter(&self.masked, m.start(), m.end())
            })
            .map(|m| m.as_str().to_string())
            .collect();

        for val in matches {
            self.record(spec, &val, digit_boundary);
        }
    }

    fn mask_capture(
        &mut self,
        re: &Regex,
        spec: &MaskSpec,
        digit_boundary_fn: fn(&str) -> bool,
        filter: fn(&str, usize, usize, &str) -> bool,
    ) {
        let matches: Vec<String> = re
            .captures_iter(&self.masked)
            .filter_map(|caps| caps.get(1))
            .filter(|m| filter(&self.masked, m.start(), m.end(), m.as_str()))
            .map(|m| m.as_str().to_string())
            .collect();

        for val in matches {
            self.record(spec, &val, digit_boundary_fn(&val));
        }
    }
}

pub fn mask_phi(text: &str, patient_names: &[&str]) -> PhiMaskResult {
    mask_phi_with_extras(text, patient_names, &[])
}

pub fn mask_phi_with_extras(
    text: &str,
    patient_names: &[&str],
    extra_terms: &[&str],
) -> PhiMaskResult {
    const PATIENT_SPEC: MaskSpec = MaskSpec {
        prefix: "PATIENT",
        category: "patient",
        label: "환자 성명",
    };
    const EXTRA_SPEC: MaskSpec = MaskSpec {
        prefix: "MASK",
        category: "custom",
        label: "추가 마스킹",
    };
    const RRN_SPEC: MaskSpec = MaskSpec {
        prefix: "RRN",
        category: "rrn",
        label: "주민·외국인등록번호",
    };
    const EMAIL_SPEC: MaskSpec = MaskSpec {
        prefix: "EMAIL",
        category: "email",
        label: "이메일",
    };
    const PHONE_SPEC: MaskSpec = MaskSpec {
        prefix: "PHONE",
        category: "phone",
        label: "연락처",
    };
    const DOB_SPEC: MaskSpec = MaskSpec {
        prefix: "DOB",
        category: "dob",
        label: "생년월일",
    };
    const REG_SPEC: MaskSpec = MaskSpec {
        prefix: "REG",
        category: "reg",
        label: "등록·병록번호",
    };
    const REPORTER_SPEC: MaskSpec = MaskSpec {
        prefix: "REPORTER",
        category: "reporter",
        label: "보고자·의료진 성명",
    };

    let mut state = MaskState::new(text);

    // 1. Explicit patient names (longest first)
    let mut names: Vec<&str> = patient_names
        .iter()
        .copied()
        .map(str::trim)
        .filter(|s| s.chars().count() >= 2 && !is_generic_non_name(s))
        .collect();
    names.sort_by_key(|b| std::cmp::Reverse(b.chars().count()));
    names.dedup();
    for name in names {
        state.record(&PATIENT_SPEC, name, false);
    }

    // 2. Explicit extra terms (longest first)
    let mut extras: Vec<&str> = extra_terms
        .iter()
        .copied()
        .map(str::trim)
        .filter(|s| s.chars().count() >= 2)
        .collect();
    extras.sort_by_key(|b| std::cmp::Reverse(b.chars().count()));
    extras.dedup();
    for term in extras {
        let is_digits_only = term.chars().all(|c| c.is_ascii_digit());
        state.record(&EXTRA_SPEC, term, is_digits_only);
    }

    // 3. Korean RRN & Foreigner Registration Number
    state.mask_regex(&RE_RRN, &RRN_SPEC, true, |src, start, end| {
        is_valid_rrn_yymmdd(&src[start..end])
    });

    // 4. Email addresses
    state.mask_regex(&RE_EMAIL, &EMAIL_SPEC, false, |_, _, _| true);

    // 5. Mobile & Landline phone numbers
    state.mask_regex(&RE_MOBILE, &PHONE_SPEC, true, |_, _, _| true);
    state.mask_regex(&RE_LANDLINE, &PHONE_SPEC, true, |_, _, _| true);

    // 6. Labeled Dates of Birth only (never clinical event dates)
    state.mask_capture(
        &RE_DOB,
        &DOB_SPEC,
        |val| val.chars().all(|c| c.is_ascii_digit()),
        |src, start, end, val| {
            !val.chars().all(|c| c.is_ascii_digit()) || has_digit_boundary(src, start, end)
        },
    );

    // 7a. Labeled MRN / Hospital registration / Chart number variations
    state.mask_capture(
        &RE_LABELED_MRN,
        &REG_SPEC,
        |_| true,
        |src, start, end, _| has_digit_boundary(src, start, end),
    );

    // 7b. Standalone legacy 4-4 registration numbers (skipping ISSN / ISBN)
    state.mask_regex(&RE_STANDALONE_REG, &REG_SPEC, true, |src, start, _| {
        !preceded_by_issn_or_isbn(src, start)
    });

    // 8. Labeled patient names
    state.mask_capture(
        &RE_LABELED_PATIENT,
        &PATIENT_SPEC,
        |_| false,
        |src, _, end, val| {
            !is_auto_extracted_non_name(val)
                && !has_hangul_suffix(src, end)
                && !has_ascii_alpha_suffix(src, end)
        },
    );

    // 9. Labeled reporter / clinician names
    state.mask_capture(
        &RE_LABELED_REPORTER,
        &REPORTER_SPEC,
        |_| false,
        |src, _, end, val| {
            !is_auto_extracted_non_name(val)
                && !has_hangul_suffix(src, end)
                && !has_ascii_alpha_suffix(src, end)
        },
    );

    PhiMaskResult {
        masked_text: state.masked,
        tokens: state.tokens,
        items: state.items,
    }
}

pub fn unmask_phi(text: &str, tokens: &HashMap<String, String>) -> String {
    let mut restored = text.to_string();
    let mut ordered: Vec<(&String, &String)> = tokens.iter().collect();
    ordered.sort_by_key(|(k, _)| std::cmp::Reverse(k.len()));
    for (token, original) in ordered {
        restored = restored.replace(token, original);
    }
    restored
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_and_restores_patient_names_and_reg_numbers() {
        let raw = "환자 박OO (2405-8831) 59세 여성에게 다잘렉스주 투여, 박OO 회복됨";
        let res = mask_phi(raw, &["박OO"]);
        assert!(!res.masked_text.contains("박OO"));
        assert!(!res.masked_text.contains("2405-8831"));
        assert!(res.masked_text.contains("[PATIENT_1]"));
        assert!(res.masked_text.contains("[REG_1]"));

        let llm_reply = "[PATIENT_1] ([REG_1]) 환자의 경과를 정리했습니다. [PATIENT_1]은 회복됨.";
        let restored = unmask_phi(llm_reply, &res.tokens);
        assert_eq!(restored, "박OO (2405-8831) 환자의 경과를 정리했습니다. 박OO은 회복됨.");
    }

    #[test]
    fn masks_hangul_adjacent_reg_numbers_rrn_and_phone() {
        let raw = "등록번호2405-8831번 환자 670101-2123456 무하이픈 6701012123456 연락처 010-1234-5678 / 01012345678";
        let res = mask_phi(raw, &[]);
        assert!(!res.masked_text.contains("2405-8831"));
        assert!(!res.masked_text.contains("670101-2123456"));
        assert!(!res.masked_text.contains("6701012123456"));
        assert!(!res.masked_text.contains("010-1234-5678"));
        assert!(!res.masked_text.contains("01012345678"));
        assert_eq!(unmask_phi(&res.masked_text, &res.tokens), raw);
    }

    #[test]
    fn masks_expanded_phi_variants_and_extra_terms_with_roundtrip() {
        let raw = concat!(
            "환자명: 이서연 (59/F), 생년월일: 1967-01-01\n",
            "병록번호: 01234567, 차트번호 24-123456, MRN: A1234567, 외국인번호 900101-5123456\n",
            "연락처 02-1234-5678 / 010.1234.5678, 이메일 clinician@example.org\n",
            "보고자: 김지훈 (한국합성병원)"
        );
        let res = mask_phi_with_extras(raw, &[], &["한국합성병원"]);
        for leaked in [
            "이서연",
            "1967-01-01",
            "01234567",
            "24-123456",
            "A1234567",
            "900101-5123456",
            "02-1234-5678",
            "010.1234.5678",
            "clinician@example.org",
            "김지훈",
            "한국합성병원",
        ] {
            assert!(!res.masked_text.contains(leaked), "leaked {leaked} in {}", res.masked_text);
        }
        assert!(res.masked_text.contains("환자명: [PATIENT_1]"));
        assert!(res.masked_text.contains("생년월일: [DOB_1]"));
        assert!(res.masked_text.contains("보고자: [REPORTER_1] ([MASK_1])"));
        assert!(res.items.iter().any(|i| i.category == "dob" && i.token == "[DOB_1]"));
        assert!(res.items.iter().any(|i| i.category == "reporter" && i.token == "[REPORTER_1]"));
        assert!(res.items.iter().any(|i| i.category == "email" && i.token == "[EMAIL_1]"));
        assert!(res.items.iter().any(|i| i.category == "custom" && i.token == "[MASK_1]"));
        assert_eq!(unmask_phi(&res.masked_text, &res.tokens), raw);
    }

    #[test]
    fn avoids_false_positives_on_clinical_dates_citations_doses_and_generic_roles() {
        let raw = concat!(
            "투약일: 2026-05-12, 발현일 2026.05.14, 용량 500 mg / 1000 mL\n",
            "PMID: 12345678, ISSN 1234-5678, 로트번호 9999991234567\n",
            "보고자: 약제팀, 담당약사: 미상\n",
            "환자 성명: 확인되지 않음\n",
            "환자 성명: 보고서에 기록됨"
        );
        let res = mask_phi(raw, &["미상"]);
        assert_eq!(res.masked_text, raw);
        assert!(res.tokens.is_empty());
        assert!(res.items.is_empty());
    }

    #[test]
    fn masks_labeled_english_names_while_preserving_generic_or_clinical_phrases() {
        let raw = concat!(
            "환자명: Jane Doe\n",
            "환자: 홍길동\n",
            "보고자:\n김지훈\n",
            "Patient Name: John Smith\n",
            "Reporter: KIM MINSU\n",
            "Patient: Unknown\n",
            "Patient: fever and rash\n",
            "Na 경과"
        );
        let res = mask_phi(raw, &["Na"]);
        assert!(!res.masked_text.contains("Jane Doe"));
        assert!(!res.masked_text.contains("홍길동"));
        assert!(!res.masked_text.contains("김지훈"));
        assert!(!res.masked_text.contains("John Smith"));
        assert!(!res.masked_text.contains("KIM MINSU"));
        assert!(!res.masked_text.contains("Na 경과"));
        assert!(res.masked_text.contains("Patient: Unknown"));
        assert!(res.masked_text.contains("Patient: fever and rash"));
        assert_eq!(unmask_phi(&res.masked_text, &res.tokens), raw);
    }
}
