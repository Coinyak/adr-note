use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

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

    let re_u = Regex::new(r"(?i)(?:\d+(?:\.\d+)?|\.\d+)\s*u").unwrap();
    for m in re_u.find_iter(text) {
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

    let boundary_rules = [
        (r"(?i)q\.?d\.?", "1일 1회(매일)", "KOPS·ISMP 금지약어 \"QD\" → QOD(격일)와 혼동 위험"),
        (r"(?i)q\.?o\.?d\.?", "격일(2일 1회)", "KOPS·ISMP 금지약어 \"QOD\" → QD(매일)와 혼동 위험"),
    ];
    for (pat, safe, reason) in boundary_rules {
        let re = Regex::new(pat).unwrap();
        for m in re.find_iter(text) {
            let before_ok = m.start() == 0
                || !text[..m.start()]
                    .chars()
                    .next_back()
                    .map(|c| c.is_ascii_alphanumeric())
                    .unwrap_or(false);
            let mut after_chars = text[m.end()..].chars();
            let after_ok = match (after_chars.next(), after_chars.next()) {
                (None, _) => true,
                (Some('.'), Some(next)) => !next.is_ascii_alphanumeric(),
                (Some(c), _) => !c.is_ascii_alphanumeric(),
            };
            if before_ok && after_ok {
                push_unique(&mut warns, &mut seen, m.as_str().to_string(), safe.to_string(), reason);
            }
        }
    }

    let simple_rules = [
        (r"\bIU\b", "IU", "International Unit", "KOPS·ISMP 주의약어 \"IU\" → \"IV\" 또는 \"10\"으로 오인 위험"),
        (r"\bMSO4\b", "MSO4", "Morphine sulfate", "KOPS·ISMP 혼동약어 \"MSO4\" → MgSO4와 오인 위험"),
        (r"\bMgSO4\b", "MgSO4", "Magnesium sulfate", "KOPS·ISMP 혼동약어 \"MgSO4\" → MSO4와 오인 위험"),
    ];
    for (pat, orig, safe, reason) in simple_rules {
        let re = Regex::new(pat).unwrap();
        if re.is_match(text) {
            push_unique(&mut warns, &mut seen, orig.to_string(), safe.to_string(), reason);
        }
    }

    let re_tz = Regex::new(r"(?i)\b(\d+)\.0\s*(mg|g|ml|mcg|µg)\b").unwrap();
    for caps in re_tz.captures_iter(text) {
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

    let re_lz = Regex::new(r"(?i)\.(\d+\s*(?:mg|g|ml|mcg|µg))\b").unwrap();
    for m in re_lz.find_iter(text) {
        let before_ok = m.start() == 0
            || !text[..m.start()]
                .chars()
                .next_back()
                .map(|c| c.is_ascii_digit() || c == '.')
                .unwrap_or(false);
        if before_ok {
            let full = m.as_str().to_string();
            let safe = format!("0{full}");
            push_unique(
                &mut warns,
                &mut seen,
                full,
                safe,
                "선행 영 누락(.5 등) → 소수점 미인지 시 10배 과량 오인",
            );
        }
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
        let text = "Amlodipine 5mg 1일 1회, 0.25mg 경구 복용, IV 10 Unit, 10u/L, 50ug, 50mcg, eqd, squad, q.d.s";
        let warns = detect_forbidden_abbrs(text);
        assert!(warns.is_empty(), "unexpected warnings: {warns:?}");
    }

    #[test]
    fn matches_compact_unit_and_dotted_frequency_preserving_exact_orig() {
        let text = "Insulin 10U, 10 u, .5U SC q.d. 및 Q.D. 또는 q.o.d. qod 투여";
        let warns = detect_forbidden_abbrs(text);
        let origs: Vec<&str> = warns.iter().map(|w| w.orig.as_str()).collect();
        for expected in ["10U", "10 u", ".5U", "q.d.", "Q.D.", "q.o.d.", "qod"] {
            assert!(origs.contains(&expected), "missing {expected} in {origs:?}");
        }
        assert_eq!(warns.iter().find(|w| w.orig == ".5U").unwrap().safe, "0.5 Unit");
        assert_eq!(warns.iter().find(|w| w.orig == "q.d.").unwrap().safe, "1일 1회(매일)");
        assert_eq!(warns.iter().find(|w| w.orig == "q.o.d.").unwrap().safe, "격일(2일 1회)");
    }
}
