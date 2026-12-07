#[cfg(windows)]
use super::discovery::proofread_mcp_names;
use super::discovery::{detect_providers, resolve_binary};
use super::stream_progress::ApiFormat;
use super::{
    build_antigravity_args, build_cli_args_with_options, build_ollama_chat_endpoint, cli_progress,
    ensure_data_url, error_with_sources, load_secret, parse_data_url_image,
    prepare_windows_cli_stdin, stream_progress, strip_data_url_prefix, validate_provider_url,
    LlmChatRequest, LlmChatResponse, LlmConfig, ProviderKind, ProviderStatus,
};
use crate::clinical::phi::{mask_phi_with_extras, unmask_phi};
use base64::Engine;
use std::path::{Path, PathBuf};
use std::process::Stdio;
#[cfg(windows)]
use tokio::io::AsyncWriteExt;

const MAX_TEMP_IMAGES: usize = 10;
const MAX_TEMP_IMAGE_BYTES: usize = 15 * 1024 * 1024;

pub(super) struct TempImageDir(PathBuf);

impl TempImageDir {
    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempImageDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn write_temp_images(images: &[String]) -> Result<(TempImageDir, Vec<String>), String> {
    if images.len() > MAX_TEMP_IMAGES {
        return Err(format!("첨부 이미지는 한 번에 최대 {MAX_TEMP_IMAGES}장까지 전송할 수 있습니다."));
    }
    let dir_path = std::env::temp_dir().join(format!("adr-note-img-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir_path)
        .map_err(|e| format!("임시 이미지 폴더를 준비하지 못했습니다: {e}"))?;
    let guard = TempImageDir(dir_path);
    let mut filenames = Vec::with_capacity(images.len());
    for (idx, raw) in images.iter().enumerate() {
        let (mime, b64) = parse_data_url_image(raw);
        let ext = match mime {
            "image/png" => "png",
            "image/jpeg" | "image/jpg" => "jpg",
            "image/webp" => "webp",
            "image/gif" => "gif",
            _ => return Err(format!("지원하지 않는 이미지 형식입니다: {mime}")),
        };
        let cleaned: String = b64.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(cleaned.as_bytes())
            .map_err(|_| "첨부 이미지 데이터(base64)를 디코딩하지 못했습니다.".to_string())?;
        if bytes.is_empty() || bytes.len() > MAX_TEMP_IMAGE_BYTES {
            return Err("첨부 이미지 크기가 올바르지 않거나 15MB 제한을 초과했습니다.".into());
        }
        let filename = format!("attachment_{}.{ext}", idx + 1);
        std::fs::write(guard.path().join(&filename), bytes)
            .map_err(|e| format!("임시 이미지 저장에 실패했습니다: {e}"))?;
        filenames.push(filename);
    }
    Ok((guard, filenames))
}

pub(super) fn choose_auto_provider(statuses: &[ProviderStatus], has_images: bool) -> Option<ProviderKind> {
    let is_avail = |id: &str| statuses.iter().any(|s| s.id == id && s.available);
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
            if is_avail(id) {
                return Some(kind);
            }
        }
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

pub(super) fn preferred_visible_model(cfg: &LlmConfig, provider: &ProviderKind) -> Option<String> {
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


pub async fn send_llm_chat(
    req: LlmChatRequest,
    progress: Option<tauri::ipc::Channel<String>>,
) -> Result<LlmChatResponse, String> {
    let effective = if req.config.provider == ProviderKind::Auto {
        let statuses = detect_providers(&req.config).await;
        choose_auto_provider(&statuses, !req.images_base64.is_empty()).ok_or_else(|| {
            "연결된 AI가 없습니다. 상단 [LLM · API]에서 사용할 AI를 연결하세요.".to_string()
        })?
    } else {
        req.config.provider.clone()
    };

    validate_provider_url(&effective, &req.config)?;

    let is_local = effective == ProviderKind::OllamaLocal;
    let phi_active = !is_local && req.config.mask_phi_for_cloud;
    if phi_active && !req.images_base64.is_empty() && !req.allow_cloud_images {
        return Err(
            "클라우드 PHI 마스킹이 켜져 있습니다. 전송 전 확인 창에서 첨부 이미지의 개인정보를 확인·가린 뒤 전송하거나 로컬 Ollama를 사용해 주세요.".into(),
        );
    }
    let names_ref: Vec<&str> = req.patient_names.iter().map(String::as_str).collect();
    let extra_ref: Vec<&str> = req.extra_mask_terms.iter().map(String::as_str).collect();
    const PROMPT_SPLIT: &str = "\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n";
    let (mut masked_system, masked_user, mask_tokens) = if phi_active {
        let combined = format!("{}{PROMPT_SPLIT}{}", req.system_prompt, req.user_prompt);
        let masked = mask_phi_with_extras(&combined, &names_ref, &extra_ref);
        let (sys_part, usr_part) = masked
            .masked_text
            .split_once(PROMPT_SPLIT)
            .unwrap_or(("", masked.masked_text.as_str()));
        (sys_part.to_string(), usr_part.to_string(), masked.tokens)
    } else {
        (req.system_prompt.clone(), req.user_prompt.clone(), Default::default())
    };

    let streaming = progress.is_some();
    if streaming && effective != ProviderKind::CodexCli {
        masked_system.push_str("\n공개 답변의 첫 줄은 '검토 요지: '로 시작하고, 판정에 사용한 핵심 근거를 한 문장으로 적으세요. 다음 줄부터 요청받은 JSON 블록 형식을 따르세요.");
    }
    let report = |message: String| {
        if let Some(channel) = &progress {
            let message = if phi_active {
                mask_phi_with_extras(&message, &names_ref, &extra_ref).masked_text
            } else {
                message
            };
            let _ = channel.send(message);
        }
    };
    let full_prompt = format!("{masked_system}\n\n[사용자 요청]\n{masked_user}");

    let resolved_model = if !req.config.model.trim().is_empty() {
        req.config.model.trim().to_string()
    } else {
        preferred_visible_model(&req.config, &effective).unwrap_or_default()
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
        #[cfg(windows)]
        if effective == ProviderKind::CodexCli && req.proofread {
            let names = proofread_mcp_names(&bin).await?;
            crate::codex_proofread::configure(&mut args, &req.config.reasoning_effort, &names)
                .map_err(str::to_owned)?;
        }
        let is_windows_batch = cfg!(windows)
            && bin.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| {
                ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
            });
        let _use_stdin = prepare_windows_cli_stdin(&effective, &mut args, cfg!(windows), is_windows_batch);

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
                let img_args = build_antigravity_args(
                    &resolved_model,
                    &req.config.reasoning_effort,
                    true,
                );
                (Some(dir), prompt_with_images, img_args)
            } else {
                command.current_dir(std::env::temp_dir());
                (None, full_prompt.clone(), args)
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
            let run = async {
                #[cfg(not(windows))]
                {
                    command.output().await
                }
                #[cfg(windows)]
                {
                    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
                    let mut child = crate::background_process::wrap_job(command).spawn()?;
                    let mut stdin = child.stdin().take().expect("piped CLI stdin");
                    let prompt = if _use_stdin { full_prompt.as_bytes() } else { b"" };
                    let (write_result, output) = tokio::join!(
                        async move { stdin.write_all(prompt).await },
                        Box::into_pin(child.wait_with_output()),
                    );
                    let output = output?;
                    if output.status.success() {
                        write_result?;
                    }
                    Ok::<_, std::io::Error>(output)
                }
            };
            let output = run.await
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
                                first_local = json["models"]
                                    .as_array()
                                    .and_then(|arr| arr.first())
                                    .and_then(|m| m["name"].as_str())
                                    .map(String::from);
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
            let mut body_map = serde_json::Map::new();
            body_map.insert("model".into(), serde_json::json!(model));
            body_map.insert("stream".into(), serde_json::json!(streaming));
            body_map.insert(
                "messages".into(),
                serde_json::json!([
                    { "role": "system", "content": masked_system },
                    user_msg
                ]),
            );
            match req.config.reasoning_effort.trim() {
                "high" | "medium" => {
                    body_map.insert("think".into(), serde_json::json!(true));
                }
                "low" => {
                    body_map.insert("think".into(), serde_json::json!(false));
                }
                _ => {}
            }
            let mut builder = client
                .post(&endpoint)
                .json(&serde_json::Value::Object(body_map));
            if effective == ProviderKind::OllamaCloud {
                let key = load_secret("ollama_cloud_key")?
                    .ok_or("Ollama Cloud API 키가 설정되지 않았습니다. LLM·구독 설정에서 키를 입력하세요.")?;
                builder = builder.bearer_auth(key);
            }
            let resp = builder.send().await.map_err(|e| format!("Ollama 호출 실패: {}", error_with_sources(&e)))?;
            if !resp.status().is_success() {
                return Err(format!("Ollama 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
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
            let mut body_map = serde_json::Map::new();
            body_map.insert("model".into(), serde_json::json!(model));
            body_map.insert(
                "messages".into(),
                serde_json::json!([
                    { "role": "system", "content": masked_system },
                    { "role": "user", "content": user_content }
                ]),
            );
            let configured_effort = req.config.reasoning_effort.trim();
            let effort = if model.starts_with("gpt-6") && !matches!(configured_effort, "low" | "medium" | "high") {
                "medium"
            } else {
                configured_effort
            };
            if matches!(effort, "low" | "medium" | "high")
                && (model.starts_with("gpt-6")
                    || model.starts_with("o1")
                    || model.starts_with("o3")
                    || model.starts_with("o4")
                    || model.starts_with("gpt-5"))
            {
                body_map.insert("reasoning_effort".into(), serde_json::json!(effort));
            }
            if streaming {
                body_map.insert("stream".into(), serde_json::json!(true));
            }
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
            let resp = client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
                .json(&serde_json::json!({
                    "model": model,
                    "max_tokens": 2048,
                    "stream": streaming,
                    "system": masked_system,
                    "messages": [{ "role": "user", "content": user_content }]
                }))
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
                .json(&serde_json::json!({
                    "systemInstruction": { "parts": [{ "text": masked_system }] },
                    "contents": [{ "role": "user", "parts": parts }]
                }))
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
