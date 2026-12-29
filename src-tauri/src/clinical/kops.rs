use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::LazyLock;

static RE_UNIT_U: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*u").unwrap());
static RE_QD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)q\.?d\.?").unwrap());
static RE_QOD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)q\.?o\.?d\.?").unwrap());
static RE_IU: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bIU\b").unwrap());
static RE_MSO4: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bMSO4\b").unwrap());
static RE_MGSO4: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bMgSO4\b").unwrap());
static RE_TRAILING_ZERO: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b([0-9]+)\.0\s*(mg|g|ml|mcg|µg)\b").unwrap());
static RE_COMPOUND_LAB_UNIT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:(?:mc|[fpnumµμ])?(?:g|mol)|[mnpuµμ]?Eq|m?Osm|(?:mc|[kmuµμ])?(?:IU|U)|[numµμ]?kat)[^\S\r\n\t]*/[^\S\r\n\t]*(?:[dmuµμ]?L|mm[3³])",
    )
    .unwrap()
});
static RE_LEADING_DOT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\.([0-9]+\s*(mg|g|ml|mcg|µg))\b").unwrap());

/// `numericUnits.ts`의 공용 분수형 검사·농도 단위 경계와 같은 규칙으로 `1.0 mg/dL`, `.5 mg/dL` 등을 용량에서 제외한다.
fn is_compound_lab_unit_at(text: &str, unit_start: usize) -> bool {
    let Some(slice) = text.get(unit_start..) else {
        return false;
    };
    let Some(m) = RE_COMPOUND_LAB_UNIT.find(slice) else {
        return false;
    };
    slice[m.end()..]
        .chars()
        .next()
        .is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct KopsWarning {
    pub orig: String,
    pub safe: String,
    pub reason: String,
}

fn push_unique(warns: &mut Vec<KopsWarning>, seen: &mut HashSet<String>, orig: String, safe: String, reason: &str) {
    if seen.insert(orig.clone()) {
        warns.push(KopsWarning {
            orig,
            safe,
            reason: reason.to_string(),
        });
    }
}

pub fn detect_forbidden_abbrs(text: &str) -> Vec<KopsWarning> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let mut warns = Vec::new();
    let mut seen = HashSet::new();

    for m in RE_UNIT_U.find_iter(text) {
        let before_ok = m.start() == 0
            || !text[..m.start()]
                .chars()
                .next_back()
                .map(|c| c.is_ascii_alphanumeric() || c == '.')
                .unwrap_or(false);
        let after_ok = m.end() == text.len()
            || !text[m.end()..]
                .chars()
                .next()
                .map(|c| c.is_ascii_alphanumeric() || c == '/')
                .unwrap_or(false);
        if before_ok && after_ok {
            let full = m.as_str();
            let qty: String = full.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
            let normalized = if qty.starts_with('.') {
                format!("0{qty} Unit")
            } else {
                format!("{qty} Unit")
            };
            push_unique(
                &mut warns,
                &mut seen,
                full.to_string(),
                normalized,
                "KOPS·ISMP 금지약어 \"U\" → \"0\"이나 \"4\"로 오인 위험",
            );
        }
    }

    let boundary_rules: [(&Regex, &str, &str); 2] = [
        (&RE_QD, "1일 1회(매일)", "KOPS·ISMP 금지약어 \"QD\" → QOD(격일)와 혼동 위험"),
        (&RE_QOD, "격일(2일 1회)", "KOPS·ISMP 금지약어 \"QOD\" → QD(매일)와 혼동 위험"),
    ];
    for (re, safe, reason) in boundary_rules {
        for m in re.find_iter(text) {
            let before_ok = m.start() == 0
                || !text[..m.start()]
                    .chars()
                    .next_back()
                    .map(|c| c.is_ascii_alphanumeric() || c == '.')
                    .unwrap_or(false);
            let mut after_chars = text[m.end()..].chars();
            let after_ok = if m.as_str().ends_with('.') {
                !matches!(after_chars.next(), Some(c) if c.is_ascii_alphanumeric())
            } else {
                match (after_chars.next(), after_chars.next()) {
                    (None, _) => true,
                    (Some('.'), Some(next)) => !next.is_ascii_alphanumeric(),
                    (Some(c), _) => !c.is_ascii_alphanumeric(),
                }
            };
            if before_ok && after_ok {
                push_unique(&mut warns, &mut seen, m.as_str().to_string(), safe.to_string(), reason);
            }
        }
    }

    let simple_rules: [(&Regex, &str, &str, &str); 3] = [
        (&RE_IU, "IU", "International Unit", "KOPS·ISMP 주의약어 \"IU\" → \"IV\" 또는 \"10\"으로 오인 위험"),
        (&RE_MSO4, "MSO4", "Morphine sulfate", "KOPS·ISMP 혼동약어 \"MSO4\" → MgSO4와 오인 위험"),
        (&RE_MGSO4, "MgSO4", "Magnesium sulfate", "KOPS·ISMP 혼동약어 \"MgSO4\" → MSO4와 오인 위험"),
    ];
    for (re, orig, safe, reason) in simple_rules {
        if re.is_match(text) {
            push_unique(&mut warns, &mut seen, orig.to_string(), safe.to_string(), reason);
        }
    }

    for caps in RE_TRAILING_ZERO.captures_iter(text) {
        if let Some(unit) = caps.get(2) {
            if is_compound_lab_unit_at(text, unit.start()) {
                continue;
            }
        }
        let full = caps[0].to_string();
        let safe = format!("{}{}", &caps[1], &caps[2]);
        push_unique(
            &mut warns,
            &mut seen,
            full,
            safe,
            "소수점 뒤 불필요한 영(.0) → 소수점 미인지 시 10배 과량 오인",
        );
    }

    for caps in RE_LEADING_DOT.captures_iter(text) {
        let Some(whole) = caps.get(0) else {
            continue;
        };
        let before_ok = whole.start() == 0
            || !text[..whole.start()]
                .chars()
                .next_back()
                .map(|c| c.is_ascii_digit() || c == '.')
                .unwrap_or(false);
        if !before_ok {
            continue;
        }
        if let Some(unit) = caps.get(2) {
            if is_compound_lab_unit_at(text, unit.start()) {
                continue;
            }
        }
        let full = whole.as_str().to_string();
        let safe = format!("0{full}");
        push_unique(
            &mut warns,
            &mut seen,
            full,
            safe,
            "선행 영 누락(.5 등) → 소수점 미인지 시 10배 과량 오인",
        );
    }

    warns
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_kops_forbidden_abbreviations() {
        let text = "Insulin 10 U SC, .5 U, 2.5 U QD 및 MSO4 5.0mg, Digoxin .25mg 투여";
        let warns = detect_forbidden_abbrs(text);
        let origs: Vec<&str> = warns.iter().map(|w| w.orig.as_str()).collect();
        assert!(origs.contains(&"10 U"));
        assert!(origs.contains(&".5 U"));
        assert!(origs.contains(&"2.5 U"));
        assert_eq!(warns.iter().find(|w| w.orig == ".5 U").unwrap().safe, "0.5 Unit");
        assert_eq!(warns.iter().find(|w| w.orig == "2.5 U").unwrap().safe, "2.5 Unit");
        assert!(origs.contains(&"QD"));
        assert!(origs.contains(&"MSO4"));
        assert!(origs.contains(&"5.0mg"));
        assert!(origs.contains(&".25mg"));
    }

    #[test]
    fn ignores_safe_standard_units() {
        let text = "Amlodipine 5mg 1일 1회, 0.25mg 경구 복용, IV 10 Unit, 10u/L, 50ug, 50mcg, eqd, squad, q.d.s, e.q.d., ２U";
        let warns = detect_forbidden_abbrs(text);
        assert!(warns.is_empty(), "unexpected warnings: {warns:?}");
    }

    #[test]
    fn matches_compact_unit_and_dotted_frequency_preserving_exact_orig() {
        let text = "Insulin 10U, 10 u, .5U SC q.d. 및 Q.D. 또는 q.o.d. qod 투여 q.d..SC q.o.d..SC q.d/PRN";
        let warns = detect_forbidden_abbrs(text);
        let origs: Vec<&str> = warns.iter().map(|w| w.orig.as_str()).collect();
        for expected in ["10U", "10 u", ".5U", "q.d.", "Q.D.", "q.o.d.", "qod", "q.d"] {
            assert!(origs.contains(&expected), "missing {expected} in {origs:?}");
        }
        assert_eq!(warns.iter().find(|w| w.orig == ".5U").unwrap().safe, "0.5 Unit");
        assert_eq!(warns.iter().find(|w| w.orig == "q.d.").unwrap().safe, "1일 1회(매일)");
        assert_eq!(warns.iter().find(|w| w.orig == "q.o.d.").unwrap().safe, "격일(2일 1회)");

        let double_dot = detect_forbidden_abbrs("q.d..SC q.o.d..SC q.d/PRN");
        let dd_origs: Vec<&str> = double_dot.iter().map(|w| w.orig.as_str()).collect();
        assert_eq!(dd_origs, vec!["q.d.", "q.d", "q.o.d."]);
    }

    #[test]
    fn ignores_lab_concentration_units_while_keeping_real_doses_and_qd() {
        let labs = "Cr 1.0 mg/dL, Cr 1.0 mg / dL, Cr 1.0mg/dL, Cr .5 mg/dL, Cr .5 mg / dL, Cr .5mg/dL, Hb 12.0 g/dL, Level 5.0 mcg/mL, Level .25 mcg/mL, Conc 2.0 mg/L, 1.0 µg/mL";
        assert!(detect_forbidden_abbrs(labs).is_empty(), "unexpected lab warnings: {:?}", detect_forbidden_abbrs(labs));

        let mixed = "Cr 1.0 mg/dL, Cr .5 mg/dL 및 Morphine 1.0 mg QD, 1.0 mg/kg, 1.0 mg/day, 1.0 mg\n/ dL, Digoxin .5 mg";
        let warns = detect_forbidden_abbrs(mixed);
        let origs: Vec<&str> = warns.iter().map(|w| w.orig.as_str()).collect();
        assert_eq!(origs, vec!["QD", "1.0 mg", ".5 mg"]);
        assert_eq!(warns.iter().find(|w| w.orig == "1.0 mg").unwrap().safe, "1mg");
        assert_eq!(warns.iter().find(|w| w.orig == ".5 mg").unwrap().safe, "0.5 mg");

        let only_weight_dose = detect_forbidden_abbrs("약 1.0 mg/kg");
        assert_eq!(only_weight_dose.iter().map(|w| w.orig.as_str()).collect::<Vec<_>>(), vec!["1.0 mg"]);
    }
}
