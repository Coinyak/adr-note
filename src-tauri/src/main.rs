#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|a| a == "--mcp-stdio") {
        let args: Vec<_> = std::env::args_os().collect();
        let root = args.iter().position(|arg| arg == "--workspace")
            .and_then(|index| args.get(index + 1)).map(std::path::PathBuf::from)
            .unwrap_or_else(adr_note_lib::commands::default_workspace);
        if let Err(err) = adr_note_lib::mcp::run_mcp_stdio_server(&root) {
            eprintln!("ADR Note MCP stdio error: {err}");
            std::process::exit(1);
        }
        return;
    }
    adr_note_lib::run()
}
