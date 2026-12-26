use super::error_with_sources;

const OPTION_REJECTION_REASONS: &[&str] = &[
    "not support",
    "unsupported",
    "not allowed",
    "unexpected",
    "unknown",
    "unrecognized",
    "invalid",
    "must be",
    "expected",
    "cannot",
    "can't",
    "not permitted",
    "extra_forbidden",
    "additional properties",
];

const THINK_DIRECT_PHRASES: &[&str] = &[
    "does not support thinking",
    "doesn't support thinking",
    "not support thinking",
    "thinking is not supported",
    "thinking not supported",
    "unsupported think",
    "cannot disable thinking",
    "can't disable thinking",
    "invalid think",
];

const THINK_FIELD_MARKERS: &[&str] = &[
    "\"think\"",
    "'think'",
    "think value",
    "think parameter",
    "think option",
    "field think",
    "for think",
];

const STREAM_REJECTION_REASONS: &[&str] = &[
    "not support",
    "unsupported",
    "not allowed",
    "unexpected",
];

/// Ollama `/api/chat` 요청에 넣을 `think` 값을 모델 계열과 추론 강도에 맞춰 반환한다.
/// `gpt-oss` 계열은 불리언 대신 문자열 단계(`"low" | "medium" | "high"`)를 요구한다.
pub(super) fn ollama_think_value(model: &str, reasoning_effort: &str) -> Option<serde_json::Value> {
    let effort = reasoning_effort.trim();
    if !matches!(effort, "low" | "medium" | "high") {
        return None;
    }
    let lower = model.trim().to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    if base == "gpt-oss" || base.starts_with("gpt-oss:") || base.starts_with("gpt-oss-") {
        return Some(serde_json::json!(effort));
    }
    match effort {
        "high" | "medium" => Some(serde_json::json!(true)),
        "low" => Some(serde_json::json!(false)),
        _ => None,
    }
}

fn normalized_error_text(error_body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(error_body) {
        let mut parts: Vec<String> = Vec::new();
        if let Some(err) = value.get("error") {
            if let Some(text) = err.as_str() {
                parts.push(text.to_string());
            } else if err.is_object() {
                for key in ["message", "code", "type"] {
                    if let Some(text) = err.get(key).and_then(|v| v.as_str()) {
                        parts.push(text.to_string());
                    }
                }
                if let Some(param) = err.get("param").and_then(|v| v.as_str()) {
                    parts.push(format!("\"{param}\""));
                }
            }
        }
        for key in ["message", "detail"] {
            if let Some(text) = value.get(key).and_then(|v| v.as_str()) {
                parts.push(text.to_string());
            }
        }
        if let Some(param) = value.get("param").and_then(|v| v.as_str()) {
            parts.push(format!("\"{param}\""));
        }
        if !parts.is_empty() {
            return parts.join(" ").to_ascii_lowercase();
        }
    }
    error_body.replace("\\\"", "\"").to_ascii_lowercase()
}

pub(super) fn is_ollama_think_rejection(status: u16, error_body: &str) -> bool {
    if !matches!(status, 400 | 422) {
        return false;
    }
    let message = normalized_error_text(error_body);
    if THINK_DIRECT_PHRASES.iter().any(|phrase| message.contains(phrase)) {
        return true;
    }
    THINK_FIELD_MARKERS.iter().any(|marker| message.contains(marker))
        && OPTION_REJECTION_REASONS.iter().any(|reason| message.contains(reason))
}

pub(super) fn is_openai_reasoning_effort_rejection(status: u16, error_body: &str) -> bool {
    if !matches!(status, 400 | 422) {
        return false;
    }
    let message = normalized_error_text(error_body);
    message.contains("reasoning_effort")
        && OPTION_REJECTION_REASONS.iter().any(|reason| message.contains(reason))
}

pub(super) fn is_openai_stream_rejection(status: u16, error_body: &str) -> bool {
    if !matches!(status, 400 | 422) {
        return false;
    }
    let message = normalized_error_text(error_body);
    message.contains("stream")
        && STREAM_REJECTION_REASONS.iter().any(|reason| message.contains(reason))
}

fn post_json_request(
    client: &reqwest::Client,
    url: &str,
    bearer_key: Option<&str>,
    body: &serde_json::Map<String, serde_json::Value>,
) -> reqwest::RequestBuilder {
    let mut builder = client.post(url);
    if let Some(key) = bearer_key {
        builder = builder.bearer_auth(key);
    }
    builder.json(body)
}

/// Ollama `/api/chat` 호출 시 모델이 `think` 옵션을 400/422로 거절하면 `think`만 제거해 1회 재전송한다.
pub(super) async fn send_ollama_chat_request(
    client: &reqwest::Client,
    endpoint: &str,
    bearer_key: Option<&str>,
    body: &mut serde_json::Map<String, serde_json::Value>,
    report: &(dyn Fn(String) + Sync),
) -> Result<reqwest::Response, String> {
    let mut retried_without_think = false;
    loop {
        let resp = post_json_request(client, endpoint, bearer_key, body)
            .send()
            .await
            .map_err(|e| format!("Ollama 호출 실패: {}", error_with_sources(&e)))?;
        if resp.status().is_success() {
            return Ok(resp);
        }
        let status = resp.status();
        let error = resp.text().await.unwrap_or_default();
        if !retried_without_think
            && body.contains_key("think")
            && is_ollama_think_rejection(status.as_u16(), &error)
        {
            report("AI 연결 · 추론 옵션 없이 다시 요청".into());
            body.remove("think");
            retried_without_think = true;
            continue;
        }
        return Err(format!("Ollama 오류 ({status}): {error}"));
    }
}

/// OpenAI 호환 `/chat/completions` 호출 시 호환 폴백이 켜진 제공자(`customOpenAi`)에 한해
/// `reasoning_effort` 또는 `stream` 거절(400/422)을 옵션별 1회씩 제거해 재전송한다.
pub(super) async fn send_openai_chat_request(
    client: &reqwest::Client,
    url: &str,
    bearer_key: Option<&str>,
    body: &mut serde_json::Map<String, serde_json::Value>,
    streaming: bool,
    allow_compat_fallback: bool,
    report: &(dyn Fn(String) + Sync),
) -> Result<(reqwest::Response, bool), String> {
    let mut read_stream = streaming;
    loop {
        let resp = post_json_request(client, url, bearer_key, body)
            .send()
            .await
            .map_err(|e| format!("API 호출 실패: {}", error_with_sources(&e)))?;
        if resp.status().is_success() {
            return Ok((resp, read_stream));
        }
        let status = resp.status();
        let error = resp.text().await.unwrap_or_default();
        if allow_compat_fallback {
            if body.contains_key("reasoning_effort")
                && is_openai_reasoning_effort_rejection(status.as_u16(), &error)
            {
                report("AI 연결 · 추론 옵션 없이 다시 요청".into());
                body.remove("reasoning_effort");
                continue;
            }
            if read_stream
                && body.contains_key("stream")
                && is_openai_stream_rejection(status.as_u16(), &error)
            {
                report("AI 연결 · 전체 응답 방식으로 전환".into());
                body.remove("stream");
                read_stream = false;
                continue;
            }
        }
        return Err(format!("API 오류 ({status}): {error}"));
    }
}
