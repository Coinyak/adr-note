//! Private GitHub update channel. Tokens never leave api.github.com.
use crate::llm::{load_secret, store_secret};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

const REPO_API: &str = "https://api.github.com/repos/Coinyak/adr-note";
const TOKEN_NAME: &str = "github_update_token";
const RELEASES_PER_PAGE: usize = 100;
const MAX_RELEASE_PAGES: u32 = 20;
const MAX_METADATA: u64 = 2 * 1024 * 1024;
const MAX_INSTALLER: u64 = 512 * 1024 * 1024;

#[derive(Deserialize)]
struct Asset {
    id: u64,
    name: String,
    size: u64,
}
#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    body: Option<String>,
    assets: Vec<Asset>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub supported: bool,
    pub configured: bool,
    pub token_saved: bool,
    pub available: Option<UpdateInfo>,
    pub error: Option<String>,
    pub current_version: String,
    pub installed_at: Option<String>,
}

fn current_exe_installed_at() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let modified = exe.metadata().ok()?.modified().ok()?;
    let dt: chrono::DateTime<chrono::Local> = modified.into();
    Some(dt.format("%Y-%m-%d %H:%M").to_string())
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
}

fn release_version(release: &Release) -> Option<Version> {
    if release.draft {
        return None;
    }
    let v = release.tag_name.strip_prefix("personal-v")?;
    Version::parse(v)
        .ok()
        .filter(|v| v.pre.is_empty() && v.build.is_empty())
}
fn select_release(releases: Vec<Release>, current: &Version) -> Option<(Version, Release)> {
    releases
        .into_iter()
        .filter_map(|r| release_version(&r).map(|v| (v, r)))
        .filter(|(v, _)| v > current)
        .max_by(|a, b| a.0.cmp(&b.0))
}
fn asset_url(id: u64) -> String {
    format!("{REPO_API}/releases/assets/{id}")
}
fn key() -> Option<&'static str> {
    option_env!("ADR_UPDATER_PUBLIC_KEY")
        .map(str::trim)
        .filter(|key| !key.is_empty())
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("ADR-Note-Updater")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("업데이트 연결 준비 실패: {e}"))
}
/// Installer assets are large (the NSIS bundle embeds the WebView2 runtime), so downloads
/// must not inherit the metadata client's total timeout. A read timeout still aborts stalled
/// connections, and `MAX_INSTALLER` bounds the transfer.
fn download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("ADR-Note-Updater")
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("업데이트 연결 준비 실패: {e}"))
}
fn valid_download_redirect(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some("release-assets.githubusercontent.com" | "objects.githubusercontent.com")
        )
}
async fn get_bytes(
    client: &reqwest::Client,
    url: &str,
    token: &str,
    binary: bool,
    limit: u64,
) -> Result<Vec<u8>, String> {
    let mut res = client
        .get(url)
        .bearer_auth(token)
        .header(
            "Accept",
            if binary {
                "application/octet-stream"
            } else {
                "application/vnd.github+json"
            },
        )
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|_| "GitHub 연결에 실패했습니다.")?;
    // A token is sent only to GitHub's API. Release CDN redirects never receive it.
    for _ in 0..5 {
        if !res.status().is_redirection() {
            break;
        }
        if !binary {
            return Err("GitHub 조회 응답이 올바르지 않습니다.".into());
        }
        let location = res
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|h| h.to_str().ok())
            .ok_or("다운로드 주소가 없습니다.")?;
        let target = url::Url::parse(location).map_err(|_| "다운로드 주소가 올바르지 않습니다.")?;
        if !valid_download_redirect(&target) {
            return Err("신뢰할 수 없는 다운로드 주소입니다.".into());
        }
        res = client
            .get(target)
            .send()
            .await
            .map_err(|_| "업데이트 다운로드에 실패했습니다.")?;
    }
    if !res.status().is_success() {
        return Err(format!(
            "GitHub 업데이트 조회 실패 (HTTP {})",
            res.status().as_u16()
        ));
    }
    if res.content_length().is_some_and(|size| size > limit) {
        return Err("업데이트 파일 크기가 허용 범위를 초과합니다.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| {
        format!(
            "업데이트 다운로드 실패: {}",
            if e.is_timeout() {
                "시간 초과"
            } else {
                "연결 오류"
            }
        )
    })? {
        if bytes.len().saturating_add(chunk.len()) as u64 > limit {
            return Err("업데이트 파일 크기가 허용 범위를 초과합니다.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
async fn latest(token: &str, current: &Version) -> Result<Option<(Version, Release)>, String> {
    let client = client()?;
    let mut releases = Vec::new();
    // GitHub caps per_page at 100, so walk the pages until a short one arrives.
    for page in 1..=MAX_RELEASE_PAGES {
        let body = get_bytes(
            &client,
            &format!("{REPO_API}/releases?per_page={RELEASES_PER_PAGE}&page={page}"),
            token,
            false,
            MAX_METADATA,
        )
        .await?;
        let batch: Vec<Release> =
            serde_json::from_slice(&body).map_err(|_| "GitHub 릴리스 정보를 읽지 못했습니다.")?;
        let last = batch.len() < RELEASES_PER_PAGE;
        releases.extend(batch);
        if last {
            break;
        }
    }
    Ok(select_release(releases, current))
}
fn info(version: &Version, release: &Release) -> UpdateInfo {
    UpdateInfo {
        version: version.to_string(),
        notes: release
            .body
            .as_deref()
            .unwrap_or("")
            .chars()
            .take(2000)
            .collect(),
    }
}
fn matching_assets(release: &Release) -> Result<Vec<(&Asset, &Asset, &'static str)>, String> {
    let mut found = Vec::new();
    for (extension, target) in [
        ("-setup.exe", "windows-x86_64-nsis"),
        (".msi", "windows-x86_64-msi"),
    ] {
        let candidates: Vec<_> = release
            .assets
            .iter()
            .filter(|a| a.name.ends_with(extension))
            .collect();
        if candidates.len() != 1 {
            return Err(format!(
                "업데이트 설치 파일을 확인할 수 없습니다 ({extension})."
            ));
        }
        let installer = candidates[0];
        if installer.size == 0 || installer.size > MAX_INSTALLER {
            return Err("업데이트 설치 파일 크기가 올바르지 않습니다.".into());
        }
        let sig_name = format!("{}.sig", installer.name);
        let signatures: Vec<_> = release
            .assets
            .iter()
            .filter(|a| a.name == sig_name)
            .collect();
        if signatures.len() != 1 || signatures[0].size == 0 || signatures[0].size > 8192 {
            return Err("업데이트 서명 파일을 확인할 수 없습니다.".into());
        }
        found.push((installer, signatures[0], target));
    }
    Ok(found)
}

#[tauri::command]
pub async fn save_update_token_cmd(token: String) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Windows에서만 업데이트를 설정할 수 있습니다.".into());
    }
    let token = token.trim();
    if token.is_empty() {
        return store_secret(TOKEN_NAME, "");
    }
    if token.len() > 512 || token.chars().any(char::is_whitespace) {
        return Err("GitHub 토큰 형식이 올바르지 않습니다.".into());
    }
    let _ = get_bytes(
        &client()?,
        &format!("{REPO_API}/releases?per_page=1"),
        token,
        false,
        MAX_METADATA,
    )
    .await?;
    store_secret(TOKEN_NAME, token)
}
#[tauri::command]
pub async fn check_app_update_cmd() -> Result<UpdateStatus, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let installed_at = current_exe_installed_at();
    if !cfg!(target_os = "windows") {
        return Ok(UpdateStatus {
            supported: false,
            configured: false,
            token_saved: false,
            available: None,
            error: None,
            current_version,
            installed_at,
        });
    }
    let configured = key().is_some();
    let token = load_secret(TOKEN_NAME)?;
    let token_saved = token.is_some();
    let Some(token) = token.filter(|_| configured) else {
        return Ok(UpdateStatus {
            supported: true,
            configured,
            token_saved,
            available: None,
            error: None,
            current_version,
            installed_at,
        });
    };
    let current = Version::parse(&current_version).map_err(|e| e.to_string())?;
    let result = match latest(&token, &current).await {
        Ok(Some((v, release))) => matching_assets(&release).map(|_| Some(info(&v, &release))),
        Ok(None) => Ok(None),
        Err(error) => Err(error),
    };
    let (available, error) = match result {
        Ok(update) => (update, None),
        Err(error) => (None, Some(error)),
    };
    Ok(UpdateStatus {
        supported: true,
        configured,
        token_saved,
        available,
        error,
        current_version,
        installed_at,
    })
}
#[tauri::command]
pub async fn install_app_update_cmd(
    app: AppHandle,
    expected_version: String,
) -> Result<(), String> {
    if !cfg!(target_os = "windows") {
        return Err("Windows에서만 업데이트할 수 있습니다.".into());
    }
    let public_key = key().ok_or("이 빌드에는 업데이트 검증 키가 설정되지 않았습니다.")?;
    let token = load_secret(TOKEN_NAME)?.ok_or("GitHub 업데이트 연결이 필요합니다.")?;
    let current = Version::parse(env!("CARGO_PKG_VERSION")).map_err(|e| e.to_string())?;
    let (version, release) = latest(&token, &current)
        .await?
        .ok_or("새 업데이트를 찾을 수 없습니다.")?;
    if version.to_string() != expected_version {
        return Err("확인한 뒤 새 버전이 변경되었습니다. 다시 확인해 주세요.".into());
    }
    let client = client()?;
    let mut platforms = serde_json::Map::new();
    for (installer, signature, target) in matching_assets(&release)? {
        let sig = get_bytes(&client, &asset_url(signature.id), &token, true, 8192).await?;
        let sig = String::from_utf8(sig).map_err(|_| "업데이트 서명 형식이 올바르지 않습니다.")?;
        platforms.insert(
            target.to_string(),
            serde_json::json!({ "url": asset_url(installer.id), "signature": sig }),
        );
    }
    let manifest = serde_json::json!({"version": version.to_string(), "notes": release.body, "platforms": platforms});
    let updater = app
        .updater_builder()
        .endpoints(vec![format!("{REPO_API}/releases")
            .parse()
            .map_err(|e: url::ParseError| e.to_string())?])
        .map_err(|e| e.to_string())?
        .pubkey(public_key)
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater
        .restore_update(manifest)
        .map_err(|e| format!("업데이트 확인 실패: {e}"))?
        .ok_or("새 업데이트를 찾을 수 없습니다.")?;
    // The URL was constructed from a release asset ID, never from the remote manifest.
    let bytes = get_bytes(
        &download_client()?,
        update.download_url.as_str(),
        &token,
        true,
        MAX_INSTALLER,
    )
    .await?;
    update
        .verify(&bytes)
        .map_err(|e| format!("업데이트 서명 확인 실패: {e}"))?;
    update
        .install(&bytes)
        .map_err(|e| format!("업데이트 설치 실패: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn release(tag: &str, draft: bool, _pre: bool) -> Release {
        Release {
            tag_name: tag.into(),
            draft,
            body: None,
            assets: Vec::new(),
        }
    }
    #[test]
    fn selects_newest_published_private_release() {
        let versions = vec![
            release("personal-v0.2.0", false, true),
            release("v0.3.0", false, false),
            release("personal-v0.4.0", true, true),
            release("v9.0.0-beta", false, true),
        ];
        assert_eq!(
            select_release(versions, &Version::parse("0.1.0").unwrap())
                .unwrap()
                .0
                .to_string(),
            "0.2.0"
        );
    }
    #[test]
    fn redirects_only_to_trusted_https_cdn() {
        assert!(valid_download_redirect(
            &url::Url::parse("https://release-assets.githubusercontent.com/test").unwrap()
        ));
        for url in [
            "http://release-assets.githubusercontent.com/test",
            "https://evil.example/test",
            "https://release-assets.githubusercontent.com.evil.example/test",
            "https://user@release-assets.githubusercontent.com/test",
        ] {
            assert!(!valid_download_redirect(&url::Url::parse(url).unwrap()));
        }
    }
    #[test]
    fn accepts_only_paired_bounded_assets() {
        let mut r = release("personal-v0.2.0", false, true);
        for (i, name) in [
            "ADR_0.2.0_x64-setup.exe",
            "ADR_0.2.0_x64-setup.exe.sig",
            "ADR_0.2.0_x64_en-US.msi",
            "ADR_0.2.0_x64_en-US.msi.sig",
        ]
        .iter()
        .enumerate()
        {
            r.assets.push(Asset {
                id: i as u64 + 1,
                name: name.to_string(),
                size: 200,
            });
        }
        assert_eq!(matching_assets(&r).unwrap().len(), 2);
        r.assets[1].size = 9000;
        assert!(matching_assets(&r).is_err());
    }

    #[test]
    fn reports_current_version_and_exe_timestamp() {
        assert!(!env!("CARGO_PKG_VERSION").is_empty());
        let ts = current_exe_installed_at().expect("current_exe modified timestamp");
        assert!(ts.len() >= 16 && ts.contains('-') && ts.contains(':'));
    }
    // Local check of the signature format; CI uses `.github/verify-update-signature.mjs`.
    // Never run it against real patient data.
    #[test]
    #[ignore]
    fn verifies_release_artifact_and_version() {
        use base64::Engine;
        let key = std::env::var("ADR_UPDATER_PUBLIC_KEY").expect("public key");
        let artifact = std::env::var("ADR_TEST_UPDATE_ARTIFACT").expect("artifact path");
        let signature = std::fs::read_to_string(format!("{artifact}.sig")).expect("signature file");
        let decode = |text: &str| {
            String::from_utf8(
                base64::engine::general_purpose::STANDARD
                    .decode(text.trim())
                    .unwrap(),
            )
            .unwrap()
        };
        let public_key = minisign_verify::PublicKey::decode(&decode(&key)).unwrap();
        let signature = minisign_verify::Signature::decode(&decode(&signature)).unwrap();
        let bytes = std::fs::read(artifact).unwrap();
        public_key
            .verify(&bytes, &signature, true)
            .expect("signature must match public key");
        let expected = format!("version:{}", env!("CARGO_PKG_VERSION"));
        assert!(
            signature
                .trusted_comment()
                .split('\t')
                .any(|field| field == expected),
            "signed version must match app version"
        );
    }
}
