use super::super::{
    is_ollama_cloud_tag, is_ollama_embedding_model, is_ollama_vision_model, LlmChatMessage,
    LlmConfig, ProviderKind, ProviderStatus,
};

const MAX_HISTORY_MESSAGES: usize = 40;

/// 역할이 올바른 user/assistant 메시지만 남기고 연속 같은 역할은 합친다.
/// Anthropic·Gemini는 user/model 교대를 요구하므로 이 정규화가 필요하다.
fn normalized_chat_turns(messages: &[LlmChatMessage]) -> Vec<(String, String)> {
    let mut turns: Vec<(String, String)> = Vec::new();
    for message in messages.iter().take(MAX_HISTORY_MESSAGES) {
        let role = message.role.trim().to_ascii_lowercase();
        if role != "user" && role != "assistant" {
            continue;
        }
        let content = message.content.trim();
        if content.is_empty() {
            continue;
        }
        if let Some((last_role, last_content)) = turns.last_mut() {
            if *last_role == role {
                last_content.push_str("\n\n");
                last_content.push_str(content);
                continue;
            }
        }
        turns.push((role, content.to_string()));
    }
    turns
}

/// 마지막 history가 user면 최종 user 메시지와 같은 역할이 연속되므로 하나로 합친다.
fn split_trailing_user(mut turns: Vec<(String, String)>) -> (Vec<(String, String)>, Option<String>) {
    if turns.last().is_some_and(|(role, _)| role == "user") {
        let (_, content) = turns.pop().expect("checked last");
        return (turns, Some(content));
    }
    (turns, None)
}

pub(super) fn select_ollama_local_model(models: &[String], has_images: bool) -> Option<String> {
    if has_images {
        models
            .iter()
            .find(|m| !is_ollama_cloud_tag(m) && is_ollama_vision_model(m))
            .cloned()
    } else {
        models
            .iter()
            .find(|m| !is_ollama_cloud_tag(m) && !is_ollama_embedding_model(m))
            .cloned()
    }
}

pub(crate) fn choose_auto_provider(statuses: &[ProviderStatus], has_images: bool) -> Option<ProviderKind> {
    let is_avail = |id: &str| statuses.iter().any(|s| s.id == id && s.available);
    let ollama_local_vision_avail = || {
        statuses.iter().any(|s| {
            s.id == "ollamaLocal"
                && s.available
                && s.models
                    .iter()
                    .any(|m| !is_ollama_cloud_tag(m) && is_ollama_vision_model(m))
        })
    };
    if has_images {
        for (id, kind) in [
            ("ollamaLocal", ProviderKind::OllamaLocal),
            ("antigravityCli", ProviderKind::AntigravityCli),
            ("ollamaCloud", ProviderKind::OllamaCloud),
            ("openAiApi", ProviderKind::OpenAiApi),
            ("geminiApi", ProviderKind::GeminiApi),
            ("anthropicApi", ProviderKind::AnthropicApi),
            ("openRouterApi", ProviderKind::OpenRouterApi),
            ("customOpenAi", ProviderKind::CustomOpenAi),
        ] {
            let ready = if kind == ProviderKind::OllamaLocal {
                ollama_local_vision_avail()
            } else {
                is_avail(id)
            };
            if ready {
                return Some(kind);
            }
        }
        return None;
    }
    for (id, kind) in [
        ("claudeCli", ProviderKind::ClaudeCli),
        ("codexCli", ProviderKind::CodexCli),
        ("antigravityCli", ProviderKind::AntigravityCli),
        ("geminiCli", ProviderKind::GeminiCli),
        ("ollamaCloud", ProviderKind::OllamaCloud),
        ("openAiApi", ProviderKind::OpenAiApi),
        ("anthropicApi", ProviderKind::AnthropicApi),
        ("geminiApi", ProviderKind::GeminiApi),
        ("openRouterApi", ProviderKind::OpenRouterApi),
        ("customOpenAi", ProviderKind::CustomOpenAi),
        ("ollamaLocal", ProviderKind::OllamaLocal),
    ] {
        if is_avail(id) {
            return Some(kind);
        }
    }
    None
}

/// Gemini API의 추론 강도를 모델 계열에 맞는 `thinkingConfig`로 변환한다.
/// Gemini 3 이상은 `thinkingLevel`, 2.5 계열은 토큰 예산을 사용한다.
/// 그 외 구모델은 `thinkingConfig`를 지원하지 않으므로 `None`을 돌려준다.
/// 설정이 비어 있으면 과도한 추론을 강제하지 않도록 아무 값도 보내지 않는다.
pub(super) fn gemini_thinking_config(model: &str, effort: &str) -> Option<serde_json::Value> {
    let level = match effort.trim() {
        "low" => "low",
        "medium" => "medium",
        "high" => "high",
        _ => return None,
    };
    let trimmed = model.trim().to_ascii_lowercase();
    if trimmed.starts_with("gemini-3")
        || trimmed.starts_with("gemini-4")
        || trimmed.starts_with("gemini-5")
    {
        // gemini-3-pro 계열은 low·high만 지원하므로 medium 요청 시 거절을 막기 위해 high로 매핑한다.
        let thinking_level = if trimmed.starts_with("gemini-3-pro") && level == "medium" {
            "high"
        } else {
            level
        };
        return Some(serde_json::json!({ "thinkingLevel": thinking_level, "includeThoughts": false }));
    }
    // 토큰 예산 방식은 2.5 계열만 지원한다. 2.0·1.5 등 thinkingConfig를 모르는
    // 구모델에 보내면 HTTP 400이 나므로 아예 generationConfig를 붙이지 않는다.
    if trimmed.starts_with("gemini-2.5") {
        let budget = match level {
            "low" => 1024,
            "medium" => 8192,
            _ => 24576,
        };
        return Some(serde_json::json!({ "thinkingBudget": budget, "includeThoughts": false }));
    }
    None
}

/// 로컬 Ollama(로컬 가중치) 요청에 적용할 `options`를 만든다.
///
/// Ollama 기본 컨텍스트(4K)는 한국어 첨삭·리뷰 프롬프트를 잘라낼 수 있으므로
/// 앱 자체 상한 없이 입력 길이에 맞춰 4K 단위로 키우며, 최소 16K를 지정한다.
/// 서버 측 대형 컨텍스트를 쓰는 Ollama Cloud와 `*:cloud`·`*-cloud` 모델에는
/// 아무 값도 보내지 않는다.
pub(super) fn ollama_local_options(
    provider: &ProviderKind,
    model: &str,
    prompt_chars: usize,
) -> Option<serde_json::Value> {
    if *provider != ProviderKind::OllamaLocal {
        return None;
    }
    let normalized = model.trim().to_ascii_lowercase();
    if normalized.ends_with(":cloud") || normalized.ends_with("-cloud") {
        return None;
    }
    const MIN_CTX: usize = 16_384;
    const CTX_STEP: usize = 4_096;
    const OUTPUT_RESERVE_TOKENS: usize = 4_096;
    // Gemma·Qwen 계열 토크나이저에서 한국어·영문 혼합 임상 문장은 대략 1.5~2자당
    // 1토큰이다. 잘림을 막기 위해 0.625토큰/자(5/8)로 보수적으로 추정한다.
    let estimated_tokens = prompt_chars.saturating_mul(5) / 8;
    let required = estimated_tokens.saturating_add(OUTPUT_RESERVE_TOKENS);
    let rounded = required.max(MIN_CTX).div_ceil(CTX_STEP) * CTX_STEP;
    let num_ctx = rounded;
    Some(serde_json::json!({ "num_ctx": num_ctx }))
}

/// `output_config.effort`를 지원하는 Claude 모델 접두사.
/// Opus 4.5는 low·medium·high만, 4.6 이후와 Sonnet 4.6·5 계열, Haiku 5.5,
/// Fable·Mythos 5 계열이 effort를 지원한다. Sonnet 4.5·Haiku 4.5·3.x에 보내면 400이 난다.
const ANTHROPIC_EFFORT_MODELS: &[&str] = &[
    "claude-opus-4-5",
    "claude-opus-4-6",
    "claude-opus-4-7",
    "claude-opus-4-8",
    "claude-opus-5",
    "claude-sonnet-4-6",
    "claude-sonnet-5",
    "claude-haiku-5-5",
    "claude-fable-5",
    "claude-mythos-5",
];

/// `thinking: { "type": "adaptive" }`를 받는 Claude 모델 접두사.
/// Opus 4.5와 Sonnet·Haiku 4.5는 adaptive를 모르므로 이 목록에서 뺀다.
const ANTHROPIC_ADAPTIVE_THINKING_MODELS: &[&str] = &[
    "claude-opus-4-6",
    "claude-opus-4-7",
    "claude-opus-4-8",
    "claude-opus-5",
    "claude-sonnet-4-6",
    "claude-sonnet-5",
    "claude-haiku-5-5",
    "claude-fable-5",
    "claude-mythos-5",
];

fn anthropic_model_starts_with(model: &str, prefixes: &[&str]) -> bool {
    let model = model.trim().to_ascii_lowercase();
    prefixes.iter().any(|prefix| model.starts_with(prefix))
}

/// 설정의 추론 강도를 Anthropic `output_config.effort` 값으로 변환한다.
/// 빈 값·`auto`와 이 앱이 쓰지 않는 `xhigh`·`max`는 보내지 않는다.
fn anthropic_effort_level(effort: &str) -> Option<&'static str> {
    match effort.trim() {
        "low" => Some("low"),
        "medium" => Some("medium"),
        "high" => Some("high"),
        _ => None,
    }
}

/// 모델별 `max_tokens` 상한. 구형 Claude 3 계열은 출력 한도가 4K~8K이므로
/// 16K를 보내면 HTTP 400이 날 수 있어 계열별로 보수적으로 나눈다.
fn anthropic_max_tokens(model: &str) -> u64 {
    let model = model.trim().to_ascii_lowercase();
    if model.starts_with("claude-3-7") || model.starts_with("claude-3.7") {
        return 16_384;
    }
    if model.starts_with("claude-3-5") || model.starts_with("claude-3.5") {
        return 8_192;
    }
    if model.starts_with("claude-3-")
        || model.starts_with("claude-3.")
        || model.starts_with("claude-2")
        || model.starts_with("claude-instant")
    {
        return 4_096;
    }
    16_384
}

const OPENAI_EFFORT_MODELS: &[&str] = &["gpt-6", "o1", "o3", "o4", "gpt-5"];

pub(super) fn openai_reasoning_effort(model: &str, configured_effort: &str) -> Option<&'static str> {
    let lower = model.trim().to_ascii_lowercase();
    if !OPENAI_EFFORT_MODELS.iter().any(|prefix| lower.starts_with(prefix)) {
        return None;
    }
    let configured = configured_effort.trim();
    if lower.starts_with("gpt-6") && !matches!(configured, "low" | "medium" | "high") {
        return Some("medium");
    }
    match configured {
        "low" => Some("low"),
        "medium" => Some("medium"),
        "high" => Some("high"),
        _ => None,
    }
}

pub(super) fn anthropic_effort_beta_header(
    model: &str,
    body: &serde_json::Value,
) -> Option<&'static str> {
    if body.get("output_config").is_some()
        && anthropic_model_starts_with(model, &["claude-opus-4-5"])
    {
        Some("effort-2025-11-24")
    } else {
        None
    }
}

/// Anthropic Messages API 요청 본문을 만든다.
///
/// 한국어 검토의견과 전체 `adr-update` JSON을 2,048토큰으로 자르지 않도록
/// `max_tokens`를 모델별 상한으로 올리고, 지원 모델에만 `effort`(최신 모델은
/// adaptive thinking 포함)를 붙인다. `auto`·빈 값이나 미지원 모델에는 필드를
/// 보내지 않아 400을 피한다.
#[cfg(test)]
pub(super) fn build_anthropic_request_body(
    model: &str,
    system: &str,
    user_content: &serde_json::Value,
    streaming: bool,
    reasoning_effort: &str,
) -> serde_json::Value {
    build_anthropic_request_body_with_history(
        model,
        system,
        &[],
        user_content,
        streaming,
        reasoning_effort,
    )
}

/// 과거 대화를 Anthropic `messages[]`로 전달한다. 마지막 history가 user면
/// 최종 user content에 텍스트 블록으로 합쳐 역할 교대를 지킨다.
pub(super) fn build_anthropic_request_body_with_history(
    model: &str,
    system: &str,
    history: &[LlmChatMessage],
    user_content: &serde_json::Value,
    streaming: bool,
    reasoning_effort: &str,
) -> serde_json::Value {
    let (turns, trailing_user) = split_trailing_user(normalized_chat_turns(history));
    let final_content = if let Some(extra) = trailing_user {
        match user_content {
            serde_json::Value::String(text) => serde_json::Value::String(format!("{extra}\n\n{text}")),
            serde_json::Value::Array(parts) => {
                let mut merged = vec![serde_json::json!({ "type": "text", "text": extra })];
                merged.extend(parts.iter().cloned());
                serde_json::Value::Array(merged)
            }
            other => other.clone(),
        }
    } else {
        user_content.clone()
    };
    let mut messages: Vec<serde_json::Value> = turns
        .into_iter()
        .map(|(role, content)| serde_json::json!({ "role": role, "content": content }))
        .collect();
    messages.push(serde_json::json!({ "role": "user", "content": final_content }));
    let mut body = serde_json::json!({
        "model": model,
        "max_tokens": anthropic_max_tokens(model),
        "stream": streaming,
        "system": system,
        "messages": messages
    });
    if let Some(effort) = anthropic_effort_level(reasoning_effort) {
        if anthropic_model_starts_with(model, ANTHROPIC_EFFORT_MODELS) {
            body["output_config"] = serde_json::json!({ "effort": effort });
            if anthropic_model_starts_with(model, ANTHROPIC_ADAPTIVE_THINKING_MODELS) {
                body["thinking"] = serde_json::json!({ "type": "adaptive" });
            }
        }
    }
    body
}

/// 스트리밍 응답 첫 줄에 `검토 요지: `를 강제하는 문구를 붙일지 판단한다.
///
/// 이 문구는 `adr-update` JSON 블록을 요구하는 리뷰·첨삭 요청에서만 의미가 있다.
/// 일반 대화·의학 질문·읽기 전용 요청은 JSON 출력이나 서두 문구를 금지하므로
/// 스트리밍 경로에서도 같은 문구를 붙이지 않는다.
pub(super) fn should_inject_stream_review_brief(
    streaming: bool,
    provider: &ProviderKind,
    masked_system: &str,
    explicit: Option<bool>,
) -> bool {
    streaming
        && *provider != ProviderKind::CodexCli
        && explicit.unwrap_or_else(|| requests_adr_update_block(masked_system))
}

fn requests_adr_update_block(system: &str) -> bool {
    // 읽기 전용 프롬프트는 백틱 없이 `adr-update`를 언급하며 JSON 출력을 금지한다.
    system.contains("```adr-update") && !system.contains("이번 요청은 읽기 전용이다")
}

pub(super) const STREAM_REVIEW_BRIEF: &str = "\n공개 답변의 첫 줄은 '검토 요지: '로 시작하고, 판정에 사용한 핵심 근거를 한 문장으로 적으세요. 다음 줄부터 요청받은 JSON 블록 형식을 따르세요.";

pub(crate) fn preferred_visible_model(cfg: &LlmConfig, provider: &ProviderKind) -> Option<String> {
    let key = match provider {
        ProviderKind::OllamaCloud => "ollamaCloud",
        ProviderKind::OllamaLocal => "ollamaLocal",
        ProviderKind::OpenAiApi => "openAiApi",
        ProviderKind::AnthropicApi => "anthropicApi",
        ProviderKind::GeminiApi => "geminiApi",
        ProviderKind::OpenRouterApi => "openRouterApi",
        ProviderKind::CustomOpenAi => "customOpenAi",
        ProviderKind::CodexCli => "codexCli",
        ProviderKind::ClaudeCli => "claudeCli",
        ProviderKind::AntigravityCli => "antigravityCli",
        ProviderKind::GeminiCli => "geminiCli",
        ProviderKind::Auto => return None,
    };
    cfg.visible_models
        .get(key)
        .and_then(|models| models.iter().find_map(|m| {
            let trimmed = m.trim();
            if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
        }))
}

/// OpenAI 호환 Chat Completions 요청 본문을 만든다.
#[cfg(test)]
pub(super) fn build_openai_request_body(
    model: &str,
    system: &str,
    user_content: &serde_json::Value,
    reasoning_effort: &str,
    streaming: bool,
) -> serde_json::Map<String, serde_json::Value> {
    build_openai_request_body_with_history(
        model,
        system,
        &[],
        user_content,
        reasoning_effort,
        streaming,
    )
}

/// 과거 대화를 OpenAI 호환 `messages[]`로 전달한다.
pub(super) fn build_openai_request_body_with_history(
    model: &str,
    system: &str,
    history: &[LlmChatMessage],
    user_content: &serde_json::Value,
    reasoning_effort: &str,
    streaming: bool,
) -> serde_json::Map<String, serde_json::Value> {
    let mut messages = vec![serde_json::json!({ "role": "system", "content": system })];
    for (role, content) in normalized_chat_turns(history) {
        messages.push(serde_json::json!({ "role": role, "content": content }));
    }
    messages.push(serde_json::json!({ "role": "user", "content": user_content }));
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!(model));
    body.insert("messages".into(), serde_json::Value::Array(messages));
    if let Some(effort) = openai_reasoning_effort(model, reasoning_effort) {
        body.insert("reasoning_effort".into(), serde_json::json!(effort));
    }
    if streaming {
        body.insert("stream".into(), serde_json::json!(true));
    }
    body
}

/// Ollama `/api/chat` 요청 본문을 만든다. 이미지와 로컬 문맥 예산은
/// 제공자별 규칙이므로 호출부에서 계산한 값을 그대로 받는다.
#[cfg(test)]
pub(super) fn build_ollama_request_body(
    provider: &ProviderKind,
    model: &str,
    system: &str,
    user_message: &serde_json::Value,
    streaming: bool,
    reasoning_effort: &str,
    prompt_chars: usize,
) -> serde_json::Map<String, serde_json::Value> {
    let options = ollama_local_options(provider, model, prompt_chars);
    build_ollama_request_body_with_history(
        model,
        system,
        &[],
        user_message,
        streaming,
        reasoning_effort,
        options,
    )
}

/// 과거 대화를 Ollama `/api/chat`의 `messages[]`로 전달한다.
pub(super) fn build_ollama_request_body_with_history(
    model: &str,
    system: &str,
    history: &[LlmChatMessage],
    user_message: &serde_json::Value,
    streaming: bool,
    reasoning_effort: &str,
    options: Option<serde_json::Value>,
) -> serde_json::Map<String, serde_json::Value> {
    let mut messages = vec![serde_json::json!({ "role": "system", "content": system })];
    for (role, content) in normalized_chat_turns(history) {
        messages.push(serde_json::json!({ "role": role, "content": content }));
    }
    messages.push(user_message.clone());
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!(model));
    body.insert("stream".into(), serde_json::json!(streaming));
    body.insert("messages".into(), serde_json::Value::Array(messages));
    if let Some(options) = options {
        body.insert("options".into(), options);
    }
    match reasoning_effort.trim() {
        "high" | "medium" => {
            body.insert("think".into(), serde_json::json!(true));
        }
        "low" => {
            body.insert("think".into(), serde_json::json!(false));
        }
        _ => {}
    }
    body
}

/// Gemini `generateContent` 요청 본문을 만든다.
#[cfg(test)]
pub(super) fn build_gemini_request_body(
    system: &str,
    parts: Vec<serde_json::Value>,
    reasoning_effort: &str,
    model: &str,
) -> serde_json::Value {
    build_gemini_request_body_with_history(system, &[], parts, reasoning_effort, model)
}

/// 과거 대화를 Gemini `contents[]`(user/model 교대)로 전달한다.
pub(super) fn build_gemini_request_body_with_history(
    system: &str,
    history: &[LlmChatMessage],
    parts: Vec<serde_json::Value>,
    reasoning_effort: &str,
    model: &str,
) -> serde_json::Value {
    let (turns, trailing_user) = split_trailing_user(normalized_chat_turns(history));
    let mut final_parts = Vec::new();
    if let Some(extra) = trailing_user {
        final_parts.push(serde_json::json!({ "text": extra }));
    }
    final_parts.extend(parts);
    let mut contents: Vec<serde_json::Value> = turns
        .into_iter()
        .map(|(role, content)| {
            serde_json::json!({
                "role": if role == "user" { "user" } else { "model" },
                "parts": [{ "text": content }]
            })
        })
        .collect();
    contents.push(serde_json::json!({ "role": "user", "parts": final_parts }));
    let mut body = serde_json::json!({
        "systemInstruction": { "parts": [{ "text": system }] },
        "contents": contents
    });
    if let Some(thinking) = gemini_thinking_config(model, reasoning_effort) {
        body["generationConfig"] = serde_json::json!({ "thinkingConfig": thinking });
    }
    body
}
