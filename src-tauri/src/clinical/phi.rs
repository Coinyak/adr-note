use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhiMaskResult {
    pub masked_text: String,
    pub tokens: HashMap<String, String>,
}

fn mask_pattern(
    text: &mut String,
    tokens: &mut HashMap<String, String>,
    re: &Regex,
    prefix: &str,
    check_digits_boundary: bool,
) {
    let matches: Vec<(usize, usize, String)> = re
        .find_iter(text)
        .filter(|m| {
            if !check_digits_boundary {
                return true;
            }
            let prev_digit = m.start() > 0
                && text[..m.start()]
                    .chars()
                    .next_back()
                    .map(|c| c.is_ascii_digit())
                    .unwrap_or(false);
            let next_digit = m.end() < text.len()
                && text[m.end()..]
                    .chars()
                    .next()
                    .map(|c| c.is_ascii_digit())
                    .unwrap_or(false);
            !prev_digit && !next_digit
        })
        .map(|m| (m.start(), m.end(), m.as_str().to_string()))
        .collect();

    let mut count = tokens.keys().filter(|k| k.starts_with(&format!("[{prefix}_"))).count();
    for val in matches.into_iter().map(|(_, _, s)| s) {
        if tokens.values().any(|v| v == &val) {
            continue;
        }
        count += 1;
        let tok = format!("[{prefix}_{count}]");
        *text = text.replace(&val, &tok);
        tokens.insert(tok, val);
    }
}

pub fn mask_phi(text: &str, patient_names: &[&str]) -> PhiMaskResult {
    let mut masked = text.to_string();
    let mut tokens: HashMap<String, String> = HashMap::new();

    let mut names: Vec<&str> = patient_names
        .iter()
        .copied()
        .map(str::trim)
        .filter(|s| s.chars().count() >= 2)
        .collect();
    names.sort_by_key(|b| std::cmp::Reverse(b.chars().count()));
    names.dedup();

    for (idx, name) in names.iter().enumerate() {
        if masked.contains(name) {
            let token = format!("[PATIENT_{}]", idx + 1);
            masked = masked.replace(name, &token);
            tokens.insert(token, (*name).to_string());
        }
    }

    // Order matters: mask 13-digit RRNs & phone numbers BEFORE 4-4 reg numbers
    let re_rrn = Regex::new(r"\d{6}-?[1-4]\d{6}").unwrap();
    mask_pattern(&mut masked, &mut tokens, &re_rrn, "RRN", true);

    let re_phone = Regex::new(r"01[016789](?:-\d{3,4}-\d{4}|\d{7,8})").unwrap();
    mask_pattern(&mut masked, &mut tokens, &re_phone, "PHONE", true);

    let re_reg = Regex::new(r"\d{4}-\d{4}").unwrap();
    mask_pattern(&mut masked, &mut tokens, &re_reg, "REG", true);

    PhiMaskResult {
        masked_text: masked,
        tokens,
    }
}

pub fn unmask_phi(text: &str, tokens: &HashMap<String, String>) -> String {
    let mut restored = text.to_string();
    for (token, original) in tokens {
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
}
