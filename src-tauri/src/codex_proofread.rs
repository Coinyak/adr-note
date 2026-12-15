/// MCP 서버 이름은 인용된 점·슬래시 포함 이름(`"my.server"`, `"org/tool"`)도 허용한다.
fn valid_mcp_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '/'))
}

#[derive(Clone, Copy, PartialEq)]
enum MultilineDelim {
    Basic,
    Literal,
}

/// TOML 다중 행 문자열(`"""`, `'''`)과 주석을 고려해 비문자열 구간을 추출한다.
fn strip_toml_comments_and_multiline(line: &str, multiline: &mut Option<MultilineDelim>) -> String {
    let mut out = String::new();
    let chars: Vec<(usize, char)> = line.char_indices().collect();
    let mut i = 0usize;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    while i < chars.len() {
        let (byte_idx, ch) = chars[i];
        let rest = &line[byte_idx..];
        if let Some(kind) = *multiline {
            match kind {
                MultilineDelim::Basic => {
                    if ch == '\\' {
                        i += 2;
                        continue;
                    }
                    if rest.starts_with(r#"""""#) {
                        *multiline = None;
                        out.push('"');
                        i += 3;
                        continue;
                    }
                }
                MultilineDelim::Literal => {
                    if rest.starts_with("'''") {
                        *multiline = None;
                        out.push('\'');
                        i += 3;
                        continue;
                    }
                }
            }
            i += 1;
            continue;
        }
        if escaped {
            out.push(ch);
            escaped = false;
            i += 1;
            continue;
        }
        match quote {
            Some('"') if ch == '\\' => {
                out.push(ch);
                escaped = true;
            }
            Some(q) if ch == q => {
                quote = None;
                out.push(ch);
            }
            Some(_) => out.push(ch),
            None => {
                if rest.starts_with(r#"""""#) {
                    *multiline = Some(MultilineDelim::Basic);
                    out.push('"');
                    i += 3;
                    continue;
                }
                if rest.starts_with("'''") {
                    *multiline = Some(MultilineDelim::Literal);
                    out.push('\'');
                    i += 3;
                    continue;
                }
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                    out.push(ch);
                } else if ch == '#' {
                    break;
                } else {
                    out.push(ch);
                }
            }
        }
        i += 1;
    }
    out
}

/// 점으로 구분된 TOML 키를 인용 구간을 보존해 나눈다. `mcp_servers."my.server".env` → [mcp_servers, my.server, env]
fn parse_key_segments(key: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in key.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        match quote {
            Some('"') if ch == '\\' => {
                current.push(ch);
                escaped = true;
            }
            Some(q) if ch == q => quote = None,
            Some(_) => current.push(ch),
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch == '.' => {
                segments.push(current.trim().to_string());
                current.clear();
            }
            None => current.push(ch),
        }
    }
    segments.push(current.trim().to_string());
    segments
}

/// `mcp_servers = { name = { ... }, "dotted.name" = { ... } }`의 첫 단계 키를 읽는다.
fn parse_inline_table_keys(value: &str) -> Vec<String> {
    let Some(start) = value.find('{') else {
        return Vec::new();
    };
    let mut keys = Vec::new();
    let mut depth = 0usize;
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let mut current = String::new();
    let mut in_key = true;
    for ch in value[start..].chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        match quote {
            Some('"') if ch == '\\' => {
                current.push(ch);
                escaped = true;
            }
            Some(q) if ch == q => {
                quote = None;
                current.push(ch);
            }
            Some(_) => current.push(ch),
            None if ch == '"' || ch == '\'' => {
                quote = Some(ch);
                current.push(ch);
            }
            None if ch == '{' || ch == '[' => {
                depth += 1;
                if depth > 1 && in_key {
                    in_key = false;
                }
            }
            None if ch == '}' || ch == ']' => {
                if depth == 1 {
                    if !current.trim().is_empty() && in_key {
                        keys.push(current.trim().to_string());
                    }
                    break;
                }
                depth = depth.saturating_sub(1);
            }
            None if depth == 1 && in_key && ch == '=' => {
                keys.push(current.trim().to_string());
                current.clear();
                in_key = false;
            }
            None if depth == 1 && !in_key && ch == ',' => {
                in_key = true;
                current.clear();
            }
            None if depth >= 1 && in_key => current.push(ch),
            _ => {}
        }
    }
    keys.into_iter()
        .map(|key| {
            let segments = parse_key_segments(&key);
            segments.first().cloned().unwrap_or(key)
        })
        .filter(|key| !key.is_empty())
        .collect()
}

#[derive(PartialEq)]
enum TomlSection {
    Other,
    McpServers,
    McpServer(String),
}

/// Codex `config.toml`에서 MCP 서버 이름을 읽는다. `codex mcp list` 서브프로세스를
/// 띄우지 않아 구버전 CLI의 `--disable` 플래그 지원 여부와 무관하게 동작한다.
/// BOM, 인용된 점 포함 이름, `[mcp_servers]`·루트 인라인 테이블을 모두 처리한다.
pub(crate) fn parse_codex_config_mcp_names(toml_text: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut section = TomlSection::Other;
    let mut multiline = None;
    let mut push = |name: String| {
        if !name.is_empty() && !names.iter().any(|existing| existing == &name) {
            names.push(name);
        }
    };
    for raw_line in toml_text.strip_prefix('\u{feff}').unwrap_or(toml_text).lines() {
        let stripped = strip_toml_comments_and_multiline(raw_line, &mut multiline);
        let line = stripped.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("[[") {
            section = TomlSection::Other;
            continue;
        }
        if let Some(inner) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            let segments = parse_key_segments(inner.trim());
            if segments.first().map(String::as_str) != Some("mcp_servers") {
                section = TomlSection::Other;
            } else if let Some(name) = segments.get(1).filter(|name| !name.is_empty()) {
                push(name.clone());
                section = TomlSection::McpServer(name.clone());
            } else {
                section = TomlSection::McpServers;
            }
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        let segments = parse_key_segments(key.trim());
        match &section {
            TomlSection::McpServers => {
                if value.starts_with('{') || value.starts_with('"') || value.starts_with('\'') {
                    if let Some(name) = segments.first() {
                        push(name.clone());
                    }
                }
            }
            TomlSection::McpServer(_) => {}
            TomlSection::Other => {
                if segments.first().map(String::as_str) != Some("mcp_servers") {
                    continue;
                }
                if let Some(name) = segments.get(1).filter(|name| !name.is_empty()) {
                    push(name.clone());
                } else if segments.len() == 1 && value.starts_with('{') {
                    for name in parse_inline_table_keys(value) {
                        push(name);
                    }
                }
            }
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
    // Codex `-c`는 경로를 `.` 기준으로 분할하므로 점·슬래시 포함 서버 이름이 있으면
    // 키 인용 대신 `mcp_servers={}`로 테이블 전체를 한 번에 비활성화한다.
    if mcp_names.iter().any(|name| name.contains('.') || name.contains('/')) {
        let table_disable = "mcp_servers={}";
        if !args.iter().any(|arg| arg == table_disable) {
            options.extend(["-c".into(), table_disable.into()]);
        }
    } else {
        for name in mcp_names {
            let setting = format!("mcp_servers.{name}.enabled=false");
            if !args.iter().any(|arg| arg == &setting) && !options.iter().any(|arg| arg == &setting) {
                options.extend(["-c".into(), setting]);
            }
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


/// Adds Codex CLI MCP-server disable args and proofread configuration from local config.toml.
pub fn apply_codex_mcp_args(args: &mut Vec<String>, proofread: bool, effort: &str) -> Result<(), String> {
    let local_mcps = configured_codex_mcp_server_names();
    disable_configured_mcp_servers(args, &local_mcps)?;
    if proofread {
        configure(args, effort, &local_mcps)?;
    }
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
command = "kept-as-dotted"
"#;
        assert_eq!(
            parse_codex_config_mcp_names(toml),
            vec!["filesystem", "github-mcp", "bad.name"]
        );
    }

    #[test]
    fn parses_bom_inline_toml_and_dotted_server_names() {
        let toml = "\u{feff}[mcp_servers.node_repl]\ncommand = \"npx\"\r\n";
        assert_eq!(parse_codex_config_mcp_names(toml), vec!["node_repl"]);

        let root_inline = r#"
mcp_servers = { node_repl = { command = "npx" }, "my.server" = { command = "x" } }
"#;
        assert_eq!(
            parse_codex_config_mcp_names(root_inline),
            vec!["node_repl", "my.server"]
        );

        let section_inline = r#"
[mcp_servers]
# comment with = and [
filesystem = { command = "npx", args = ["."] }
"github-mcp" = { command = "x" }
"#;
        assert_eq!(
            parse_codex_config_mcp_names(section_inline),
            vec!["filesystem", "github-mcp"]
        );
    }

    #[test]
    fn dotted_and_slashed_server_names_disable_mcp_servers_table() {
        let mut args = vec!["exec".into(), "--".into(), "-".into()];
        disable_configured_mcp_servers(&mut args, &["my.server".into(), "org/tool".into()]).unwrap();
        assert!(args.windows(2).any(|w| w == ["-c", "mcp_servers={}"]));
    }

    #[test]
    fn ignores_mcp_headers_inside_multiline_strings() {
        let toml = r#"
developer_instructions = """
[mcp_servers.fake_multiline]
command = "bad"
"""
[mcp_servers."org/tool"]
command = "npx"
"#;
        assert_eq!(parse_codex_config_mcp_names(toml), vec!["org/tool"]);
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
        assert!(configure(&mut args, "auto", &["bad name".into()]).is_err());
        assert_eq!(args, original);
    }
}
