/// Antigravity CLI(`agy`)는 모델 ID에 추론 티어 접미사가 있으면 `--effort`와 충돌하므로
/// 접미사를 요청 단계의 강도로 바꾸거나, 대상 티어가 확인된 경우에만 교체한다.
pub(crate) fn build_antigravity_args(
    model: &str,
    reasoning_effort: &str,
    allow_workspace_image_read: bool,
) -> Vec<String> {
    build_antigravity_args_with_available(model, reasoning_effort, allow_workspace_image_read, &[])
}

pub(crate) fn build_antigravity_args_with_available(
    model: &str,
    reasoning_effort: &str,
    allow_workspace_image_read: bool,
    available_models: &[String],
) -> Vec<String> {
    let raw_model = model.trim();
    let effort = reasoning_effort.trim();
    let m = antigravity_tier_model(raw_model, effort, available_models);
    let settings = if allow_workspace_image_read {
        ANTIGRAVITY_IMAGE_LOCKDOWN_SETTINGS
    } else {
        ANTIGRAVITY_LOCKDOWN_SETTINGS
    };
    let mut args = vec![
        "--input-format".into(),
        "stream-json".into(),
        "--output-format".into(),
        "stream-json".into(),
        "--disable-slash-commands".into(),
        "--sandbox".into(),
    ];
    if allow_workspace_image_read {
        args.push("--mode".into());
        args.push("accept-edits".into());
    }
    args.push("--settings".into());
    args.push(settings.into());
    if !m.is_empty() {
        args.push("--model".into());
        args.push(m.clone());
    }
    if !antigravity_model_has_effort_suffix(raw_model)
        && !raw_model.is_empty()
        && matches!(effort, "low" | "medium" | "high")
        && antigravity_model_supports_effort(raw_model, available_models)
    {
        args.push("--effort".into());
        args.push(effort.into());
    }
    args
}

/// `--effort`를 지원하지 않는 모델(모델 ID가 비어 있거나 Gemini 3~5 계열 밖의 모델)에
/// 플래그를 보내 CLI 인자 오류가 나지 않도록 방어한다. 접미사 티어가 감지된 모델은
/// 호출부에서 `--effort`를 이미 생략하므로 여기서는 본체 계열과 확인된 티어 형제만 본다.
pub(crate) fn antigravity_model_supports_effort(model: &str, available_models: &[String]) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if lower.starts_with("gemini-3")
        || lower.starts_with("gemini-4")
        || lower.starts_with("gemini-5")
    {
        return true;
    }
    available_models.iter().any(|candidate| {
        let candidate = candidate.trim().to_ascii_lowercase();
        ["-low", "-medium", "-high", "-xhigh", "-max"]
            .into_iter()
            .any(|suffix| candidate == format!("{lower}{suffix}"))
    })
}

/// 접미사가 있는 Antigravity 모델 ID를 요청된 추론 강도에 맞춰 바꾼다.
/// `available_models`에 대상 티어 모델이 없으면 원본 모델을 유지한다.
pub(crate) fn antigravity_tier_model(
    model: &str,
    effort: &str,
    available_models: &[String],
) -> String {
    let m = model.trim();
    let Some(suffix) = antigravity_effort_suffix(m) else {
        return m.to_string();
    };
    let requested = match effort.trim() {
        effort @ ("low" | "medium" | "high") => effort,
        _ => return m.to_string(),
    };
    if suffix.trim_start_matches('-') == requested {
        return m.to_string();
    }
    let candidate = format!("{}-{requested}", &m[..m.len() - suffix.len()]);
    let candidate_available = !available_models.is_empty()
        && available_models
            .iter()
            .any(|item| item.trim().eq_ignore_ascii_case(&candidate));
    if candidate_available {
        candidate
    } else {
        m.to_string()
    }
}

pub(crate) fn antigravity_effort_suffix(model: &str) -> Option<&'static str> {
    let lower = model.trim().to_ascii_lowercase();
    ["-low", "-medium", "-high", "-xhigh", "-max"]
        .into_iter()
        .find(|suffix| lower.ends_with(suffix))
}

pub(crate) const ANTIGRAVITY_LOCKDOWN_SETTINGS: &str = r#"{"toolPermission":"request-review","enableTerminalSandbox":true,"permissions":{"deny":["read_file(*)","write_file(*)","view_file(*)","list_dir(*)","find_by_name(*)","grep_search(*)","write_to_file(*)","replace_file_content(*)","multi_replace_file_content(*)","sed_file(*)","notebook_edit(*)","notebook_execution(*)","command(*)","run_command(*)","send_command_input(*)","mcp(*)","call_mcp_tool(*)","list_resources(*)","read_resource(*)","read_url(*)","execute_url(*)","read_url_content(*)","open_browser_url(*)","read_browser_page(*)","search_web(*)","web_search(*)","google_search(*)","web_fetch(*)","fetch_url(*)","browser(*)","invoke_subagent(*)","define_subagent(*)","run_workflow(*)","schedule(*)","generate_image(*)"]}}"#;

pub(crate) const ANTIGRAVITY_IMAGE_LOCKDOWN_SETTINGS: &str = r#"{"toolPermission":"request-review","enableTerminalSandbox":true,"allowNonWorkspaceAccess":false,"permissions":{"deny":["write_file(*)","view_file(*)","list_dir(*)","find_by_name(*)","grep_search(*)","write_to_file(*)","replace_file_content(*)","multi_replace_file_content(*)","sed_file(*)","notebook_edit(*)","notebook_execution(*)","command(*)","run_command(*)","send_command_input(*)","mcp(*)","call_mcp_tool(*)","list_resources(*)","read_resource(*)","read_url(*)","execute_url(*)","read_url_content(*)","open_browser_url(*)","read_browser_page(*)","search_web(*)","web_search(*)","google_search(*)","web_fetch(*)","fetch_url(*)","browser(*)","invoke_subagent(*)","define_subagent(*)","run_workflow(*)","schedule(*)","generate_image(*)"]}}"#;

fn antigravity_model_has_effort_suffix(model: &str) -> bool {
    let lower = model.trim().to_ascii_lowercase();
    ["-low", "-medium", "-high", "-xhigh", "-max"]
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

#[cfg(test)]
mod tests {
    use super::antigravity_model_supports_effort;

    #[test]
    fn skips_effort_for_unsupported_antigravity_models() {
        assert!(antigravity_model_supports_effort("gemini-4-hydrogen", &[]));
        assert!(antigravity_model_supports_effort("gemini-3-pro", &[]));
        assert!(!antigravity_model_supports_effort("gpt-oss-120b", &[]));
        assert!(!antigravity_model_supports_effort("", &[]));
        assert!(antigravity_model_supports_effort(
            "custom-model",
            &["custom-model-low".to_string()],
        ));
    }
}
