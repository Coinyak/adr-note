use super::{
    anthropic_effort_beta_header, build_anthropic_request_body,
    build_gemini_request_body, build_ollama_request_body, build_openai_request_body,
    choose_auto_provider, gemini_thinking_config, ollama_local_options,
    openai_reasoning_effort, preferred_visible_model, select_ollama_local_model,
    should_inject_stream_review_brief,
};
use crate::llm::{LlmConfig, ProviderKind, ProviderStatus};

#[test]
fn raises_anthropic_max_tokens_and_maps_effort_only_for_supported_models() {
    let user = serde_json::json!("합성 요청");

    // 최신 모델: 상향된 출력 상한, effort, adaptive thinking을 함께 보낸다.
    let modern =
        build_anthropic_request_body("claude-sonnet-5-5", "sys", &user, true, "medium");
    assert_eq!(modern["max_tokens"], 16_384);
    assert_eq!(modern["stream"], true);
    assert_eq!(modern["output_config"]["effort"], "medium");
    assert_eq!(modern["thinking"]["type"], "adaptive");

    // Opus 4.5는 effort만 지원하고 adaptive thinking은 모른다.
    let opus45 = build_anthropic_request_body(
        "claude-opus-4-5-20251101",
        "sys",
        &user,
        false,
        "low",
    );
    assert_eq!(opus45["max_tokens"], 16_384);
    assert_eq!(opus45["output_config"]["effort"], "low");
    assert!(opus45.get("thinking").is_none());

    // 미지원 모델·auto·빈 값에는 output_config와 thinking을 붙이지 않는다.
    for (model, effort) in [
        ("claude-sonnet-4-5-20250929", "high"),
        ("claude-3-5-sonnet-20241022", "high"),
        ("claude-haiku-4-5", "medium"),
        ("claude-opus-5-5", "auto"),
        ("claude-opus-5-5", ""),
    ] {
        let body = build_anthropic_request_body(model, "sys", &user, true, effort);
        assert!(body.get("output_config").is_none(), "{model}/{effort}");
        assert!(body.get("thinking").is_none(), "{model}/{effort}");
    }

    // 구형 계열은 모델별 출력 상한을 유지해 400을 피한다.
    assert_eq!(
        build_anthropic_request_body("claude-3-5-sonnet-20241022", "sys", &user, false, "")
            ["max_tokens"],
        8_192
    );
    assert_eq!(
        build_anthropic_request_body("claude-3-haiku-20240307", "sys", &user, false, "")
            ["max_tokens"],
        4_096
    );
    assert_eq!(
        build_anthropic_request_body("claude-3-7-sonnet-20250219", "sys", &user, false, "")
            ["max_tokens"],
        16_384
    );
}

#[test]
fn injects_stream_review_brief_only_for_adr_update_requests() {
    let edit_prompt = "첨삭\n```adr-update\n{\"title\":\"\"}\n```";
    let review_prompt = "리뷰\n```adr-update\n{}\n```";
    assert!(should_inject_stream_review_brief(
        true,
        &ProviderKind::ClaudeCli,
        edit_prompt,
        None
    ));
    assert!(should_inject_stream_review_brief(
        true,
        &ProviderKind::AnthropicApi,
        review_prompt,
        None
    ));

    // 읽기 전용·일반 질문은 `adr-update`를 언급해도 JSON 블록을 요구하지 않는다.
    let read_only = "이번 요청은 읽기 전용이다. JSON 블록(`adr-update`)을 출력하지 않는다.";
    assert!(!should_inject_stream_review_brief(
        true,
        &ProviderKind::ClaudeCli,
        read_only,
        None
    ));
    let question = "약물·이상반응에 관한 일반 질문이다. 첫 문장부터 바로 본론을 말한다.";
    assert!(!should_inject_stream_review_brief(
        true,
        &ProviderKind::ClaudeCli,
        question,
        None
    ));

    // 명시 플래그는 프롬프트 문자열 패턴보다 우선한다.
    assert!(!should_inject_stream_review_brief(
        true,
        &ProviderKind::ClaudeCli,
        edit_prompt,
        Some(false)
    ));
    assert!(should_inject_stream_review_brief(
        true,
        &ProviderKind::ClaudeCli,
        question,
        Some(true)
    ));

    // 비스트리밍과 Codex CLI에는 붙이지 않는다.
    assert!(!should_inject_stream_review_brief(
        false,
        &ProviderKind::ClaudeCli,
        edit_prompt,
        Some(true)
    ));
    assert!(!should_inject_stream_review_brief(
        true,
        &ProviderKind::CodexCli,
        edit_prompt,
        Some(true)
    ));
}

#[test]
fn maps_reasoning_effort_to_gemini_thinking_config() {
    let low = gemini_thinking_config("gemini-4-hydrogen", "low").unwrap();
    assert_eq!(low["thinkingLevel"], "low");
    assert_eq!(low["includeThoughts"], false);

    let high = gemini_thinking_config("gemini-4-hydrogen", "high").unwrap();
    assert_eq!(high["thinkingLevel"], "high");

    let mixed_case = gemini_thinking_config("Gemini-3-Pro-Preview", "medium").unwrap();
    assert_eq!(mixed_case["thinkingLevel"], "high");
    assert_eq!(
        gemini_thinking_config("Gemini-2.5-Flash", "low").unwrap()["thinkingBudget"],
        1024
    );

    let gemini3_pro_med = gemini_thinking_config("gemini-3-pro-preview", "medium").unwrap();
    assert_eq!(gemini3_pro_med["thinkingLevel"], "high");

    let flash = gemini_thinking_config("gemini-2.5-flash", "medium").unwrap();
    assert_eq!(flash["thinkingBudget"], 8192);
    assert!(flash.get("thinkingLevel").is_none());

    assert!(gemini_thinking_config("gemini-4-hydrogen", "").is_none());
    assert!(gemini_thinking_config("gemini-4-hydrogen", "auto").is_none());
    assert!(gemini_thinking_config("gemini-4-hydrogen", "xhigh").is_none());
    assert!(gemini_thinking_config("gemini-4-hydrogen", "max").is_none());

    // thinkingConfig를 지원하지 않는 구모델에는 아무 값도 보내지 않는다.
    assert!(gemini_thinking_config("gemini-2.0-flash", "low").is_none());
    assert!(gemini_thinking_config("gemini-1.5-pro", "high").is_none());
}

#[test]
fn configures_num_ctx_only_for_local_ollama_weights() {
    // 로컬 가중치 기본값: 16GB RAM을 고려한 16K 컨텍스트.
    let short = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 2_000).unwrap();
    assert_eq!(short["num_ctx"], 16_384);

    // 입력이 길어지면 4K 단위로 올린다(16K → 20K).
    let medium = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 20_000).unwrap();
    assert_eq!(medium["num_ctx"], 20_480);

    // 입력이 아무리 길어도 호스트 OOM을 막는 안전 상한(32K)에서 멈춘다.
    let long = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 200_000).unwrap();
    assert_eq!(long["num_ctx"], 32_768);

    // 서버 측 대형 컨텍스트를 쓰는 클라우드 모델에는 options를 보내지 않는다.
    for model in ["gemma4:31b-cloud", "gpt-oss:120b:cloud", "qwen3:cloud"] {
        assert!(
            ollama_local_options(&ProviderKind::OllamaLocal, model, 50_000).is_none(),
            "{model}"
        );
    }
    assert!(
        ollama_local_options(&ProviderKind::OllamaCloud, "gemma4:31b", 50_000).is_none()
    );
}

#[test]
fn matches_openai_effort_and_anthropic_beta_header_case_insensitively() {
    assert_eq!(openai_reasoning_effort("GPT-6.2-sol", "auto"), Some("medium"));
    assert_eq!(openai_reasoning_effort("GPT-6.2-sol", "low"), Some("low"));
    assert_eq!(openai_reasoning_effort("O3-mini", "high"), Some("high"));
    assert_eq!(openai_reasoning_effort("gpt-4o", "high"), None);
}

#[test]
fn provider_request_bodies_keep_their_native_shape() {
    let openai = build_openai_request_body(
        "gpt-6.2-sol",
        "system",
        &serde_json::json!("user"),
        "auto",
        true,
    );
    assert_eq!(openai["stream"], serde_json::json!(true));
    assert_eq!(openai["messages"][0]["content"], serde_json::json!("system"));
    assert_eq!(openai["messages"][1]["content"], serde_json::json!("user"));
    assert_eq!(openai["reasoning_effort"], serde_json::json!("medium"));
    assert!(openai.get("think").is_none());

    let ollama = build_ollama_request_body(
        &ProviderKind::OllamaLocal,
        "gemma4:e4b",
        "system",
        &serde_json::json!({ "role": "user", "content": "user", "images": ["abc"] }),
        false,
        "high",
        20_000,
    );
    assert_eq!(ollama["stream"], serde_json::json!(false));
    assert_eq!(ollama["messages"][1]["images"], serde_json::json!(["abc"]));
    assert_eq!(ollama["think"], serde_json::json!(true));
    assert!(ollama["options"]["num_ctx"].as_u64().unwrap() >= 16_384);

    let gemini = build_gemini_request_body(
        "system",
        vec![serde_json::json!({ "text": "user" })],
        "medium",
        "gemini-3-pro-preview",
    );
    assert_eq!(
        gemini["systemInstruction"]["parts"][0]["text"],
        serde_json::json!("system")
    );
    assert_eq!(
        gemini["contents"][0]["parts"][0]["text"],
        serde_json::json!("user")
    );
    assert!(gemini["generationConfig"]["thinkingConfig"].is_object());

    let user = serde_json::json!("합성 요청");
    let opus45 = build_anthropic_request_body("Claude-Opus-4-5-20251101", "sys", &user, false, "high");
    assert_eq!(
        anthropic_effort_beta_header("Claude-Opus-4-5-20251101", &opus45),
        Some("effort-2025-11-24")
    );
    let sonnet55 = build_anthropic_request_body("claude-sonnet-5-5", "sys", &user, false, "high");
    assert_eq!(anthropic_effort_beta_header("claude-sonnet-5-5", &sonnet55), None);
}

#[test]
fn skips_ollama_embedding_and_text_only_models_appropriately() {
    let tags = vec![
        "nomic-embed-text:latest".to_string(),
        "qwen3-vl:235b-cloud".to_string(),
        "qwen2.5:14b".to_string(),
        "qwen2.5vl:7b".to_string(),
    ];
    assert_eq!(select_ollama_local_model(&tags, false).as_deref(), Some("qwen2.5:14b"));
    assert_eq!(select_ollama_local_model(&tags, true).as_deref(), Some("qwen2.5vl:7b"));

    let cloud_tag_only_vision = ProviderStatus {
        id: "ollamaLocal".into(),
        label: "Ollama".into(),
        category: "ollama".into(),
        installed: true,
        authenticated: None,
        available: true,
        detail: "ok".into(),
        models: vec!["qwen2.5:14b".into(), "qwen3-vl:235b-cloud".into()],
    };
    assert_eq!(choose_auto_provider(&[cloud_tag_only_vision], true), None);

    let text_only = ProviderStatus {
        id: "ollamaLocal".into(),
        label: "Ollama".into(),
        category: "ollama".into(),
        installed: true,
        authenticated: None,
        available: true,
        detail: "ok".into(),
        models: vec!["nomic-embed-text:latest".into(), "qwen2.5:14b".into()],
    };
    let gemini_api = ProviderStatus {
        id: "geminiApi".into(),
        label: "Gemini".into(),
        category: "api_key".into(),
        installed: true,
        authenticated: None,
        available: true,
        detail: "ok".into(),
        models: vec!["gemini-2.5-flash".into()],
    };
    assert_eq!(choose_auto_provider(&[text_only.clone(), gemini_api.clone()], false), Some(ProviderKind::GeminiApi));
    assert_eq!(choose_auto_provider(&[text_only], true), None);
    assert_eq!(
        choose_auto_provider(
            &[
                ProviderStatus {
                    id: "ollamaLocal".into(),
                    label: "Ollama".into(),
                    category: "ollama".into(),
                    installed: true,
                    authenticated: None,
                    available: true,
                    detail: "ok".into(),
                    models: vec!["qwen2.5:14b".into()],
                },
                gemini_api,
            ],
            true,
        ),
        Some(ProviderKind::GeminiApi)
    );
}

#[test]
fn skips_ollama_decision_models_in_auto_selection_and_visible_defaults() {
    let decision_tags = vec![
        "clef:27b".to_string(),
        "clef-2:35b-a3b-cloud".to_string(),
        "nomic-embed-text:latest".to_string(),
    ];
    assert_eq!(select_ollama_local_model(&decision_tags, false), None);
    assert_eq!(select_ollama_local_model(&decision_tags, true), None);

    let decision_cloud = ProviderStatus {
        id: "ollamaCloud".into(),
        label: "Ollama Cloud".into(),
        category: "ollama".into(),
        installed: true,
        authenticated: None,
        available: true,
        detail: "ok".into(),
        models: vec!["clef:27b".into(), "clef-2:35b-a3b".into()],
    };
    let openai = ProviderStatus {
        id: "openAiApi".into(),
        label: "OpenAI".into(),
        category: "api_key".into(),
        installed: true,
        authenticated: None,
        available: true,
        detail: "ok".into(),
        models: vec!["gpt-6.2-sol".into()],
    };
    assert_eq!(choose_auto_provider(std::slice::from_ref(&decision_cloud), false), None);
    assert_eq!(choose_auto_provider(std::slice::from_ref(&decision_cloud), true), None);
    assert_eq!(choose_auto_provider(&[decision_cloud, openai], false), Some(ProviderKind::OpenAiApi));

    let mixed_cloud = ProviderStatus {
        id: "ollamaCloud".into(),
        label: "Ollama Cloud".into(),
        category: "ollama".into(),
        installed: true,
        authenticated: None,
        available: true,
        detail: "ok".into(),
        models: vec!["clef:27b".into(), "gemma4:31b".into()],
    };
    assert_eq!(choose_auto_provider(&[mixed_cloud], false), Some(ProviderKind::OllamaCloud));

    let mut cfg = LlmConfig::default();
    cfg.visible_models.insert(
        "ollamaCloud".into(),
        vec!["clef:27b".into(), "nomic-embed-text:latest".into(), "gemma4:31b".into()],
    );
    assert_eq!(preferred_visible_model(&cfg, &ProviderKind::OllamaCloud).as_deref(), Some("gemma4:31b"));
}
