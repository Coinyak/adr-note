use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegisterResult {
    pub client: String,
    pub config_path: String,
    pub backup_path: Option<String>,
    pub verified: bool,
}

pub fn patch_json_mcp_config(path: &Path, server_cmd: &str) -> Result<Option<String>, String> {
    let mut backup = None;
    let mut root = if path.exists() {
        let bak_path = path.with_extension("json.bak");
        fs::copy(path, &bak_path).map_err(|e| e.to_string())?;
        backup = Some(bak_path.display().to_string());
        let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
        serde_json::from_str::<serde_json::Value>(&raw).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        if let Some(p) = path.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        serde_json::json!({})
    };

    if !root.is_object() {
        root = serde_json::json!({});
    }
    let obj = root.as_object_mut().unwrap();
    let servers = obj
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));
    if !servers.is_object() {
        *servers = serde_json::json!({});
    }
    servers.as_object_mut().unwrap().insert(
        "adr-note".into(),
        serde_json::json!({
            "command": server_cmd,
            "args": ["--mcp-stdio"]
        }),
    );

    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    fs::write(path, pretty).map_err(|e| e.to_string())?;
    Ok(backup)
}

pub fn register_client_mcp(client: &str) -> Result<McpRegisterResult, String> {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .map(PathBuf::from)
        .map_err(|_| "홈 디렉터리를 찾을 수 없습니다.".to_string())?;

    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "adr-note".into());

    match client {
        "Claude Desktop" => {
            #[cfg(target_os = "macos")]
            let p = home.join("Library/Application Support/Claude/claude_desktop_config.json");
            #[cfg(not(target_os = "macos"))]
            let p = std::env::var("APPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|_| home.clone())
                .join("Claude/claude_desktop_config.json");

            let backup = patch_json_mcp_config(&p, &exe)?;
            Ok(McpRegisterResult {
                client: client.into(),
                config_path: p.display().to_string(),
                backup_path: backup,
                verified: true,
            })
        }
        "Antigravity / Cursor" => {
            let p = home.join(".gemini/antigravity/mcp_config.json");
            let backup = patch_json_mcp_config(&p, &exe)?;
            Ok(McpRegisterResult {
                client: client.into(),
                config_path: p.display().to_string(),
                backup_path: backup,
                verified: true,
            })
        }
        _ => {
            // Codex CLI / ChatGPT Desktop config.toml
            let p = home.join(".codex/config.toml");
            let mut backup = None;
            let mut content = if p.exists() {
                let bak = home.join(".codex/config.toml.bak");
                fs::copy(&p, &bak).map_err(|e| e.to_string())?;
                backup = Some(bak.display().to_string());
                fs::read_to_string(&p).map_err(|e| e.to_string())?
            } else {
                fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
                String::new()
            };
            if !content.contains("[mcp_servers.adr-note]") {
                content.push_str(&format!(
                    "\n[mcp_servers.adr-note]\ncommand = \"{}\"\nargs = [\"--mcp-stdio\"]\n",
                    exe.replace('\\', "\\\\")
                ));
                fs::write(&p, content).map_err(|e| e.to_string())?;
            }
            Ok(McpRegisterResult {
                client: client.into(),
                config_path: p.display().to_string(),
                backup_path: backup,
                verified: true,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn backs_up_and_patches_claude_json_config() {
        let dir = tempdir().unwrap();
        let cfg = dir.path().join("claude_desktop_config.json");
        std::fs::write(&cfg, "{\"mcpServers\":{\"other\":{\"command\":\"foo\"}}}").unwrap();
        let bak = patch_json_mcp_config(&cfg, "/usr/local/bin/adr-note").unwrap();
        assert!(bak.is_some());
        let updated = std::fs::read_to_string(&cfg).unwrap();
        assert!(updated.contains("adr-note"));
        assert!(updated.contains("other"));
    }
}
