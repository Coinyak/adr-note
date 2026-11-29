#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<_> = std::env::args_os().collect();
    if args.iter().any(|arg| arg == "--mcp-stdio") {
        let root = match args.iter().position(|arg| arg == "--workspace") {
            Some(index) => match args.get(index + 1).filter(|value| !value.is_empty() && *value != "--mcp-stdio" && *value != "--workspace") {
                Some(path) => std::path::PathBuf::from(path),
                None => { eprintln!("--workspace requires a path"); std::process::exit(2); }
            },
            None => adr_note_lib::commands::default_workspace(),
        };
        if let Err(err) = adr_note_lib::mcp::run_mcp_stdio_server(&root) {
            eprintln!("ADR Note MCP stdio error: {err}");
            std::process::exit(1);
        }
        return;
    }
    adr_note_lib::run()
}
