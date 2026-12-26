use super::discovery::{detect_providers, fetch_antigravity_models, resolve_binary};
use super::stream_progress::ApiFormat;
use super::{
    antigravity_effort_suffix, antigravity_tier_model, build_antigravity_args_with_available,
    build_cli_args_with_options, build_ollama_chat_endpoint, cli_progress, ensure_data_url,
    error_with_sources, is_ollama_cloud_tag,
    load_secret, parse_data_url_image, prepare_cli_stdin, stream_progress,
    strip_data_url_prefix, validate_provider_url, LlmChatRequest, LlmChatResponse, ProviderKind,
};
use crate::clinical::phi::{mask_phi_with_terms, unmask_phi};
use crate::clinical::phi_session::CasePhiSession;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

mod cli_process;
mod compat;
mod providers;
pub(super) use providers::*;
mod chat_history;
use chat_history::{history_prompt_block, prepare_masked_history};
mod temp_images;
pub(super) use temp_images::write_temp_images;
#[cfg(test)] mod compat_tests;
#[cfg(test)] mod history_tests;

pub async fn send_llm_chat(
    req: LlmChatRequest,
    progress: Option<tauri::ipc::Channel<String>>,
) -> Result<LlmChatResponse, String> {
    send_llm_chat_with_session(req, progress, None).await
}

pub async fn send_llm_chat_with_session(
    req: LlmChatRequest,
    progress: Option<tauri::ipc::Channel<String>>,
    phi_session: Option<Arc<Mutex<CasePhiSession>>>,
) -> Result<LlmChatResponse, String> {
    let effective = if req.config.provider == ProviderKind::Auto {
        let statuses = detect_providers(&req.config).await;
        let has_images = !req.images_base64.is_empty();
        choose_auto_provider(&statuses, has_images).ok_or_else(|| {
            if has_images && statuses.iter().any(|s| s.available) {
                "첨부 이미지를 처리할 수 있는 멀티모달 AI(Antigravity CLI, API 키 또는 로컬 Ollama 비전 모델)가 연결되어 있지 않습니다.".to_string()
            } else {
                "연결된 AI가 없습니다. 상단 [LLM · API]에서 사용할 AI를 연결하세요.".to_string()
            }
        })?
    } else {
        req.config.provider.clone()
    };

    validate_provider_url(&effective, &req.config)?;

    let configured_local_model = if !req.config.model.trim().is_empty() {
        req.config.model.trim().to_string()
    } else {
        preferred_visible_model(&req.config, &effective).unwrap_or_default()
    };
    let is_local =
        effective == ProviderKind::OllamaLocal && !is_ollama_cloud_tag(&configured_local_model);
    let phi_active = !is_local && req.config.mask_phi_for_cloud;
    if phi_active && !req.images_base64.is_empty() && !req.allow_cloud_images {
        return Err(
            "클라우드 PHI 마스킹이 켜져 있습니다. 전송 전 확인 창에서 첨부 이미지의 개인정보를 확인·가린 뒤 전송하거나 로컬 Ollama를 사용해 주세요.".into(),
        );
    }
    let names_ref: Vec<&str> = req.patient_names.iter().map(String::as_str).collect();
    let extra_ref: Vec<&str> = req.extra_mask_terms.iter().map(String::as_str).collect();
    let (mut masked_system, masked_history, masked_user, mask_tokens) = {
        let mut session_guard = phi_session
            .as_ref()
            .map(|session| session.lock().unwrap_or_else(|e| e.into_inner()));
        prepare_masked_history(
            &req.system_prompt, &req.user_prompt, &req.messages, &names_ref, &extra_ref,
            &req.structured_mask_terms, phi_active, session_guard.as_deref_mut(),
        )
    };

    let streaming = progress.is_some();
    if should_inject_stream_review_brief(
        streaming,
        &effective,
        &masked_system,
        req.inject_stream_review_brief,
    ) {
        masked_system.push_str(STREAM_REVIEW_BRIEF);
    }
    let report = |message: String| {
        if let Some(channel) = &progress {
            let message = if phi_active {
                if let Some(session) = phi_session.as_ref() {
                    session
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .mask_text(
                            &message,
                            &names_ref,
                            &extra_ref,
                            &req.structured_mask_terms,
                        )
                        .masked_text
                } else {
                    mask_phi_with_terms(
                        &message,
                        &names_ref,
                        &extra_ref,
                        &req.structured_mask_terms,
                    )
                    .masked_text
                }
            } else {
                message
            };
            let _ = channel.send(message);
        }
    };
    let cli_guard = if matches!(
        effective,
        ProviderKind::CodexCli
            | ProviderKind::ClaudeCli
            | ProviderKind::GeminiCli
            | ProviderKind::AntigravityCli
    ) {
        if req.images_base64.is_empty() {
            "\n\n[도구 사용 제한]\n이 요청은 ADR Note 앱 내부 텍스트 전용 호출입니다. 웹 검색·브라우저·터미널·파일·MCP 등 외부 도구를 호출하지 말고, 제공된 프롬프트 내용만으로 즉시 답변하세요."
        } else {
            "\n\n[도구 사용 제한]\n이 요청은 ADR Note 앱 내부 호출입니다. 첨부 이미지 확인을 위한 read_file 외에 웹 검색·브라우저·터미널·MCP 등 다른 외부 도구는 호출하지 마세요."
        }
    } else {
        ""
    };
    let history_block = history_prompt_block(&masked_history);
    let full_prompt = format!("{masked_system}{history_block}\n\n[사용자 요청]\n{masked_user}{cli_guard}");

    let resolved_model = if !req.config.model.trim().is_empty() {
        req.config.model.trim().to_string()
    } else {
        preferred_visible_model(&req.config, &effective).unwrap_or_default()
    };
    // Antigravity는 감지·설정된 모델 목록에 대상 티어가 없으면 접미사를 바꾸지 않는다.
    let mut antigravity_available: Vec<String> = req
        .config
        .visible_models
        .get("antigravityCli")
        .cloned()
        .unwrap_or_default();
    if effective == ProviderKind::AntigravityCli
        && antigravity_available.is_empty()
        && antigravity_effort_suffix(&resolved_model).is_some()
    {
        if let Some(bin) = resolve_binary("agy") {
            antigravity_available = fetch_antigravity_models(&bin).await.unwrap_or_default();
        }
    }
    let resolved_model = if effective == ProviderKind::AntigravityCli {
        antigravity_tier_model(
            &resolved_model,
            &req.config.reasoning_effort,
            &antigravity_available,
        )
    } else {
        resolved_model
    };

    // Subscription CLI path (Antigravity supports workspace-isolated image files; others stay text-only)
    if let Some((bin_name, mut args)) = build_cli_args_with_options(
        &effective,
        &full_prompt,
        &resolved_model,
        &req.config.reasoning_effort,
    ) {
        if !req.images_base64.is_empty() && effective != ProviderKind::AntigravityCli {
            return Err("이 구독 CLI 경로는 이미지 첨부를 지원하지 않습니다. Google Antigravity CLI(agy), API 키 또는 로컬 Ollama 멀티모달 모델을 선택해 주세요.".into());
        }
        let bin = if effective == ProviderKind::CodexCli {
            crate::managed_codex::select_local(resolve_binary(&bin_name)).await
        } else { resolve_binary(&bin_name) }
            .ok_or_else(|| format!("'{bin_name}' 구독 CLI가 설치되어 있지 않습니다. 터미널에서 로그인하거나 API/Ollama를 선택하세요."))?;
        if effective == ProviderKind::CodexCli {
            crate::codex_proofread::apply_codex_mcp_args(&mut args, req.proofread, &req.config.reasoning_effort)?;
        }
        let is_windows_batch = cfg!(windows)
            && bin.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| {
                ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
            });
        let _use_stdin = prepare_cli_stdin(&effective, &mut args, cfg!(windows), is_windows_batch);

        let mut command = crate::background_process::command(bin);
        command.stdin(Stdio::null()).kill_on_drop(true);
        let raw_reply = if effective == ProviderKind::AntigravityCli {
            let (_image_dir, agy_prompt, agy_args) = if !req.images_base64.is_empty() {
                let (dir, filenames) = write_temp_images(&req.images_base64)?;
                command.current_dir(dir.path());
                let prompt_with_images = format!(
                    "[첨부 이미지]\n현재 작업 폴더의 이미지 파일만 read_file로 확인해 요청에 반영하세요: {}\n\n{full_prompt}",
                    filenames.join(", ")
                );
                let img_args = build_antigravity_args_with_available(
                    &resolved_model,
                    &req.config.reasoning_effort,
                    true,
                    &antigravity_available,
                );
                (Some(dir), prompt_with_images, img_args)
            } else {
                command.current_dir(std::env::temp_dir());
                let text_args = build_antigravity_args_with_available(
                    &resolved_model,
                    &req.config.reasoning_effort,
                    false,
                    &antigravity_available,
                );
                (None, full_prompt.clone(), text_args)
            };
            command.args(&agy_args);
            let agy_stdin = format!(
                "{}\n",
                serde_json::json!({
                    "event": "user",
                    "message": { "content": agy_prompt }
                })
            );
            cli_progress::run(command, Some(agy_stdin.as_str()), &effective, report).await?
        } else if streaming {
            match effective {
                ProviderKind::CodexCli => {
                    command.arg("exec").args(["--json", "-c", r#"model_reasoning_summary="auto""#]).args(&args[1..]);
                }
                ProviderKind::ClaudeCli => {
                    command.args(["--output-format", "stream-json", "--verbose", "--include-partial-messages"]).args(&args);
                }
                ProviderKind::GeminiCli => {
                    command.args(["--output-format", "stream-json"]).args(&args);
                }
                _ => unreachable!("only subscription CLI providers build command arguments"),
            }
            cli_progress::run(command, _use_stdin.then_some(full_prompt.as_str()), &effective, report).await?
        } else {
            command.args(&args);
            let prompt = if _use_stdin { full_prompt.as_bytes() } else { b"" };
            let output = cli_process::execute(command, prompt).await
                .map_err(|e| format!("CLI 실행 오류: {e}"))?;
            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr);
                return Err(format!("구독 CLI 오류: {err}"));
            }
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        };
        let reply = if phi_active {
            unmask_phi(&raw_reply, &mask_tokens)
        } else {
            raw_reply
        };
        return Ok(LlmChatResponse {
            reply,
            provider_used: format!("{effective:?}"),
            model_used: (!resolved_model.is_empty()).then_some(resolved_model.clone()),
            phi_masked: phi_active,
        });
    }

    // 생성 시간은 제한하지 않고 연결 실패만 빠르게 감지한다.
    let mut client_builder = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10));
    if is_local {
        client_builder = client_builder
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy();
    }
    let client = client_builder.build().map_err(|e| e.to_string())?;

    let mut model_used = String::new();
    let raw_reply = match &effective {
        ProviderKind::OllamaLocal | ProviderKind::OllamaCloud => {
            let endpoint = build_ollama_chat_endpoint(&effective, &req.config);
            let model: String = if !resolved_model.is_empty() {
                resolved_model.clone()
            } else if effective == ProviderKind::OllamaCloud {
                "gemma4:31b".into()
            } else {
                let tags_url = format!("{}/api/tags", req.config.ollama_local_url.trim_end_matches('/'));
                let mut first_local = None;
                if let Ok(probe) = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_millis(2000))
                    .redirect(reqwest::redirect::Policy::none())
                    .no_proxy()
                    .build()
                {
                    if let Ok(resp) = probe.get(&tags_url).send().await {
                        if resp.status().is_success() {
                            if let Ok(json) = resp.json::<serde_json::Value>().await {
                                let tags: Vec<String> = json["models"]
                                    .as_array()
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|m| m["name"].as_str().map(String::from))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                first_local = select_ollama_local_model(
                                    &tags,
                                    !req.images_base64.is_empty(),
                                );
                            }
                        }
                    }
                }
                first_local.unwrap_or_else(|| "qwen2.5:14b".into())
            };
            model_used.clone_from(&model);
            let user_msg = if req.images_base64.is_empty() {
                serde_json::json!({ "role": "user", "content": masked_user })
            } else {
                let imgs: Vec<String> = req.images_base64.iter().map(|s| strip_data_url_prefix(s)).collect();
                serde_json::json!({ "role": "user", "content": masked_user, "images": imgs })
            };
            let ollama_options = ollama_local_options(
                &effective,
                &model,
                full_prompt.chars().count(),
            );
            let mut body = build_ollama_request_body_with_history(
                &model,
                &masked_system,
                &masked_history,
                &user_msg,
                streaming,
                &req.config.reasoning_effort,
                ollama_options,
            );
            let cloud_key = if effective == ProviderKind::OllamaCloud {
                Some(
                    load_secret("ollama_cloud_key")?
                        .ok_or("Ollama Cloud API 키가 설정되지 않았습니다. LLM·구독 설정에서 키를 입력하세요.")?,
                )
            } else {
                None
            };
            let allow_local_think_fallback =
                compat::should_retry_ollama_local_think(&effective, &model);
            let resp = compat::send_ollama_chat_request(
                &client,
                &endpoint,
                cloud_key.as_deref(),
                &mut body,
                allow_local_think_fallback,
                &report,
            )
            .await?;
            stream_progress::read_http(resp, ApiFormat::Ollama, streaming, &report).await?
        }
        ProviderKind::OpenAiApi | ProviderKind::OpenRouterApi | ProviderKind::CustomOpenAi => {
            let (url, secret_name, default_model) = match effective {
                ProviderKind::OpenRouterApi => ("https://openrouter.ai/api/v1/chat/completions".to_string(), "openrouter_api_key", "openai/gpt-4o"),
                ProviderKind::CustomOpenAi => (
                    format!("{}/chat/completions", req.config.custom_base_url.trim_end_matches('/')),
                    "custom_api_key",
                    "gpt-4o",
                ),
                _ => ("https://api.openai.com/v1/chat/completions".to_string(), "openai_api_key", "gpt-6.2-sol"),
            };
            let optional_key = if effective == ProviderKind::CustomOpenAi {
                load_secret(secret_name)?
            } else {
                Some(
                    load_secret(secret_name)?
                        .ok_or("선택한 API 키가 설정되지 않았습니다. [설정 → AI · 모델]에서 키를 입력하세요.")?,
                )
            };
            let model: String = if resolved_model.is_empty() { default_model.into() } else { resolved_model.clone() };
            model_used.clone_from(&model);
            let user_content = if req.images_base64.is_empty() {
                serde_json::Value::String(masked_user.clone())
            } else {
                let mut parts = vec![serde_json::json!({ "type": "text", "text": masked_user })];
                for img in &req.images_base64 {
                    parts.push(serde_json::json!({
                        "type": "image_url",
                        "image_url": { "url": ensure_data_url(img) }
                    }));
                }
                serde_json::Value::Array(parts)
            };
            let mut body_map = build_openai_request_body_with_history(
                &model,
                &masked_system,
                &masked_history,
                &user_content,
                &req.config.reasoning_effort,
                streaming,
            );
            let post = |body: &serde_json::Map<String, serde_json::Value>| {
                let mut builder = client.post(&url);
                if let Some(key) = &optional_key {
                    builder = builder.bearer_auth(key);
                }
                builder.json(body).send()
            };
            let mut resp = post(&body_map).await
                .map_err(|e| format!("API 호출 실패: {}", error_with_sources(&e)))?;
            let mut read_stream = streaming;
            if !resp.status().is_success() && streaming && effective == ProviderKind::CustomOpenAi {
                let status = resp.status();
                let error = resp.text().await.unwrap_or_default();
                let message = error.to_ascii_lowercase();
                if matches!(status.as_u16(), 400 | 422) && message.contains("stream")
                    && ["not support", "unsupported", "not allowed", "unexpected"].iter().any(|text| message.contains(text))
                {
                    report("AI 연결 · 전체 응답 방식으로 전환".into());
                    body_map.remove("stream");
                    resp = post(&body_map).await
                        .map_err(|e| format!("API 호출 실패: {}", error_with_sources(&e)))?;
                    read_stream = false;
                } else {
                    return Err(format!("API 오류 ({status}): {error}"));
                }
            }
            if !resp.status().is_success() {
                return Err(format!("API 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::OpenAi, read_stream, &report).await?
        }
        ProviderKind::AnthropicApi => {
            let key = load_secret("anthropic_api_key")?
                .ok_or("Anthropic API 키가 설정되지 않았습니다.")?;
            let model: String = if resolved_model.is_empty() { "claude-sonnet-4-20250514".into() } else { resolved_model.clone() };
            model_used.clone_from(&model);
            let user_content = if req.images_base64.is_empty() {
                serde_json::Value::String(masked_user.clone())
            } else {
                let mut parts = Vec::new();
                for img in &req.images_base64 {
                    let (mime, b64) = parse_data_url_image(img);
                    parts.push(serde_json::json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": mime,
                            "data": b64
                        }
                    }));
                }
                parts.push(serde_json::json!({ "type": "text", "text": masked_user }));
                serde_json::Value::Array(parts)
            };
            let body = build_anthropic_request_body_with_history(
                &model,
                &masked_system,
                &masked_history,
                &user_content,
                streaming,
                &req.config.reasoning_effort,
            );
            let mut builder = client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01");
            if let Some(beta) = anthropic_effort_beta_header(&model, &body) {
                builder = builder.header("anthropic-beta", beta);
            }
            let resp = builder
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Anthropic 호출 실패: {}", error_with_sources(&e)))?;
            if !resp.status().is_success() {
                return Err(format!("Anthropic 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::Anthropic, streaming, &report).await?
        }
        ProviderKind::GeminiApi => {
            let key = load_secret("gemini_api_key")?
                .ok_or("Gemini API 키가 설정되지 않았습니다.")?;
            let model: String = if resolved_model.is_empty() { "gemini-2.5-flash".into() } else { resolved_model.clone() };
            model_used.clone_from(&model);
            if !model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
                return Err("올바르지 않은 Gemini 모델명입니다.".into());
            }
            let method = if streaming { "streamGenerateContent?alt=sse" } else { "generateContent" };
            let url = format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:{method}");
            let mut parts = vec![serde_json::json!({ "text": masked_user })];
            for img in &req.images_base64 {
                let (mime, b64) = parse_data_url_image(img);
                parts.push(serde_json::json!({
                    "inline_data": {
                        "mime_type": mime,
                        "data": b64
                    }
                }));
            }
            let resp = client
                .post(&url)
                .header("x-goog-api-key", key)
                .json(&build_gemini_request_body_with_history(
                    &masked_system,
                    &masked_history,
                    parts,
                    &req.config.reasoning_effort,
                    &model,
                ))
                .send()
                .await
                .map_err(|e| format!("Gemini 호출 실패: {}", error_with_sources(&e)))?;
            if !resp.status().is_success() {
                return Err(format!("Gemini 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::Gemini, streaming, &report).await?
        }
        _ => return Err("지원되지 않는 프로바이더입니다.".into()),
    };

    let reply = if phi_active {
        unmask_phi(&raw_reply, &mask_tokens)
    } else {
        raw_reply
    };

    if reply.trim().is_empty() {
        return Err("AI 응답이 비어 있습니다. 모델명이나 연결 상태를 확인하세요.".into());
    }

    Ok(LlmChatResponse {
        reply,
        provider_used: format!("{effective:?}"),
        model_used: (!model_used.is_empty()).then_some(model_used),
        phi_masked: phi_active,
    })
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
