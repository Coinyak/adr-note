use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use regex::Regex;
use std::sync::LazyLock;

use super::phi::{mask_phi_with_terms, PhiMaskItem, PhiMaskResult, StructuredPhiTerm};

pub const MAX_PHI_SESSIONS: usize = 20;

static RE_TOKEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[[A-Za-z][A-Za-z0-9_]*_\d+\]").unwrap());

fn token_sort_key(token: &str) -> (String, usize) {
    let inner = token.trim_matches(['[', ']']);
    match inner.rsplit_once('_') {
        Some((prefix, number)) => (
            prefix.to_string(),
            number.parse::<usize>().unwrap_or(usize::MAX),
        ),
        None => (inner.to_string(), usize::MAX),
    }
}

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

    fn remap_tokens(text: &str, mapping: &HashMap<String, String>) -> String {
        if mapping.is_empty() {
            return text.to_string();
        }
        RE_TOKEN
            .replace_all(text, |caps: &regex::Captures| {
                mapping
                    .get(&caps[0])
                    .cloned()
                    .unwrap_or_else(|| caps[0].to_string())
            })
            .into_owned()
    }

    /// 한 패스를 마스킹하고 토큰을 세션 전역 토큰으로 재매핑한다.
    /// 지역 토큰과 세션 토큰이 서로 교차하는 경우에도 한 번의 치환 패스로
    /// 연쇄 덮어쓰기(예: `[PATIENT_1]→[PATIENT_2]→[PATIENT_1]`)를 막는다.
    pub fn mask_text(
        &mut self,
        text: &str,
        patient_names: &[&str],
        extra_terms: &[&str],
        structured_terms: &[StructuredPhiTerm],
    ) -> PhiMaskResult {
        let raw = mask_phi_with_terms(text, patient_names, extra_terms, structured_terms);
        let mut local_to_stable: HashMap<String, String> = HashMap::new();
        // HashMap 순회 순서에 따라 세션 토큰 번호가 바뀌지 않도록 지역 토큰 번호순으로 정렬한다.
        let mut entries: Vec<(&String, &String)> = raw.tokens.iter().collect();
        entries.sort_by_key(|(local_token, _)| token_sort_key(local_token));
        for (local_token, original) in entries {
            let stable = self.stable_token(local_token, original);
            local_to_stable.insert(local_token.clone(), stable);
        }
        let remapped_text = Self::remap_tokens(&raw.masked_text, &local_to_stable);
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
        Self::remap_tokens(text, &self.token_to_original)
    }

    /// 세션 상태를 바꾸지 않고 이 텍스트에 대해 실제 전송과 같은 토큰을 미리 계산한다.
    pub fn preview_text(
        &self,
        text: &str,
        patient_names: &[&str],
        extra_terms: &[&str],
        structured_terms: &[StructuredPhiTerm],
    ) -> PhiMaskResult {
        let mut cloned = self.clone();
        cloned.mask_text(text, patient_names, extra_terms, structured_terms)
    }
}

/// 케이스별 PHI 세션을 최대 개수까지 LRU로 유지하는 메모리 전용 저장소.
#[derive(Debug)]
pub struct PhiSessionStore {
    max_sessions: usize,
    sessions: HashMap<String, Arc<Mutex<CasePhiSession>>>,
    order: VecDeque<String>,
}

impl Default for PhiSessionStore {
    fn default() -> Self {
        Self::with_capacity(MAX_PHI_SESSIONS)
    }
}

impl PhiSessionStore {
    pub fn with_capacity(max_sessions: usize) -> Self {
        Self {
            max_sessions: max_sessions.max(1),
            sessions: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn touch(&mut self, case_id: &str) {
        self.order.retain(|key| key != case_id);
        self.order.push_back(case_id.to_string());
    }

    pub fn get_or_create(&mut self, case_id: &str) -> Arc<Mutex<CasePhiSession>> {
        if let Some(existing) = self.sessions.get(case_id) {
            let session = Arc::clone(existing);
            self.touch(case_id);
            return session;
        }
        let session = Arc::new(Mutex::new(CasePhiSession::new(case_id)));
        self.sessions.insert(case_id.to_string(), Arc::clone(&session));
        self.touch(case_id);
        while self.sessions.len() > self.max_sessions {
            let Some(evicted) = self.order.pop_front() else { break; };
            if evicted != case_id {
                self.sessions.remove(&evicted);
            }
        }
        session
    }

    pub fn get(&self, case_id: &str) -> Option<Arc<Mutex<CasePhiSession>>> {
        self.sessions.get(case_id).cloned()
    }

    pub fn remove(&mut self, case_id: &str) -> bool {
        self.order.retain(|key| key != case_id);
        self.sessions.remove(case_id).is_some()
    }

    pub fn len(&self) -> usize {
        self.sessions.len()
    }

    pub fn is_empty(&self) -> bool {
        self.sessions.is_empty()
    }

    /// 기존 세션 토큰을 반영하되 세션 상태는 바꾸지 않는 미리보기.
    pub fn preview(
        &self,
        case_id: &str,
        text: &str,
        patient_names: &[&str],
        extra_terms: &[&str],
        structured_terms: &[StructuredPhiTerm],
    ) -> PhiMaskResult {
        match self.sessions.get(case_id) {
            Some(session) => session
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .preview_text(text, patient_names, extra_terms, structured_terms),
            None => mask_phi_with_terms(text, patient_names, extra_terms, structured_terms),
        }
    }
}

/// 명령 계층에서 케이스 ID로 세션을 얻는다. 빈 ID는 세션 없음으로 취급한다.
pub fn session_for_case(
    store: &Mutex<PhiSessionStore>,
    case_id: Option<&str>,
) -> Option<Arc<Mutex<CasePhiSession>>> {
    let case_id = case_id?.trim();
    if case_id.is_empty() {
        return None;
    }
    let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
    Some(guard.get_or_create(case_id))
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
    fn remaps_reordered_and_new_entities_without_token_collision() {
        let mut session = CasePhiSession::new("case_synth");
        session.mask_text(
            "환자 성명: 홍가명, 보호자: 김가명",
            &["홍가명", "김가명"],
            &[],
            &[],
        );
        let hong = session.token_for("홍가명").unwrap().to_string();
        let kim = session.token_for("김가명").unwrap().to_string();
        assert_ne!(hong, kim);

        // Pass 2에서 순서가 뒤집히고 세 번째 인명이 추가된다.
        let second = session.mask_text(
            "보호자 김가명, 환자 홍가명, 신규 박가명",
            &["김가명", "홍가명", "박가명"],
            &[],
            &[],
        );
        let park = session.token_for("박가명").unwrap().to_string();
        assert_eq!(session.token_for("홍가명"), Some(hong.as_str()));
        assert_eq!(session.token_for("김가명"), Some(kim.as_str()));
        assert_ne!(park, hong);
        assert_ne!(park, kim);
        assert_eq!(session.token_count(), 3);
        assert!(second.masked_text.contains(&format!("보호자 {kim}")));
        assert!(second.masked_text.contains(&format!("환자 {hong}")));
        assert!(!second.masked_text.contains("홍가명"));
        assert!(!second.masked_text.contains("김가명"));
        assert!(!second.masked_text.contains("박가명"));
        assert_eq!(
            session.unmask_text(&format!("{park} / {hong} / {kim}")),
            "박가명 / 홍가명 / 김가명"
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

    #[test]
    fn store_evicts_least_recently_used_sessions_and_preview_is_read_only() {
        let mut store = PhiSessionStore::with_capacity(2);
        store.get_or_create("case_a");
        store.get_or_create("case_b");
        // case_a를 최근 사용으로 올린 뒤 case_c를 추가하면 case_b가 축출된다.
        store.get_or_create("case_a");
        store.get_or_create("case_c");
        assert_eq!(store.len(), 2);
        assert!(store.get("case_a").is_some());
        assert!(store.get("case_c").is_some());
        assert!(store.get("case_b").is_none());

        let preview = store.preview(
            "case_a",
            "홍가명과 김가명 확인",
            &["홍가명", "김가명"],
            &[],
            &[],
        );
        assert!(preview.masked_text.contains("[PATIENT_1]"));
        assert!(preview.masked_text.contains("[PATIENT_2]"));
        let session_a = store.get("case_a").unwrap();
        assert_eq!(session_a.lock().unwrap().token_count(), 0);
        // 실제 전송에서 동일한 토큰이 이어진다.
        let sent = session_a
            .lock()
            .unwrap()
            .mask_text("홍가명과 김가명 확인", &["홍가명", "김가명"], &[], &[]);
        assert_eq!(sent.masked_text, preview.masked_text);
        assert_eq!(session_a.lock().unwrap().token_for("김가명"), Some("[PATIENT_2]"));
        assert!(store.remove("case_a"));
        assert_eq!(store.len(), 1);
    }
}
