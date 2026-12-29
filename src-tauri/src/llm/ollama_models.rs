use serde_json::Value;

const KNOWN_DECISION_BASES: &[&str] = &["clef", "clef-2"];

const DECISION_ERROR_PHRASES: &[&str] = &["is a decision model", "/v1/systemone"];

fn ollama_base_name(model: &str) -> String {
    let lower = model.trim().to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    let raw_base = name.split_once(':').map_or(name, |(base, _)| base);
    raw_base.strip_suffix("-cloud").unwrap_or(raw_base).to_string()
}

pub(crate) fn is_ollama_cloud_tag(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.ends_with(":cloud") || lower.ends_with("-cloud")
}

pub(crate) fn is_ollama_embedding_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    name.contains("embed")
        || name.starts_with("bge-")
        || name.starts_with("bge:")
        || name.starts_with("all-minilm")
        || name.starts_with("paraphrase-multilingual")
}

/// 지원 기능 메타데이터가 없을 때 확인된 의사결정 전용 모델(`clef`, `clef-2`)만 구분한다.
pub(crate) fn is_ollama_decision_model(model: &str) -> bool {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        return false;
    }
    let base = ollama_base_name(trimmed);
    KNOWN_DECISION_BASES.contains(&base.as_str())
}

pub(crate) fn is_ollama_chat_model_name(model: &str) -> bool {
    let trimmed = model.trim();
    !trimmed.is_empty() && !is_ollama_embedding_model(trimmed) && !is_ollama_decision_model(trimmed)
}

/// `/api/tags` 항목의 `capabilities` 메타데이터를 우선 사용해 채팅 가능 여부를 판정한다.
/// 비어 있거나 없으면 확인된 비채팅 모델명(`clef`, `clef-2`, 임베딩) 규칙으로 폴백한다.
pub(crate) fn ollama_entry_supports_chat(entry: &Value) -> bool {
    let Some(name) = entry["name"].as_str().map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if let Some(caps) = entry["capabilities"].as_array() {
        let normalized: Vec<String> = caps
            .iter()
            .filter_map(|v| v.as_str())
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        if !normalized.is_empty() {
            return normalized.iter().any(|cap| cap == "completion" || cap == "chat");
        }
    }
    is_ollama_chat_model_name(name)
}

pub(crate) fn extract_ollama_chat_models(json: &Value, limit: Option<usize>) -> Vec<String> {
    let iter = json["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| ollama_entry_supports_chat(entry))
        .filter_map(|entry| entry["name"].as_str().map(|s| s.trim().to_string()));
    match limit {
        Some(n) => iter.take(n).collect(),
        None => iter.collect(),
    }
}

pub(crate) fn is_ollama_vision_model(model: &str) -> bool {
    if is_ollama_embedding_model(model) || is_ollama_decision_model(model) {
        return false;
    }
    let lower = model.trim().to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    if name == "qwen2.5vl"
        || [
            "vision",
            "-vl",
            "_vl",
            ":vl",
            "vl-",
            "vl:",
            "llava",
            "bakllava",
            "moondream",
            "minicpm-v",
            "pixtral",
            "internvl",
            "multimodal",
            "omni",
        ]
        .iter()
        .any(|token| name.contains(token))
    {
        return true;
    }
    if name.starts_with("llama4")
        || name.starts_with("gemma4")
        || name.starts_with("mistral-small3.1")
        || name.starts_with("mistral-small3.2")
        || name.starts_with("qwen3.5")
    {
        return true;
    }
    name.starts_with("gemma3")
        && !name.starts_with("gemma3:1b")
        && !name.starts_with("gemma3:270m")
}

pub(crate) fn is_ollama_decision_model_error(status: u16, error_body: &str) -> bool {
    if status != 400 {
        return false;
    }
    let lower = error_body.to_ascii_lowercase();
    DECISION_ERROR_PHRASES.iter().any(|phrase| lower.contains(phrase))
}

pub(crate) fn format_ollama_decision_model_error(model: &str, raw_error: Option<&str>) -> String {
    let label = model.trim();
    let base = if label.is_empty() {
        "선택한 Ollama 모델은 의사결정 전용(/v1/systemone) 모델이어서 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요. (400)".to_string()
    } else {
        format!(
            "선택한 Ollama 모델({label})은 의사결정 전용(/v1/systemone) 모델이어서 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요. (400)"
        )
    };
    match raw_error.map(str::trim).filter(|s| !s.is_empty()) {
        Some(detail) => format!("{base} · 서버 응답: {detail}"),
        None => base,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_only_confirmed_clef_decision_models_without_guessing() {
        for model in [
            "clef",
            "clef:27b",
            "clef:27b-cloud",
            "clef:27b:cloud",
            "clef-cloud",
            "cloudflare/clef:27b",
            "clef-2",
            "clef-2:35b-a3b",
            "clef-2:35b-a3b-cloud",
            "clef-2-cloud",
            "org/clef-2:latest",
        ] {
            assert!(is_ollama_decision_model(model), "expected decision model: {model}");
            assert!(!is_ollama_chat_model_name(model), "should not be chat model: {model}");
            assert!(!is_ollama_vision_model(model), "should not be vision model: {model}");
        }

        for allowed in [
            "gemma4:31b",
            "gemma4:31b-cloud",
            "gemma4:31b:cloud",
            "qwen3:32b",
            "qwen3.5:4b",
            "qwen2.5:14b",
            "qwen2.5vl:7b",
            "deepseek-v3.2",
            "deepseek-v4.1-flash",
            "gpt-oss:120b:cloud",
            "llama4:scout",
            "nimble:9b",
            "tev1:4b",
            "d1:latest",
            "d1-omni:latest",
            "pplx-decider:latest",
            "clef-flash:9b",
            "clef-v2:27b",
            "clefairy:7b",
            "nemotron-3.5-decision:latest",
            "my-model:decision",
            "my-model:systemone",
        ] {
            assert!(!is_ollama_decision_model(allowed), "unexpected decision match: {allowed}");
            assert!(is_ollama_chat_model_name(allowed), "expected chat model: {allowed}");
        }
        assert!(is_ollama_vision_model("qwen2.5vl:7b"));
        assert!(is_ollama_embedding_model("nomic-embed-text:latest"));
        assert!(!is_ollama_chat_model_name("nomic-embed-text:latest"));
    }

    #[test]
    fn prefers_capabilities_metadata_and_filters_before_limit() {
        let json = serde_json::json!({
            "models": [
                { "name": "clef:27b", "capabilities": ["decision", "vision"] },
                { "name": "clef-2:35b-a3b", "capabilities": ["decision", "vision"] },
                { "name": "custom-router:latest", "capabilities": ["decision"] },
                { "name": "custom-embed:latest", "capabilities": ["embedding"] },
                { "name": "decision-chat:latest", "capabilities": ["completion"] },
                { "name": "clef:27b", "capabilities": [] },
                { "name": "clef-2:35b-a3b", "capabilities": [] },
                { "name": "empty-caps-chat:7b", "capabilities": [] },
                { "name": "nomic-embed-text:latest" },
                { "name": "gemma4:31b" },
                { "name": "qwen3:32b-cloud" }
            ]
        });
        assert_eq!(
            extract_ollama_chat_models(&json, Some(3)),
            vec!["decision-chat:latest", "empty-caps-chat:7b", "gemma4:31b"]
        );
        assert_eq!(
            extract_ollama_chat_models(&json, None),
            vec!["decision-chat:latest", "empty-caps-chat:7b", "gemma4:31b", "qwen3:32b-cloud"]
        );
    }

    #[test]
    fn metadata_overrides_fallback_name_check() {
        let absent = serde_json::json!({ "name": "clef-2:35b-a3b", "capabilities": [] });
        assert!(!ollama_entry_supports_chat(&absent));
        let completed = serde_json::json!({ "name": "clef:27b", "capabilities": ["completion", "vision"] });
        assert!(ollama_entry_supports_chat(&completed));
        let unverified_name = serde_json::json!({ "name": "nimble:9b" });
        assert!(ollama_entry_supports_chat(&unverified_name));
    }
}
