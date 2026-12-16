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

/// 기존 케이스 PHI 세션 토큰을 읽기 전용으로 반영해 마스킹 미리보기와 실제 전송 토큰을 일치시킨다.
#[tauri::command]
pub fn preview_phi_mask_cmd(
    state: State<AppState>,
    case_id: Option<String>,
    text: String,
    patient_names: Vec<String>,
    extra_terms: Vec<String>,
    structured_terms: Vec<crate::clinical::phi::StructuredPhiTerm>,
) -> crate::clinical::phi::PhiMaskResult {
    let names_ref: Vec<&str> = patient_names.iter().map(String::as_str).collect();
    let extra_ref: Vec<&str> = extra_terms.iter().map(String::as_str).collect();
    let trimmed_case = case_id.as_deref().map(str::trim).filter(|id| !id.is_empty());
    if let Some(case_id) = trimmed_case {
        if let Ok(store) = state.phi_sessions.lock() {
            return store.preview(case_id, &text, &names_ref, &extra_ref, &structured_terms);
        }
    }
    crate::clinical::phi::mask_phi_with_terms(&text, &names_ref, &extra_ref, &structured_terms)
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
