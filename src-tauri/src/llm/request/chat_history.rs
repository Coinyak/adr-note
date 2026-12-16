use crate::clinical::phi::{mask_phi_with_terms, PhiMaskResult, StructuredPhiTerm};
use crate::clinical::phi_session::CasePhiSession;
use crate::llm::LlmChatMessage;
use std::collections::HashMap;

fn mask_with_session(
    text: &str,
    names: &[&str],
    extra: &[&str],
    structured: &[StructuredPhiTerm],
    session: &mut Option<&mut CasePhiSession>,
) -> PhiMaskResult {
    match session {
        Some(active) => active.mask_text(text, names, extra, structured),
        None => mask_phi_with_terms(text, names, extra, structured),
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn prepare_masked_history(
    system: &str,
    user: &str,
    messages: &[LlmChatMessage],
    names: &[&str],
    extra: &[&str],
    structured: &[StructuredPhiTerm],
    phi_active: bool,
    session: Option<&mut CasePhiSession>,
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
        mask_chat_parts(system, &history_input, user, names, extra, structured, session)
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
    mut session: Option<&mut CasePhiSession>,
) -> (String, Vec<LlmChatMessage>, String, HashMap<String, String>) {
    // ASCII 영문자·숫자를 포함하지 않는 제어문자 구분자를 사용해 추가 마스킹어("ADR" 등)와 충돌하지 않게 한다.
    let mut separator = "\n\u{1e}\u{1f}\u{1d}\n".to_string();
    while system.contains(&separator)
        || user.contains(&separator)
        || history.iter().any(|message| message.content.contains(&separator))
    {
        separator.push('\u{1f}');
    }
    let mut parts: Vec<String> = Vec::with_capacity(history.len() + 2);
    parts.push(system.to_string());
    parts.extend(history.iter().map(|message| message.content.clone()));
    parts.push(user.to_string());
    let masked = mask_with_session(&parts.join(&separator), names, extra, structured, &mut session);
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
    let mut fallback_sep = "\n\u{1e}\u{1d}\u{1e}\n".to_string();
    while system.contains(&fallback_sep) || user.contains(&fallback_sep) {
        fallback_sep.push('\u{1d}');
    }
    let combined = format!("{system}{fallback_sep}{user}");
    let masked = mask_with_session(&combined, names, extra, structured, &mut session);
    let (sys_part, usr_part) = masked
        .masked_text
        .split_once(&fallback_sep)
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
