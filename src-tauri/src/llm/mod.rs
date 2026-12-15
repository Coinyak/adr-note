mod cli_progress;
mod discovery;
mod request;
mod stream_progress;

pub use discovery::{detect_providers, detect_providers_with_options, login_codex};
pub use request::send_llm_chat;
#[cfg(test)]
use discovery::filter_openai_models;
#[cfg(test)]
use request::{choose_auto_provider, preferred_visible_model};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static SECRETS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Auto,
    CodexCli,
    ClaudeCli,
    GeminiCli,
    AntigravityCli,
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
    #[serde(default)]
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authenticated: Option<bool>,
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
    #[serde(default)]
    pub confirm_phi_before_send: bool,
    #[serde(default)]
    pub enabled_providers: Vec<String>,
    #[serde(default)]
    pub visible_models: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub reasoning_effort: String,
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
            confirm_phi_before_send: false,
            enabled_providers: Vec::new(),
            visible_models: HashMap::new(),
            reasoning_effort: String::new(),
        }
    }
}

pub(super) fn is_ollama_cloud_tag(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    lower.ends_with(":cloud") || lower.ends_with("-cloud")
}

pub(super) fn is_ollama_embedding_model(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    name.contains("embed")
        || name.starts_with("bge-")
        || name.starts_with("bge:")
        || name.starts_with("all-minilm")
        || name.starts_with("paraphrase-multilingual")
}

pub(super) fn is_ollama_vision_model(model: &str) -> bool {
    if is_ollama_embedding_model(model) {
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatRequest {
    pub config: LlmConfig,
    pub system_prompt: String,
    pub user_prompt: String,
    /// 최근 대화 턴. API/Ollama에는 네이티브 messages[]로, CLI에는 경계에서
    /// 하나의 프롬프트로 직렬화해 전달한다.
    #[serde(default)]
    pub messages: Vec<LlmChatMessage>,
    pub patient_names: Vec<String>,
    #[serde(default)]
    pub extra_mask_terms: Vec<String>,
    #[serde(default)]
    pub structured_mask_terms: Vec<crate::clinical::phi::StructuredPhiTerm>,
    pub images_base64: Vec<String>,
    #[serde(default)]
    pub proofread: bool,
    #[serde(default)]
    pub allow_cloud_images: bool,
    #[serde(default)]
    pub inject_stream_review_brief: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatResponse {
    pub reply: String,
    pub provider_used: String,
    pub model_used: Option<String>,
    pub phi_masked: bool,
}

const SECRETS_APP_DIR: &str = "com.coinyak.adrnote";
const SECRETS_FILE_NAME: &str = "secrets.json";

pub fn build_cli_args(kind: &ProviderKind, prompt: &str) -> Option<(String, Vec<String>)> {
    build_cli_args_with_options(kind, prompt, "", "")
}

pub fn build_cli_args_with_model(
    kind: &ProviderKind,
    prompt: &str,
    model: &str,
) -> Option<(String, Vec<String>)> {
    build_cli_args_with_options(kind, prompt, model, "")
}

pub fn build_cli_args_with_options(
    kind: &ProviderKind,
    prompt: &str,
    model: &str,
    reasoning_effort: &str,
) -> Option<(String, Vec<String>)> {
    let m = model.trim();
    let effort = reasoning_effort.trim();
    match kind {
        ProviderKind::CodexCli => {
            let mut args = vec![
                "exec".into(),
                "--ephemeral".into(),
                "--sandbox".into(),
                "read-only".into(),
                "--skip-git-repo-check".into(),
                // 보고서 검토·채팅에는 셸·통합 실행·플러그인·앱·코드모드 호스트가 필요 없다.
                // Windows에서 하위 콘솔 창이 뜨는 경로를 막기 위해 모든 호출에서 끈다.
                "--disable".into(),
                "shell_tool".into(),
                "--disable".into(),
                "unified_exec".into(),
                "--disable".into(),
                "apps".into(),
                "--disable".into(),
                "plugins".into(),
                "--disable".into(),
                "code_mode_host".into(),
            ];
            if !m.is_empty() {
                args.push("-m".into());
                args.push(m.into());
            }
            if matches!(effort, "low" | "medium" | "high") {
                args.push("-c".into());
                args.push(format!("model_reasoning_effort={effort}"));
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
            // Claude Code CLI는 `--effort <low|medium|high>`를 전달한다.
            // 빈 값·auto·미사용 값은 CLI 기본값을 쓰도록 넘기지 않는다.
            if matches!(effort, "low" | "medium" | "high") {
                args.push("--effort".into());
                args.push(effort.into());
            }
            args.push("--".into());
            args.push(prompt.into());
            Some(("claude".into(), args))
        }
        ProviderKind::GeminiCli => {
            // 비대화형 실행에서 도구·셸 명령이 자동 실행되어 콘솔 창이 뜨지 않도록
            // 읽기 전용 승인 모드를 강제한다. `--sandbox`는 Windows에 docker/podman이
            // 없으면 CLI 자체가 종료되므로 사용하지 않는다.
            let mut args = vec!["--approval-mode".into(), "plan".into()];
            if !m.is_empty() {
                args.push("-m".into());
                args.push(m.into());
            }
            args.push("-p".into());
            args.push(prompt.into());
            Some(("gemini".into(), args))
        }
        ProviderKind::AntigravityCli => Some((
            "agy".into(),
            build_antigravity_args(m, effort, false),
        )),
        _ => None,
    }
}

pub(super) fn build_antigravity_args(
    model: &str,
    reasoning_effort: &str,
    allow_workspace_image_read: bool,
) -> Vec<String> {
    build_antigravity_args_with_available(model, reasoning_effort, allow_workspace_image_read, &[])
}

pub(super) fn build_antigravity_args_with_available(
    model: &str,
    reasoning_effort: &str,
    allow_workspace_image_read: bool,
    available_models: &[String],
) -> Vec<String> {
    let raw_model = model.trim();
    let effort = reasoning_effort.trim();
    // 모델 ID에 추론 티어 접미사가 있으면 `--effort` 대신 접미사를 단계별 강도로 바꾼다.
    // 그래야 사용자가 고른 모델과 무관하게 쓰기·첨삭의 빠른 추론 설정이 실제로 적용된다.
    let m = antigravity_tier_model(raw_model, effort, available_models);
    let settings = if allow_workspace_image_read {
        ANTIGRAVITY_IMAGE_LOCKDOWN_SETTINGS
    } else {
        ANTIGRAVITY_LOCKDOWN_SETTINGS
    };
    let mut args = vec![
        "--input-format".into(),
        "stream-json".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--disable-slash-commands".into(),
        "--sandbox".into(),
    ];
    if allow_workspace_image_read {
        args.push("--mode".into());
        args.push("accept-edits".into());
    }
    args.push("--settings".into());
    args.push(settings.into());
    if !m.is_empty() {
        args.push("--model".into());
        args.push(m.clone());
    }
    if !antigravity_model_has_effort_suffix(raw_model)
        && matches!(effort, "low" | "medium" | "high")
    {
        args.push("--effort".into());
        args.push(effort.into());
    }
    args
}

/// 접미사가 있는 Antigravity 모델 ID를 요청된 추론 강도에 맞춰 바꾼다.
/// `available_models`에 대상 티어 모델이 없으면 원본 모델을 유지한다.
/// 모든 모델 패밀리에 `-medium` 같은 티어가 있는 것은 아니므로,
/// 존재하지 않는 모델명으로 CLI를 호출해 실패하는 일을 막는다.
pub(super) fn antigravity_tier_model(
    model: &str,
    effort: &str,
    available_models: &[String],
) -> String {
    let m = model.trim();
    let Some(suffix) = antigravity_effort_suffix(m) else {
        return m.to_string();
    };
    let requested = match effort.trim() {
        effort @ ("low" | "medium" | "high") => effort,
        _ => return m.to_string(),
    };
    if suffix.trim_start_matches('-') == requested {
        return m.to_string();
    }
    let candidate = format!("{}-{requested}", &m[..m.len() - suffix.len()]);
    let candidate_available = !available_models.is_empty()
        && available_models
            .iter()
            .any(|item| item.trim().eq_ignore_ascii_case(&candidate));
    if candidate_available {
        candidate
    } else {
        m.to_string()
    }
}

pub(super) fn antigravity_effort_suffix(model: &str) -> Option<&'static str> {
    let lower = model.trim().to_ascii_lowercase();
    ["-low", "-medium", "-high", "-xhigh", "-max"]
        .into_iter()
        .find(|suffix| lower.ends_with(suffix))
}

const ANTIGRAVITY_LOCKDOWN_SETTINGS: &str = r#"{"toolPermission":"request-review","enableTerminalSandbox":true,"permissions":{"deny":["read_file(*)","write_file(*)","view_file(*)","list_dir(*)","find_by_name(*)","grep_search(*)","write_to_file(*)","replace_file_content(*)","multi_replace_file_content(*)","sed_file(*)","notebook_edit(*)","notebook_execution(*)","command(*)","run_command(*)","send_command_input(*)","mcp(*)","call_mcp_tool(*)","list_resources(*)","read_resource(*)","read_url(*)","execute_url(*)","read_url_content(*)","open_browser_url(*)","read_browser_page(*)","search_web(*)","web_search(*)","google_search(*)","web_fetch(*)","fetch_url(*)","browser(*)","invoke_subagent(*)","define_subagent(*)","run_workflow(*)","schedule(*)","generate_image(*)"]}}"#;

pub(super) const ANTIGRAVITY_IMAGE_LOCKDOWN_SETTINGS: &str = r#"{"toolPermission":"request-review","enableTerminalSandbox":true,"allowNonWorkspaceAccess":false,"permissions":{"deny":["write_file(*)","view_file(*)","list_dir(*)","find_by_name(*)","grep_search(*)","write_to_file(*)","replace_file_content(*)","multi_replace_file_content(*)","sed_file(*)","notebook_edit(*)","notebook_execution(*)","command(*)","run_command(*)","send_command_input(*)","mcp(*)","call_mcp_tool(*)","list_resources(*)","read_resource(*)","read_url(*)","execute_url(*)","read_url_content(*)","open_browser_url(*)","read_browser_page(*)","search_web(*)","web_search(*)","google_search(*)","web_fetch(*)","fetch_url(*)","browser(*)","invoke_subagent(*)","define_subagent(*)","run_workflow(*)","schedule(*)","generate_image(*)"]}}"#;

fn antigravity_model_has_effort_suffix(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    ["-low", "-medium", "-high", "-xhigh", "-max"]
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

fn prepare_cli_stdin(kind: &ProviderKind, args: &mut Vec<String>, windows: bool, batch: bool) -> bool {
    match kind {
        // Codex reads the prompt from stdin when the prompt argument is "-". Use
        // that on every OS so a long EMR cannot exceed the OS argument limit.
        ProviderKind::CodexCli => {
            *args.last_mut().expect("Codex prompt argument") = "-".into();
            true
        }
        // Claude and Gemini keep the native argument path on Windows unless the
        // binary is a batch shim. Elsewhere, pipe the prompt for the same reason.
        ProviderKind::ClaudeCli if !windows || batch => {
            args.truncate(args.len() - 2);
            true
        }
        ProviderKind::GeminiCli if !windows || batch => {
            *args.last_mut().expect("Gemini prompt argument") =
                "Follow the request supplied on standard input.".into();
            true
        }
        _ => false,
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

fn parse_data_url_image(raw: &str) -> (&str, String) {
    let trimmed = raw.trim();
    if let Some((header, rest)) = trimmed.split_once(";base64,") {
        let mime = header.strip_prefix("data:").unwrap_or("image/png");
        let safe_mime = if mime.starts_with("image/") { mime } else { "image/png" };
        (safe_mime, rest.to_string())
    } else {
        ("image/png", trimmed.to_string())
    }
}

fn strip_data_url_prefix(raw: &str) -> String {
    parse_data_url_image(raw).1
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

/// reqwest 전송 오류의 최상위 문구는 타임아웃·네트워크·서버 오류를 구분해 주지
/// 못하므로 원인(source) 체인을 붙여 표시한다.
fn error_with_sources(err: &(dyn std::error::Error + 'static)) -> String {
    let mut out = err.to_string();
    let mut source = err.source();
    while let Some(s) = source {
        out.push_str(" ← ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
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


#[cfg(windows)]
const WINDOWS_SECRET_MAGIC: &[u8] = b"ADR-DPAPI-1\0";

#[cfg(windows)]
fn crypt_secret_bytes(data: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(data.len()).map_err(|e| e.to_string())?,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    // DPAPI allocates the output buffer and ties encryption to the current Windows user.
    let ok = unsafe {
        if protect {
            CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(),
                std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        } else {
            CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(),
                std::ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output)
        }
    };
    if ok == 0 {
        return Err(format!("Windows API 키 보호 오류: {}", std::io::Error::last_os_error()));
    }
    let result = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe { LocalFree(output.pbData.cast()); }
    Ok(result)
}

fn read_secrets_unlocked(path: &Path) -> Result<HashMap<String, String>, String> {
    if !path.exists() {
        return Ok(HashMap::new());
    }
    let raw = fs::read(path).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let (raw, migrate) = if let Some(encrypted) = raw.strip_prefix(WINDOWS_SECRET_MAGIC) {
        (crypt_secret_bytes(encrypted, false)?, false)
    } else {
        (raw, true)
    };
    let map = if raw.iter().all(u8::is_ascii_whitespace) {
        HashMap::new()
    } else {
        serde_json::from_slice(&raw).map_err(|e| format!("secrets.json 파싱 실패: {e}"))?
    };
    #[cfg(windows)]
    if migrate {
        write_secrets_unlocked(path, &map)?;
    }
    Ok(map)
}

fn write_secrets_unlocked(path: &Path, map: &HashMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
        }
    }
    let serialized = serde_json::to_vec(map).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let serialized = {
        let encrypted = crypt_secret_bytes(&serialized, true)?;
        let mut result = WINDOWS_SECRET_MAGIC.to_vec();
        result.extend(encrypted);
        result
    };
    let tmp = path.with_extension("json.tmp");
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let _ = fs::remove_file(&tmp);
        let mut file = fs::OpenOptions::new().write(true).create_new(true).mode(0o600)
            .open(&tmp).map_err(|e| e.to_string())?;
        file.write_all(&serialized).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    fs::write(&tmp, &serialized).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

pub fn store_secret_at(path: &Path, secret_name: &str, value: &str) -> Result<(), String> {
    let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_secrets_unlocked(path)?;
    if value.trim().is_empty() {
        map.remove(secret_name);
    } else {
        map.insert(secret_name.to_string(), value.trim().to_string());
    }
    write_secrets_unlocked(path, &map)
}

pub fn load_secret_at(path: &Path, secret_name: &str) -> Result<Option<String>, String> {
    let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let map = read_secrets_unlocked(path)?;
    Ok(map.get(secret_name).filter(|s| !s.is_empty()).cloned())
}

#[cfg(target_os = "macos")]
trait SecretKeychain {
    fn read(&self) -> Result<Option<Vec<u8>>, String>;
    fn write(&self, data: &[u8]) -> Result<(), String>;
}

#[cfg(target_os = "macos")]
struct MacKeychain;

#[cfg(target_os = "macos")]
impl SecretKeychain for MacKeychain {
    fn read(&self) -> Result<Option<Vec<u8>>, String> {
        match security_framework::passwords::get_generic_password(SECRETS_APP_DIR, "api-keys-v1") {
            Ok(data) => Ok(Some(data)),
            Err(err) if err.code() == -25300 => Ok(None), // errSecItemNotFound
            Err(err) => Err(format!("macOS 키체인 읽기 실패: {err}")),
        }
    }
    fn write(&self, data: &[u8]) -> Result<(), String> {
        security_framework::passwords::set_generic_password(SECRETS_APP_DIR, "api-keys-v1", data)
            .map_err(|err| format!("macOS 키체인 저장 실패: {err}"))
    }
}

#[cfg(target_os = "macos")]
fn read_keychain_or_legacy(store: &impl SecretKeychain, legacy: &Path) -> Result<HashMap<String, String>, String> {
    // Old app versions do not use cross-process locks. Keep their file untouched
    // until a coordinated migration can be performed without losing updates.
    if legacy.exists() { return read_secrets_unlocked(legacy); }
    store.read()?.as_deref().map(serde_json::from_slice).transpose()
        .map(|values: Option<HashMap<String, String>>| values.unwrap_or_default())
        .map_err(|e| format!("키체인 API 키 데이터 오류: {e}"))
}

#[cfg(target_os = "macos")]
fn legacy_plaintext_exists() -> bool {
    secrets_file_path().is_ok_and(|path| path.exists())
}

#[cfg(not(target_os = "macos"))]
fn legacy_plaintext_exists() -> bool { false }

pub fn store_secret(secret_name: &str, value: &str) -> Result<(), String> {
    let path = secrets_file_path()?;
    #[cfg(target_os = "macos")]
    {
        let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let using_legacy = path.exists();
        let mut map = if using_legacy { read_secrets_unlocked(&path)? } else { read_keychain_or_legacy(&MacKeychain, &path)? };
        if value.trim().is_empty() { map.remove(secret_name); } else { map.insert(secret_name.to_string(), value.trim().to_string()); }
        if using_legacy {
            write_secrets_unlocked(&path, &map)
        } else {
            if path.exists() { return Err("기존 API 키 파일이 생성되어 저장을 중단했습니다. 다시 시도해 주세요.".into()); }
            let bytes = serde_json::to_vec(&map).map_err(|e| e.to_string())?;
            MacKeychain.write(&bytes)
        }
    }
    #[cfg(not(target_os = "macos"))]
    { store_secret_at(&path, secret_name, value) }
}

pub fn load_secret(secret_name: &str) -> Result<Option<String>, String> {
    let path = secrets_file_path()?;
    #[cfg(target_os = "macos")]
    {
        let _guard = SECRETS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let map = read_keychain_or_legacy(&MacKeychain, &path)?;
        Ok(map.get(secret_name).filter(|s| !s.is_empty()).cloned())
    }
    #[cfg(not(target_os = "macos"))]
    { load_secret_at(&path, secret_name) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn builds_stateless_sandboxed_cli_args() {
        let (bin, args) = build_cli_args(&ProviderKind::ClaudeCli, "hello").unwrap();
        assert_eq!(bin, "claude");
        assert!(args.iter().any(|a| a == "-p" || a == "--print"));
        assert!(args.iter().any(|a| a.contains("tools")));

        let (_, codex_args) = build_cli_args(&ProviderKind::CodexCli, "hello").unwrap();
        assert!(codex_args.iter().any(|a| a == "--ephemeral"));
        assert!(codex_args.windows(2).any(|w| w == ["--disable", "shell_tool"]));
        assert!(codex_args.windows(2).any(|w| w == ["--disable", "unified_exec"]));
        assert!(codex_args.windows(2).any(|w| w == ["--disable", "apps"]));
        assert!(codex_args.windows(2).any(|w| w == ["--disable", "plugins"]));
        assert!(codex_args.windows(2).any(|w| w == ["--disable", "code_mode_host"]));
    }

    #[test]
    fn windows_managed_codex_sends_long_prompts_via_stdin() {
        let prompt = "가".repeat(34_000);
        let (_, mut args) = build_cli_args(&ProviderKind::CodexCli, &prompt).unwrap();
        assert!(prepare_cli_stdin(&ProviderKind::CodexCli, &mut args, true, false));
        assert_eq!(args.last().map(String::as_str), Some("-"));
        assert!(!args.iter().any(|arg| arg == &prompt));
        let (_, mut native_args) = build_cli_args(&ProviderKind::ClaudeCli, &prompt).unwrap();
        assert!(!prepare_cli_stdin(&ProviderKind::ClaudeCli, &mut native_args, true, false));
        assert_eq!(native_args.last(), Some(&prompt));
    }

    #[test]
    fn non_windows_cli_prompts_use_stdin_to_avoid_argument_limits() {
        let prompt = "가".repeat(200_000);
        for kind in [
            ProviderKind::CodexCli,
            ProviderKind::ClaudeCli,
            ProviderKind::GeminiCli,
        ] {
            let (_, mut args) = build_cli_args(&kind, &prompt).unwrap();
            assert!(
                prepare_cli_stdin(&kind, &mut args, false, false),
                "{kind:?} should use stdin"
            );
            assert!(
                !args.iter().any(|arg| arg == &prompt),
                "{kind:?} must not keep the full prompt in argv"
            );
        }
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
        assert_eq!(
            gemini_args,
            vec!["--approval-mode", "plan", "-m", "gemini-2.5-pro", "-p", "prompt"]
        );

        let (_, effort_args) =
            build_cli_args_with_options(&ProviderKind::CodexCli, "prompt", "gpt-5.4", "high")
                .unwrap();
        assert!(effort_args
            .windows(3)
            .any(|w| w[0] == "-c" && w[1] == "model_reasoning_effort=high" && w[2] == "--"));

        let (agy_bin, agy_args) =
            build_cli_args_with_options(&ProviderKind::AntigravityCli, "prompt", "gemini-4-hydrogen", "medium")
                .unwrap();
        assert_eq!(agy_bin, "agy");
        assert!(agy_args.iter().any(|arg| arg == "--sandbox"));
        assert!(agy_args.windows(2).any(|w| w[0] == "--settings" && w[1].contains("read_file(*)") && w[1].contains("mcp(*)")));
        assert!(agy_args.windows(2).any(|w| w[0] == "--model" && w[1] == "gemini-4-hydrogen"));
        assert!(agy_args.windows(2).any(|w| w[0] == "--effort" && w[1] == "medium"));

        // Tier-suffixed Antigravity model IDs conflict with --effort, so --effort is omitted
        // and the suffix is only rewritten when the target tier is confirmed in available_models.
        let (_, agy_tiered_args) =
            build_cli_args_with_options(&ProviderKind::AntigravityCli, "prompt", "gemini-4-hydrogen-low", "medium")
                .unwrap();
        assert!(agy_tiered_args.windows(2).any(|w| w[0] == "--model" && w[1] == "gemini-4-hydrogen-low"));
        assert!(!agy_tiered_args.iter().any(|arg| arg == "--effort"));

        let available = vec![
            "gemini-4-hydrogen-high".to_string(),
            "gemini-4-hydrogen-low".to_string(),
        ];
        let agy_downgraded_args = build_antigravity_args_with_available(
            "gemini-4-hydrogen-high",
            "low",
            false,
            &available,
        );
        assert!(agy_downgraded_args.windows(2).any(|w| w[0] == "--model" && w[1] == "gemini-4-hydrogen-low"));
        assert!(!agy_downgraded_args.iter().any(|arg| arg == "--effort"));
    }

    #[test]
    fn keeps_the_original_antigravity_model_when_the_requested_tier_is_missing() {
        let available = vec![
            "gemini-4-hydrogen-high".to_string(),
            "gemini-4-hydrogen-low".to_string(),
        ];
        // 목록에 대상 티어가 없으면 원본 모델을 유지한다.
        assert_eq!(
            antigravity_tier_model("gemini-4-hydrogen-high", "medium", &available),
            "gemini-4-hydrogen-high"
        );

        // 목록에 대상 티어가 있으면 접미사를 바꾼다.
        let available_with_medium = vec![
            "gemini-4-hydrogen-high".to_string(),
            "gemini-4-hydrogen-medium".to_string(),
        ];
        assert_eq!(
            antigravity_tier_model("gemini-4-hydrogen-high", "medium", &available_with_medium),
            "gemini-4-hydrogen-medium"
        );

        // 목록 정보가 비어 있으면 미확인 모델 호출을 막기 위해 원본 모델을 유지한다.
        assert_eq!(
            antigravity_tier_model("gemini-4-hydrogen-high", "medium", &[]),
            "gemini-4-hydrogen-high"
        );

        let missing_tier_args = build_antigravity_args_with_available(
            "gemini-4-hydrogen-high",
            "medium",
            false,
            &available,
        );
        assert!(missing_tier_args
            .windows(2)
            .any(|w| w[0] == "--model" && w[1] == "gemini-4-hydrogen-high"));
        assert!(!missing_tier_args
            .windows(2)
            .any(|w| w[0] == "--model" && w[1] == "gemini-4-hydrogen-medium"));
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
    fn passes_reasoning_effort_to_claude_cli_before_the_prompt_terminator() {
        for effort in ["low", "medium", "high"] {
            let (_, args) =
                build_cli_args_with_options(&ProviderKind::ClaudeCli, "prompt", "", effort)
                    .unwrap();
            let position = args
                .iter()
                .position(|arg| arg == "--effort")
                .unwrap_or_else(|| panic!("{effort}: --effort missing"));
            assert_eq!(args[position + 1], effort);
            assert_eq!(args[position + 2], "--");
            assert_eq!(args[position + 3], "prompt");
        }

        for effort in ["", "auto", "xhigh", "max"] {
            let (_, args) =
                build_cli_args_with_options(&ProviderKind::ClaudeCli, "prompt", "", effort)
                    .unwrap();
            assert!(!args.iter().any(|arg| arg == "--effort"), "{effort}");
            assert_eq!(args[args.len() - 2], "--");
            assert_eq!(args[args.len() - 1], "prompt");
        }
    }

    #[test]
    fn windows_claude_stdin_keeps_effort_flag_when_dropping_the_prompt() {
        let (_, mut args) = build_cli_args_with_options(
            &ProviderKind::ClaudeCli,
            "synthetic prompt",
            "claude-sonnet-5-5",
            "medium",
        )
        .unwrap();
        assert!(prepare_cli_stdin(
            &ProviderKind::ClaudeCli,
            &mut args,
            true,
            true
        ));
        // `--`와 프롬프트만 잘라내고 `--effort medium`은 유지한다.
        assert_eq!(args.last().map(String::as_str), Some("medium"));
        assert!(args
            .windows(2)
            .any(|window| window[0] == "--effort" && window[1] == "medium"));
        assert!(!args.iter().any(|arg| arg == "--" || arg == "synthetic prompt"));
    }

    #[test]
    fn openai_model_discovery_filters_specialized_models_and_snapshots() {
        let ids = ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.2-pro", "gpt-6.2-sol-2026-11-01", "gpt-5.4-nano", "gpt-4o", "gpt-6.1-terra-audio"];
        assert_eq!(filter_openai_models(ids.into_iter().map(String::from)), vec!["gpt-6.2-astra", "gpt-6.2-sol"]);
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
            installed: true,
            authenticated: None,
            available: true,
            detail: "".into(),
            models: vec![],
        }];
        assert_eq!(choose_auto_provider(&statuses, false), Some(ProviderKind::GeminiCli));

        let unconfigured = vec![ProviderStatus {
            id: "codexCli".into(),
            label: "Codex CLI".into(),
            category: "subscription_cli".into(),
            installed: true,
            authenticated: None,
            available: false,
            detail: "".into(),
            models: vec![],
        }];
        assert_eq!(choose_auto_provider(&unconfigured, false), None);

        let rt = tokio::runtime::Runtime::new().unwrap();
        let req = LlmChatRequest {
            config: LlmConfig {
                provider: ProviderKind::OpenAiApi,
                mask_phi_for_cloud: true,
                ..Default::default()
            },
            system_prompt: "sys".into(),
            user_prompt: "usr".into(),
            messages: vec![],
            patient_names: vec![],
            extra_mask_terms: vec![],
            structured_mask_terms: vec![],
            images_base64: vec!["iVBORw0KGgo=".into()],
            proofread: false,
            allow_cloud_images: false,
            inject_stream_review_brief: None,
        };
        let err = rt.block_on(send_llm_chat(req, None)).unwrap_err();
        assert!(err.contains("이미지"));

        let agy_only = vec![ProviderStatus {
            id: "antigravityCli".into(),
            label: "Antigravity CLI".into(),
            category: "subscription_cli".into(),
            installed: true,
            authenticated: Some(true),
            available: true,
            detail: "".into(),
            models: vec!["gemini-4-hydrogen-medium".into()],
        }];
        assert_eq!(choose_auto_provider(&agy_only, true), Some(ProviderKind::AntigravityCli));

        let agy_blocked = LlmChatRequest {
            config: LlmConfig {
                provider: ProviderKind::AntigravityCli,
                mask_phi_for_cloud: true,
                ..Default::default()
            },
            system_prompt: "sys".into(),
            user_prompt: "usr".into(),
            messages: vec![],
            patient_names: vec![],
            extra_mask_terms: vec![],
            structured_mask_terms: vec![],
            images_base64: vec!["iVBORw0KGgo=".into()],
            proofread: false,
            allow_cloud_images: false,
            inject_stream_review_brief: None,
        };
        let agy_err = rt.block_on(send_llm_chat(agy_blocked, None)).unwrap_err();
        assert!(agy_err.contains("확인 창"));
    }

    #[test]
    fn antigravity_image_lockdown_settings_and_temp_images_stay_isolated() {
        let parsed: serde_json::Value =
            serde_json::from_str(ANTIGRAVITY_IMAGE_LOCKDOWN_SETTINGS).expect("valid JSON settings");
        assert_eq!(parsed["toolPermission"], "request-review");
        assert_eq!(parsed["enableTerminalSandbox"], true);
        assert_eq!(parsed["allowNonWorkspaceAccess"], false);
        let deny: Vec<&str> = parsed["permissions"]["deny"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(deny.contains(&"write_file(*)"));
        assert!(deny.contains(&"view_file(*)"));
        assert!(deny.contains(&"command(*)"));
        assert!(deny.contains(&"mcp(*)"));
        assert!(deny.contains(&"list_dir(*)"));
        assert!(deny.contains(&"web_search(*)"));
        assert!(deny.contains(&"google_search(*)"));
        assert!(!deny.contains(&"read_file(*)"));

        let text_args = build_antigravity_args("gemini-4-hydrogen-medium", "medium", false);
        assert!(!text_args.windows(2).any(|w| w == ["--mode", "accept-edits"]));
        assert!(text_args.windows(2).any(|w| w[0] == "--settings" && w[1].contains("read_file(*)")));

        let img_args = build_antigravity_args("gemini-4-hydrogen-medium", "medium", true);
        assert!(img_args.windows(2).any(|w| w == ["--mode", "accept-edits"]));
        assert!(img_args.windows(2).any(|w| {
            w[0] == "--settings"
                && !w[1].contains("read_file(*)")
                && w[1].contains("\"allowNonWorkspaceAccess\":false")
        }));

        let valid_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8kUAAAAASUVORK5CYII=";
        let valid_gif = format!(
            "data:image/gif;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(
                b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
            )
        );
        let valid_jpeg = format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode([
                0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xFF, 0xDA,
                0x00, 0x08, 1, 1, 0, 0, 0x3F, 0, 0x7F, 0xFF, 0xD9,
            ])
        );
        let valid_webp = format!(
            "data:image/webp;base64,{}",
            base64::engine::general_purpose::STANDARD
                .encode(b"RIFF\x1a\x00\x00\x00WEBPVP8L\x0e\x00\x00\x00\x2f\x00\x00\x00\x00\x07\x10\x11\x11\x88\x88\xfe\x07\x00")
        );
        let dir_path = {
            let (dir, files) = request::write_temp_images(&[
                valid_png.into(),
                valid_jpeg,
                valid_webp,
                valid_gif.clone(),
            ])
            .unwrap();
            assert_eq!(
                files,
                vec![
                    "attachment_1.png",
                    "attachment_2.jpg",
                    "attachment_3.webp",
                    "attachment_4.gif"
                ]
            );
            assert!(dir.path().join("attachment_1.png").exists());
            assert!(dir.path().join("attachment_4.gif").exists());
            dir.path().to_path_buf()
        };
        assert!(!dir_path.exists(), "temp image directory must be removed on Drop");

        assert!(request::write_temp_images(&["data:image/png;base64,aGVsbG8=".into()]).is_err());
        assert!(request::write_temp_images(&["data:image/png;base64,iVBORw0KGgo=".into()]).is_err());
        let mismatched = valid_gif.replace("data:image/gif;", "data:image/png;");
        assert!(request::write_temp_images(&[mismatched]).is_err());
        assert!(request::write_temp_images(&["data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=".into()]).is_err());
        assert!(request::write_temp_images(&["not-valid-base64!!!".into()]).is_err());
        assert!(request::write_temp_images(&vec![valid_png.into(); 11]).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn keychain_storage_preserves_legacy_and_uses_keychain_for_new_install() {
        struct Fake { data: Option<Vec<u8>>, fail: bool }
        impl SecretKeychain for Fake {
            fn read(&self) -> Result<Option<Vec<u8>>, String> {
                if self.fail { Err("simulated keychain failure".into()) } else { Ok(self.data.clone()) }
            }
            fn write(&self, _data: &[u8]) -> Result<(), String> { unreachable!() }
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let legacy = br#"{"openai_api_key":"synthetic"}"#;
        fs::write(&path, legacy).unwrap();
        let inaccessible = Fake { data: None, fail: true };
        assert_eq!(read_keychain_or_legacy(&inaccessible, &path).unwrap()["openai_api_key"], "synthetic");
        assert_eq!(fs::read(&path).unwrap(), legacy);
        fs::remove_file(&path).unwrap(); // Test-owned fixture only.
        let available = Fake { data: Some(br#"{"openai_api_key":"new-key"}"#.to_vec()), fail: false };
        assert_eq!(read_keychain_or_legacy(&available, &path).unwrap()["openai_api_key"], "new-key");
        assert!(read_keychain_or_legacy(&inaccessible, &path).is_err());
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


    #[cfg(windows)]
    #[test]
    fn migrates_plaintext_secrets_to_windows_user_protection() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("secrets.json");
        fs::write(&file, br#"{"openai_api_key":"legacy-secret","custom_api_key":"second-secret"}"#).unwrap();
        assert_eq!(load_secret_at(&file, "openai_api_key").unwrap().as_deref(), Some("legacy-secret"));
        let protected = fs::read(&file).unwrap();
        assert!(protected.starts_with(WINDOWS_SECRET_MAGIC));
        assert!(!protected.windows(b"legacy-secret".len()).any(|part| part == b"legacy-secret"));
        assert_eq!(load_secret_at(&file, "custom_api_key").unwrap().as_deref(), Some("second-secret"));
        store_secret_at(&file, "openai_api_key", "new-secret").unwrap();
        assert_eq!(load_secret_at(&file, "openai_api_key").unwrap().as_deref(), Some("new-secret"));
        assert_eq!(load_secret_at(&file, "custom_api_key").unwrap().as_deref(), Some("second-secret"));
        store_secret_at(&file, "openai_api_key", "").unwrap();
        assert_eq!(load_secret_at(&file, "openai_api_key").unwrap(), None);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn closing_cli_job_terminates_its_process_tree() {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        };

        let mut command = crate::background_process::command("cmd.exe");
        command.args(["/C", "ping -n 30 127.0.0.1 >nul"]);
        let child = crate::background_process::wrap_job(command).spawn().unwrap();
        let pid = child.id().unwrap();
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!process.is_null());
        drop(child);
        let result = unsafe { WaitForSingleObject(process, 5000) };
        unsafe { CloseHandle(process); }
        assert_eq!(result, 0, "job process must terminate when the job is closed");
    }

    #[test]
    fn prefers_first_visible_model_when_config_model_is_empty() {
        let mut cfg = LlmConfig {
            provider: ProviderKind::OllamaCloud,
            model: String::new(),
            ..Default::default()
        };
        cfg.visible_models.insert(
            "ollamaCloud".into(),
            vec!["deepseek-v4.1-flash".into(), "gemma4:31b".into()],
        );
        assert_eq!(
            preferred_visible_model(&cfg, &ProviderKind::OllamaCloud).as_deref(),
            Some("deepseek-v4.1-flash")
        );
        assert_eq!(preferred_visible_model(&cfg, &ProviderKind::OpenAiApi), None);
    }

    #[test]
    fn error_with_sources_appends_cause_chain() {
        #[derive(Debug)]
        struct ChainError {
            msg: &'static str,
            next: Option<Box<ChainError>>,
        }
        impl std::fmt::Display for ChainError {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                write!(f, "{}", self.msg)
            }
        }
        impl std::error::Error for ChainError {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                self.next
                    .as_deref()
                    .map(|e| e as &(dyn std::error::Error + 'static))
            }
        }

        let solo = ChainError { msg: "단독 오류", next: None };
        assert_eq!(error_with_sources(&solo), "단독 오류");

        let nested = ChainError {
            msg: "error sending request for url (https://ollama.com/api/chat)",
            next: Some(Box::new(ChainError { msg: "operation timed out", next: None })),
        };
        assert_eq!(
            error_with_sources(&nested),
            "error sending request for url (https://ollama.com/api/chat) ← operation timed out"
        );
    }
}
