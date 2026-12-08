/// A proofreading request needs the supplied report, not a coding agent's tools.
/// Keep the user's authentication and model configuration, but prevent the
/// subprocess from searching the web, reading workspace files or starting MCPs.
pub(crate) fn configure(args: &mut Vec<String>, effort: &str, mcp_names: &[String]) -> Result<(), &'static str> {
    if mcp_names.iter().any(|name| name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')) {
        return Err("Codex 도구 설정을 안전하게 비활성화할 수 없습니다.");
    }
    // shell_tool·unified_exec은 모든 Codex 호출의 기본 인자에서 이미 비활성화한다.
    let mut options = vec![
        "--ephemeral",
        "--disable", "apps", "--disable", "plugins", "--disable", "code_mode_host",
        "-c", "web_search=\"disabled\"",
    ].into_iter().map(String::from).collect::<Vec<_>>();
    for name in mcp_names {
        options.extend(["-c".into(), format!("mcp_servers.{name}.enabled=false")]);
    }
    if !matches!(effort.trim(), "low" | "medium" | "high") {
        options.extend(["-c".into(), "model_reasoning_effort=medium".into()]);
    }
    let index = args.iter().position(|arg| arg == "--").unwrap_or(args.len());
    args.splice(index..index, options);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::configure;

    #[test]
    fn defaults_to_medium_and_preserves_prompt_position() {
        let mut args = vec!["exec".into(), "--".into(), "합성 입력".into()];
        configure(&mut args, "auto", &["node_repl".into()]).unwrap();
        assert!(args.windows(2).any(|w| w == ["-c", "model_reasoning_effort=medium"]));
        assert!(args.windows(2).any(|w| w == ["-c", "web_search=\"disabled\""]));
        assert!(args.windows(2).any(|w| w == ["-c", "mcp_servers.node_repl.enabled=false"]));
        assert!(args.windows(2).any(|w| w == ["--", "합성 입력"]));
    }

    #[test]
    fn respects_explicit_reasoning_effort() {
        let mut args = vec!["exec".into(), "-c".into(), "model_reasoning_effort=high".into(), "--".into(), "-".into()];
        configure(&mut args, "high", &[]).unwrap();
        assert_eq!(args.iter().filter(|v| v.starts_with("model_reasoning_effort=")).count(), 1);
        assert!(args.iter().any(|v| v == "model_reasoning_effort=high"));
    }

    #[test]
    fn rejects_unsafe_server_names_without_modifying_arguments() {
        let mut args = vec!["exec".into(), "--".into(), "-".into()];
        let original = args.clone();
        assert!(configure(&mut args, "auto", &["bad.name".into()]).is_err());
        assert_eq!(args, original);
    }
}
