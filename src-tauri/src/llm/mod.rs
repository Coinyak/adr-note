use crate::clinical::phi::{mask_phi, unmask_phi};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Auto,
    CodexCli,
    ClaudeCli,
    GeminiCli,
    OllamaLocal,
    OllamaCloud,
    OpenAiApi,
    AnthropicApi,
    GeminiApi,
    OpenRouterApi,
    CustomOpenAi,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub id: String,
    pub label: String,
    pub category: String,
    pub available: bool,
    pub detail: String,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfig {
    pub provider: ProviderKind,
    pub model: String,
    pub ollama_local_url: String,
    pub ollama_cloud_url: String,
    pub custom_base_url: String,
    pub mask_phi_for_cloud: bool,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            provider: ProviderKind::Auto,
            model: String::new(),
            ollama_local_url: "http://127.0.0.1:11434".into(),
            ollama_cloud_url: "https://ollama.com".into(),
            custom_base_url: String::new(),
            mask_phi_for_cloud: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatRequest {
    pub config: LlmConfig,
    pub system_prompt: String,
    pub user_prompt: String,
    pub patient_names: Vec<String>,
    pub images_base64: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatResponse {
    pub reply: String,
    pub provider_used: String,
    pub phi_masked: bool,
}

const SECRETS_APP_DIR: &str = "com.coinyak.adrnote";
const SECRETS_FILE_NAME: &str = "secrets.json";

pub fn build_cli_args(kind: &ProviderKind, prompt: &str) -> Option<(String, Vec<String>)> {
    build_cli_args_with_model(kind, prompt, "")
}

pub fn build_cli_args_with_model(
    kind: &ProviderKind,
    prompt: &str,
    model: &str,
) -> Option<(String, Vec<String>)> {
    let m = model.trim();
    match kind {
        ProviderKind::CodexCli => {
            let mut args = vec![
                "exec".into(),
                "--sandbox".into(),
                "read-only".into(),
                "--skip-git-repo-check".into(),
            ];
            if !m.is_empty() {
                args.push("-m".into());
                args.push(m.into());
            }
            args.push("--".into());
            args.push(prompt.into());
            Some(("codex".into(), args))
        }
        ProviderKind::ClaudeCli => {
            let mut args = vec![
                "-p".into(),
                "--tools".into(),
                "".into(),
                "--strict-mcp-config".into(),
            ];
            if !m.is_empty() {
                args.push("--model".into());
                args.push(m.into());
            }
            args.push("--".into());
            args.push(prompt.into());
            Some(("claude".into(), args))
        }
        ProviderKind::GeminiCli => {
            let mut args = vec!["-p".into()];
            if !m.is_empty() {
                args.push("-m".into());
                args.push(m.into());
            }
            args.push("--".into());
            args.push(prompt.into());
            Some(("gemini".into(), args))
        }
        _ => None,
    }
}

fn is_loopback_url(parsed: &url::Url) -> bool {
    match parsed.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

pub fn validate_provider_url(kind: &ProviderKind, cfg: &LlmConfig) -> Result<(), String> {
    match kind {
        ProviderKind::OllamaLocal => {
            let raw = cfg.ollama_local_url.trim();
            let parsed = url::Url::parse(raw)
                .map_err(|_| "Ollama 로컬 URL 형식이 올바르지 않습니다.".to_string())?;
            if !matches!(parsed.scheme(), "http" | "https") || !is_loopback_url(&parsed) {
                return Err(
                    "Ollama 로컬 모드는 루프백(127.0.0.1 / localhost / ::1) 주소만 허용됩니다. 원격 서버는 Ollama Cloud 또는 사내 HTTPS API를 사용하세요.".into(),
                );
            }
        }
        ProviderKind::OllamaCloud => {
            let raw = cfg.ollama_cloud_url.trim();
            let parsed = url::Url::parse(raw)
                .map_err(|_| "Ollama Cloud URL 형식이 올바르지 않습니다.".to_string())?;
            if parsed.scheme() != "https" || parsed.host_str().is_none() {
                return Err("Ollama Cloud URL은 보안을 위해 반드시 https:// 로 시작해야 합니다.".into());
            }
        }
        ProviderKind::CustomOpenAi => {
            let raw = cfg.custom_base_url.trim();
            if raw.is_empty() {
                return Err("사내 · 사용자 지정 OpenAI 호환 API의 Base URL을 입력하세요.".into());
            }
            let parsed = url::Url::parse(raw)
                .map_err(|_| "사내 · 사용자 지정 API URL 형식이 올바르지 않습니다.".to_string())?;
            let allowed_http = parsed.scheme() == "http" && is_loopback_url(&parsed);
            if !(parsed.scheme() == "https" || allowed_http) || parsed.host_str().is_none() {
                return Err(
                    "사용자 지정 API URL은 https:// 또는 실제 루프백(localhost / 127.0.0.1 / ::1)만 허용됩니다.".into(),
                );
            }
        }
        _ => {}
    }
    Ok(())
}

fn strip_data_url_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((_, rest)) = trimmed.split_once(";base64,") {
        rest.to_string()
    } else {
        trimmed.to_string()
    }
}

fn ensure_data_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:") {
        trimmed.to_string()
    } else {
        format!("data:image/png;base64,{trimmed}")
    }
}

pub fn build_ollama_chat_endpoint(kind: &ProviderKind, cfg: &LlmConfig) -> String {
    let base = match kind {
        ProviderKind::OllamaCloud => cfg.ollama_cloud_url.trim_end_matches('/'),
        _ => cfg.ollama_local_url.trim_end_matches('/'),
    };
    format!("{base}/api/chat")
}

fn secrets_file_path() -> Result<PathBuf, String> {
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Library/Application Support"))
        .ok_or_else(|| "홈 디렉터리를 찾을 수 없습니다.".to_string())?;
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join("AppData/Roaming")))
        .ok_or_else(|| "사용자 설정 폴더를 찾을 수 없습니다.".to_string())?;
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .ok_or_else(|| "사용자 설정 폴더를 찾을 수 없습니다.".to_string())?;

    Ok(base.join(SECRETS_APP_DIR).join(SECRETS_FILE_NAME))
}

pub fn store_secret_at(path: &Path, secret_name: &str, value: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }

    let mut map: HashMap<String, String> = if path.exists() {
        let raw = fs::read_to_string(path).unwrap_or_default();
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        HashMap::new()
    };

    if value.trim().is_empty() {
        map.remove(secret_name);
    } else {
        map.insert(secret_name.to_string(), value.trim().to_string());
    }

    let serialized = serde_json::to_string_pretty(&map).map_err(|e| e.to_string())?;
    fs::write(path, serialized).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn load_secret_at(path: &Path, secret_name: &str) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    if raw.trim().is_empty() {
        return Ok(None);
    }
    let map: HashMap<String, String> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(map.get(secret_name).filter(|s| !s.is_empty()).cloned())
}

pub fn store_secret(secret_name: &str, value: &str) -> Result<(), String> {
    let path = secrets_file_path()?;
    store_secret_at(&path, secret_name, value)
}

pub fn load_secret(secret_name: &str) -> Result<Option<String>, String> {
    let path = secrets_file_path()?;
    load_secret_at(&path, secret_name)
}

fn resolve_binary(bin: &str) -> Option<PathBuf> {
    let candidates = [
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/bin").join(bin)),
        Some(PathBuf::from("/opt/homebrew/bin").join(bin)),
        Some(PathBuf::from("/usr/local/bin").join(bin)),
    ];
    for c in candidates.into_iter().flatten() {
        if c.exists() {
            return Some(c);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(bin);
            if p.exists() {
                return Some(p);
            }
            #[cfg(windows)]
            {
                let p_exe = dir.join(format!("{bin}.exe"));
                if p_exe.exists() {
                    return Some(p_exe);
                }
                let p_cmd = dir.join(format!("{bin}.cmd"));
                if p_cmd.exists() {
                    return Some(p_cmd);
                }
            }
        }
    }
    None
}

pub async fn detect_providers(cfg: &LlmConfig) -> Vec<ProviderStatus> {
    let mut list = Vec::new();
    for (id, bin, label, cli_models) in [
        ("codexCli", "codex", "ChatGPT / Codex 구독 CLI", vec!["gpt-5.3-codex", "gpt-5.4", "o3"]),
        ("claudeCli", "claude", "Claude Code 구독 CLI", vec!["claude-sonnet-4-5", "claude-opus-4-1"]),
        ("geminiCli", "gemini", "Google Gemini 구독 CLI", vec!["gemini-2.5-pro", "gemini-2.5-flash"]),
    ] {
        let path = resolve_binary(bin);
        list.push(ProviderStatus {
            id: id.into(),
            label: label.into(),
            category: "subscription_cli".into(),
            available: path.is_some(),
            detail: path
                .map(|p| format!("감지됨 ({})", p.display()))
                .unwrap_or_else(|| "미설치 (터미널에서 CLI 로그인 시 자동 연동)".into()),
            models: cli_models.into_iter().map(String::from).collect(),
        });
    }

    // Ollama Local
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(2000))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let tags_url = format!("{}/api/tags", cfg.ollama_local_url.trim_end_matches('/'));
    let (local_ok, local_models, local_detail) = match client.get(&tags_url).send().await {
        Ok(resp) if resp.status().is_success() => {
            let json: serde_json::Value = resp.json().await.unwrap_or_default();
            let models: Vec<String> = json["models"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m["name"].as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let detail = if models.is_empty() {
                "로컬 Ollama 실행중 (설치된 모델 없음)".into()
            } else {
                format!("로컬 Ollama 연결됨 ({}개 모델)", models.len())
            };
            (true, models, detail)
        }
        _ => (false, vec![], "로컬 Ollama 서버 미실행 (127.0.0.1:11434)".into()),
    };
    list.push(ProviderStatus {
        id: "ollamaLocal".into(),
        label: "Ollama 로컬 (완전 오프라인 · PHI 무마스킹)".into(),
        category: "ollama".into(),
        available: local_ok,
        detail: local_detail,
        models: local_models,
    });

    // Live model list from Ollama Cloud (/api/tags) only when a cloud key is saved
    let mut ollama_cloud_models = vec![
        "gemma4:31b".to_string(),
        "qwen3:32b".to_string(),
        "gpt-oss:120b".to_string(),
        "deepseek-v3.2".to_string(),
        "nemotron-3-super".to_string(),
    ];
    let ollama_cloud_key = load_secret("ollama_cloud_key").ok().flatten();
    if let Some(ref key) = ollama_cloud_key {
        let cloud_tags_url = format!("{}/api/tags", cfg.ollama_cloud_url.trim_end_matches('/'));
        if let Ok(resp) = client.get(&cloud_tags_url).bearer_auth(key).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    let live_models: Vec<String> = json["models"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|m| m["name"].as_str().map(String::from))
                                .take(25)
                                .collect()
                        })
                        .unwrap_or_default();
                    if !live_models.is_empty() {
                        ollama_cloud_models = live_models;
                    }
                }
            }
        }
    }

    // Locally-stored API keys & Ollama Cloud Subscription
    for (id, secret_key, label, category, default_models) in [
        ("ollamaCloud", "ollama_cloud_key", "Ollama Cloud 구독 (https://ollama.com/api)", "ollama", ollama_cloud_models),
        ("openAiApi", "openai_api_key", "OpenAI API", "api_key", vec!["gpt-4o".into(), "gpt-4.1".into(), "o3-mini".into()]),
        ("anthropicApi", "anthropic_api_key", "Anthropic Claude API", "api_key", vec!["claude-sonnet-4-20250514".into(), "claude-3-7-sonnet-latest".into()]),
        ("geminiApi", "gemini_api_key", "Google Gemini API", "api_key", vec!["gemini-2.5-pro".into(), "gemini-2.5-flash".into()]),
        ("openRouterApi", "openrouter_api_key", "OpenRouter API", "api_key", vec!["anthropic/claude-sonnet-4".into(), "openai/gpt-4o".into()]),
        ("customOpenAi", "custom_api_key", "사내 · 사용자 지정 OpenAI 호환 API", "api_key", vec![]),
    ] {
        let has_key = if id == "ollamaCloud" {
            ollama_cloud_key.is_some()
        } else {
            load_secret(secret_key).ok().flatten().is_some()
        };
        let available = if id == "customOpenAi" {
            has_key || !cfg.custom_base_url.trim().is_empty()
        } else {
            has_key
        };
        list.push(ProviderStatus {
            id: id.into(),
            label: label.into(),
            category: category.into(),
            available,
            detail: if has_key {
                "로컬 보안 설정에 키 저장됨 ✓".into()
            } else if available {
                "사용자 지정 URL 설정됨 ✓".into()
            } else {
                "키 미입력".into()
            },
            models: default_models,
        });
    }

    list
}

fn choose_auto_provider(statuses: &[ProviderStatus], has_images: bool) -> ProviderKind {
    let is_avail = |id: &str| statuses.iter().any(|s| s.id == id && s.available);
    if has_images {
        for (id, kind) in [
            ("ollamaLocal", ProviderKind::OllamaLocal),
            ("openAiApi", ProviderKind::OpenAiApi),
            ("geminiApi", ProviderKind::GeminiApi),
            ("anthropicApi", ProviderKind::AnthropicApi),
            ("openRouterApi", ProviderKind::OpenRouterApi),
            ("customOpenAi", ProviderKind::CustomOpenAi),
        ] {
            if is_avail(id) {
                return kind;
            }
        }
    }
    for (id, kind) in [
        ("claudeCli", ProviderKind::ClaudeCli),
        ("codexCli", ProviderKind::CodexCli),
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
            return kind;
        }
    }
    ProviderKind::CodexCli
}

pub async fn send_llm_chat(req: LlmChatRequest) -> Result<LlmChatResponse, String> {
    let effective = if req.config.provider == ProviderKind::Auto {
        let statuses = detect_providers(&req.config).await;
        choose_auto_provider(&statuses, !req.images_base64.is_empty())
    } else {
        req.config.provider.clone()
    };

    validate_provider_url(&effective, &req.config)?;

    let is_local = effective == ProviderKind::OllamaLocal;
    let phi_active = !is_local && req.config.mask_phi_for_cloud;
    if phi_active && !req.images_base64.is_empty() {
        return Err(
            "클라우드 PHI 마스킹이 켜져 있어 첨부 이미지는 외부로 전송할 수 없습니다. 이미지 분석은 완전 오프라인 Ollama 로컬을 사용하거나 이미지를 제외해 주세요.".into(),
        );
    }
    let names_ref: Vec<&str> = req.patient_names.iter().map(String::as_str).collect();
    const PROMPT_SPLIT: &str = "\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n";
    let (masked_system, masked_user, mask_tokens) = if phi_active {
        let combined = format!("{}{PROMPT_SPLIT}{}", req.system_prompt, req.user_prompt);
        let masked = mask_phi(&combined, &names_ref);
        let (sys_part, usr_part) = masked
            .masked_text
            .split_once(PROMPT_SPLIT)
            .unwrap_or(("", masked.masked_text.as_str()));
        (sys_part.to_string(), usr_part.to_string(), masked.tokens)
    } else {
        (req.system_prompt.clone(), req.user_prompt.clone(), Default::default())
    };

    let full_prompt = format!("{masked_system}\n\n[사용자 요청]\n{masked_user}");

    // Subscription CLI path
    if let Some((bin_name, args)) = build_cli_args_with_model(&effective, &full_prompt, &req.config.model) {
        let bin = resolve_binary(&bin_name)
            .ok_or_else(|| format!("'{bin_name}' 구독 CLI가 설치되어 있지 않습니다. 터미널에서 로그인하거나 API/Ollama를 선택하세요."))?;
        let fut = Command::new(bin)
            .args(&args)
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(std::time::Duration::from_secs(90), fut)
            .await
            .map_err(|_| format!("'{bin_name}' 구독 CLI 응답 시간이 90초를 초과했습니다."))?
            .map_err(|e| format!("CLI 실행 오류: {e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            return Err(format!("구독 CLI 오류: {err}"));
        }
        let raw_reply = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let reply = if phi_active {
            unmask_phi(&raw_reply, &mask_tokens)
        } else {
            raw_reply
        };
        return Ok(LlmChatResponse {
            reply,
            provider_used: format!("{effective:?}"),
            phi_masked: phi_active,
        });
    }

    let mut client_builder = reqwest::Client::builder().timeout(std::time::Duration::from_secs(45));
    if is_local {
        client_builder = client_builder.redirect(reqwest::redirect::Policy::none());
    }
    let client = client_builder.build().map_err(|e| e.to_string())?;

    let raw_reply = match &effective {
        ProviderKind::OllamaLocal | ProviderKind::OllamaCloud => {
            let endpoint = build_ollama_chat_endpoint(&effective, &req.config);
            let model = if !req.config.model.is_empty() {
                req.config.model.clone()
            } else if effective == ProviderKind::OllamaCloud {
                "gemma4:31b".into()
            } else {
                let tags_url = format!("{}/api/tags", req.config.ollama_local_url.trim_end_matches('/'));
                let mut first_local = None;
                if let Ok(probe) = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_millis(2000))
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
            let user_msg = if req.images_base64.is_empty() {
                serde_json::json!({ "role": "user", "content": masked_user })
            } else {
                let imgs: Vec<String> = req.images_base64.iter().map(|s| strip_data_url_prefix(s)).collect();
                serde_json::json!({ "role": "user", "content": masked_user, "images": imgs })
            };
            let mut builder = client.post(&endpoint).json(&serde_json::json!({
                "model": model,
                "stream": false,
                "messages": [
                    { "role": "system", "content": masked_system },
                    user_msg
                ]
            }));
            if effective == ProviderKind::OllamaCloud {
                let key = load_secret("ollama_cloud_key")?
                    .ok_or("Ollama Cloud API 키가 설정되지 않았습니다. LLM·구독 설정에서 키를 입력하세요.")?;
                builder = builder.bearer_auth(key);
            }
            let resp = builder.send().await.map_err(|e| format!("Ollama 호출 실패: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Ollama 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            json["message"]["content"].as_str().unwrap_or_default().to_string()
        }
        ProviderKind::OpenAiApi | ProviderKind::OpenRouterApi | ProviderKind::CustomOpenAi => {
            let (url, secret_name, default_model) = match effective {
                ProviderKind::OpenRouterApi => ("https://openrouter.ai/api/v1/chat/completions".to_string(), "openrouter_api_key", "openai/gpt-4o"),
                ProviderKind::CustomOpenAi => (
                    format!("{}/chat/completions", req.config.custom_base_url.trim_end_matches('/')),
                    "custom_api_key",
                    "gpt-4o",
                ),
                _ => ("https://api.openai.com/v1/chat/completions".to_string(), "openai_api_key", "gpt-4o"),
            };
            let key = load_secret(secret_name)?
                .ok_or("선택한 API 키가 설정되지 않았습니다. LLM·구독 설정에서 키를 입력하세요.")?;
            let model = if req.config.model.is_empty() { default_model.into() } else { req.config.model.clone() };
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
            let resp = client
                .post(&url)
                .bearer_auth(key)
                .json(&serde_json::json!({
                    "model": model,
                    "messages": [
                        { "role": "system", "content": masked_system },
                        { "role": "user", "content": user_content }
                    ]
                }))
                .send()
                .await
                .map_err(|e| format!("API 호출 실패: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("API 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            json["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string()
        }
        ProviderKind::AnthropicApi => {
            let key = load_secret("anthropic_api_key")?
                .ok_or("Anthropic API 키가 설정되지 않았습니다.")?;
            let model = if req.config.model.is_empty() { "claude-sonnet-4-20250514".into() } else { req.config.model.clone() };
            let user_content = if req.images_base64.is_empty() {
                serde_json::Value::String(masked_user.clone())
            } else {
                let mut parts = Vec::new();
                for img in &req.images_base64 {
                    parts.push(serde_json::json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": "image/png",
                            "data": strip_data_url_prefix(img)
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
                    "system": masked_system,
                    "messages": [{ "role": "user", "content": user_content }]
                }))
                .send()
                .await
                .map_err(|e| format!("Anthropic 호출 실패: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Anthropic 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            json["content"][0]["text"].as_str().unwrap_or_default().to_string()
        }
        ProviderKind::GeminiApi => {
            let key = load_secret("gemini_api_key")?
                .ok_or("Gemini API 키가 설정되지 않았습니다.")?;
            let model = if req.config.model.is_empty() { "gemini-2.5-flash".into() } else { req.config.model.clone() };
            let url = format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent");
            let mut parts = vec![serde_json::json!({ "text": masked_user })];
            for img in &req.images_base64 {
                parts.push(serde_json::json!({
                    "inline_data": {
                        "mime_type": "image/png",
                        "data": strip_data_url_prefix(img)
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
                .map_err(|e| format!("Gemini 호출 실패: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("Gemini 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            json["candidates"][0]["content"]["parts"][0]["text"].as_str().unwrap_or_default().to_string()
        }
        _ => return Err("지원되지 않는 프로바이더입니다.".into()),
    };

    let reply = if phi_active {
        unmask_phi(&raw_reply, &mask_tokens)
    } else {
        raw_reply
    };

    Ok(LlmChatResponse {
        reply,
        provider_used: format!("{effective:?}"),
        phi_masked: phi_active,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_stateless_sandboxed_cli_args() {
        let (bin, args) = build_cli_args(&ProviderKind::ClaudeCli, "hello").unwrap();
        assert_eq!(bin, "claude");
        assert!(args.iter().any(|a| a == "-p" || a == "--print"));
        assert!(args.iter().any(|a| a.contains("tools")));
    }

    #[test]
    fn passes_selected_model_before_terminator_for_cli_providers() {
        let (_, codex_args) =
            build_cli_args_with_model(&ProviderKind::CodexCli, "prompt", "gpt-5.4").unwrap();
        assert!(codex_args
            .windows(3)
            .any(|w| w[0] == "-m" && w[1] == "gpt-5.4" && w[2] == "--"));

        let (_, claude_args) =
            build_cli_args_with_model(&ProviderKind::ClaudeCli, "prompt", "claude-sonnet-4-5")
                .unwrap();
        assert!(claude_args
            .windows(3)
            .any(|w| w[0] == "--model" && w[1] == "claude-sonnet-4-5" && w[2] == "--"));

        let (_, gemini_args) =
            build_cli_args_with_model(&ProviderKind::GeminiCli, "prompt", "gemini-2.5-pro")
                .unwrap();
        assert!(gemini_args
            .windows(3)
            .any(|w| w[0] == "-m" && w[1] == "gemini-2.5-pro" && w[2] == "--"));
    }

    #[test]
    fn distinguishes_ollama_local_and_ollama_cloud_endpoints() {
        let cfg = LlmConfig::default();
        assert_eq!(
            build_ollama_chat_endpoint(&ProviderKind::OllamaLocal, &cfg),
            "http://127.0.0.1:11434/api/chat"
        );
        assert_eq!(
            build_ollama_chat_endpoint(&ProviderKind::OllamaCloud, &cfg),
            "https://ollama.com/api/chat"
        );
    }

    #[test]
    fn default_config_leaves_model_empty_and_cli_disables_unsafe_flags() {
        let cfg = LlmConfig::default();
        assert_eq!(cfg.model, "");
        let (_, claude_args) = build_cli_args(&ProviderKind::ClaudeCli, "- bullet EMR").unwrap();
        assert!(!claude_args.iter().any(|a| a == "bypassPermissions"));
        assert!(claude_args.iter().any(|a| a == "--strict-mcp-config"));
        assert!(claude_args.windows(2).any(|w| w[0] == "--" && w[1] == "- bullet EMR"));
    }

    #[test]
    fn validates_provider_urls_for_cloud_and_custom_endpoints() {
        let mut cfg = LlmConfig::default();
        assert!(validate_provider_url(&ProviderKind::OllamaCloud, &cfg).is_ok());
        assert!(validate_provider_url(&ProviderKind::OllamaLocal, &cfg).is_ok());

        cfg.ollama_cloud_url = "http://ollama.com".into();
        assert!(validate_provider_url(&ProviderKind::OllamaCloud, &cfg).is_err());

        // Remote OllamaLocal must be rejected to prevent unmasked PHI leakage
        cfg.ollama_local_url = "https://remote.ollama.example.com".into();
        assert!(validate_provider_url(&ProviderKind::OllamaLocal, &cfg).is_err());

        // Lookalike loopback host over HTTP must be rejected
        cfg.custom_base_url = "http://localhost.example.com/v1".into();
        assert!(validate_provider_url(&ProviderKind::CustomOpenAi, &cfg).is_err());
        cfg.custom_base_url = "http://127.0.0.1.example.com/v1".into();
        assert!(validate_provider_url(&ProviderKind::CustomOpenAi, &cfg).is_err());
        cfg.custom_base_url = "http://127.0.0.1:8080/v1".into();
        assert!(validate_provider_url(&ProviderKind::CustomOpenAi, &cfg).is_ok());
    }

    #[test]
    fn auto_provider_supports_gemini_openrouter_custom_and_blocks_cloud_images_with_masking() {
        let statuses = vec![ProviderStatus {
            id: "geminiCli".into(),
            label: "Gemini CLI".into(),
            category: "subscription_cli".into(),
            available: true,
            detail: "".into(),
            models: vec![],
        }];
        assert_eq!(choose_auto_provider(&statuses, false), ProviderKind::GeminiCli);

        let rt = tokio::runtime::Runtime::new().unwrap();
        let req = LlmChatRequest {
            config: LlmConfig {
                provider: ProviderKind::OpenAiApi,
                mask_phi_for_cloud: true,
                ..Default::default()
            },
            system_prompt: "sys".into(),
            user_prompt: "usr".into(),
            patient_names: vec![],
            images_base64: vec!["iVBORw0KGgo=".into()],
        };
        let err = rt.block_on(send_llm_chat(req)).unwrap_err();
        assert!(err.contains("이미지"));
    }

    #[test]
    fn stores_and_loads_secrets_without_os_keychain_prompts() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("nested").join("secrets.json");
        store_secret_at(&file, "ollama_cloud_key", "test-key-123").unwrap();
        assert_eq!(load_secret_at(&file, "ollama_cloud_key").unwrap().as_deref(), Some("test-key-123"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        store_secret_at(&file, "ollama_cloud_key", "").unwrap();
        assert_eq!(load_secret_at(&file, "ollama_cloud_key").unwrap(), None);
    }
}
