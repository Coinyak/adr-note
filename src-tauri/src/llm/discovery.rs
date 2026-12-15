use super::{
    legacy_plaintext_exists, load_secret, validate_provider_url, LlmConfig, ProviderKind,
    ProviderStatus,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// On Windows, npm/CLI installers place a POSIX shell script (`claude`, `gemini`)
/// next to the real `*.cmd`/`*.exe` launcher. Prefer the Windows launcher so the
/// app never tries to execute a shebang script as a native binary.
#[cfg(windows)]
fn windows_binary_in_dir(dir: &Path, bin: &str) -> Option<PathBuf> {
    for ext in ["exe", "cmd", "bat"] {
        let path = dir.join(format!("{bin}.{ext}"));
        if path.is_file() {
            return Some(path);
        }
    }
    let bare = dir.join(bin);
    is_pe_executable(&bare).then_some(bare)
}

#[cfg(windows)]
fn is_pe_executable(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = std::fs::File::open(path) else { return false };
    let mut magic = [0u8; 2];
    file.read_exact(&mut magic).is_ok() && &magic == b"MZ"
}

pub(super) fn resolve_binary(bin: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    #[cfg(windows)]
    let windows_candidates: Vec<Option<PathBuf>> = if bin == "agy" {
        vec![
            std::env::var_os("USERPROFILE")
                .map(|profile| PathBuf::from(profile).join("AppData/Local/agy/bin/agy.exe")),
            std::env::var_os("LOCALAPPDATA")
                .map(|local_app_data| PathBuf::from(local_app_data).join("agy/bin/agy.exe")),
        ]
    } else {
        Vec::new()
    };
    #[cfg(not(windows))]
    let windows_candidates: Vec<Option<PathBuf>> = Vec::new();
    let candidates = windows_candidates.into_iter().chain([
        home.as_ref().map(|h| h.join(".local/bin").join(bin)),
        Some(PathBuf::from("/opt/homebrew/bin").join(bin)),
        Some(PathBuf::from("/usr/local/bin").join(bin)),
    ]);
    for c in candidates.flatten() {
        #[cfg(windows)]
        {
            if let (Some(dir), Some(name)) = (c.parent(), c.file_name().and_then(|n| n.to_str())) {
                if let Some(found) = windows_binary_in_dir(dir, name) {
                    return Some(found);
                }
            }
        }
        #[cfg(not(windows))]
        if c.exists() {
            return Some(c);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            #[cfg(windows)]
            if let Some(found) = windows_binary_in_dir(&dir, bin) {
                return Some(found);
            }
            #[cfg(not(windows))]
            {
                let p = dir.join(bin);
                if p.exists() {
                    return Some(p);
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
            let child = crate::background_process::wrap_job(command).spawn()?;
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
        let mut command = crate::background_process::command(binary);
        command.args(["--disable", "plugins", "--disable", "apps", "--disable", "code_mode_host"]);
        for name in crate::codex_proofread::configured_codex_mcp_server_names() {
            command.args(["-c", &format!("mcp_servers.{name}.enabled=false")]);
        }
        command.arg("app-server")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        let mut child = crate::background_process::wrap_job(command).spawn()?;
        #[cfg(not(windows))]
        let mut child = command.spawn()?;
        #[cfg(windows)]
        let (input, output) = (child.stdin().take(), child.stdout().take());
        #[cfg(not(windows))]
        let (input, output) = (child.stdin.take(), child.stdout.take());
        let mut input = input.ok_or_else(|| std::io::Error::other("Codex 입력 없음"))?;
        let output = output.ok_or_else(|| std::io::Error::other("Codex 출력 없음"))?;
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

pub(super) async fn proofread_mcp_names(binary: &Path) -> Result<Vec<String>, String> {
    let mut command = crate::background_process::command(binary);
    command.args(["--disable", "plugins", "--disable", "apps", "mcp", "list", "--json"])
        .stdin(Stdio::null()).kill_on_drop(true);
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(10),
        crate::background_process::output(command),
    )
    .await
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

fn parse_antigravity_models_output(stdout: &str) -> Vec<String> {
    let mut models = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let id = trimmed
            .split('\t')
            .next()
            .unwrap_or("")
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim();
        if !id.is_empty()
            && id.contains('-')
            && !id.ends_with(':')
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
            && !models.iter().any(|existing| existing == id)
        {
            models.push(id.to_string());
        }
    }
    models
}

fn is_antigravity_auth_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    if lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|token| {
        matches!(
            token,
            "auth"
                | "authentication"
                | "unauthenticated"
                | "unauthorized"
                | "login"
                | "oauth"
                | "reauthenticate"
                | "401"
        )
    }) {
        return true;
    }
    [
        "not logged in",
        "sign in",
        "signed out",
        "invalid credentials",
        "expired token",
    ]
    .iter()
    .any(|phrase| lower.contains(phrase))
}

pub(super) async fn fetch_antigravity_models(binary: &Path) -> Result<Vec<String>, String> {
    let mut command = crate::background_process::command(binary);
    command
        .arg("models")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        crate::background_process::output(command),
    )
        .await
        .map_err(|_| "timeout".to_string())?
        .map_err(|e| format!("io: {e}"))?;
    if !output.status.success() {
        let err = format!(
            "{} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if is_antigravity_auth_error(&err) {
            clear_cached_antigravity_models();
            return Err("auth_required".into());
        }
        return Err("failed".into());
    }
    let models = parse_antigravity_models_output(&String::from_utf8_lossy(&output.stdout));
    if !models.is_empty() {
        write_cached_antigravity_models(&models);
    }
    Ok(models)
}

fn antigravity_cache_path() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("ADR Note").join("antigravity-models.json"))
    }
    #[cfg(not(windows))]
    {
        dirs::cache_dir().map(|p| p.join("adr-note").join("antigravity-models.json"))
    }
}

fn read_cached_antigravity_models() -> Vec<String> {
    let Some(path) = antigravity_cache_path() else { return Vec::new(); };
    let Ok(raw) = fs::read_to_string(path) else { return Vec::new(); };
    serde_json::from_str::<Vec<String>>(&raw)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn write_cached_antigravity_models(models: &[String]) {
    let Some(path) = antigravity_cache_path() else { return; };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_vec(models) {
        let _ = fs::write(path, json);
    }
}

fn clear_cached_antigravity_models() {
    if let Some(path) = antigravity_cache_path() {
        let _ = fs::remove_file(path);
    }
}

fn parse_gemini_cli_model(raw: &str) -> Option<String> {
    let json = serde_json::from_str::<serde_json::Value>(raw).ok()?;
    json["model"]
        .as_str()
        .or_else(|| json["model"]["name"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn is_legacy_gemini_personal_oauth() -> bool {
    let Some(home) = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from) else {
        return false;
    };
    fs::read_to_string(home.join(".gemini/settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|json| json["security"]["auth"]["selectedType"].as_str().map(|s| s == "oauth-personal"))
        .unwrap_or(false)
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
                if let Some(m) = parse_gemini_cli_model(&raw) {
                    return vec![m];
                }
            }
        }
        "antigravityCli" => {
            if let Ok(raw) = fs::read_to_string(home.join(".gemini/antigravity-cli/settings.json")) {
                if let Some(m) = parse_gemini_cli_model(&raw) {
                    return vec![m];
                }
            }
        }
        _ => {}
    }
    Vec::new()
}

pub(super) fn cached_antigravity_models_from(
    cfg: &LlmConfig,
    cli_settings_models: Vec<String>,
    disk_cached_models: Vec<String>,
) -> Vec<String> {
    if let Some(configured) = cfg.visible_models.get("antigravityCli") {
        let list: Vec<String> = configured
            .iter()
            .map(|item| item.trim())
            .filter(|item| !item.is_empty())
            .map(ToString::to_string)
            .collect();
        if !list.is_empty() {
            return list;
        }
    }
    if !cli_settings_models.is_empty() {
        return cli_settings_models;
    }
    if !disk_cached_models.is_empty() {
        return disk_cached_models;
    }
    if cfg.provider == ProviderKind::AntigravityCli && !cfg.model.trim().is_empty() {
        return vec![cfg.model.trim().to_string()];
    }
    Vec::new()
}

pub(super) fn cached_antigravity_models(cfg: &LlmConfig) -> Vec<String> {
    cached_antigravity_models_from(
        cfg,
        read_cli_configured_model("antigravityCli"),
        read_cached_antigravity_models(),
    )
}

const OPENAI_FALLBACK_MODELS: &[&str] = &[
    "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna",
    "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-5.6-sol",
    "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.4",
    "gpt-5.4-mini", "gpt-5.2",
];

pub(super) fn filter_openai_models(ids: impl IntoIterator<Item = String>) -> Vec<String> {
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
    detect_providers_with_options(cfg, true).await
}

pub async fn detect_providers_with_options(cfg: &LlmConfig, probe_cli_models: bool) -> Vec<ProviderStatus> {
    let mut list = Vec::new();
    for (id, bin, label) in [
        ("codexCli", "codex", "ChatGPT / Codex 구독 CLI"),
        ("claudeCli", "claude", "Claude Code 구독 CLI"),
        ("antigravityCli", "agy", "Google Antigravity 구독 CLI (agy)"),
        ("geminiCli", "gemini", "Google Gemini 구독 CLI (레거시)"),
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
        let (logged_in, authenticated, antigravity_models) = if id == "codexCli" && installed {
            let mut command = crate::background_process::command(binary.as_ref().expect("installed binary"));
            command.args(["login", "status"]).stdin(Stdio::null()).kill_on_drop(true);
            match tokio::time::timeout(
                std::time::Duration::from_secs(5),
                crate::background_process::output(command),
            )
            .await
            {
                Ok(Ok(output)) if output.status.success() => {
                    let status = format!("{} {}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
                    (true, Some(status.to_ascii_lowercase().contains("chatgpt")), None)
                }
                _ => (false, Some(false), None),
            }
        } else if id == "antigravityCli" && installed && enabled {
            let cached_models = if probe_cli_models { Vec::new() } else { cached_antigravity_models(cfg) };
            if !cached_models.is_empty() {
                (true, None, Some(cached_models))
            } else if !probe_cli_models
                && !matches!(cfg.provider, ProviderKind::Auto | ProviderKind::AntigravityCli)
            {
                (true, None, None)
            } else {
                match fetch_antigravity_models(binary.as_ref().expect("installed binary")).await {
                    Ok(models) => (true, Some(!models.is_empty()), Some(models)),
                    Err(err) if err == "auth_required" => (false, Some(false), Some(Vec::new())),
                    Err(_) => (true, None, None),
                }
            }
        } else {
            (installed, if id == "codexCli" { Some(false) } else { None }, None)
        };
        let available = installed && enabled && logged_in;
        let models = if available && id == "codexCli" {
            let live = fetch_codex_models(binary.as_deref().expect("installed binary")).await;
            if live.is_empty() { read_cli_configured_model(id) } else { live }
        } else if available && id == "antigravityCli" {
            let live = antigravity_models.unwrap_or_default();
            if live.is_empty() { read_cli_configured_model(id) } else { live }
        } else if available && id == "geminiCli" {
            let configured = read_cli_configured_model(id);
            if configured.is_empty() {
                vec!["auto".to_string(), "gemini-2.5-pro".to_string()]
            } else {
                configured
            }
        } else if available {
            read_cli_configured_model(id)
        } else {
            Vec::new()
        };
        let detail = if id == "geminiCli" && installed && is_legacy_gemini_personal_oauth() {
            "개인 Google OAuth 지원 종료 · Antigravity CLI(agy) 또는 Gemini API 사용 권장".into()
        } else if available && id == "antigravityCli" {
            if authenticated == Some(true) {
                if models.is_empty() {
                    "연결됨 (모델 목록 조회 실패 · 직접 추가 가능)".into()
                } else {
                    format!("연결됨 ({}개 모델)", models.len())
                }
            } else if models.is_empty() {
                "연결 확인 전 (새로고침으로 모델 조회)".into()
            } else {
                format!("저장된 모델 {}개 (연결 확인 전 · 새로고침 가능)", models.len())
            }
        } else if available && authenticated == Some(true) {
            if update_failed { "ChatGPT 로그인됨 · 최신 버전 확인 실패".into() } else if update_running { "ChatGPT 로그인됨 · 최신 버전 확인 중".into() } else { "ChatGPT 로그인됨 · 연결됨".into() }
        } else if available {
            "연결됨".into()
        } else if authenticated == Some(true) {
            "ChatGPT 로그인됨 · 앱에서 미연결".into()
        } else if installed && !logged_in {
            if id == "antigravityCli" {
                "로그인 필요 (터미널에서 agy 실행)".into()
            } else {
                "로그인 필요".into()
            }
        } else if installed {
            "PC에 설치됨 (미연결)".into()
        } else {
            "미설치".into()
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
                            .filter_map(|m| m["name"].as_str())
                            .filter(|name| !super::is_ollama_embedding_model(name))
                            .map(String::from)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn prefers_windows_launchers_over_posix_shell_scripts() {
        let dir = std::env::temp_dir().join(format!("adr-bin-resolve-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("synth-cli"), "#!/bin/sh\necho posix\n").unwrap();
        assert_eq!(windows_binary_in_dir(&dir, "synth-cli"), None);
        std::fs::write(dir.join("synth-cli.cmd"), "@echo off\n").unwrap();
        assert_eq!(windows_binary_in_dir(&dir, "synth-cli"), Some(dir.join("synth-cli.cmd")));
        std::fs::write(dir.join("synth-cli.exe"), b"MZ-synthetic").unwrap();
        assert_eq!(windows_binary_in_dir(&dir, "synth-cli"), Some(dir.join("synth-cli.exe")));

        let bare = dir.join("synth-bare");
        std::fs::write(&bare, b"MZ-synthetic-bare").unwrap();
        assert_eq!(windows_binary_in_dir(&dir, "synth-bare"), Some(bare));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn parses_antigravity_models_tsv_output() {
        let sample = "\
Fetching available models...
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)
gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)
gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)
claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)
";
        assert_eq!(
            parse_antigravity_models_output(sample),
            vec![
                "gemini-4-neon-high",
                "gemini-4-hydrogen-medium",
                "gemini-4-hydrogen-low",
                "claude-sonnet-5-5-medium",
            ]
        );
    }

    #[test]
    fn parses_gemini_cli_model_string_and_object_settings() {
        assert_eq!(
            parse_gemini_cli_model(r#"{"model":"gemini-3-flash-preview"}"#).as_deref(),
            Some("gemini-3-flash-preview")
        );
        assert_eq!(
            parse_gemini_cli_model(r#"{"model":{"name":"gemini-3.5-flash"}}"#).as_deref(),
            Some("gemini-3.5-flash")
        );
        assert_eq!(
            parse_gemini_cli_model(r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#),
            None
        );
    }

    #[test]
    fn classifies_antigravity_auth_vs_tls_errors() {
        assert!(!is_antigravity_auth_error(
            "tls: failed to verify certificate: x509: certificate signed by unknown authority"
        ));
        assert!(!is_antigravity_auth_error("dial tcp: i/o timeout"));

        for msg in [
            "Error: unauthenticated request",
            "Authentication failed for user",
            "Please login before continuing",
            "User is not logged in",
            "HTTP 401 Unauthorized",
            "auth required",
            "OAuth token expired",
        ] {
            assert!(is_antigravity_auth_error(msg), "expected auth error for {msg}");
        }
    }

    #[test]
    fn cached_antigravity_models_prefers_visible_models_and_selected_model() {
        let mut cfg = LlmConfig::default();
        cfg.visible_models.insert(
            "antigravityCli".into(),
            vec!["  gemini-4-neon-high  ".into(), "".into(), "gemini-4-hydrogen-medium".into()],
        );
        assert_eq!(
            cached_antigravity_models_from(
                &cfg,
                vec!["cli-model".into()],
                vec!["cache-model".into()],
            ),
            vec!["gemini-4-neon-high", "gemini-4-hydrogen-medium"]
        );
        let fallback = LlmConfig { provider: ProviderKind::AntigravityCli, model: "gemini-4-carbon-medium".into(), ..LlmConfig::default() };
        assert_eq!(
            cached_antigravity_models_from(&fallback, Vec::new(), Vec::new()),
            vec!["gemini-4-carbon-medium"]
        );
    }
}
