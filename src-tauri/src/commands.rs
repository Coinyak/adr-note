use crate::clinical::causality::{evaluate_causality, CausalityEvaluation, ClinicalFacts};
use crate::clinical::kops::{detect_forbidden_abbrs, KopsWarning};
use crate::clinical::meddra::{parse_meddra_llt_asc, MeddraLltEntry};
use crate::lit::{fetch_live_literature, LiteratureItem};
use crate::llm::{
    detect_providers, load_secret, send_llm_chat, store_secret, LlmChatRequest, LlmChatResponse,
    LlmConfig, ProviderStatus,
};
use crate::mcp::{register_client_mcp, McpRegisterResult};
use crate::storage::AdrStorage;
use std::path::PathBuf;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{ipc::JavaScriptChannelId, State, Webview};

pub struct AppState {
    pub workspace_root: Mutex<PathBuf>,
    pub llm_cancellations: Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>,
}

const ALLOWED_SECRETS: &[&str] = &[
    "ollama_cloud_key",
    "openai_api_key",
    "anthropic_api_key",
    "gemini_api_key",
    "openrouter_api_key",
    "custom_api_key",
    "data_go_kr_api_key",
    "openfda_api_key",
    "ncbi_pubmed_api_key",
];

fn validate_secret_name(name: &str) -> Result<(), String> {
    if ALLOWED_SECRETS.contains(&name) {
        Ok(())
    } else {
        Err(format!("허용되지 않은 시크릿 키 이름입니다: {name}"))
    }
}

fn choose_workspace(legacy: PathBuf, documents: Option<PathBuf>) -> PathBuf {
    // Never abandon an existing workspace when Documents is redirected to OneDrive.
    if legacy.join(".adr-note").exists() { return legacy; }
    documents.map(|path| path.join("ADR_Workspace")).unwrap_or(legacy)
}

pub fn default_workspace() -> PathBuf {
    let legacy = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Documents")
        .join("ADR_Workspace");
    choose_workspace(legacy, dirs::document_dir())
}

fn lock_workspace(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    state
        .workspace_root
        .lock()
        .map(|g| g.clone())
        .map_err(|_| "워크스페이스 경로 잠금에 실패했습니다.".to_string())
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            workspace_root: Mutex::new(default_workspace()),
            llm_cancellations: Mutex::new(HashMap::new()),
        }
    }
}

#[tauri::command]
pub fn get_workspace_path(state: State<AppState>) -> Result<String, String> {
    Ok(lock_workspace(&state)?.display().to_string())
}

#[tauri::command]
pub fn set_workspace_path(state: State<AppState>, path: String) -> Result<String, String> {
    let pb = PathBuf::from(path);
    AdrStorage::open(&pb)?;
    let mut guard = state
        .workspace_root
        .lock()
        .map_err(|_| "워크스페이스 경로 잠금에 실패했습니다.".to_string())?;
    *guard = pb.clone();
    Ok(pb.display().to_string())
}

#[tauri::command]
pub fn load_cases_cmd(state: State<AppState>) -> Result<Vec<String>, String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.list_cases_json()
}

#[tauri::command]
pub fn save_case_cmd(
    state: State<AppState>,
    id: String,
    title: String,
    updated_at: String,
    payload_json: String,
) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.save_case_json(&id, &title, &updated_at, &payload_json)
}

#[tauri::command]
pub fn delete_case_cmd(state: State<AppState>, id: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.delete_case(&id)
}

#[tauri::command]
pub fn evaluate_causality_cmd(
    facts: ClinicalFacts,
    policy: String,
    existing_locked: Option<CausalityEvaluation>,
) -> CausalityEvaluation {
    evaluate_causality(&facts, &policy, existing_locked.as_ref())
}

#[tauri::command]
pub fn detect_kops_cmd(text: String) -> Vec<KopsWarning> {
    detect_forbidden_abbrs(&text)
}

#[tauri::command]
pub fn import_meddra_file_cmd(
    state: State<AppState>,
    file_path: String,
    lang: String,
) -> Result<usize, String> {
    let raw = std::fs::read_to_string(&file_path).map_err(|e| e.to_string())?;
    let entries = parse_meddra_llt_asc(&raw, &lang);
    if entries.is_empty() {
        return Err("유효한 MedDRA Current(Y) 행을 찾지 못했습니다. 파일을 확인하세요.".into());
    }
    let root = lock_workspace(&state)?;
    let mut store = AdrStorage::open(&root)?;
    store.replace_meddra_for_lang(&lang, &entries)
}

#[tauri::command]
pub fn import_meddra_text_cmd(
    state: State<AppState>,
    content: String,
    lang: String,
) -> Result<usize, String> {
    let entries = parse_meddra_llt_asc(&content, &lang);
    if entries.is_empty() {
        return Err("유효한 MedDRA Current(Y) 행을 찾지 못했습니다. 파일을 확인하세요.".into());
    }
    let root = lock_workspace(&state)?;
    let mut store = AdrStorage::open(&root)?;
    store.replace_meddra_for_lang(&lang, &entries)
}

#[tauri::command]
pub fn search_meddra_cmd(state: State<AppState>, query: String) -> Result<Vec<MeddraLltEntry>, String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.search_meddra(&query, 20)
}

pub fn is_cache_entry_fresh(fetched_at: &str, max_age_days: i64) -> bool {
    match chrono::DateTime::parse_from_rfc3339(fetched_at) {
        Ok(dt) => chrono::Utc::now()
            .signed_duration_since(dt.with_timezone(&chrono::Utc))
            .num_days()
            <= max_age_days,
        Err(_) => false,
    }
}

#[tauri::command]
pub async fn fetch_literature_cmd(
    state: State<'_, AppState>,
    webview: Webview,
    drug_name: String,
    generic_en: Option<String>,
    partner: Option<String>,
    reaction_hint: Option<String>,
    progress: Option<JavaScriptChannelId>,
) -> Result<Vec<LiteratureItem>, String> {
    let progress = progress.map(|id| id.channel_on::<_, String>(webview));
    let mut items = fetch_live_literature(
        &drug_name,
        generic_en.as_deref(),
        partner.as_deref(),
        reaction_hint.as_deref(),
        |message| {
            if let Some(channel) = &progress {
                let _ = channel.send(message);
            }
        },
    )
    .await;
    let root = lock_workspace(&state)?;
    if let Ok(store) = AdrStorage::open(&root) {
        let cache_key = format!("label-v2:{drug_name}");
        let verified_item = items
            .iter()
            .find(|it| it.status.contains("실시간 확인됨") || it.status.contains("공신력"))
            .cloned();
        if let Some(first) = verified_item {
            let now = chrono::Utc::now().to_rfc3339();
            let _ = store.upsert_literature_cache(&cache_key, &first.url, &first.quote, &now);
        } else if let Ok(Some((cached_url, cached_quote, fetched_at))) = store.get_literature_cache(&cache_key) {
            if is_cache_entry_fresh(&fetched_at, 30) {
                let date_label = fetched_at.get(..10).unwrap_or(&fetched_at);
                items = vec![LiteratureItem {
                    drug: drug_name.clone(),
                    role: "1순위 · 로컬 캐시 근거".into(),
                    status: format!("캐시 조회 ({date_label})"),
                    quote: cached_quote,
                    source_label: format!("{drug_name} 상세 ↗"),
                    url: cached_url,
                }];
            }
        }
    }
    Ok(items)
}

#[tauri::command]
pub async fn detect_providers_cmd(config: LlmConfig) -> Vec<ProviderStatus> {
    detect_providers(&config).await
}

#[tauri::command]
pub async fn login_codex_cmd() -> Result<(), String> {
    crate::llm::login_codex().await
}

#[tauri::command]
pub fn save_secret_cmd(secret_name: String, value: String) -> Result<(), String> {
    validate_secret_name(&secret_name)?;
    store_secret(&secret_name, &value)
}

#[tauri::command]
pub fn has_secret_cmd(secret_name: String) -> Result<bool, String> {
    validate_secret_name(&secret_name)?;
    Ok(load_secret(&secret_name)?.is_some())
}

#[tauri::command]
pub fn register_llm_work_cmd(state: State<AppState>, id: String) -> Result<(), String> {
    if id.len() > 100 || id.is_empty() { return Err("잘못된 작업 ID입니다.".into()); }
    let mut jobs = state.llm_cancellations.lock().map_err(|e| e.to_string())?;
    if jobs.contains_key(&id) { return Err("이미 실행 중인 작업입니다.".into()); }
    jobs.insert(id, tokio::sync::watch::channel(false).0);
    Ok(())
}

#[tauri::command]
pub fn cancel_llm_work_cmd(state: State<AppState>, id: String) -> Result<(), String> {
    let jobs = state.llm_cancellations.lock().map_err(|e| e.to_string())?;
    if let Some(sender) = jobs.get(&id) { sender.send_replace(true); }
    Ok(())
}

#[tauri::command]
pub fn finish_llm_work_cmd(state: State<AppState>, id: String) -> Result<(), String> {
    state.llm_cancellations.lock().map_err(|e| e.to_string())?.remove(&id);
    Ok(())
}

#[tauri::command]
pub async fn send_llm_chat_cmd(
    state: State<'_, AppState>,
    webview: Webview,
    request: LlmChatRequest,
    work_id: Option<String>,
    progress: Option<JavaScriptChannelId>,
) -> Result<LlmChatResponse, String> {
    let progress = progress.map(|id| id.channel_on(webview));
    let Some(id) = work_id else { return send_llm_chat(request, progress).await; };
    let mut cancelled = state.llm_cancellations.lock().map_err(|e| e.to_string())?
        .get(&id).ok_or("작업이 종료되었습니다.")?.subscribe();
    if *cancelled.borrow() { return Err("사용자가 작업을 중단했습니다.".into()); }
    tokio::select! {
        biased;
        _ = cancelled.changed() => Err("사용자가 작업을 중단했습니다.".into()),
        result = send_llm_chat(request, progress) => result,
    }
}

#[tauri::command]
pub fn save_style_rules_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.save_style_rules_md(&content)
}

#[tauri::command]
pub fn read_style_rules_cmd(state: State<AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.read_style_rules_md()
}

#[tauri::command]
pub fn save_dictionary_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_dictionary_json(&content)
}

#[tauri::command]
pub fn read_dictionary_cmd(state: State<AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.read_dictionary_json()
}

#[tauri::command]
pub fn save_path_b_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_path_b_json(&content)
}

#[tauri::command]
pub fn read_path_b_cmd(state: State<AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.read_path_b_json()
}

#[tauri::command]
pub fn save_wiki_refs_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_wiki_refs_json(&content)
}

#[tauri::command]
pub fn read_wiki_refs_cmd(state: State<AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.read_wiki_refs_json()
}

#[tauri::command]
pub fn save_settings_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_settings_json(&content)
}

#[tauri::command]
pub fn read_settings_cmd(state: State<AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.read_settings_json()
}

#[tauri::command]
pub fn register_mcp_client_cmd(state: State<AppState>, client: String) -> Result<McpRegisterResult, String> {
    let root = lock_workspace(&state)?;
    let root = if root.is_absolute() { root } else {
        std::env::current_dir().map_err(|err| format!("현재 폴더를 확인할 수 없습니다: {err}"))?.join(root)
    };
    register_client_mcp(&client, &root)
}

#[cfg(test)]
mod tests {
    use super::{choose_workspace, is_cache_entry_fresh};

    #[test]
    fn preserves_legacy_workspace_when_documents_is_redirected() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("old").join("ADR_Workspace");
        let documents = root.path().join("redirected");
        assert_eq!(choose_workspace(legacy.clone(), Some(documents.clone())), documents.join("ADR_Workspace"));
        std::fs::create_dir_all(legacy.join(".adr-note")).unwrap();
        assert_eq!(choose_workspace(legacy.clone(), Some(documents)), legacy);
    }

    #[test]
    fn enforces_30_day_literature_cache_ttl() {
        let fresh = (chrono::Utc::now() - chrono::Duration::days(5)).to_rfc3339();
        let stale = (chrono::Utc::now() - chrono::Duration::days(45)).to_rfc3339();
        assert!(is_cache_entry_fresh(&fresh, 30));
        assert!(!is_cache_entry_fresh(&stale, 30));
        assert!(!is_cache_entry_fresh("not-a-timestamp", 30));
    }
}
