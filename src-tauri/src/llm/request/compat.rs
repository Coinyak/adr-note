use super::{
    error_with_sources, format_ollama_decision_model_error, is_ollama_cloud_tag,
    is_ollama_decision_model_error, ProviderKind,
};

const THINK_REJECTION_PHRASES: &[&str] = &[
    "does not support thinking",
    "doesn't support thinking",
    "thinking is not supported",
    "thinking not supported",
    "think is not supported",
    "cannot disable thinking",
    "can't disable thinking",
    "invalid think value",
    "unknown field \"think\"",
    "unknown field 'think'",
];

/// Ollama `/api/chat` 요청에 넣을 `think` 값을 모델 계열과 추론 강도에 맞춰 반환한다.
///
/// 프로토콜 규칙이므로 `OllamaLocal`과 `OllamaCloud` 모두에 적용한다.
/// `gpt-oss` 계열은 불리언 대신 문자열 단계(`"low" | "medium" | "high"`)를 요구한다.
/// (HTTP 400 `think` 제거 재시도는 `should_retry_ollama_local_think`로 로컬 가중치에만 한정한다.)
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

/// 최종 모델 기준 로컬 Ollama 가중치 요청일 때만 `think` 제거 재시도를 허용한다.
/// `OllamaCloud`와 `:cloud`·`-cloud` 원격 태그는 항상 `false`다.
pub(super) fn should_retry_ollama_local_think(provider: &ProviderKind, model: &str) -> bool {
    *provider == ProviderKind::OllamaLocal && !is_ollama_cloud_tag(model)
}

fn ollama_error_message(error_body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(error_body) {
        if let Some(text) = value.get("error").and_then(|v| v.as_str()) {
            return text.to_ascii_lowercase();
        }
    }
    error_body.replace("\\\"", "\"").to_ascii_lowercase()
}

/// 명시적인 추론(`think`) 미지원·거절 HTTP 400 응답인지 판별한다.
/// 모델명에 `think`가 포함된 무관한 오류(이미지·컨텍스트·토큰 오류 등)와 400 외 상태 코드는 `false`다.
pub(super) fn is_ollama_think_rejection(status: u16, error_body: &str) -> bool {
    if status != 400 {
        return false;
    }
    let message = ollama_error_message(error_body);
    if THINK_REJECTION_PHRASES.iter().any(|phrase| message.contains(phrase)) {
        return true;
    }
    message.contains("think value")
        && (message.contains("not support") || message.contains("unsupported"))
}

/// Ollama `/api/chat` 호출 시 로컬 가중치 모델이 `think` 옵션을 명시적 HTTP 400으로 거절하면
/// `think`만 제거해 1회 재전송한다.
pub(super) async fn send_ollama_chat_request(
    client: &reqwest::Client,
    endpoint: &str,
    bearer_key: Option<&str>,
    body: &mut serde_json::Map<String, serde_json::Value>,
    allow_local_think_fallback: bool,
    report: &(dyn Fn(String) + Sync),
) -> Result<reqwest::Response, String> {
    let mut retried_without_think = false;
    loop {
        let mut builder = client.post(endpoint);
        if let Some(key) = bearer_key {
            builder = builder.bearer_auth(key);
        }
        let resp = builder
            .json(body)
            .send()
            .await
            .map_err(|e| format!("Ollama 호출 실패: {}", error_with_sources(&e)))?;
        if resp.status().is_success() {
            return Ok(resp);
        }
        let status = resp.status();
        let error = resp.text().await.unwrap_or_default();
        if is_ollama_decision_model_error(status.as_u16(), &error) {
            let requested_model = body.get("model").and_then(|v| v.as_str()).unwrap_or("");
            return Err(format_ollama_decision_model_error(requested_model, Some(&error)));
        }
        if allow_local_think_fallback
            && !retried_without_think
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
