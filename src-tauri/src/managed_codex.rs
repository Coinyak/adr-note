//! App-owned Codex runtime. Never modifies the user's installed CLI or credentials.
use base64::Engine;
use flate2::read::GzDecoder;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tauri::Emitter;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Default)]
struct RuntimeState {
    last_check: Option<Instant>,
    selected: Option<PathBuf>,
    update_failed: bool,
}
static STATE: OnceLock<Mutex<RuntimeState>> = OnceLock::new();

#[derive(Serialize, Deserialize)]
struct Manifest { version: String }

fn platform() -> Option<(&'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some(("darwin-arm64", "aarch64-apple-darwin")),
        ("macos", "x86_64") => Some(("darwin-x64", "x86_64-apple-darwin")),
        ("windows", "x86_64") => Some(("win32-x64", "x86_64-pc-windows-msvc")),
        ("windows", "aarch64") => Some(("win32-arm64", "aarch64-pc-windows-msvc")),
        ("linux", "x86_64") => Some(("linux-x64", "x86_64-unknown-linux-musl")),
        ("linux", "aarch64") => Some(("linux-arm64", "aarch64-unknown-linux-musl")),
        _ => None,
    }
}

fn root_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    { std::env::var_os("LOCALAPPDATA").map(PathBuf::from).map(|p| p.join("ADR Note").join("codex-runtime")) }
    #[cfg(not(windows))]
    {
        let root = std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).or_else(|| {
            std::env::var_os("HOME").map(PathBuf::from).map(|home| {
                if cfg!(target_os = "macos") { home.join("Library/Caches") } else { home.join(".cache") }
            })
        })?;
        Some(root.join("adr-note").join("codex-runtime"))
    }
}

fn executable_name() -> &'static str { if cfg!(windows) { "codex.exe" } else { "codex" } }

fn binary_for(root: &Path, version: &str, triple: &str) -> PathBuf {
    root.join(version).join("vendor").join(triple).join("bin").join(executable_name())
}

fn cached_binary(root: &Path, triple: &str) -> Option<(Version, PathBuf)> {
    let manifest: Manifest = serde_json::from_slice(&fs::read(root.join("active.json")).ok()?).ok()?;
    let version = Version::parse(&manifest.version).ok()?;
    let binary = binary_for(root, &version.to_string(), triple);
    binary.is_file().then_some((version, binary))
}

async fn binary_version(path: &Path) -> Option<Version> {
    let mut command = crate::background_process::command(path);
    command.arg("--version").kill_on_drop(true);
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        crate::background_process::output(command),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() { return None; }
    let output = String::from_utf8_lossy(&output.stdout);
    output.split_whitespace().find_map(|part| Version::parse(part).ok())
}

fn valid_download_url(value: &str, version: &Version, package: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else { return false; };
    let expected_path = format!("/@openai/codex/-/codex-{version}-{package}.tgz");
    url.scheme() == "https" && url.host_str() == Some("registry.npmjs.org") && url.port().is_none()
        && url.username().is_empty() && url.password().is_none() && url.path() == expected_path
        && url.query().is_none() && url.fragment().is_none()
}

fn unpack_selected(archive: &Path, stage: &Path, triple: &str) -> Result<(), String> {
    let input = fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut tar = tar::Archive::new(GzDecoder::new(input));
    let prefix = format!("package/vendor/{triple}/");
    let mut wrote_main = false;
    for entry in tar.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?.into_owned();
        let Some(name) = path.to_str() else { continue; };
        let Some(relative) = name.strip_prefix(&prefix) else { continue; };
        let parts: Vec<&str> = relative.split('/').collect();
        let allowed = (parts.len() == 2 && matches!(parts[0], "bin" | "codex-path") && !parts[1].is_empty())
            || (parts.len() == 1 && parts[0] == "codex-package.json");
        if !allowed || parts.iter().any(|part| *part == "." || *part == ".." || part.contains('\\') || part.contains(':')) { continue; }
        if !entry.header().entry_type().is_file() { return Err("실행 파일 패키지에 일반 파일이 아닌 항목이 있습니다.".into()); }
        if entry.size() > MAX_FILE_BYTES { return Err("실행 파일이 허용 크기를 초과합니다.".into()); }
        let output = stage.join("vendor").join(triple).join(relative);
        if let Some(parent) = output.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&output).map_err(|e| e.to_string())?;
        io::copy(&mut entry, &mut file).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&output, fs::Permissions::from_mode(if parts[0] == "bin" || parts[0] == "codex-path" { 0o700 } else { 0o600 })).map_err(|e| e.to_string())?;
        }
        if relative == format!("bin/{}", executable_name()) { wrote_main = true; }
    }
    if !wrote_main { return Err("공식 패키지에 Codex 실행 파일이 없습니다.".into()); }
    Ok(())
}

struct StagingDir(PathBuf);
impl Drop for StagingDir {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

fn cleanup_stale_downloads_before(root: &Path, max_age: Duration) {
    let Ok(entries) = fs::read_dir(root) else { return; };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|v| v.to_str()) else { continue; };
        if !name.starts_with(".download-") { continue; }
        let is_stale = entry
            .metadata()
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > max_age);
        if !is_stale { continue; }
        let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
    }
}

fn cleanup_stale_downloads(root: &Path) { cleanup_stale_downloads_before(root, Duration::from_secs(600)); }

async fn install_latest(root: &Path, version: &Version, package: &str, triple: &str, client: &reqwest::Client) -> Result<PathBuf, String> {
    let metadata_url = format!("https://registry.npmjs.org/@openai%2Fcodex/{version}-{package}");
    let metadata: serde_json::Value = client.get(metadata_url).timeout(Duration::from_secs(15)).send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    let tarball = metadata["dist"]["tarball"].as_str().ok_or("패키지 주소 없음")?;
    if !valid_download_url(tarball, version, package) { return Err("공식 패키지 주소가 올바르지 않습니다.".into()); }
    let sri = metadata["dist"]["integrity"].as_str().and_then(|v| v.strip_prefix("sha512-")).ok_or("패키지 무결성 정보 없음")?;
    let expected = base64::engine::general_purpose::STANDARD.decode(sri).map_err(|e| e.to_string())?;
    if expected.len() != 64 { return Err("패키지 무결성 정보가 올바르지 않습니다.".into()); }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; fs::set_permissions(root, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?; }
    cleanup_stale_downloads(root);
    let stage = root.join(format!(".download-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let cleanup = Arc::new(StagingDir(stage.clone()));
    let result = async {
        let archive = stage.join("package.tgz");
        let mut response = client.get(tarball).send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?;
        if response.content_length().is_some_and(|length| length > MAX_ARCHIVE_BYTES) { return Err("패키지가 허용 크기를 초과합니다.".into()); }
        let mut file = tokio::fs::File::create(&archive).await.map_err(|e| e.to_string())?;
        let mut hash = Sha512::new();
        let mut size = 0u64;
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            size = size.checked_add(chunk.len() as u64).ok_or("패키지 크기 오류")?;
            if size > MAX_ARCHIVE_BYTES { return Err("패키지가 허용 크기를 초과합니다.".into()); }
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);
        if hash.finalize().as_slice() != expected.as_slice() { return Err("공식 패키지 무결성 검증에 실패했습니다.".into()); }
        let archive_clone = archive.clone();
        let stage_clone = stage.clone();
        let triple_owned = triple.to_string();
        let cleanup_in_worker = Arc::clone(&cleanup);
        tokio::task::spawn_blocking(move || { let _cleanup = cleanup_in_worker; unpack_selected(&archive_clone, &stage_clone, &triple_owned) }).await.map_err(|e| e.to_string())??;
        let binary = stage.join("vendor").join(triple).join("bin").join(executable_name());
        if binary_version(&binary).await.as_ref() != Some(version) { return Err("설치된 실행 파일의 버전을 확인하지 못했습니다.".into()); }
        fs::remove_file(&archive).map_err(|e| e.to_string())?;
        let final_dir = root.join(version.to_string());
        if final_dir.exists() {
            if binary_version(&binary_for(root, &version.to_string(), triple)).await.as_ref() != Some(version) {
                return Err("기존 구성요소의 버전이 올바르지 않습니다.".into());
            }
        } else {
            fs::rename(&stage, &final_dir).map_err(|e| e.to_string())?;
        }
        let manifest_path = root.join(format!(".active-{}.json", uuid::Uuid::new_v4()));
        fs::write(&manifest_path, serde_json::to_vec(&Manifest { version: version.to_string() }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        // Windows rename cannot replace an existing file; use a versioned manifest and select it below.
        let stable = root.join(format!("active-{version}.json"));
        if !stable.exists() { fs::rename(&manifest_path, &stable).map_err(|e| e.to_string())?; } else { fs::remove_file(&manifest_path).map_err(|e| e.to_string())?; }
        Ok(binary_for(root, &version.to_string(), triple))
    }.await;
    drop(cleanup);
    result
}

fn latest_cached_binary(root: &Path, triple: &str) -> Option<(Version, PathBuf)> {
    let mut candidates = Vec::new();
    if let Some(old) = cached_binary(root, triple) { candidates.push(old); }
    for entry in fs::read_dir(root).ok()?.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(version) = name.strip_prefix("active-").and_then(|s| s.strip_suffix(".json")).and_then(|s| Version::parse(s).ok()) else { continue; };
        let manifest = fs::read(entry.path()).ok().and_then(|data| serde_json::from_slice::<Manifest>(&data).ok());
        if manifest.as_ref().is_none_or(|value| value.version != version.to_string()) { continue; }
        let binary = binary_for(root, &version.to_string(), triple);
        if binary.is_file() { candidates.push((version, binary)); }
    }
    candidates.into_iter().max_by(|a, b| a.0.cmp(&b.0))
}

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
#[derive(Default)]
struct BackgroundState { running: bool, last_check: Option<Instant>, failed: bool }
static BACKGROUND: OnceLock<std::sync::Mutex<BackgroundState>> = OnceLock::new();

pub fn set_app_handle(app: tauri::AppHandle) { let _ = APP.set(app); }

/// Return an installed runtime without waiting for registry access or downloads.
pub async fn select_local(system: Option<PathBuf>) -> Option<PathBuf> {
    if std::env::var_os("ADR_TEST_WINDOWS_CLI").is_some() { return system; }
    let Some((_, triple)) = platform() else { return system; };
    let cached = root_dir().and_then(|root| {
        cleanup_stale_downloads(&root);
        latest_cached_binary(&root, triple)
    });
    match (system, cached) {
        (None, Some((_, path))) => Some(path),
        (Some(system), Some((version, path))) => {
            if binary_version(&system).await.is_none_or(|installed| version > installed) { Some(path) } else { Some(system) }
        }
        (system, None) => system,
    }
}

/// Update independently so other providers remain usable during a download.
pub fn start_background_update(system: Option<PathBuf>) {
    if std::env::var_os("ADR_TEST_WINDOWS_CLI").is_some() { return; }
    let lock = BACKGROUND.get_or_init(|| std::sync::Mutex::new(BackgroundState::default()));
    let Ok(mut state) = lock.lock() else { return; };
    let interval = if state.failed { Duration::from_secs(300) } else { Duration::from_secs(86400) };
    if state.running || state.last_check.is_some_and(|last| last.elapsed() < interval) { return; }
    state.running = true;
    drop(state);
    tauri::async_runtime::spawn(async move {
        let (prev_selected, prev_failed) = if let Some(runtime_lock) = STATE.get() {
            let runtime = runtime_lock.lock().await;
            (runtime.selected.clone(), runtime.update_failed)
        } else {
            (None, false)
        };
        let (next_selected, failed) = select(system, true).await;
        if let Ok(mut state) = lock.lock() { state.running = false; state.failed = failed; state.last_check = Some(Instant::now()); }
        if next_selected != prev_selected || (next_selected.is_some() && failed != prev_failed) {
            if let Some(app) = APP.get() {
                let _ = app.emit("codex-runtime-updated", ());
            }
        }
    });
}

pub fn background_status() -> (bool, bool) {
    BACKGROUND.get().and_then(|lock| lock.lock().ok()).map(|state| (state.running, state.failed)).unwrap_or((false, false))
}

/// Check at startup and once per day; failures preserve the installed/current runtime.
pub async fn select(system: Option<PathBuf>, allow_download: bool) -> (Option<PathBuf>, bool) {
    if std::env::var_os("ADR_TEST_WINDOWS_CLI").is_some() { return (system, false); }
    let lock = STATE.get_or_init(|| Mutex::new(RuntimeState::default()));
    let mut state = lock.lock().await;
    if state.last_check.is_some_and(|time| time.elapsed() < if state.update_failed { Duration::from_secs(300) } else { Duration::from_secs(86400) }) && (!allow_download || state.selected.is_some()) {
        return (state.selected.clone().or(system), state.update_failed);
    }
    let Some((package, triple)) = platform() else { return (system, false); };
    let Some(root) = root_dir() else { return (system, true); };
    let system_version = if let Some(ref path) = system { binary_version(path).await } else { None };
    let cached = latest_cached_binary(&root, triple);
    let mut selected = match (system_version.as_ref(), cached) {
        (Some(sv), Some((cv, path))) if &cv > sv => Some((cv, path)),
        (Some(sv), _) => system.clone().map(|p| (sv.clone(), p)),
        (None, Some(value)) => Some(value),
        (None, None) => None,
    };
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(300)).redirect(reqwest::redirect::Policy::none()).build();
    let update = async {
        let client = client.map_err(|e| e.to_string())?;
        let metadata: serde_json::Value = client.get("https://registry.npmjs.org/@openai%2Fcodex/latest").timeout(Duration::from_secs(15)).send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
        let latest = Version::parse(metadata["version"].as_str().ok_or("최신 버전 정보 없음")?).map_err(|e| e.to_string())?;
        if allow_download && selected.as_ref().is_none_or(|(current, _)| current < &latest) {
            let path = install_latest(&root, &latest, package, triple, &client).await?;
            selected = Some((latest, path));
        }
        Ok::<_, String>(())
    }.await;
    state.last_check = Some(Instant::now());
    state.update_failed = update.is_err();
    state.selected = selected.map(|(_, path)| path).or(system);
    (state.selected.clone(), state.update_failed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "downloads the official runtime; run with an isolated cache"]
    async fn installs_official_runtime() {
        let (path, failed) = select(None, true).await;
        assert!(!failed, "official runtime update failed");
        let path = path.expect("no runtime installed");
        assert!(binary_version(&path).await.is_some());
    }
    #[test]
    fn staging_cleanup_waits_for_last_owner() {
        let parent = tempfile::tempdir().unwrap();
        let path = parent.path().join("stage");
        fs::create_dir(&path).unwrap();
        let owner = Arc::new(StagingDir(path.clone()));
        let worker = Arc::clone(&owner);
        drop(owner);
        assert!(path.exists());
        drop(worker);
        assert!(!path.exists());
    }

    #[test]
    fn ignores_invalid_cached_manifest() {
        let root = tempfile::tempdir().unwrap();
        let version = "9.1.0";
        let triple = "test-target";
        let bin = binary_for(root.path(), version, triple);
        fs::create_dir_all(bin.parent().unwrap()).unwrap();
        fs::write(bin, b"fixture").unwrap();
        fs::write(root.path().join("active-9.1.0.json"), br#"{"version":"2.0.0"}"#).unwrap();
        assert!(latest_cached_binary(root.path(), triple).is_none());
        fs::write(root.path().join("active-9.1.0.json"), br#"{"version":"9.1.0"}"#).unwrap();
        assert_eq!(latest_cached_binary(root.path(), triple).unwrap().0.to_string(), version);
    }

    #[test]
    fn only_accepts_expected_official_tarball() {
        let v = Version::parse("0.172.0").unwrap();
        assert!(valid_download_url("https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-darwin-arm64.tgz", &v, "darwin-arm64"));
        assert!(!valid_download_url("https://evil.example/@openai/codex/-/codex-0.172.0-darwin-arm64.tgz", &v, "darwin-arm64"));
        assert!(!valid_download_url("https://registry.npmjs.org/@openai/codex/-/codex-0.1.0-darwin-arm64.tgz", &v, "darwin-arm64"));
    }

    #[test]
    fn cleanup_stale_downloads_keeps_fresh_dirs() {
        let root = tempfile::tempdir().unwrap();
        let fresh_dir = root.path().join(".download-fresh");
        let normal_dir = root.path().join("0.172.0");
        fs::create_dir_all(&fresh_dir).unwrap();
        fs::create_dir_all(&normal_dir).unwrap();
        fs::write(fresh_dir.join("package.tgz"), b"partial").unwrap();
        cleanup_stale_downloads_before(root.path(), Duration::from_secs(600));
        assert!(fresh_dir.exists());
        assert!(normal_dir.exists());
        cleanup_stale_downloads_before(root.path(), Duration::ZERO);
        assert!(!fresh_dir.exists());
        assert!(normal_dir.exists());
    }
}
