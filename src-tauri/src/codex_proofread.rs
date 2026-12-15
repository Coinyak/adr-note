fn valid_mcp_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}

/// Parses `[mcp_servers.<name>]` table headers from Codex `config.toml` without spawning a subprocess.
pub(crate) fn parse_codex_config_mcp_names(toml_text: &str) -> Vec<String> {
    let mut names = Vec::new();
    for raw_line in toml_text.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        let Some(inner) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) else {
            continue;
        };
        let Some(rest) = inner.trim().strip_prefix("mcp_servers.") else {
            continue;
        };
        let trimmed_rest = rest.trim();
        let name = if let Some(after_quote) = trimmed_rest.strip_prefix('"') {
            after_quote.split('"').next().unwrap_or("").trim()
        } else if let Some(after_quote) = trimmed_rest.strip_prefix('\'') {
            after_quote.split('\'').next().unwrap_or("").trim()
        } else {
            trimmed_rest.split('.').next().unwrap_or("").trim()
        };
        if valid_mcp_name(name) && !names.iter().any(|existing| existing == name) {
            names.push(name.to_string());
        }
    }
    names
}

pub(crate) fn configured_codex_mcp_server_names() -> Vec<String> {
    let config_path = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|h| h.join(".codex")))
        .map(|dir| dir.join("config.toml"));
    let Some(path) = config_path else {
        return Vec::new();
    };
    std::fs::read_to_string(path)
        .map(|raw| parse_codex_config_mcp_names(&raw))
        .unwrap_or_default()
}

pub(crate) fn disable_configured_mcp_servers(
    args: &mut Vec<String>,
    mcp_names: &[String],
) -> Result<(), &'static str> {
    if mcp_names.iter().any(|name| !valid_mcp_name(name)) {
        return Err("Codex 도구 설정을 안전하게 비활성화할 수 없습니다.");
    }
    let mut options = Vec::new();
    for name in mcp_names {
        let setting = format!("mcp_servers.{name}.enabled=false");
        if !args.iter().any(|arg| arg == &setting) && !options.iter().any(|arg| arg == &setting) {
            options.extend(["-c".into(), setting]);
        }
    }
    if options.is_empty() {
        return Ok(());
    }
    let index = args.iter().position(|arg| arg == "--").unwrap_or(args.len());
    args.splice(index..index, options);
    Ok(())
}

/// A proofreading request needs the supplied report, not a coding agent's tools.
/// Keep the user's authentication and model configuration, but prevent the
/// subprocess from searching the web, reading workspace files or starting MCPs.
pub(crate) fn configure(args: &mut Vec<String>, effort: &str, mcp_names: &[String]) -> Result<(), &'static str> {
    if mcp_names.iter().any(|name| !valid_mcp_name(name)) {
        return Err("Codex 도구 설정을 안전하게 비활성화할 수 없습니다.");
    }
    // shell_tool·unified_exec·apps·plugins·code_mode_host·ephemeral은 기본 인자에서도 꺼지지만
    // 단위 테스트나 단독 호출에서도 누락되지 않도록 없으면 보충한다.
    let mut options = Vec::new();
    if !args.iter().any(|arg| arg == "--ephemeral") {
        options.push("--ephemeral".to_string());
    }
    for flag in ["apps", "plugins", "code_mode_host"] {
        if !args.windows(2).any(|w| w == ["--disable", flag]) {
            options.push("--disable".to_string());
            options.push(flag.to_string());
        }
    }
    if !args.iter().any(|arg| arg == "web_search=\"disabled\"") {
        options.extend(["-c".into(), "web_search=\"disabled\"".into()]);
    }
    if !matches!(effort.trim(), "low" | "medium" | "high") {
        options.extend(["-c".into(), "model_reasoning_effort=medium".into()]);
    }
    let index = args.iter().position(|arg| arg == "--").unwrap_or(args.len());
    args.splice(index..index, options);
    disable_configured_mcp_servers(args, mcp_names)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{configure, disable_configured_mcp_servers, parse_codex_config_mcp_names};

    #[test]
    fn parses_configured_mcp_server_names_without_spawning_cli() {
        let toml = r#"
# [mcp_servers.commented_out]
[mcp_servers.filesystem]
command = "npx"

[mcp_servers.github-mcp.env]
TOKEN = "x"

[mcp_servers."bad.name"]
command = "ignored"
"#;
        assert_eq!(parse_codex_config_mcp_names(toml), vec!["filesystem", "github-mcp"]);
    }

    #[test]
    fn disable_configured_mcp_servers_avoids_duplicates_and_keeps_terminator() {
        let mut args = vec!["exec".into(), "--".into(), "-".into()];
        disable_configured_mcp_servers(&mut args, &["node_repl".into(), "node_repl".into()]).unwrap();
        assert_eq!(
            args.iter().filter(|a| *a == "mcp_servers.node_repl.enabled=false").count(),
            1
        );
        assert_eq!(args.windows(2).last().unwrap(), ["--", "-"]);
    }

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
