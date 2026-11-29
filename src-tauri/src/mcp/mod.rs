use crate::clinical::kops::detect_forbidden_abbrs;
use crate::lit::kpic_direct_url;
use crate::storage::AdrStorage;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRegisterResult {
    pub client: String,
    pub config_path: String,
    pub backup_path: Option<String>,
    pub verified: bool,
}

fn create_timestamped_backup(path: &Path) -> Result<String, String> {
    let stamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "설정 파일 경로가 올바르지 않습니다.".to_string())?;
    let bak_path = path.with_file_name(format!("{fname}.{stamp}.bak"));
    fs::copy(path, &bak_path).map_err(|e| e.to_string())?;
    Ok(bak_path.display().to_string())
}

pub fn patch_json_mcp_config(path: &Path, server_cmd: &str) -> Result<Option<String>, String> {
    let mut root = if path.exists() {
        let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let parsed: serde_json::Value = serde_json::from_str(&raw)
            .map_err(|_| "기존 MCP 설정 JSON 형식이 올바르지 않아 변경을 중단했습니다.".to_string())?;
        if !parsed.is_object() {
            return Err("기존 MCP 설정 JSON 루트가 객체 형식이 아닙니다.".into());
        }
        parsed
    } else {
        if let Some(p) = path.parent() {
            fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        serde_json::json!({})
    };

    let backup = if path.exists() {
        Some(create_timestamped_backup(path)?)
    } else {
        None
    };

    let obj = root
        .as_object_mut()
        .ok_or_else(|| "MCP 설정 JSON 루트 객체 변환 실패".to_string())?;
    let servers = obj
        .entry("mcpServers")
        .or_insert_with(|| serde_json::json!({}));
    if !servers.is_object() {
        *servers = serde_json::json!({});
    }
    if let Some(servers_obj) = servers.as_object_mut() {
        servers_obj.insert(
            "adr-note".into(),
            serde_json::json!({
                "command": server_cmd,
                "args": ["--mcp-stdio"]
            }),
        );
    }

    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &pretty).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(backup)
}

pub fn patch_codex_toml_content(content: &str, server_cmd: &str) -> String {
    let escaped = server_cmd.replace('\\', "\\\\").replace('"', "\\\"");
    let block = format!(
        "[mcp_servers.adr-note]\ncommand = \"{escaped}\"\nargs = [\"--mcp-stdio\"]\n"
    );

    let mut out_lines: Vec<String> = Vec::new();
    let mut in_target = false;
    let mut replaced = false;

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed == "[mcp_servers.adr-note]" {
            in_target = true;
            if !replaced {
                out_lines.push(block.trim_end().to_string());
                replaced = true;
            }
            continue;
        }
        if in_target && trimmed.starts_with('[') {
            in_target = false;
        }
        if !in_target {
            out_lines.push(line.to_string());
        }
    }

    if !replaced {
        if !content.trim().is_empty() && !out_lines.is_empty() {
            out_lines.push(String::new());
        }
        out_lines.push(block.trim_end().to_string());
    }

    let mut joined = out_lines.join("\n");
    if !joined.ends_with('\n') {
        joined.push('\n');
    }
    joined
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
            let cursor_path = home.join(".cursor/mcp.json");
            if cursor_path.parent().map(|d| d.exists()).unwrap_or(false) {
                let _ = patch_json_mcp_config(&cursor_path, &exe);
            }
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
            let content = if p.exists() {
                backup = Some(create_timestamped_backup(&p)?);
                fs::read_to_string(&p).map_err(|e| e.to_string())?
            } else {
                if let Some(parent) = p.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                String::new()
            };
            let updated = patch_codex_toml_content(&content, &exe);
            fs::write(&p, updated).map_err(|e| e.to_string())?;
            Ok(McpRegisterResult {
                client: client.into(),
                config_path: p.display().to_string(),
                backup_path: backup,
                verified: true,
            })
        }
    }
}

pub fn handle_mcp_request(req: &serde_json::Value, workspace_root: &Path) -> Option<serde_json::Value> {
    let method = req.get("method").and_then(|v| v.as_str())?;
    let id = req.get("id").cloned();

    // JSON-RPC notifications without an id do not expect a response.
    if id.is_none() || method == "notifications/initialized" {
        return None;
    }

    let resp_id = id.unwrap();
    let result = match method {
        "initialize" => Ok(serde_json::json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": {} },
            "serverInfo": {
                "name": "adr-note",
                "version": env!("CARGO_PKG_VERSION")
            }
        })),
        "tools/list" => Ok(serde_json::json!({
            "tools": [
                {
                    "name": "detect_kops",
                    "description": "KOPS/ISMP 금지·주의약어를 탐지하고 안전한 대체 표현을 제안합니다.",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "text": { "type": "string" } },
                        "required": ["text"]
                    }
                },
                {
                    "name": "kpic_direct_url",
                    "description": "약물명에서 약학정보원(health.kr) 또는 의약품안전나라 직접 상세 링크를 반환합니다.",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "query": { "type": "string" } },
                        "required": ["query"]
                    }
                },
                {
                    "name": "search_meddra",
                    "description": "로컬 SQLite FTS5에 임포트된 공식 MedDRA LLT(Current 전용) 용어를 검색합니다.",
                    "inputSchema": {
                        "type": "object",
                        "properties": { "query": { "type": "string" } },
                        "required": ["query"]
                    }
                }
            ]
        })),
        "tools/call" => {
            let name = req["params"]["name"].as_str().unwrap_or("");
            let args = &req["params"]["arguments"];
            match name {
                "detect_kops" => match args["text"].as_str() {
                    Some(text) => {
                        let warns = detect_forbidden_abbrs(text);
                        Ok(serde_json::json!({
                            "content": [{ "type": "text", "text": serde_json::to_string(&warns).unwrap_or_default() }]
                        }))
                    }
                    None => Err((-32602, "필수 파라미터 'text'가 필요합니다.".into())),
                },
                "kpic_direct_url" => match args["query"].as_str() {
                    Some(query) => {
                        let url = kpic_direct_url(query);
                        Ok(serde_json::json!({
                            "content": [{ "type": "text", "text": url }]
                        }))
                    }
                    None => Err((-32602, "필수 파라미터 'query'가 필요합니다.".into())),
                },
                "search_meddra" => match args["query"].as_str() {
                    Some(query) => match AdrStorage::open(workspace_root).and_then(|s| s.search_meddra(query, 20)) {
                        Ok(hits) => Ok(serde_json::json!({
                            "content": [{ "type": "text", "text": serde_json::to_string(&hits).unwrap_or_default() }]
                        })),
                        Err(err) => Err((-32000, err)),
                    },
                    None => Err((-32602, "필수 파라미터 'query'가 필요합니다.".into())),
                },
                _ => Err((-32601, format!("알 수 없는 도구입니다: {name}"))),
            }
        }
        _ => Err((-32601, format!("지원되지 않는 MCP 메서드입니다: {method}"))),
    };

    Some(match result {
        Ok(res) => serde_json::json!({
            "jsonrpc": "2.0",
            "id": resp_id,
            "result": res
        }),
        Err((code, message)) => serde_json::json!({
            "jsonrpc": "2.0",
            "id": resp_id,
            "error": { "code": code, "message": message }
        }),
    })
}

pub fn run_mcp_stdio_server(workspace_root: &Path) -> Result<(), String> {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();

    for line in stdin.lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: serde_json::Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err_resp = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": serde_json::Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {e}") }
                });
                writeln!(out, "{err_resp}").map_err(|e| e.to_string())?;
                out.flush().map_err(|e| e.to_string())?;
                continue;
            }
        };
        if let Some(resp) = handle_mcp_request(&req, workspace_root) {
            writeln!(out, "{resp}").map_err(|e| e.to_string())?;
            out.flush().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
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

    #[test]
    fn rejects_malformed_json_without_wiping_user_config() {
        let dir = tempdir().unwrap();
        let cfg = dir.path().join("claude_desktop_config.json");
        std::fs::write(&cfg, "{ malformed json").unwrap();
        let res = patch_json_mcp_config(&cfg, "/usr/local/bin/adr-note");
        assert!(res.is_err());
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), "{ malformed json");
    }

    #[test]
    fn updates_codex_toml_safely_and_handles_mcp_jsonrpc_requests() {
        let existing = "[mcp_servers.adr-note]\ncommand = \"old\"\nargs = [\"--mcp-stdio\"]\n\n[other]\nkey = \"val\"\n";
        let updated = patch_codex_toml_content(existing, "C:\\Program Files\\ADR \"Note\"\\adr-note.exe");
        assert!(updated.contains("C:\\\\Program Files\\\\ADR \\\"Note\\\"\\\\adr-note.exe"));
        assert!(updated.contains("[other]\nkey = \"val\""));
        assert_eq!(updated.matches("[mcp_servers.adr-note]").count(), 1);

        let dir = tempdir().unwrap();
        let init_req = serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "initialize"});
        let init_resp = handle_mcp_request(&init_req, dir.path()).unwrap();
        assert_eq!(init_resp["result"]["serverInfo"]["name"], "adr-note");

        let list_req = serde_json::json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"});
        let list_resp = handle_mcp_request(&list_req, dir.path()).unwrap();
        assert_eq!(list_resp["result"]["tools"].as_array().unwrap().len(), 3);

        let call_req = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "detect_kops",
                "arguments": { "text": "Insulin 10 U QD" }
            }
        });
        let call_resp = handle_mcp_request(&call_req, dir.path()).unwrap();
        assert!(call_resp["result"]["content"][0]["text"].as_str().unwrap().contains("10 U"));
    }
}
