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
use std::sync::Mutex;
use tauri::State;

pub struct AppState {
    pub workspace_root: Mutex<PathBuf>,
}

fn default_workspace() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Documents")
        .join("ADR_Workspace")
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            workspace_root: Mutex::new(default_workspace()),
        }
    }
}

#[tauri::command]
pub fn get_workspace_path(state: State<AppState>) -> String {
    state.workspace_root.lock().unwrap().display().to_string()
}

#[tauri::command]
pub fn set_workspace_path(state: State<AppState>, path: String) -> Result<String, String> {
    let pb = PathBuf::from(path);
    AdrStorage::open(&pb)?;
    *state.workspace_root.lock().unwrap() = pb.clone();
    Ok(pb.display().to_string())
}

#[tauri::command]
pub fn load_cases_cmd(state: State<AppState>) -> Result<Vec<String>, String> {
    let root = state.workspace_root.lock().unwrap().clone();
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
    let root = state.workspace_root.lock().unwrap().clone();
    let store = AdrStorage::open(&root)?;
    store.save_case_json(&id, &title, &updated_at, &payload_json)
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
    let root = state.workspace_root.lock().unwrap().clone();
    let mut store = AdrStorage::open(&root)?;
    store.import_meddra_entries(&entries)
}

#[tauri::command]
pub fn search_meddra_cmd(state: State<AppState>, query: String) -> Result<Vec<MeddraLltEntry>, String> {
    let root = state.workspace_root.lock().unwrap().clone();
    let store = AdrStorage::open(&root)?;
    store.search_meddra(&query, 20)
}

#[tauri::command]
pub async fn fetch_literature_cmd(
    state: State<'_, AppState>,
    drug_name: String,
    generic_en: Option<String>,
) -> Result<Vec<LiteratureItem>, String> {
    let items = fetch_live_literature(&drug_name, generic_en.as_deref()).await;
    if let Some(first) = items.first() {
        let root = state.workspace_root.lock().unwrap().clone();
        if let Ok(store) = AdrStorage::open(&root) {
            let now = chrono::Utc::now().to_rfc3339();
            let _ = store.upsert_literature_cache(&drug_name, &first.url, &first.quote, &now);
        }
    }
    Ok(items)
}

#[tauri::command]
pub async fn detect_providers_cmd(config: LlmConfig) -> Vec<ProviderStatus> {
    detect_providers(&config).await
}

#[tauri::command]
pub fn save_secret_cmd(secret_name: String, value: String) -> Result<(), String> {
    store_secret(&secret_name, &value)
}

#[tauri::command]
pub fn has_secret_cmd(secret_name: String) -> Result<bool, String> {
    Ok(load_secret(&secret_name)?.is_some())
}

#[tauri::command]
pub async fn send_llm_chat_cmd(request: LlmChatRequest) -> Result<LlmChatResponse, String> {
    send_llm_chat(request).await
}

#[tauri::command]
pub fn save_style_rules_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = state.workspace_root.lock().unwrap().clone();
    let store = AdrStorage::open(&root)?;
    store.save_style_rules_md(&content)
}

#[tauri::command]
pub fn read_style_rules_cmd(state: State<AppState>) -> Result<String, String> {
    let root = state.workspace_root.lock().unwrap().clone();
    let store = AdrStorage::open(&root)?;
    store.read_style_rules_md()
}

#[tauri::command]
pub fn register_mcp_client_cmd(client: String) -> Result<McpRegisterResult, String> {
    register_client_mcp(&client)
}
