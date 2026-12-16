use crate::clinical::emr_index::{EmrIndexDocument, EmrSpanSearchHit};
use crate::commands::AppState;
use crate::storage::AdrStorage;
use std::path::PathBuf;
use tauri::State;

fn workspace_root(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    state
        .workspace_root
        .lock()
        .map(|guard| guard.clone())
        .map_err(|_| "워크스페이스 경로 잠금에 실패했습니다.".to_string())
}

#[tauri::command]
pub fn clear_phi_session_cmd(state: State<AppState>, case_id: String) -> Result<(), String> {
    state
        .phi_sessions
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&case_id);
    Ok(())
}

#[tauri::command]
pub fn index_emr_cmd(
    state: State<AppState>,
    case_id: String,
    raw_text: String,
    source_id: Option<String>,
    primary_dept: Option<String>,
    reference_date: Option<String>,
) -> Result<EmrIndexDocument, String> {
    let root = workspace_root(&state)?;
    let store = AdrStorage::open(&root)?;
    store.index_emr_document(
        &raw_text,
        &case_id,
        source_id.as_deref(),
        primary_dept.as_deref(),
        reference_date.as_deref(),
    )
}

#[tauri::command]
pub fn get_emr_index_cmd(
    state: State<AppState>,
    case_id: String,
) -> Result<Option<EmrIndexDocument>, String> {
    let root = workspace_root(&state)?;
    let store = AdrStorage::open(&root)?;
    store.load_emr_index(&case_id)
}

#[tauri::command]
pub fn search_emr_spans_cmd(
    state: State<AppState>,
    case_id: String,
    query: String,
    pool: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<EmrSpanSearchHit>, String> {
    let root = workspace_root(&state)?;
    let store = AdrStorage::open(&root)?;
    store.search_emr_spans(&case_id, &query, pool.as_deref(), limit.unwrap_or(30))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn update_emr_span_pool_cmd(
    state: State<AppState>,
    case_id: String,
    source_id: String,
    span_id: String,
    pool: String,
    reason_code: String,
    reason_label: String,
    promoted_by: Option<String>,
) -> Result<(), String> {
    let root = workspace_root(&state)?;
    let store = AdrStorage::open(&root)?;
    store.update_emr_span_pool(
        &case_id,
        &source_id,
        &span_id,
        &pool,
        &reason_code,
        &reason_label,
        promoted_by.as_deref().unwrap_or("user"),
    )
}
