use crate::clinical::phi::{mask_phi_with_terms, StructuredPhiTerm};
use crate::llm::LlmChatMessage;
use std::collections::HashMap;

pub(super) fn prepare_masked_history(
    system: &str,
    user: &str,
    messages: &[LlmChatMessage],
    names: &[&str],
    extra: &[&str],
    structured: &[StructuredPhiTerm],
    phi_active: bool,
) -> (String, Vec<LlmChatMessage>, String, HashMap<String, String>) {
    let history_input: Vec<LlmChatMessage> = messages
        .iter()
        .filter(|message| {
            let role = message.role.trim().to_ascii_lowercase();
            (role == "user" || role == "assistant") && !message.content.trim().is_empty()
        })
        .take(40)
        .cloned()
        .collect();
    if phi_active {
        mask_chat_parts(system, &history_input, user, names, extra, structured)
    } else {
        (system.to_string(), history_input, user.to_string(), Default::default())
    }
}

/// 시스템·모든 대화 턴·현재 사용자 요청을 하나의 마스킹 토큰 집합으로 치환한다.
/// 턴마다 따로 마스킹하면 `[MASK_1]`이 서로 다른 원문을 가리켜 복원이 틀어지므로,
/// 고유 구분자로 합쳐 한 번에 마스킹한 뒤 다시 나눈다.
pub(super) fn mask_chat_parts(
    system: &str,
    history: &[LlmChatMessage],
    user: &str,
    names: &[&str],
    extra: &[&str],
    structured: &[StructuredPhiTerm],
) -> (String, Vec<LlmChatMessage>, String, HashMap<String, String>) {
    let separator = format!("\n\u{1e}ADR_NOTE_TURN_{}\u{1e}\n", uuid::Uuid::new_v4().simple());
    let mut parts: Vec<String> = Vec::with_capacity(history.len() + 2);
    parts.push(system.to_string());
    parts.extend(history.iter().map(|message| message.content.clone()));
    parts.push(user.to_string());
    let masked = mask_phi_with_terms(&parts.join(&separator), names, extra, structured);
    let split: Vec<&str> = masked.masked_text.split(&separator).collect();
    if split.len() == parts.len() {
        let masked_system = split.first().copied().unwrap_or_default().to_string();
        let masked_user = split.last().copied().unwrap_or_default().to_string();
        let masked_history = history
            .iter()
            .enumerate()
            .map(|(index, message)| LlmChatMessage {
                role: message.role.clone(),
                content: split.get(index + 1).copied().unwrap_or_default().to_string(),
            })
            .collect();
        return (masked_system, masked_history, masked_user, masked.tokens);
    }
    // 구분자가 원문과 충돌한 드문 경우에는 턴을 포기하고 기존 단일 프롬프트로
    // 마스킹한다. 원문이 그대로 전송되는 것보다 안전하다.
    let combined = format!("{system}\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n{user}");
    let masked = mask_phi_with_terms(&combined, names, extra, structured);
    let (sys_part, usr_part) = masked
        .masked_text
        .split_once("\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n")
        .unwrap_or(("", masked.masked_text.as_str()));
    (sys_part.to_string(), Vec::new(), usr_part.to_string(), masked.tokens)
}

pub(super) fn history_prompt_block(history: &[LlmChatMessage]) -> String {
    let transcript = history
        .iter()
        .map(|message| {
            format!(
                "{}: {}",
                if message.role.eq_ignore_ascii_case("user") { "사용자" } else { "AI" },
                message.content
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    if transcript.is_empty() {
        String::new()
    } else {
        format!("\n\n[이전 대화]\n{transcript}")
    }
}
