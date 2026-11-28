use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhiMaskResult {
    pub masked_text: String,
    pub tokens: HashMap<String, String>,
}

pub fn mask_phi(text: &str, patient_names: &[&str]) -> PhiMaskResult {
    let mut masked = text.to_string();
    let mut tokens: HashMap<String, String> = HashMap::new();

    let mut names: Vec<&str> = patient_names
        .iter()
        .copied()
        .map(str::trim)
        .filter(|s| s.len() >= 2)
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

    let re_reg = Regex::new(r"\b\d{4}-\d{4}\b").unwrap();
    let mut reg_count = 0usize;
    let found_regs: Vec<String> = re_reg.find_iter(&masked).map(|m| m.as_str().to_string()).collect();
    for reg in found_regs {
        if tokens.values().any(|v| v == &reg) {
            continue;
        }
        reg_count += 1;
        let token = format!("[REG_{reg_count}]");
        masked = masked.replace(&reg, &token);
        tokens.insert(token, reg);
    }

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
}
