mod app_update;
pub mod clinical;
pub mod commands;
mod emr_commands;
pub mod lit;
pub mod llm;
pub mod mcp;
mod managed_codex;
mod background_process;
mod codex_proofread;
pub mod storage;

use commands::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .setup(|app| {
            managed_codex::set_app_handle(app.handle().clone());
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                if let Some(win) = app_handle.get_webview_window("main") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                }
            });
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            app_update::save_update_token_cmd,
            app_update::check_app_update_cmd,
            app_update::install_app_update_cmd,
            commands::get_workspace_path,
            commands::set_workspace_path,
            commands::load_cases_cmd,
            commands::save_case_cmd,
            commands::delete_case_cmd,
            commands::evaluate_causality_cmd,
            commands::detect_kops_cmd,
            commands::import_meddra_file_cmd,
            commands::import_meddra_text_cmd,
            commands::search_meddra_cmd,
            commands::get_meddra_status_cmd,
            commands::fetch_literature_cmd,
            commands::audit_citations_cmd,
            emr_commands::preview_phi_mask_cmd,
            commands::detect_providers_cmd,
            commands::login_codex_cmd,
            commands::save_secret_cmd,
            commands::has_secret_cmd,
            commands::check_mfds_apis_cmd,
            commands::send_llm_chat_cmd,
            commands::register_llm_work_cmd,
            commands::cancel_llm_work_cmd,
            commands::finish_llm_work_cmd,
            commands::save_style_rules_cmd,
            commands::read_style_rules_cmd,
            commands::save_dictionary_cmd,
            commands::read_dictionary_cmd,
            commands::save_path_b_cmd,
            commands::read_path_b_cmd,
            commands::save_wiki_refs_cmd,
            commands::read_wiki_refs_cmd,
            commands::save_settings_cmd,
            commands::read_settings_cmd,
            commands::register_mcp_client_cmd,
            emr_commands::clear_phi_session_cmd,
            emr_commands::index_emr_cmd,
            emr_commands::get_emr_index_cmd,
            emr_commands::search_emr_spans_cmd,
            emr_commands::update_emr_span_pool_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
