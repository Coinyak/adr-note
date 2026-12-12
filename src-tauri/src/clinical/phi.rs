use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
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

/// A value the case already knows is an identifier, not a manual extra word.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StructuredPhiTerm {
    pub category: String,
    pub value: String,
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
    reserved_tokens: HashSet<String>,
    prefix_counts: HashMap<String, usize>,
}

static RE_RRN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d{6}[-.\s/－]?[1-8]\d{6}").unwrap());
static RE_EMAIL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}").unwrap());
static RE_MOBILE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"01[016789](?:[-.\s]\d{3,4}[-.\s]\d{4}|\d{7,8})").unwrap());
static RE_LANDLINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:02|0[3-6][1-5]|070)[-.\s]\d{3,4}[-.\s]\d{4}").unwrap());
static RE_PHONE_COUNTRY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\+?82[-.\s]?0?1[016789][-.\s]?\d{3,4}[-.\s]?\d{4}").unwrap()
});
static RE_PHONE_PAREN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\(0\d{1,2}\)\s*\d{3,4}[-.\s]\d{4}").unwrap());
static RE_PHONE_050: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"050[-.\s]?\d{3,4}[-.\s]\d{4}").unwrap());
static RE_DOB: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:생년월일|생일|출생일|출생연월일|출생|DOB|D\.O\.B\.?|Birth(?:\s*Date)?|Born|Date\s+of\s+Birth)\s*[:：=]?\s*(\d{2,4}[-./년]\s*\d{1,2}[-./월]\s*\d{1,2}일?|\d{6,8})",
    )
    .unwrap()
});
static RE_LABELED_MRN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:환자\s*등록번호|등록\s*번호|병록번호|차트\s*번호|환자\s*번호|수진\s*번호|접수\s*번호|진료\s*번호|의무기록번호|환자\s*ID|MRN|Chart\s*(?:No\.?|#)|Hospital\s*(?:ID|No\.?))\s*[:：=#]?\s*([A-Za-z]{1,2}\d{5,10}|[A-Za-z]?\d{2,4}-\d{4,6}|[A-Za-z]?\d{6,10})",
    )
    .unwrap()
});
static RE_STANDALONE_REG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d{4}-\d{4}").unwrap());
static RE_ADDRESS_LABEL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:주소|거주지|Address)").unwrap());
const CONFIRMED_COMPOUND_ADDRESS_LABELS: &[&str] = &["배송주소", "도로명주소"];
static RE_LABELED_PATIENT_EXPLICIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:Patient\s*Name|환자\s*이름|환자\s*(?:성명|명)|성명|보호자\s*(?:명|성명|이름)?|Guardian(?:\s*Name)?)\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Za-z][A-Za-z*]{1,19}(?:[ \t]+[A-Za-z][A-Za-z*]{1,19}){0,2})").unwrap()
});
static RE_LABELED_PATIENT_GENERIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:[Pp]atient|환자(?:성명|명|이름)?)\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})").unwrap()
});
static RE_LABELED_REPORTER_EXPLICIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:Reporter\s*Name|Author\s*Name|성명|보호자\s*(?:명|성명|이름)?|Guardian(?:\s*Name)?)\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Za-z][A-Za-z*]{1,19}(?:[ \t]+[A-Za-z][A-Za-z*]{1,19}){0,2})").unwrap()
});
static RE_LABELED_REPORTER_GENERIC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:[Rr]eporter|[Aa]uthor|[Pp]harmacist|[Pp]hysician|보고자|작성자|평가자|담당자|담당의|주치의|처방의|진료의|담당약사|평가약사|보고약사|간호사|보호자|Guardian)(?:[ \t]*(?:[Nn]ame|성명|이름))?\s*[:：=]\s*([가-힣]{2,5}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})",
    )
    .unwrap()
});
static RE_TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[[A-Z]+_\d+\]").unwrap());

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

fn is_digit_like(ch: char) -> bool {
    ch.is_ascii_digit() || ('０'..='９').contains(&ch)
}

fn has_digit_boundary(text: &str, start: usize, end: usize) -> bool {
    let prev_digit = start > 0
        && text[..start]
            .chars()
            .next_back()
            .is_some_and(is_digit_like);
    let next_digit = end < text.len()
        && text[end..]
            .chars()
            .next()
            .is_some_and(is_digit_like);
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
    let tail_start = before
        .char_indices()
        .rev()
        .nth(3)
        .map(|(idx, _)| idx)
        .unwrap_or(0);
    let tail = &before[tail_start..];
    tail.eq_ignore_ascii_case("ISSN") || tail.eq_ignore_ascii_case("ISBN")
}

const PROMPT_SPLIT: &str = "<<<ADR_NOTE_PROMPT_SPLIT>>>";

fn normalize_full_width_digits_str(input: &str) -> String {
    input
        .chars()
        .map(|ch| {
            if ('０'..='９').contains(&ch) {
                char::from_u32(ch as u32 - 0xfee0).unwrap_or(ch)
            } else {
                ch
            }
        })
        .collect()
}

fn is_protected_span(text: &str, start: usize, end: usize) -> bool {
    if let Some(open) = text[..end].rfind('[') {
        if let Some(close_rel) = text[open..].find(']') {
            let close = open + close_rel + 1;
            if open < end
                && close > start
                && RE_TOKEN
                    .find(&text[open..close])
                    .is_some_and(|found| found.start() == 0 && found.end() == close - open)
            {
                return true;
            }
        }
    }
    let mut search = 0;
    while let Some(rel) = text[search..].find(PROMPT_SPLIT) {
        let idx = search + rel;
        if idx < end && idx + PROMPT_SPLIT.len() > start {
            return true;
        }
        search = idx + 1;
    }
    false
}

#[derive(Clone, Copy)]
enum BoundaryMode {
    Exact,
    Digit,
    AsciiWord,
}

type ReplacementFilter<'a> = &'a dyn Fn(&str, usize, usize) -> bool;

fn replace_with_mode(
    text: &mut String,
    needle: &str,
    replacement: &str,
    mode: BoundaryMode,
    filter: Option<ReplacementFilter<'_>>,
) -> usize {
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
        if is_protected_span(text, idx, end) {
            continue;
        }
        let boundary_ok = match mode {
            BoundaryMode::Exact => true,
            BoundaryMode::Digit => has_digit_boundary(text, idx, end),
            BoundaryMode::AsciiWord => has_ascii_word_boundary(text, idx, end),
        };
        if boundary_ok && filter.is_none_or(|check| check(text, idx, end)) {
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

struct NormalizedText {
    text: String,
    char_orig_starts: Vec<usize>,
    char_norm_starts: Vec<usize>,
}

impl NormalizedText {
    fn new(original: &str) -> Self {
        let mut text = String::with_capacity(original.len());
        let mut char_orig_starts = Vec::with_capacity(original.chars().count() + 1);
        let mut char_norm_starts = Vec::with_capacity(original.chars().count() + 1);
        for (idx, ch) in original.char_indices() {
            char_orig_starts.push(idx);
            char_norm_starts.push(text.len());
            if ('０'..='９').contains(&ch) {
                text.push(char::from_u32(ch as u32 - 0xfee0).unwrap_or(ch));
            } else {
                text.push(ch);
            }
        }
        char_orig_starts.push(original.len());
        char_norm_starts.push(text.len());
        Self {
            text,
            char_orig_starts,
            char_norm_starts,
        }
    }

    fn orig_range(&self, start: usize, end: usize) -> (usize, usize) {
        let start_char = self.char_norm_starts.partition_point(|&idx| idx < start);
        let end_char = self.char_norm_starts.partition_point(|&idx| idx < end);
        self.orig_range_chars(start_char, end_char)
    }

    fn orig_range_chars(&self, start_char: usize, end_char: usize) -> (usize, usize) {
        (
            self.char_orig_starts[start_char],
            self.char_orig_starts[end_char],
        )
    }
}

const DOB_LABELS: &[&str] = &[
    "생년월일", "생일", "출생일", "출생연월일", "출생", "DOB", "D.O.B.", "D.O.B", "Birth",
    "Birth Date", "Born", "Date of Birth",
];
const ADDRESS_LABELS: &[&str] = &["주소", "거주지", "Address"];
const REG_LABELS: &[&str] = &[
    "환자 등록번호", "등록번호", "등록 번호", "병록번호", "차트번호", "차트 번호", "환자번호",
    "환자 번호", "수진번호", "수진 번호", "접수번호", "접수 번호", "진료번호", "진료 번호",
    "의무기록번호", "환자ID", "환자 ID", "MRN", "Chart No", "Chart No.", "Hospital ID",
    "Hospital No",
];

fn preceded_by_any_label(text: &str, start: usize, labels: &[&str]) -> bool {
    let line_start = text[..start].rfind('\n').map_or(0, |idx| idx + 1);
    let before = text[line_start..start]
        .trim_end()
        .trim_end_matches([':', '：', '=', '#'])
        .trim_end()
        .to_lowercase();
    labels.iter().any(|label| before.ends_with(&label.to_lowercase()))
}

/// Where the value starts after a core address label and its `:`/`=` separator.
fn address_value_start(text: &str, label_end: usize) -> Option<usize> {
    let mut idx = label_end;
    while idx < text.len() && matches!(text.as_bytes()[idx], b' ' | b'\t') {
        idx += 1;
    }
    let separator = text.get(idx..)?.chars().next()?;
    if !matches!(separator, ':' | '：' | '=') {
        return None;
    }
    idx += separator.len_utf8();
    while idx < text.len() && matches!(text.as_bytes()[idx], b' ' | b'\t') {
        idx += 1;
    }
    Some(idx)
}

/// After a clear field separator the whole Hangul run belongs to the label
/// (환자보호자우편물수령주소). Without a separator only a confirmed compound
/// label may claim a prefix; any other preceding Hangul stays in the address
/// value and is masked, so an ambiguous prefix is never left exposed.
fn resolve_address_label_start(text: &str, core_start: usize, core_end: usize) -> usize {
    let mut run_start = core_start;
    while run_start > 0 {
        let prev = text[..run_start].chars().next_back().unwrap();
        if !('가'..='힣').contains(&prev) {
            break;
        }
        run_start -= prev.len_utf8();
    }
    if run_start == core_start {
        return core_start;
    }
    let before = text[..run_start].trim_end_matches([' ', '\t']);
    if before
        .chars()
        .next_back()
        .is_some_and(|ch| matches!(ch, '/' | ',' | ';' | '|'))
    {
        return run_start;
    }
    for label in CONFIRMED_COMPOUND_ADDRESS_LABELS {
        if let Some(label_start) = core_end.checked_sub(label.len()) {
            if label_start >= run_start && text.get(label_start..core_end) == Some(*label) {
                return label_start;
            }
        }
    }
    core_start
}

static RE_CONTEXT_BEFORE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:PMID|ISSN|ISBN|DOI|로트|Lot)\s*[:：=#]?\s*$").unwrap()
});
static RE_DOSE_AFTER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:mg|g|kg|mL|ml|L|IU|unit|units|정|캡슐|tab|밀리그램|그램|밀리리터)\b")
        .unwrap()
});
static RE_DATE_AFTER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*[-./년월]\s*\d").unwrap());
static RE_DATE_BEFORE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d{2,4}\s*[-./년월]\s*$").unwrap());
static RE_NEXT_FIELD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:[ \t]*[/,;|][ \t]*|[ \t]+)(?:(?:연락처|전화|휴대|Phone|Tel|Mobile|이메일|Email|등록번호|환자|비고|Note|투약량|용량|복용량|처방량|Dose|Dosage)[ \t]*[:：=]|(?:연락처|전화|휴대|Phone|Tel|Mobile|이메일|Email)[ \t]+(?:\[[A-Z]+_\d+\]|\+?\d|\(0?\d|[A-Za-z0-9._%+-]+@))",
    )
    .unwrap()
});

fn is_specific_structured_address(value: &str) -> bool {
    value.chars().count() >= 8 && value.chars().any(|ch| ch.is_whitespace() || ch.is_ascii_digit())
}

fn is_clinical_or_literature_context(text: &str, start: usize, end: usize) -> bool {
    let mut before_start = start.saturating_sub(20);
    while before_start > 0 && !text.is_char_boundary(before_start) {
        before_start -= 1;
    }
    let before = &text[before_start..start];
    let mut after_end = (end + 14).min(text.len());
    while after_end > end && !text.is_char_boundary(after_end) {
        after_end -= 1;
    }
    let after = &text[end..after_end];
    RE_CONTEXT_BEFORE.is_match(before)
        || RE_DOSE_AFTER.is_match(after)
        || RE_DATE_AFTER.is_match(after)
        || RE_DATE_BEFORE.is_match(before)
}

impl MaskState {
    fn new(text: &str) -> Self {
        let mut reserved_tokens = HashSet::new();
        for found in RE_TOKEN.find_iter(text) {
            reserved_tokens.insert(found.as_str().to_string());
        }
        Self {
            masked: text.to_string(),
            tokens: HashMap::new(),
            items: Vec::new(),
            reserved_tokens,
            prefix_counts: HashMap::new(),
        }
    }

    fn next_token(&self, prefix: &str) -> (String, usize) {
        let mut next_idx = self.prefix_counts.get(prefix).copied().unwrap_or(0) + 1;
        loop {
            let tok = format!("[{}_{}]", prefix, next_idx);
            if !self.reserved_tokens.contains(&tok) && !self.tokens.contains_key(&tok) {
                return (tok, next_idx);
            }
            next_idx += 1;
        }
    }

    fn commit_token(&mut self, prefix: &str, tok: &str, next_idx: usize) {
        self.prefix_counts.insert(prefix.to_string(), next_idx);
        self.reserved_tokens.insert(tok.to_string());
    }

    fn record_mode(
        &mut self,
        spec: &MaskSpec,
        val: &str,
        mode: BoundaryMode,
        filter: Option<ReplacementFilter<'_>>,
    ) -> usize {
        if val.is_empty() {
            return 0;
        }
        let (tok, next_idx) = self.next_token(spec.prefix);
        let replaced = replace_with_mode(&mut self.masked, val, &tok, mode, filter);
        if replaced == 0 {
            return 0;
        }
        self.commit_token(spec.prefix, &tok, next_idx);
        self.tokens.insert(tok.clone(), val.to_string());
        self.items.push(PhiMaskItem {
            token: tok,
            category: spec.category.to_string(),
            label: spec.label.to_string(),
            original: val.to_string(),
            count: replaced,
        });
        replaced
    }

    fn record(&mut self, spec: &MaskSpec, val: &str, digit_boundary: bool) -> usize {
        let mode = if digit_boundary {
            BoundaryMode::Digit
        } else if val.chars().any(|c| c.is_ascii_alphabetic()) && val.is_ascii() {
            BoundaryMode::AsciiWord
        } else {
            BoundaryMode::Exact
        };
        self.record_mode(spec, val, mode, None)
    }

    fn record_labeled(
        &mut self,
        spec: &MaskSpec,
        val: &str,
        labels: &[&str],
        require_right_boundary: bool,
    ) -> usize {
        if val.is_empty() {
            return 0;
        }
        let snapshot = self.masked.clone();
        let normalized = NormalizedText::new(&snapshot);
        let normalized_val = normalize_full_width_digits_str(val);
        if normalized_val.is_empty() {
            return 0;
        }
        let mut offsets = Vec::new();
        let mut search = 0;
        while let Some(rel) = normalized.text[search..].find(&normalized_val) {
            let start = search + rel;
            let end = start + normalized_val.len();
            let right_ok = !require_right_boundary
                || normalized.text[end..]
                    .chars()
                    .next()
                    .is_none_or(|ch| !is_digit_like(ch) && !ch.is_ascii_alphabetic());
            if right_ok && preceded_by_any_label(&normalized.text, start, labels) {
                let (orig_start, orig_end) = normalized.orig_range(start, end);
                if !is_protected_span(&snapshot, orig_start, orig_end) {
                    offsets.push((
                        orig_start,
                        orig_end,
                        snapshot[orig_start..orig_end].to_string(),
                    ));
                }
            }
            search = end;
        }
        self.record_ranges(spec, offsets)
    }

    fn record_normalized_occurrences(
        &mut self,
        spec: &MaskSpec,
        value: &str,
        require_right_boundary: bool,
        filter: fn(&str, usize, usize) -> bool,
    ) -> usize {
        let snapshot = self.masked.clone();
        let normalized = NormalizedText::new(&snapshot);
        let normalized_val = normalize_full_width_digits_str(value);
        if normalized_val.is_empty() {
            return 0;
        }
        let mut ranges = Vec::new();
        let mut search = 0;
        while let Some(rel) = normalized.text[search..].find(&normalized_val) {
            let start = search + rel;
            let end = start + normalized_val.len();
            let right_ok = !require_right_boundary
                || normalized.text[end..]
                    .chars()
                    .next()
                    .is_none_or(|ch| !is_digit_like(ch) && !ch.is_ascii_alphabetic());
            if right_ok && filter(&normalized.text, start, end) {
                let (orig_start, orig_end) = normalized.orig_range(start, end);
                if !is_protected_span(&snapshot, orig_start, orig_end) {
                    ranges.push((orig_start, orig_end, snapshot[orig_start..orig_end].to_string()));
                }
            }
            search = end;
        }
        self.record_ranges(spec, ranges)
    }

    fn record_ranges(
        &mut self,
        spec: &MaskSpec,
        mut ranges: Vec<(usize, usize, String)>,
    ) -> usize {
        if ranges.is_empty() {
            return 0;
        }
        // Replacing overlapping or duplicate ranges would shift the offsets of
        // the later replacements and corrupt the text, so keep one
        // non-overlapping range per value before grouping them.
        ranges.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut kept: Vec<(usize, usize, String)> = Vec::new();
        let mut last_end = 0;
        for range in ranges {
            if range.1 <= range.0 || range.0 < last_end {
                continue;
            }
            last_end = range.1;
            kept.push(range);
        }
        if kept.is_empty() {
            return 0;
        }
        let mut groups: Vec<(String, Vec<(usize, usize)>)> = Vec::new();
        for (start, end, original) in &kept {
            if let Some((_, offsets)) = groups.iter_mut().find(|(value, _)| value == original) {
                offsets.push((*start, *end));
            } else {
                groups.push((original.clone(), vec![(*start, *end)]));
            }
        }
        let mut replacements: Vec<(usize, usize, String)> = Vec::new();
        for (original, offsets) in groups {
            let (tok, next_idx) = self.next_token(spec.prefix);
            self.commit_token(spec.prefix, &tok, next_idx);
            self.tokens.insert(tok.clone(), original.clone());
            self.items.push(PhiMaskItem {
                token: tok.clone(),
                category: spec.category.to_string(),
                label: spec.label.to_string(),
                original,
                count: offsets.len(),
            });
            for (start, end) in offsets {
                replacements.push((start, end, tok.clone()));
            }
        }
        replacements.sort_by_key(|(start, _, _)| std::cmp::Reverse(*start));
        let mut masked = self.masked.clone();
        for (start, end, tok) in replacements {
            masked.replace_range(start..end, &tok);
        }
        self.masked = masked;
        kept.len()
    }

    fn mask_regex(
        &mut self,
        re: &Regex,
        spec: &MaskSpec,
        digit_boundary: bool,
        filter: fn(&str, usize, usize) -> bool,
    ) {
        let snapshot = self.masked.clone();
        let normalized = NormalizedText::new(&snapshot);
        let mut collected = Vec::new();
        for found in re.find_iter(&normalized.text) {
            if (!digit_boundary || has_digit_boundary(&normalized.text, found.start(), found.end()))
                && filter(&normalized.text, found.start(), found.end())
            {
                let (start, end) = normalized.orig_range(found.start(), found.end());
                collected.push((start, end, snapshot[start..end].to_string()));
            }
        }
        self.record_ranges(spec, collected);
    }

    fn mask_capture(
        &mut self,
        re: &Regex,
        spec: &MaskSpec,
        digit_boundary_fn: fn(&str) -> bool,
        filter: fn(&str, usize, usize, &str) -> bool,
    ) {
        let snapshot = self.masked.clone();
        let normalized = NormalizedText::new(&snapshot);
        let mut collected = Vec::new();
        for caps in re.captures_iter(&normalized.text) {
            let Some(found) = caps.get(1) else { continue };
            if filter(&normalized.text, found.start(), found.end(), found.as_str()) {
                let (start, end) = normalized.orig_range(found.start(), found.end());
                collected.push((snapshot[start..end].to_string(), digit_boundary_fn(found.as_str())));
            }
        }
        for (val, digit_boundary) in collected {
            self.record(spec, &val, digit_boundary);
        }
    }

    fn mask_capture_ranges(
        &mut self,
        re: &Regex,
        spec: &MaskSpec,
        filter: fn(&str, usize, usize, &str) -> bool,
    ) {
        let snapshot = self.masked.clone();
        let normalized = NormalizedText::new(&snapshot);
        let mut ranges = Vec::new();
        for caps in re.captures_iter(&normalized.text) {
            let Some(found) = caps.get(1) else { continue };
            if filter(&normalized.text, found.start(), found.end(), found.as_str()) {
                let (start, end) = normalized.orig_range(found.start(), found.end());
                ranges.push((start, end, snapshot[start..end].to_string()));
            }
        }
        self.record_ranges(spec, ranges);
    }

    fn mask_labeled_address(&mut self, spec: &MaskSpec) {
        let snapshot = self.masked.clone();
        let normalized = NormalizedText::new(&snapshot);
        let mut ranges = Vec::new();
        // Collect every label against one snapshot before replacing any of them.
        // Replacing per label would shift the offsets of the following ones.
        let labels: Vec<(usize, usize)> = RE_ADDRESS_LABEL
            .find_iter(&normalized.text)
            .filter_map(|found| {
                let core_start = found.start();
                let core_end = found.end();
                let value_start = address_value_start(&normalized.text, core_end)?;
                Some((
                    resolve_address_label_start(&normalized.text, core_start, core_end),
                    value_start,
                ))
            })
            .collect();
        let mut next_newline = normalized.text.find('\n');
        for (idx, &(_, value_start)) in labels.iter().enumerate() {
            // Labels are ordered, so the next newline only moves forward.
            while let Some(newline) = next_newline {
                if newline >= value_start {
                    break;
                }
                let search_from = newline + 1;
                next_newline = normalized
                    .text
                    .get(search_from..)
                    .and_then(|rest| rest.find('\n'))
                    .map(|offset| search_from + offset);
            }
            let line_end = next_newline.unwrap_or(normalized.text.len());
            // The value ends at the next field or at the next address label on
            // the same line, whichever comes first. Both bounds come from the
            // same label positions so consecutive and compound labels agree.
            let rest_limit = labels
                .get(idx + 1)
                .map_or(line_end, |&(next_start, _)| next_start.min(line_end));
            let rest = &normalized.text[value_start..rest_limit];
            let cut = RE_NEXT_FIELD
                .find(rest)
                .map_or(rest.len(), |m| m.start());
            // A trailing separator or whitespace introduces the next field or
            // label, so it stays out of the address value.
            let raw = rest[..cut].trim_end_matches(|ch: char| {
                ch.is_whitespace() || matches!(ch, '/' | ',' | ';' | '|')
            });
            let value = raw.trim();
            if value.chars().count() < 2 {
                continue;
            }
            let leading = raw.len() - raw.trim_start().len();
            let value_start_idx = leading;
            let value_end_idx = leading + value.len();
            let base_char = normalized.text[..value_start].chars().count();
            // The metadata value may already contain a token. Keep the token and
            // mask each remaining fragment so a building or unit number after a
            // known address is not left in the request body.
            let mut push_segment = |from: usize, to: usize| {
                let segment = &raw[from..to];
                let segment_value = segment.trim();
                if segment_value.chars().count() < 2 {
                    return;
                }
                let segment_leading = segment.len() - segment.trim_start().len();
                let start_char = base_char
                    + raw[..from].chars().count()
                    + segment[..segment_leading].chars().count();
                let end_char = start_char + segment_value.chars().count();
                let (start, end) = normalized.orig_range_chars(start_char, end_char);
                ranges.push((start, end, snapshot[start..end].to_string()));
            };
            let mut cursor = value_start_idx;
            for token in RE_TOKEN.find_iter(&raw[value_start_idx..value_end_idx]) {
                let token_start = value_start_idx + token.start();
                push_segment(cursor, token_start);
                cursor = value_start_idx + token.end();
            }
            push_segment(cursor, value_end_idx);
        }
        self.record_ranges(spec, ranges);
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
    mask_phi_with_terms(text, patient_names, extra_terms, &[])
}

pub fn mask_phi_with_terms(
    text: &str,
    patient_names: &[&str],
    extra_terms: &[&str],
    structured_terms: &[StructuredPhiTerm],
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
    const ADDRESS_SPEC: MaskSpec = MaskSpec {
        prefix: "ADDRESS",
        category: "address",
        label: "주소",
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

    // 2. Structured identifiers the case already knows. These stay separate from
    // manual extra words so an attached registration number can be masked exactly,
    // while an ambiguous date/number is only masked at its labeled position.
    let mut ordered_structured: Vec<&StructuredPhiTerm> = structured_terms.iter().collect();
    ordered_structured.sort_by_key(|term| std::cmp::Reverse(term.value.trim().chars().count()));
    for term in ordered_structured {
        let value = term.value.trim();
        if value.chars().count() < 2 {
            continue;
        }
        match term.category.as_str() {
            "reg" => {
                let numeric = value.chars().all(|c| c.is_ascii_digit());
                let length = value.chars().count();
                state.record_labeled(&REG_SPEC, value, REG_LABELS, true);
                if numeric && length >= 6 {
                    state.record_normalized_occurrences(
                        &REG_SPEC,
                        value,
                        true,
                        |src, start, end| !is_clinical_or_literature_context(src, start, end),
                    );
                } else if !numeric && length >= 3 {
                    state.record_normalized_occurrences(
                        &REG_SPEC,
                        value,
                        true,
                        |src, start, end| !is_clinical_or_literature_context(src, start, end),
                    );
                }
            }
            "dob" => {
                state.record_labeled(&DOB_SPEC, value, DOB_LABELS, true);
            }
            "address" => {
                state.record_labeled(&ADDRESS_SPEC, value, ADDRESS_LABELS, false);
                if is_specific_structured_address(value) {
                    state.record_mode(&ADDRESS_SPEC, value, BoundaryMode::Exact, None);
                }
            }
            "phone" => {
                if value.chars().filter(|c| c.is_ascii_digit()).count() >= 7 {
                    state.record(&PHONE_SPEC, value, true);
                }
            }
            "reporter" => {
                state.record(&REPORTER_SPEC, value, false);
            }
            _ => {}
        }
    }

    state.mask_labeled_address(&ADDRESS_SPEC);

    // 3. Explicit extra terms (longest first)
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

    // 4. Korean RRN & Foreigner Registration Number (full-width digits normalized)
    state.mask_regex(&RE_RRN, &RRN_SPEC, true, |src, start, end| {
        is_valid_rrn_yymmdd(&src[start..end])
    });

    // 5. Email addresses
    state.mask_regex(&RE_EMAIL, &EMAIL_SPEC, false, |_, _, _| true);

    // 6. Mobile, country-code, parenthesized-area, 050 and landline phone numbers
    state.mask_regex(&RE_MOBILE, &PHONE_SPEC, true, |_, _, _| true);
    state.mask_regex(&RE_LANDLINE, &PHONE_SPEC, true, |_, _, _| true);
    state.mask_regex(&RE_PHONE_COUNTRY, &PHONE_SPEC, true, |_, _, _| true);
    state.mask_regex(&RE_PHONE_PAREN, &PHONE_SPEC, true, |_, _, _| true);
    state.mask_regex(&RE_PHONE_050, &PHONE_SPEC, true, |_, _, _| true);

    // 7. Labeled Dates of Birth only (never clinical event dates)
    state.mask_capture_ranges(
        &RE_DOB,
        &DOB_SPEC,
        |src, start, end, val| {
            !val.chars().all(|c| c.is_ascii_digit()) || has_digit_boundary(src, start, end)
        },
    );

    // 8a. Labeled MRN / Hospital registration / Chart number variations
    state.mask_capture_ranges(
        &RE_LABELED_MRN,
        &REG_SPEC,
        |src, start, end, _| has_digit_boundary(src, start, end),
    );

    // 8b. Standalone legacy 4-4 registration numbers (skipping ISSN / ISBN)
    state.mask_regex(&RE_STANDALONE_REG, &REG_SPEC, true, |src, start, _| {
        !preceded_by_issn_or_isbn(src, start)
    });

    // 9a. Explicit name labels may use lowercase English names.
    state.mask_capture(
        &RE_LABELED_PATIENT_EXPLICIT,
        &PATIENT_SPEC,
        |_| false,
        |src, _, end, val| {
            !is_auto_extracted_non_name(val)
                && !has_hangul_suffix(src, end)
                && !has_ascii_alpha_suffix(src, end)
        },
    );

    // 9b. A bare Patient/환자 label needs a capitalized English name.
    state.mask_capture(
        &RE_LABELED_PATIENT_GENERIC,
        &PATIENT_SPEC,
        |_| false,
        |src, _, end, val| {
            !is_auto_extracted_non_name(val)
                && !has_hangul_suffix(src, end)
                && !has_ascii_alpha_suffix(src, end)
        },
    );

    // 10a. Explicit reporter name labels may use lowercase English names.
    state.mask_capture(
        &RE_LABELED_REPORTER_EXPLICIT,
        &REPORTER_SPEC,
        |_| false,
        |src, _, end, val| {
            !is_auto_extracted_non_name(val)
                && !has_hangul_suffix(src, end)
                && !has_ascii_alpha_suffix(src, end)
        },
    );

    // 10b. Generic reporter labels keep the capitalized-name rule.
    state.mask_capture(
        &RE_LABELED_REPORTER_GENERIC,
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
    fn past_case_markers_remain_when_current_case_has_no_structured_terms() {
        // Characterization for H13 C1: the current case metadata cannot mask
        // identifiers that exist only in the stored past-case examples.
        let text = "[사용자의 과거 작성 예시]\nPAST_TITLE_A1\nPAST_EMR_B2\nPAST_DETAIL_C3\nPAST_EVAL_D4";
        let result = mask_phi_with_terms(text, &[], &[], &[]);
        for marker in ["PAST_TITLE_A1", "PAST_EMR_B2", "PAST_DETAIL_C3", "PAST_EVAL_D4"] {
            assert!(result.masked_text.contains(marker), "missing {marker}");
        }
    }

    #[test]
    fn shared_phi_fixture_matches_rust_shape() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/phi-cases.json"
        )))
        .unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            let patient_names: Vec<&str> = case["patientNames"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|value| value.as_str())
                .collect();
            let extra_terms: Vec<&str> = case["extraTerms"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|value| value.as_str())
                .collect();
            let structured_terms: Vec<StructuredPhiTerm> = case["structuredTerms"]
                .as_array()
                .unwrap()
                .iter()
                .map(|value| serde_json::from_value(value.clone()).unwrap())
                .collect();
            let result = mask_phi_with_terms(text, &patient_names, &extra_terms, &structured_terms);
            let mut shape = result.masked_text.clone();
            for item in &result.items {
                let category = match item.category.as_str() {
                    "custom" => "MASK",
                    other => other,
                };
                shape = shape.replace(&item.token, &format!("[{}]", category.to_uppercase()));
            }
            assert_eq!(
                shape,
                case["expectedShape"].as_str().unwrap(),
                "{}",
                case["name"].as_str().unwrap()
            );
            for leaked in case["mustNotContain"].as_array().unwrap() {
                let leaked = leaked.as_str().unwrap();
                assert!(
                    !result.masked_text.contains(leaked),
                    "{}: leaked {} in {}",
                    case["name"].as_str().unwrap(),
                    leaked,
                    result.masked_text
                );
            }
            for kept in case["mustContain"].as_array().unwrap() {
                let kept = kept.as_str().unwrap();
                assert!(
                    result.masked_text.contains(kept),
                    "{}: missing {} in {}",
                    case["name"].as_str().unwrap(),
                    kept,
                    result.masked_text
                );
            }
            if case["restore"].as_bool().unwrap_or(false) {
                assert_eq!(
                    unmask_phi(&result.masked_text, &result.tokens),
                    text,
                    "{}",
                    case["name"].as_str().unwrap()
                );
            }
        }
    }

    #[test]
    fn cloud_request_body_has_no_exposed_address_tail() {
        // Mirrors the combined system/user body assembled before a cloud send.
        let combined = concat!(
            "보고서 작성",
            "\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n",
            "주소: 가상특별시 합성대로 123번길 45 101동 202호\n거주지: 가상시 모의로 9 / 투약량: 50mg"
        );
        let result = mask_phi_with_terms(combined, &[], &[], &[]);
        for leaked in ["가상특별시", "101동", "202호", "모의로"] {
            assert!(
                !result.masked_text.contains(leaked),
                "leaked {leaked} in {}",
                result.masked_text
            );
        }
        assert!(result.masked_text.contains("/ 투약량: 50mg"));
        assert_eq!(unmask_phi(&result.masked_text, &result.tokens), combined);
    }

    #[test]
    fn same_line_address_labels_keep_delimiters_and_restore() {
        let cases = [
            (
                "slashes",
                "주소: 가상시 합성로 12 / 연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg",
            ),
            (
                "commas",
                "주소: 가상시 합성로 12, 연락처: 010-0000-0000, 거주지: 모의시 예제로 34 101동 202호, 투약량: 50mg",
            ),
            (
                "semicolons",
                "주소: 가상시 합성로 12; 연락처: 010-0000-0000; 거주지: 모의시 예제로 34 101동 202호; 투약량: 50mg",
            ),
            (
                "vertical bars",
                "주소: 가상시 합성로 12 | 연락처: 010-0000-0000 | 거주지: 모의시 예제로 34 101동 202호 | 투약량: 50mg",
            ),
            (
                "slashes without spaces",
                "주소: 가상시 합성로 12/연락처: 010-0000-0000/거주지: 모의시 예제로 34 101동 202호/투약량: 50mg",
            ),
            (
                "a newline and a second address on the same line",
                "주소: 가상시 합성로 12\n연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg",
            ),
        ];
        for (label, text) in cases {
            let result = mask_phi_with_terms(text, &[], &[], &[]);
            for leaked in [
                "가상시",
                "합성로",
                "모의시",
                "예제로",
                "101동",
                "202호",
                "010-0000-0000",
            ] {
                assert!(
                    !result.masked_text.contains(leaked),
                    "{label}: leaked {leaked} in {}",
                    result.masked_text
                );
            }
            assert_eq!(
                result.masked_text.matches("[ADDRESS_").count(),
                2,
                "{label}: {}",
                result.masked_text
            );
            assert!(
                result.masked_text.contains("투약량: 50mg"),
                "{label}: missing dose in {}",
                result.masked_text
            );
            assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text, "{label}");
        }
    }

    #[test]
    fn consecutive_and_compound_address_labels_replace_once() {
        let cases = [
            (
                "empty address before a residence label",
                "주소: 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg",
                "주소: 거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "empty address before a second address",
                "주소: 주소: 가상시 합성로 12",
                "주소: 주소: [ADDRESS]",
            ),
            (
                "shipping address label",
                "주소: 가상시 합성로 12 / 배송주소: 모의시 예제로 34 / 용량: 50mg",
                "주소: [ADDRESS] / 배송주소: [ADDRESS] / 용량: 50mg",
            ),
        ];
        for (label, text, expected) in cases {
            let result = mask_phi_with_terms(text, &[], &[], &[]);
            let mut shape = result.masked_text.clone();
            for item in &result.items {
                shape = shape.replace(&item.token, &format!("[{}]", item.category.to_uppercase()));
            }
            assert_eq!(shape, expected, "{label}");
            // A leftover or nested bracket would mean two replacements overlapped.
            let without_tokens = RE_TOKEN.replace_all(&result.masked_text, "");
            assert!(!without_tokens.contains('['), "{label}: {}", result.masked_text);
            assert!(!without_tokens.contains(']'), "{label}: {}", result.masked_text);
            assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text, "{label}");
        }
    }

    #[test]
    fn address_boundary_combinations_separate_values_from_confirmed_labels() {
        let cases = [
            (
                "no separator",
                "주소: 가상시합성동거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS]거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "a space",
                "주소: 가상시 합성동 거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS] 거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "a tab",
                "주소: 가상시 합성동\t거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS]\t거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "a slash",
                "주소: 가상시 합성동/거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS]/거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "a comma",
                "주소: 가상시 합성동,거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS],거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "a semicolon",
                "주소: 가상시 합성동;거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS];거주지: [ADDRESS] / 투약량: 50mg",
            ),
            (
                "a vertical bar",
                "주소: 가상시 합성동|거주지: 모의시 예제로 34 / 투약량: 50mg",
                "주소: [ADDRESS]|거주지: [ADDRESS] / 투약량: 50mg",
            ),
        ];
        for (label, text, expected) in cases {
            let result = mask_phi_with_terms(text, &[], &[], &[]);
            let mut shape = result.masked_text.clone();
            for item in &result.items {
                shape = shape.replace(&item.token, &format!("[{}]", item.category.to_uppercase()));
            }
            assert_eq!(shape, expected, "{label}");
            for leaked in ["가상시", "합성동", "모의시", "예제로"] {
                assert!(
                    !result.masked_text.contains(leaked),
                    "{label}: leaked {leaked} in {}",
                    result.masked_text
                );
            }
            assert!(result.masked_text.contains("/ 투약량: 50mg"), "{label}");
            assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text, "{label}");
        }
    }

    #[test]
    fn separated_long_compound_labels_stay_intact() {
        for label in [
            "가나다라마바사주소",
            "가나다라마바사아주소",
            "가나다라마바사아자주소",
            "가나다라마바사아자차주소",
        ] {
            let text = format!("주소: 가상시 합성로 12 / {label}: 모의시 예제로 34 / 투약량: 50mg");
            let result = mask_phi_with_terms(&text, &[], &[], &[]);
            assert!(
                result.masked_text.contains(&format!(" / {label}: ")),
                "{label}: {}",
                result.masked_text
            );
            assert!(!result.masked_text.contains("모의시"), "{label}: {}", result.masked_text);
            assert!(!result.masked_text.contains("예제로"), "{label}");
            assert!(result.masked_text.contains("/ 투약량: 50mg"), "{label}");
            assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text, "{label}");
        }
    }

    #[test]
    fn separators_before_crlf_stay_outside_the_address_token() {
        for separator in ['/', ',', ';', '|'] {
            let text = format!(
                "주소: 가상시 합성로 12{separator}\r\n거주지: 모의시 예제로 34 / 투약량: 50mg"
            );
            let result = mask_phi_with_terms(&text, &[], &[], &[]);
            assert!(
                result.masked_text.contains(&format!("{separator}\r\n거주지: ")),
                "{separator}: {}",
                result.masked_text
            );
            assert!(!result.masked_text.contains("가상시"), "{separator}");
            assert!(!result.masked_text.contains("모의시"), "{separator}");
            assert!(result.masked_text.contains("/ 투약량: 50mg"), "{separator}");
            assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text, "{separator}");
        }
    }

    #[test]
    fn glued_labels_keep_existing_tokens_and_full_width_units() {
        let text = "주소: [ADDRESS_1] 합성동거주지: 모의시 예제로 34 １０１동 ２０２호 / 투약량: 50mg";
        let result = mask_phi_with_terms(text, &[], &[], &[]);
        assert!(result.masked_text.contains("[ADDRESS_1]"));
        assert!(!result.tokens.contains_key("[ADDRESS_1]"));
        for leaked in ["합성동", "모의시", "예제로", "１０１동", "２０２호"] {
            assert!(
                !result.masked_text.contains(leaked),
                "leaked {leaked} in {}",
                result.masked_text
            );
        }
        assert!(result.masked_text.contains("거주지: "));
        assert!(result.masked_text.contains(" / 투약량: 50mg"));
        assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text);
    }

    #[test]
    fn address_masking_keeps_an_existing_token_and_full_width_units() {
        let text = "주소: [ADDRESS_1] １０１동 ２０２호 / 배송주소: 모의시 예제로 34 / 용량: 50mg";
        let result = mask_phi_with_terms(text, &[], &[], &[]);
        assert!(result.masked_text.contains("[ADDRESS_1]"));
        assert!(!result.tokens.contains_key("[ADDRESS_1]"));
        for leaked in ["１０１동", "２０２호", "모의시", "예제로"] {
            assert!(
                !result.masked_text.contains(leaked),
                "leaked {leaked} in {}",
                result.masked_text
            );
        }
        assert!(result.masked_text.contains(" / 배송주소: "));
        assert!(result.masked_text.contains(" / 용량: 50mg"));
        assert_eq!(unmask_phi(&result.masked_text, &result.tokens), text);
    }

    #[test]
    fn same_line_address_labels_survive_a_combined_prompt_body() {
        let combined = concat!(
            "보고서 작성",
            "\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n",
            "주소: 가상시 합성로 12 / 비고: 전달 / 거주지: 모의시 예제로 34 １０１동 ２０２호 / 투약량: 50mg"
        );
        let result = mask_phi_with_terms(combined, &[], &[], &[]);
        for leaked in ["가상시", "모의시", "예제로", "１０１동", "２０２호"] {
            assert!(
                !result.masked_text.contains(leaked),
                "leaked {leaked} in {}",
                result.masked_text
            );
        }
        assert!(result.masked_text.contains("\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n"));
        assert!(result.masked_text.contains(" / 비고: 전달"));
        assert!(result.masked_text.contains(" / 투약량: 50mg"));
        assert_eq!(unmask_phi(&result.masked_text, &result.tokens), combined);
    }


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
