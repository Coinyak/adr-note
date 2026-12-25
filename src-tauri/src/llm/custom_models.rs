use std::collections::HashSet;

use super::super::{validate_provider_url, LlmConfig, ProviderKind};

pub(super) const MAX_CUSTOM_MODELS: usize = 100;

pub(super) struct CustomModelProbe {
    pub(super) ok: bool,
    pub(super) models: Vec<String>,
}

/// 사내/커스텀 OpenAI 호환 Base URL의 공백·끝 슬래시·중복 엔드포인트 접미어를 정리한다.
pub(super) fn normalize_custom_base_url(raw: &str) -> String {
    let mut base = raw.trim().trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/models"] {
        if let Some(stripped) = base.strip_suffix(suffix) {
            base = stripped.trim_end_matches('/').to_string();
            break;
        }
    }
    base
}

fn push_model_id(out: &mut Vec<String>, seen: &mut HashSet<String>, raw: Option<&str>) {
    let Some(id) = raw.map(str::trim).filter(|id| !id.is_empty()) else {
        return;
    };
    if out.len() >= MAX_CUSTOM_MODELS {
        return;
    }
    if seen.insert(id.to_string()) {
        out.push(id.to_string());
    }
}

/// OpenAI 표준 `data[].id`와 호환 서버의 `models[].id` / `models[].name` 응답을 파싱한다.
pub(super) fn parse_custom_models_json(json: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(arr) = json["data"].as_array() {
        for item in arr {
            push_model_id(&mut out, &mut seen, item["id"].as_str());
        }
        return out;
    }
    if let Some(arr) = json["models"].as_array() {
        for item in arr {
            let candidate = item["id"].as_str().or_else(|| item["name"].as_str());
            push_model_id(&mut out, &mut seen, candidate);
        }
    }
    out
}

pub(super) async fn probe_custom_openai_models(
    client: &reqwest::Client,
    cfg: &LlmConfig,
    key: Option<&str>,
) -> CustomModelProbe {
    if validate_provider_url(&ProviderKind::CustomOpenAi, cfg).is_err() {
        return CustomModelProbe { ok: false, models: Vec::new() };
    }
    let base = normalize_custom_base_url(&cfg.custom_base_url);
    if base.is_empty() {
        return CustomModelProbe { ok: false, models: Vec::new() };
    }
    let url = format!("{base}/models");
    let mut req = client.get(&url);
    if let Some(k) = key {
        req = req.bearer_auth(k);
    }
    let Ok(resp) = req.send().await else {
        return CustomModelProbe { ok: false, models: Vec::new() };
    };
    if !resp.status().is_success() {
        return CustomModelProbe { ok: false, models: Vec::new() };
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return CustomModelProbe { ok: false, models: Vec::new() };
    };
    CustomModelProbe { ok: true, models: parse_custom_models_json(&json) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_trailing_slashes_and_endpoint_suffixes() {
        assert_eq!(normalize_custom_base_url("  https://llm.hospital.local/v1/  "), "https://llm.hospital.local/v1");
        assert_eq!(
            normalize_custom_base_url("https://llm.hospital.local/v1/chat/completions/"),
            "https://llm.hospital.local/v1"
        );
        assert_eq!(
            normalize_custom_base_url("https://llm.hospital.local/v1/models"),
            "https://llm.hospital.local/v1"
        );
    }

    #[test]
    fn parses_openai_data_array_dedupes_and_skips_blanks() {
        let json = serde_json::json!({
            "data": [
                { "id": "  hospital-med-7b  " },
                { "id": "" },
                { "id": "hospital-med-7b" },
                { "id": "hospital-med-32b" },
                { "name": "ignored-without-id" }
            ]
        });
        assert_eq!(
            parse_custom_models_json(&json),
            vec!["hospital-med-7b", "hospital-med-32b"]
        );
    }

    #[test]
    fn falls_back_to_models_array_and_caps_at_limit() {
        let fallback = serde_json::json!({
            "models": [
                { "id": "m-1" },
                { "name": "m-2" },
                { "id": "m-1" },
                { "id": " " }
            ]
        });
        assert_eq!(parse_custom_models_json(&fallback), vec!["m-1", "m-2"]);

        let many: Vec<serde_json::Value> = (0..130)
            .map(|i| serde_json::json!({ "id": format!("model-{i}") }))
            .collect();
        let parsed = parse_custom_models_json(&serde_json::json!({ "data": many }));
        assert_eq!(parsed.len(), MAX_CUSTOM_MODELS);
        assert_eq!(parsed[0], "model-0");
        assert_eq!(parsed[99], "model-99");
    }
}
