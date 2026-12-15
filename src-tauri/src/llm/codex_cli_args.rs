pub(super) fn build_codex_cli_args(model: &str, effort: &str, prompt: &str) -> Vec<String> {
    let mut args = vec![
        "exec".into(),
        "--ephemeral".into(),
        "--sandbox".into(),
        "read-only".into(),
        "--skip-git-repo-check".into(),
        // 보고서 검토·채팅에는 셸·통합 실행·플러그인·앱·코드모드 호스트가 필요 없다.
        // Windows에서 하위 콘솔 창이 뜨는 경로를 막기 위해 모든 호출에서 끈다.
        "--disable".into(),
        "shell_tool".into(),
        "--disable".into(),
        "unified_exec".into(),
        "--disable".into(),
        "apps".into(),
        "--disable".into(),
        "plugins".into(),
        "--disable".into(),
        "code_mode_host".into(),
    ];
    if !model.is_empty() {
        args.push("-m".into());
        args.push(model.into());
    }
    if matches!(effort, "low" | "medium" | "high") {
        args.push("-c".into());
        args.push(format!("model_reasoning_effort={effort}"));
    }
    args.push("--".into());
    args.push(prompt.into());
    args
}
