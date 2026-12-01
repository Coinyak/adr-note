mod cli_progress;
mod stream_progress;

use stream_progress::ApiFormat;

use crate::clinical::phi::{mask_phi_with_extras, unmask_phi};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

static SECRETS_LOCK: Mutex<()> = Mutex::new(());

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmChatRequest {
    pub config: LlmConfig,
    pub system_prompt: String,
    pub user_prompt: String,
    pub patient_names: Vec<String>,
    #[serde(default)]
    pub extra_mask_terms: Vec<String>,
    pub images_base64: Vec<String>,
    #[serde(default)]
    pub proofread: bool,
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
                "--sandbox".into(),
                "read-only".into(),
                "--skip-git-repo-check".into(),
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
            args.push("--".into());
            args.push(prompt.into());
            Some(("claude".into(), args))
        }
        ProviderKind::GeminiCli => {
            let mut args = Vec::new();
            if !m.is_empty() {
                args.push("-m".into());
                args.push(m.into());
            }
            args.push("-p".into());
            args.push(prompt.into());
            Some(("gemini".into(), args))
        }
        _ => None,
    }
}

fn prepare_windows_cli_stdin(kind: &ProviderKind, args: &mut Vec<String>, windows: bool, batch: bool) -> bool {
    if !windows || (!batch && *kind != ProviderKind::CodexCli) { return false; }
    match kind {
        ProviderKind::CodexCli => *args.last_mut().expect("Codex prompt argument") = "-".into(),
        ProviderKind::ClaudeCli => args.truncate(args.len() - 2),
        ProviderKind::GeminiCli => *args.last_mut().expect("Gemini prompt argument") = "Follow the request supplied on standard input.".into(),
        _ => return false,
    }
    true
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

pub async fn login_codex() -> Result<(), String> {
    let (binary, _) = crate::managed_codex::select(resolve_binary("codex"), true).await;
    let binary = binary.ok_or("Codex CLI를 준비하지 못했습니다. 인터넷 연결을 확인해 주세요.")?;
    let mut command = crate::background_process::command(binary);
    command.arg("login").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    let run = async {
        #[cfg(not(windows))]
        { command.status().await }
        #[cfg(windows)]
        {
            use process_wrap::tokio::{CommandWrap, CreationFlags, JobObject, KillOnDrop};
            let mut wrapped = CommandWrap::from(command);
            wrapped.wrap(CreationFlags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW));
            wrapped.wrap(JobObject);
            wrapped.wrap(KillOnDrop);
            let child = wrapped.spawn()?;
            Ok::<_, std::io::Error>(Box::into_pin(child.wait_with_output()).await?.status)
        }
    };
    let status = tokio::time::timeout(std::time::Duration::from_secs(180), run)
        .await.map_err(|_| "ChatGPT 로그인 시간이 초과되었습니다.".to_string())?
        .map_err(|error| format!("Codex 로그인 실행 실패: {error}"))?;
    if status.success() { Ok(()) } else { Err("ChatGPT 로그인에 실패했습니다. Codex 로그인 상태를 확인해 주세요.".into()) }
}

async fn fetch_codex_models(binary: &Path) -> Vec<String> {
    let run = async {
        let mut child = crate::background_process::command(binary).arg("app-server")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .kill_on_drop(true).spawn()?;
        let mut input = child.stdin.take().ok_or_else(|| std::io::Error::other("Codex 입력 없음"))?;
        let output = child.stdout.take().ok_or_else(|| std::io::Error::other("Codex 출력 없음"))?;
        input.write_all(b"{\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"adr_note\",\"version\":\"0.1.0\"}}}\n{\"method\":\"initialized\",\"params\":{}}\n{\"id\":2,\"method\":\"model/list\",\"params\":{}}\n").await?;
        input.flush().await?;
        let mut lines = BufReader::new(output).lines();
        let mut request_id = 2;
        let mut collected = Vec::new();
        let mut seen_cursors = std::collections::HashSet::new();
        while let Some(line) = lines.next_line().await? {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&line) {
                if value["id"] == request_id {
                    let models = value["result"]["data"].as_array().into_iter().flatten()
                        .filter(|item| !item["hidden"].as_bool().unwrap_or(false))
                        .filter(|item| item["inputModalities"].as_array().is_none_or(|values| values.iter().any(|value| value.as_str() == Some("text"))))
                        .filter_map(|item| item["model"].as_str().map(String::from));
                    collected.extend(models);
                    let cursor = value["result"]["nextCursor"].as_str().filter(|c| !c.is_empty());
                    if let Some(cursor) = cursor.filter(|c| seen_cursors.insert((*c).to_string())).filter(|_| seen_cursors.len() <= 20) {
                        request_id += 1;
                        let request = serde_json::json!({"id":request_id,"method":"model/list","params":{"cursor":cursor}});
                        input.write_all(format!("{request}\n").as_bytes()).await?;
                        input.flush().await?;
                    } else {
                        return Ok::<_, std::io::Error>(filter_codex_models(collected));
                    }
                }
            }
        }
        Ok(Vec::new())
    };
    tokio::time::timeout(std::time::Duration::from_secs(20), run).await.ok().and_then(Result::ok).unwrap_or_default()
}

#[cfg(windows)]
async fn proofread_mcp_names(binary: &Path) -> Result<Vec<String>, String> {
    let mut command = crate::background_process::command(binary);
    command.args(["--disable", "plugins", "--disable", "apps", "mcp", "list", "--json"])
        .stdin(Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(std::time::Duration::from_secs(10), command.output()).await
        .map_err(|_| "Codex 도구 설정 확인 시간이 초과되어 첨삭을 시작하지 않았습니다.".to_string())?
        .map_err(|_| "Codex 도구 설정을 확인하지 못해 첨삭을 시작하지 않았습니다.".to_string())?;
    if !output.status.success() {
        return Err("Codex 도구 설정을 확인하지 못해 첨삭을 시작하지 않았습니다.".into());
    }
    let servers: Vec<serde_json::Value> = serde_json::from_slice(&output.stdout)
        .map_err(|_| "Codex 도구 목록을 읽지 못해 첨삭을 시작하지 않았습니다.".to_string())?;
    servers.into_iter().map(|server| server.get("name").and_then(|name| name.as_str())
        .map(str::to_owned).ok_or_else(|| "Codex 도구 이름을 확인하지 못해 첨삭을 시작하지 않았습니다.".to_string())).collect()
}

fn read_cli_configured_model(id: &str) -> Vec<String> {
    let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from) else {
        return Vec::new();
    };
    match id {
        "codexCli" => {
            if let Ok(raw) = fs::read_to_string(home.join(".codex/config.toml")) {
                for line in raw.lines() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("model") {
                        let rest = rest.trim_start();
                        if let Some(val) = rest.strip_prefix('=') {
                            let clean = val.trim().trim_matches('"').trim_matches('\'');
                            if !clean.is_empty() {
                                return vec![clean.to_string()];
                            }
                        }
                    }
                }
            }
        }
        "claudeCli" => {
            if let Ok(raw) = fs::read_to_string(home.join(".claude/settings.json")) {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(m) = json["model"].as_str().filter(|s| !s.trim().is_empty()) {
                        return vec![m.trim().to_string()];
                    }
                }
            }
        }
        "geminiCli" => {
            if let Ok(raw) = fs::read_to_string(home.join(".gemini/settings.json")) {
                if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                    if let Some(m) = json["model"].as_str().filter(|s| !s.trim().is_empty()) {
                        return vec![m.trim().to_string()];
                    }
                }
            }
        }
        _ => {}
    }
    Vec::new()
}

const OPENAI_FALLBACK_MODELS: &[&str] = &[
    "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna",
    "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-5.6-sol",
    "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4",
    "gpt-5.4-mini", "gpt-5.2",
];

fn filter_openai_models(ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut models: Vec<String> = ids.into_iter().filter(|id| {
        let version = id.strip_prefix("gpt-").and_then(|value| value.split('-').next()).and_then(|value| {
            let mut numbers = value.split('.');
            Some((numbers.next()?.parse::<u32>().ok()?, numbers.next().unwrap_or("0").parse::<u32>().ok()?))
        });
        version.is_some_and(|(major, minor)| major > 5 || (major == 5 && minor >= 2))
            && is_text_model_id(id) && !id.split('-').any(|part| matches!(part, "pro" | "nano" | "codex"))
    }).collect();
    models.sort_by_key(|id| (OPENAI_FALLBACK_MODELS.iter().position(|item| *item == id).unwrap_or(usize::MAX), id.clone()));
    models.dedup();
    models
}

fn is_text_model_id(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    static SNAPSHOT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    !["audio", "tts", "embedding", "realtime", "image", "transcribe", "moderation", "search", "instruct", "cyber", "classif"].iter().any(|part| id.contains(part))
        && !id.split('-').any(|part| part.len() == 8 && part.chars().all(|c| c.is_ascii_digit()))
        && !SNAPSHOT.get_or_init(|| regex::Regex::new(r"-\d{4}-\d{2}-\d{2}$").expect("static regex")).is_match(&id)
}

fn filter_codex_models(ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out = Vec::new();
    for id in ids {
        if is_text_model_id(&id) && !out.contains(&id) { out.push(id); }
    }
    out
}

async fn fetch_openai_models(client: &reqwest::Client, key: &str) -> Option<Vec<String>> {
    let response = client.get("https://api.openai.com/v1/models")
        .bearer_auth(key).send().await.ok()?.error_for_status().ok()?;
    let json = response.json::<serde_json::Value>().await.ok()?;
    let models = json["data"].as_array()?;
    Some(filter_openai_models(models.iter().filter_map(|model| model["id"].as_str().map(String::from))))
}

async fn fetch_live_api_models(
    client: &reqwest::Client,
    id: &str,
    cfg: &LlmConfig,
    key: Option<&str>,
) -> Vec<String> {
    match id {
        "ollamaCloud" => {
            if validate_provider_url(&ProviderKind::OllamaCloud, cfg).is_err() {
                return Vec::new();
            }
            let Some(k) = key else { return Vec::new(); };
            let url = format!("{}/api/tags", cfg.ollama_cloud_url.trim_end_matches('/'));
            if let Ok(resp) = client.get(&url).bearer_auth(k).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        return json["models"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m["name"].as_str().map(String::from))
                                    .take(60)
                                    .collect()
                            })
                            .unwrap_or_default();
                    }
                }
            }
        }
        "anthropicApi" => {
            let Some(k) = key else { return Vec::new(); };
            if let Ok(resp) = client
                .get("https://api.anthropic.com/v1/models")
                .header("x-api-key", k)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        return json["data"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m["id"].as_str().map(String::from))
                                    .take(30)
                                    .collect()
                            })
                            .unwrap_or_default();
                    }
                }
            }
        }
        "geminiApi" => {
            let Some(k) = key else { return Vec::new(); };
            let url = "https://generativelanguage.googleapis.com/v1beta/models";
            if let Ok(resp) = client.get(url).header("x-goog-api-key", k).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        return json["models"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter(|m| {
                                        m["supportedGenerationMethods"]
                                            .as_array()
                                            .map(|ms| {
                                                ms.iter().any(|v| v.as_str() == Some("generateContent"))
                                            })
                                            .unwrap_or(false)
                                    })
                                    .filter_map(|m| m["name"].as_str())
                                    .map(|name| name.strip_prefix("models/").unwrap_or(name).to_string())
                                    .take(30)
                                    .collect()
                            })
                            .unwrap_or_default();
                    }
                }
            }
        }
        "openRouterApi" => {
            let Some(k) = key else { return Vec::new(); };
            if let Ok(resp) = client
                .get("https://openrouter.ai/api/v1/models")
                .bearer_auth(k)
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        return json["data"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m["id"].as_str().map(String::from))
                                    .take(50)
                                    .collect()
                            })
                            .unwrap_or_default();
                    }
                }
            }
        }
        "customOpenAi" => {
            if validate_provider_url(&ProviderKind::CustomOpenAi, cfg).is_err() {
                return Vec::new();
            }
            let base = cfg.custom_base_url.trim_end_matches('/');
            if base.is_empty() {
                return Vec::new();
            }
            let url = format!("{base}/models");
            let mut req = client.get(&url);
            if let Some(k) = key {
                req = req.bearer_auth(k);
            }
            if let Ok(resp) = req.send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>().await {
                        return json["data"]
                            .as_array()
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|m| m["id"].as_str().map(String::from))
                                    .take(40)
                                    .collect()
                            })
                            .unwrap_or_default();
                    }
                }
            }
        }
        _ => {}
    }
    Vec::new()
}

pub async fn detect_providers(cfg: &LlmConfig) -> Vec<ProviderStatus> {
    let mut list = Vec::new();
    for (id, bin, label) in [
        ("codexCli", "codex", "ChatGPT / Codex 구독 CLI"),
        ("claudeCli", "claude", "Claude Code 구독 CLI"),
        ("geminiCli", "gemini", "Google Gemini 구독 CLI"),
    ] {
        let enabled = cfg.enabled_providers.iter().any(|p| p == id);
        let system = resolve_binary(bin);
        let binary = if id == "codexCli" {
            let local = crate::managed_codex::select_local(system.clone()).await;
            if local.is_some() || enabled { crate::managed_codex::start_background_update(system); }
            local
        } else { system };
        let (update_running, update_failed) = if id == "codexCli" { crate::managed_codex::background_status() } else { (false, false) };
        let installed = binary.is_some();
        let (logged_in, authenticated) = if id == "codexCli" && installed {
            let mut command = crate::background_process::command(binary.as_ref().expect("installed binary"));
            command.args(["login", "status"]).stdin(Stdio::null()).kill_on_drop(true);
            match tokio::time::timeout(std::time::Duration::from_secs(5), command.output()).await {
                Ok(Ok(output)) if output.status.success() => {
                    let status = format!("{} {}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
                    (true, Some(status.to_ascii_lowercase().contains("chatgpt")))
                }
                _ => (false, Some(false)),
            }
        } else {
            (installed, if id == "codexCli" { Some(false) } else { None })
        };
        let available = installed && enabled && logged_in;
        let detail = if available && authenticated == Some(true) {
            if update_failed { "ChatGPT 로그인됨 · 최신 버전 확인 실패".into() } else if update_running { "ChatGPT 로그인됨 · 최신 버전 확인 중".into() } else { "ChatGPT 로그인됨 · 연결됨".into() }
        } else if available {
            "연결됨".into()
        } else if authenticated == Some(true) {
            "ChatGPT 로그인됨 · 앱에서 미연결".into()
        } else if installed && !logged_in {
            "로그인 필요".into()
        } else if installed {
            "PC에 설치됨 (미연결)".into()
        } else {
            "미설치".into()
        };
        let models = if available && id == "codexCli" {
            let live = fetch_codex_models(binary.as_deref().expect("installed binary")).await;
            if live.is_empty() { read_cli_configured_model(id) } else { live }
        } else if available {
            read_cli_configured_model(id)
        } else {
            Vec::new()
        };
        list.push(ProviderStatus {
            id: id.into(),
            label: label.into(),
            category: "subscription_cli".into(),
            installed,
            authenticated,
            available,
            detail,
            models,
        });
    }

    // Ollama Local (opt-in via enabled_providers; loopback + no_proxy + no redirects)
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(2500))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let local_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(2500))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let local_url_valid = validate_provider_url(&ProviderKind::OllamaLocal, cfg).is_ok();
    let tags_url = format!("{}/api/tags", cfg.ollama_local_url.trim_end_matches('/'));
    let (local_ok, local_models) = if local_url_valid {
        match local_client.get(&tags_url).send().await {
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
                (true, models)
            }
            _ => (false, Vec::new()),
        }
    } else {
        (false, Vec::new())
    };
    let local_enabled = cfg.enabled_providers.iter().any(|p| p == "ollamaLocal");
    let local_available = local_ok && local_enabled;
    let local_detail = if local_available {
        if local_models.is_empty() {
            "연결됨 (설치된 모델 없음)".into()
        } else {
            format!("연결됨 ({}개 모델)", local_models.len())
        }
    } else if local_ok {
        format!("실행중 · {}개 모델 (미연결)", local_models.len())
    } else {
        "로컬 서버 미실행".into()
    };
    list.push(ProviderStatus {
        id: "ollamaLocal".into(),
        label: "Ollama 로컬 (완전 오프라인 · PHI 무마스킹)".into(),
        category: "ollama".into(),
        installed: local_ok,
        authenticated: None,
        available: local_available,
        detail: local_detail,
        models: local_models,
    });

    // Locally-stored API keys & Ollama Cloud Subscription (explicit key save / URL = opt-in connected)
    for (id, secret_key, label, category) in [
        ("ollamaCloud", "ollama_cloud_key", "Ollama Cloud 구독 (https://ollama.com/api)", "ollama"),
        ("openAiApi", "openai_api_key", "OpenAI API", "api_key"),
        ("anthropicApi", "anthropic_api_key", "Anthropic Claude API", "api_key"),
        ("geminiApi", "gemini_api_key", "Google Gemini API", "api_key"),
        ("openRouterApi", "openrouter_api_key", "OpenRouter API", "api_key"),
        ("customOpenAi", "custom_api_key", "사내 · 사용자 지정 OpenAI 호환 API", "api_key"),
    ] {
        let (saved_key, secret_error) = match load_secret(secret_key) {
            Ok(key) => (key, None),
            Err(err) => (None, Some(err)),
        };
        let has_key = saved_key.is_some();
        let available = if secret_error.is_some() { false } else if id == "customOpenAi" {
            has_key || !cfg.custom_base_url.trim().is_empty()
        } else {
            has_key
        };
        let openai_models = if id == "openAiApi" {
            match saved_key.as_deref() {
                Some(key) => fetch_openai_models(&client, key).await,
                None => None,
            }
        } else { None };
        let fallback_models = id == "openAiApi" && has_key && openai_models.is_none();
        let models = if id == "openAiApi" {
            openai_models.unwrap_or_default()
        } else if available {
            fetch_live_api_models(&client, id, cfg, saved_key.as_deref()).await
        } else {
            Vec::new()
        };
        let models = if fallback_models {
            OPENAI_FALLBACK_MODELS.iter().map(|id| (*id).to_string()).collect()
        } else {
            models
        };
        list.push(ProviderStatus {
            id: id.into(),
            label: label.into(),
            category: category.into(),
            installed: available,
            authenticated: None,
            available,
            detail: if let Some(err) = secret_error {
                format!("API 키 보관 오류: {err}")
            } else if has_key && legacy_plaintext_exists() {
                let fallback = if fallback_models { " 모델 목록 조회 실패 · 기본 목록 사용." } else { "" };
                format!("API 키 보관 안내: 기존 키가 평문 파일에 남아 있습니다. 안전한 키체인 이전이 필요합니다.{fallback}")
            } else if fallback_models {
                "모델 목록 조회 실패 · 기본 목록".into()
            } else if has_key {
                "연결됨 (키 저장됨)".into()
            } else if available {
                "연결됨 (사용자 지정 URL)".into()
            } else {
                "키 미입력".into()
            },
            models,
        });
    }

    list
}

fn choose_auto_provider(statuses: &[ProviderStatus], has_images: bool) -> Option<ProviderKind> {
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
                return Some(kind);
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
            return Some(kind);
        }
    }
    None
}

fn preferred_visible_model(cfg: &LlmConfig, provider: &ProviderKind) -> Option<String> {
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
    if phi_active && !req.images_base64.is_empty() {
        return Err(
            "클라우드 PHI 마스킹이 켜져 있어 첨부 이미지는 외부로 전송할 수 없습니다. 이미지 분석은 완전 오프라인 Ollama 로컬을 사용하거나 이미지를 제외해 주세요.".into(),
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

    // Subscription CLI path (text-only; reject images explicitly)
    if let Some((bin_name, mut args)) = build_cli_args_with_options(
        &effective,
        &full_prompt,
        &resolved_model,
        &req.config.reasoning_effort,
    ) {
        if !req.images_base64.is_empty() {
            return Err("구독 CLI 경로는 이미지 첨부를 지원하지 않습니다. API 키 또는 로컬 Ollama 멀티모달 모델을 선택해 주세요.".into());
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
        let raw_reply = if streaming {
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
                    use process_wrap::tokio::{CommandWrap, JobObject, KillOnDrop};

                    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
                    let mut wrapped = CommandWrap::from(command);
                    wrapped.wrap(JobObject);
                    wrapped.wrap(KillOnDrop);
                    let mut child = wrapped.spawn()?;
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
    fn windows_managed_codex_sends_long_prompts_via_stdin() {
        let prompt = "가".repeat(34_000);
        let (_, mut args) = build_cli_args(&ProviderKind::CodexCli, &prompt).unwrap();
        assert!(prepare_windows_cli_stdin(&ProviderKind::CodexCli, &mut args, true, false));
        assert_eq!(args.last().map(String::as_str), Some("-"));
        assert!(!args.iter().any(|arg| arg == &prompt));
        let (_, mut native_args) = build_cli_args(&ProviderKind::ClaudeCli, &prompt).unwrap();
        assert!(!prepare_windows_cli_stdin(&ProviderKind::ClaudeCli, &mut native_args, true, false));
        assert_eq!(native_args.last(), Some(&prompt));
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
            vec!["-m", "gemini-2.5-pro", "-p", "prompt"]
        );

        let (_, effort_args) =
            build_cli_args_with_options(&ProviderKind::CodexCli, "prompt", "gpt-5.4", "high")
                .unwrap();
        assert!(effort_args
            .windows(3)
            .any(|w| w[0] == "-c" && w[1] == "model_reasoning_effort=high" && w[2] == "--"));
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
            patient_names: vec![],
            extra_mask_terms: vec![],
            images_base64: vec!["iVBORw0KGgo=".into()],
            proofread: false,
        };
        let err = rt.block_on(send_llm_chat(req, None)).unwrap_err();
        assert!(err.contains("이미지"));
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
        use process_wrap::tokio::{CommandWrap, CreationFlags, JobObject, KillOnDrop};
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        };

        let mut command = crate::background_process::command("cmd.exe");
        command.args(["/C", "ping -n 30 127.0.0.1 >nul"]);
        let mut wrapped = CommandWrap::from(command);
        wrapped.wrap(CreationFlags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW));
        wrapped.wrap(JobObject);
        wrapped.wrap(KillOnDrop);
        let child = wrapped.spawn().unwrap();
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
