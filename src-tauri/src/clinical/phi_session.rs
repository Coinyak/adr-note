use std::collections::HashMap;

use super::phi::{mask_phi_with_terms, PhiMaskItem, PhiMaskResult, StructuredPhiTerm};

/// 케이스 단위 메모리 전용 가명 토큰 세션.
/// Pass 1 청크·Pass 2 합성·Re-pull·채팅에서 같은 원문 값이 항상 같은 토큰을 쓰도록
/// 매핑을 유지한다. 디스크에 저장하지 않으며 케이스를 닫을 때 폐기한다.
#[derive(Debug, Default, Clone)]
pub struct CasePhiSession {
    case_id: String,
    original_to_token: HashMap<String, String>,
    token_to_original: HashMap<String, String>,
    counters: HashMap<String, usize>,
}

impl CasePhiSession {
    pub fn new(case_id: impl Into<String>) -> Self {
        Self {
            case_id: case_id.into(),
            original_to_token: HashMap::new(),
            token_to_original: HashMap::new(),
            counters: HashMap::new(),
        }
    }

    pub fn case_id(&self) -> &str {
        &self.case_id
    }

    pub fn token_count(&self) -> usize {
        self.token_to_original.len()
    }

    pub fn tokens(&self) -> &HashMap<String, String> {
        &self.token_to_original
    }

    pub fn token_for(&self, original: &str) -> Option<&str> {
        self.original_to_token.get(original).map(String::as_str)
    }

    pub fn original_for(&self, token: &str) -> Option<&str> {
        self.token_to_original.get(token).map(String::as_str)
    }

    pub fn clear(&mut self) {
        self.original_to_token.clear();
        self.token_to_original.clear();
        self.counters.clear();
    }

    fn stable_token(&mut self, local_token: &str, original: &str) -> String {
        if let Some(existing) = self.original_to_token.get(original) {
            return existing.clone();
        }
        let prefix = local_token
            .trim_matches(['[', ']'])
            .split('_')
            .next()
            .filter(|value| !value.is_empty())
            .unwrap_or("MASK")
            .to_string();
        loop {
            let counter = self.counters.entry(prefix.clone()).or_insert(0);
            *counter += 1;
            let candidate = format!("[{prefix}_{}]", *counter);
            if self.token_to_original.contains_key(&candidate) {
                continue;
            }
            self.original_to_token
                .insert(original.to_string(), candidate.clone());
            self.token_to_original
                .insert(candidate.clone(), original.to_string());
            return candidate;
        }
    }

    /// 한 패스를 마스킹하고 토큰을 세션 전역 토큰으로 재매핑한다.
    pub fn mask_text(
        &mut self,
        text: &str,
        patient_names: &[&str],
        extra_terms: &[&str],
        structured_terms: &[StructuredPhiTerm],
    ) -> PhiMaskResult {
        let raw = mask_phi_with_terms(text, patient_names, extra_terms, structured_terms);
        let mut remapped_text = raw.masked_text;
        let mut local_to_stable: HashMap<String, String> = HashMap::new();
        for (local_token, original) in &raw.tokens {
            let stable = self.stable_token(local_token, original);
            local_to_stable.insert(local_token.clone(), stable);
        }
        for (local_token, stable) in &local_to_stable {
            if local_token != stable {
                remapped_text = remapped_text.replace(local_token, stable);
            }
        }
        let items = raw
            .items
            .into_iter()
            .map(|item| PhiMaskItem {
                token: local_to_stable
                    .get(&item.token)
                    .cloned()
                    .unwrap_or(item.token),
                ..item
            })
            .collect();
        let tokens = self.token_to_original.clone();
        PhiMaskResult {
            masked_text: remapped_text,
            tokens,
            items,
        }
    }

    /// 응답에 포함된 세션 토큰을 원래 값으로 되돌린다.
    pub fn unmask_text(&self, text: &str) -> String {
        let mut tokens: Vec<(&String, &String)> = self.token_to_original.iter().collect();
        tokens.sort_by_key(|(token, _)| std::cmp::Reverse(token.len()));
        let mut out = text.to_string();
        for (token, original) in tokens {
            if out.contains(token) {
                out = out.replace(token, original);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_same_pseudonym_tokens_across_multiple_passes_and_restores_original() {
        let mut session = CasePhiSession::new("case_synth");
        let first = session.mask_text(
            "환자 성명: 홍가명, 연락처 010-1234-5678\n1청크 발진",
            &["홍가명"],
            &[],
            &[],
        );
        assert!(first.masked_text.contains("[PATIENT_1]"));
        assert!(!first.masked_text.contains("홍가명"));
        let first_token = session
            .token_for("홍가명")
            .expect("patient token")
            .to_string();
        // 다른 패스에서 순서가 달라도 같은 원문에는 같은 토큰이 유지된다.
        let second = session.mask_text(
            "2청크: 010-1234-5678 재확인, 홍가명",
            &["홍가명"],
            &[],
            &[],
        );
        assert!(second.masked_text.contains(&first_token));
        assert!(!second.masked_text.contains("홍가명"));
        assert_eq!(session.token_for("홍가명"), Some(first_token.as_str()));
        assert_eq!(session.token_count(), 2);
        let reply = format!("{first_token} 및 [PHONE_1] 재확인");
        assert_eq!(
            session.unmask_text(&reply),
            "홍가명 및 010-1234-5678 재확인"
        );
    }

    #[test]
    fn clear_discards_case_mapping() {
        let mut session = CasePhiSession::new("case_clear");
        session.mask_text("환자: 합성환자", &["합성환자"], &[], &[]);
        assert!(session.token_count() > 0);
        session.clear();
        assert_eq!(session.token_count(), 0);
    }
}
