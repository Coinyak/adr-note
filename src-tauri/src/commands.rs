use crate::clinical::causality::{
    evaluate_causality, CausalityEvaluation, ClinicalFacts, ExistingLockedItems,
};
use crate::clinical::kops::{detect_forbidden_abbrs, KopsWarning};
use crate::clinical::meddra::{parse_meddra_llt_asc, MeddraLltEntry};
use crate::lit::{
    audit_citations, check_mfds_apis, fetch_live_literature, CitationAuditItem, LiteratureItem,
    MfdsApiCheckItem,
};
use crate::llm::{
    detect_providers_with_options, load_secret, send_llm_chat_with_session,
    store_secret, LlmChatRequest, LlmChatResponse, LlmConfig, ProviderStatus,
};
use crate::mcp::{register_client_mcp, McpRegisterResult};
use crate::storage::{AdrStorage, MeddraStatus};
use std::path::PathBuf;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{ipc::JavaScriptChannelId, State, Webview};

pub struct AppState {
    pub workspace_root: Mutex<PathBuf>,
    pub llm_cancellations: Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>,
    pub phi_sessions: Mutex<HashMap<String, std::sync::Arc<std::sync::Mutex<crate::clinical::phi_session::CasePhiSession>>>>,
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
        let workspace = default_workspace();
        crate::lit::drug_dict::set_workspace_root(&workspace);
        Self {
            workspace_root: Mutex::new(workspace),
            llm_cancellations: Mutex::new(HashMap::new()),
            phi_sessions: Mutex::new(HashMap::new()),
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
    crate::lit::drug_dict::set_workspace_root(&pb);
    Ok(pb.display().to_string())
}

#[tauri::command]
pub async fn load_cases_cmd(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::open(&root)?.list_cases_json())
        .await
        .map_err(|e| e.to_string())?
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
    store.delete_case(&id)?;
    state.phi_sessions.lock().map(|mut map| { map.remove(&id); }).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn evaluate_causality_cmd(
    facts: ClinicalFacts,
    policy: String,
    existing_locked: Option<ExistingLockedItems>,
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

#[tauri::command]
pub async fn get_meddra_status_cmd(state: State<'_, AppState>) -> Result<MeddraStatus, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::open(&root)?.get_meddra_status())
        .await
        .map_err(|e| e.to_string())?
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

pub const LITERATURE_CACHE_VERSION: &str = "label-v4";

pub fn literature_cache_scope(mfds_enabled: bool) -> &'static str {
    if mfds_enabled {
        "mfds-v08"
    } else {
        "nomfds"
    }
}

pub fn build_label_cache_key(
    drug_name: &str,
    reaction_hint: Option<&str>,
    mfds_enabled: bool,
) -> String {
    let drug = drug_name.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let hint = reaction_hint
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase())
        .unwrap_or_default();
    let scope = literature_cache_scope(mfds_enabled);
    if hint.is_empty() {
        format!("{LITERATURE_CACHE_VERSION}:{scope}:{drug}")
    } else {
        format!("{LITERATURE_CACHE_VERSION}:{scope}:{drug}:{hint}")
    }
}

pub fn is_verified_label_item(item: &LiteratureItem) -> bool {
    !item.role.contains("DUR")
        && (item.role.contains("1순위") || item.role.contains("2순위"))
        && (item.status.contains("실시간 확인됨") || item.status.contains("공신력"))
}

/// 캐시된 허가사항 라벨을 적용할 때 실시간 조회된 PubMed 문헌(`3순위`)은 유지하고
/// 본문 미추출 링크 폴백만 대체한다.
pub fn merge_cached_label_with_live(
    items: Vec<LiteratureItem>,
    cached_label: LiteratureItem,
) -> Vec<LiteratureItem> {
    let pubmed_items: Vec<LiteratureItem> = items
        .into_iter()
        .filter(|it| it.role.contains("3순위") || it.status.contains("학술 문헌"))
        .collect();
    let mut merged = vec![cached_label];
    merged.extend(pubmed_items);
    merged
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
    let data_go_kr_key = load_secret("data_go_kr_api_key").ok().flatten();
    let mfds_enabled = data_go_kr_key.is_some();
    let mut items = fetch_live_literature(
        &drug_name,
        generic_en.as_deref(),
        partner.as_deref(),
        reaction_hint.as_deref(),
        data_go_kr_key.as_deref(),
        |message| {
            if let Some(channel) = &progress {
                let _ = channel.send(message);
            }
        },
    )
    .await;
    let root = lock_workspace(&state)?;
    if let Ok(store) = AdrStorage::open(&root) {
        let base_key = build_label_cache_key(&drug_name, None, mfds_enabled);
        let scoped_key = build_label_cache_key(&drug_name, reaction_hint.as_deref(), mfds_enabled);
        let verified_item = items.iter().find(|it| is_verified_label_item(it)).cloned();
        if let Some(first) = verified_item {
            let now = chrono::Utc::now().to_rfc3339();
            let write_key = if first.role.contains("2순위") {
                &scoped_key
            } else {
                &base_key
            };
            let _ = store.upsert_literature_cache(write_key, &first.url, &first.quote, &now);
        } else {
            let mut lookup_keys = Vec::new();
            if scoped_key != base_key {
                lookup_keys.push(scoped_key.as_str());
            }
            lookup_keys.push(base_key.as_str());
            for key in lookup_keys {
                if let Ok(Some((cached_url, cached_quote, fetched_at))) = store.get_literature_cache(key) {
                    if is_cache_entry_fresh(&fetched_at, 30) {
                        let date_label = fetched_at.get(..10).unwrap_or(&fetched_at);
                        let cached_item = LiteratureItem {
                            drug: drug_name.clone(),
                            role: "1순위 · 로컬 캐시 근거".into(),
                            status: format!("캐시 조회 ({date_label})"),
                            quote: cached_quote,
                            source_label: format!("{drug_name} 상세 ↗"),
                            url: cached_url,
                        };
                        items = merge_cached_label_with_live(items, cached_item);
                        break;
                    }
                }
            }
        }
    }
    Ok(items)
}

#[tauri::command]
pub async fn audit_citations_cmd(
    text: String,
    expected_terms: Vec<String>,
) -> Result<Vec<CitationAuditItem>, String> {
    Ok(audit_citations(&text, &expected_terms).await)
}

#[tauri::command]
pub fn preview_phi_mask_cmd(
    text: String,
    patient_names: Vec<String>,
    extra_terms: Vec<String>,
    structured_terms: Vec<crate::clinical::phi::StructuredPhiTerm>,
) -> crate::clinical::phi::PhiMaskResult {
    let names_ref: Vec<&str> = patient_names.iter().map(String::as_str).collect();
    let extra_ref: Vec<&str> = extra_terms.iter().map(String::as_str).collect();
    crate::clinical::phi::mask_phi_with_terms(&text, &names_ref, &extra_ref, &structured_terms)
}

#[tauri::command]
pub async fn detect_providers_cmd(config: LlmConfig, probe_cli_models: Option<bool>) -> Vec<ProviderStatus> {
    detect_providers_with_options(&config, probe_cli_models.unwrap_or(true)).await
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
pub async fn check_mfds_apis_cmd() -> Result<Vec<MfdsApiCheckItem>, String> {
    Ok(check_mfds_apis().await)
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
    let phi_session = request.case_id.as_deref().filter(|id| !id.trim().is_empty()).map(|case_id| {
        let mut sessions = state.phi_sessions.lock().unwrap_or_else(|e| e.into_inner());
        std::sync::Arc::clone(sessions.entry(case_id.to_string()).or_insert_with(|| {
            std::sync::Arc::new(std::sync::Mutex::new(crate::clinical::phi_session::CasePhiSession::new(case_id)))
        }))
    });
    let Some(id) = work_id else { return send_llm_chat_with_session(request, progress, phi_session).await; };
    let mut cancelled = state.llm_cancellations.lock().map_err(|e| e.to_string())?
        .get(&id).ok_or("작업이 종료되었습니다.")?.subscribe();
    if *cancelled.borrow() { return Err("사용자가 작업을 중단했습니다.".into()); }
    tokio::select! {
        biased;
        _ = cancelled.changed() => Err("사용자가 작업을 중단했습니다.".into()),
        result = send_llm_chat_with_session(request, progress, phi_session) => result,
    }
}

#[tauri::command]
pub fn save_style_rules_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    let store = AdrStorage::open(&root)?;
    store.save_style_rules_md(&content)
}

#[tauri::command]
pub async fn read_style_rules_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::read_style_rules_md_at(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn save_dictionary_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_dictionary_json(&content)
}

#[tauri::command]
pub async fn read_dictionary_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::read_dictionary_json_at(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn save_path_b_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_path_b_json(&content)
}

#[tauri::command]
pub async fn read_path_b_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::read_path_b_json_at(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn save_wiki_refs_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_wiki_refs_json(&content)
}

#[tauri::command]
pub async fn read_wiki_refs_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::read_wiki_refs_json_at(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn save_settings_cmd(state: State<AppState>, content: String) -> Result<(), String> {
    let root = lock_workspace(&state)?;
    AdrStorage::open(&root)?.save_settings_json(&content)
}

#[tauri::command]
pub async fn read_settings_cmd(state: State<'_, AppState>) -> Result<String, String> {
    let root = lock_workspace(&state)?;
    tauri::async_runtime::spawn_blocking(move || AdrStorage::read_settings_json_at(&root))
        .await
        .map_err(|e| e.to_string())?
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
    use super::{
        build_label_cache_key, choose_workspace, is_cache_entry_fresh,
        is_verified_label_item, literature_cache_scope, merge_cached_label_with_live,
    };
    use crate::lit::LiteratureItem;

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

    #[test]
    fn separates_reaction_scoped_cache_keys_and_preserves_live_pubmed_items() {
        assert_eq!(
            build_label_cache_key("Daratumumab", Some("주입관련반응"), true),
            "label-v4:mfds-v08:daratumumab:주입관련반응"
        );
        assert_ne!(
            build_label_cache_key("Daratumumab", Some("주입관련반응"), true),
            build_label_cache_key("Daratumumab", Some("간독성"), true)
        );
        assert_eq!(
            build_label_cache_key("Daratumumab", None, false),
            "label-v4:nomfds:daratumumab"
        );
        assert_ne!(
            build_label_cache_key("Daratumumab", None, true),
            build_label_cache_key("Daratumumab", None, false)
        );
        assert_eq!(literature_cache_scope(true), "mfds-v08");
        assert_eq!(literature_cache_scope(false), "nomfds");

        let pubmed_item = LiteratureItem {
            drug: "daratumumab (PubMed)".into(),
            role: "3순위 · PubMed (NCBI)".into(),
            status: "학술 문헌".into(),
            quote: "Synthetic paper (Blood, 2024)".into(),
            source_label: "PubMed 12345678 ↗".into(),
            url: "https://pubmed.ncbi.nlm.nih.gov/12345678/".into(),
        };
        assert!(!is_verified_label_item(&pubmed_item));

        let nav_fallback = LiteratureItem {
            drug: "다잘렉스주".into(),
            role: "1순위 · 약학정보원 / 식약처".into(),
            status: "직접 링크 연결됨".into(),
            quote: "링크 안내".into(),
            source_label: "다잘렉스주 ↗".into(),
            url: "https://www.health.kr/drug/2017110300001".into(),
        };
        let cached_label = LiteratureItem {
            drug: "다잘렉스주".into(),
            role: "1순위 · 로컬 캐시 근거".into(),
            status: "캐시 조회 (2026-11-30)".into(),
            quote: "캐시된 허가사항".into(),
            source_label: "다잘렉스주 상세 ↗".into(),
            url: "https://www.health.kr/drug/2017110300001".into(),
        };
        let merged = merge_cached_label_with_live(vec![nav_fallback, pubmed_item], cached_label);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].role, "1순위 · 로컬 캐시 근거");
        assert_eq!(merged[1].role, "3순위 · PubMed (NCBI)");
    }

    #[test]
    fn excludes_dur_warnings_from_verified_label_cache() {
        let dur_item = LiteratureItem {
            drug: "심바로드정20밀리그램".into(),
            role: "1순위 · 식약처 DUR 안전정보".into(),
            status: "실시간 확인됨 ✓".into(),
            quote: "[병용금기] 심바로드정20밀리그램 + 이트라코나졸: 병용금기".into(),
            source_label: "식약처 DUR · 병용금기 ↗".into(),
            url: "https://nedrug.mfds.go.kr/searchDrug?itemName=심바로드정".into(),
        };
        assert!(!is_verified_label_item(&dur_item));

        let mfds_label = LiteratureItem {
            drug: "심바로드정20밀리그램".into(),
            role: "1순위 · 식약처 공공데이터 API".into(),
            status: "실시간 확인됨 ✓".into(),
            quote: "근육병증 주의".into(),
            source_label: "의약품안전나라 · 심바로드정20밀리그램 ↗".into(),
            url: "https://nedrug.mfds.go.kr/searchDrug?itemName=심바로드정".into(),
        };
        assert!(is_verified_label_item(&mfds_label));
    }
}
