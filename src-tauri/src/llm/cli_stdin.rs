use super::ProviderKind;

pub(super) fn prepare_cli_stdin(kind: &ProviderKind, args: &mut Vec<String>, windows: bool, batch: bool) -> bool {
    match kind {
        // Codex reads the prompt from stdin when the prompt argument is "-". Use
        // that on every OS so a long EMR cannot exceed the OS argument limit.
        ProviderKind::CodexCli => {
            *args.last_mut().expect("Codex prompt argument") = "-".into();
            true
        }
        // Claude and Gemini receive the prompt through stdin on every OS, including
        // Windows native executables, so long EMR prompts cannot hit the Windows
        // command-line length limit. `windows`/`batch` remain for call-site compatibility.
        ProviderKind::ClaudeCli => {
            args.truncate(args.len() - 2);
            true
        }
        ProviderKind::GeminiCli => {
            *args.last_mut().expect("Gemini prompt argument") =
                "Follow the request supplied on standard input.".into();
            true
        }
        _ => {
            let _ = (windows, batch);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use super::prepare_cli_stdin;

    #[test]
    fn non_windows_cli_prompts_use_stdin_to_avoid_argument_limits() {
        let prompt = "가".repeat(200_000);
        for kind in [
            ProviderKind::CodexCli,
            ProviderKind::ClaudeCli,
            ProviderKind::GeminiCli,
        ] {
            let (_, mut args) = build_cli_args(&kind, &prompt).unwrap();
            assert!(
                prepare_cli_stdin(&kind, &mut args, false, false),
                "{kind:?} should use stdin"
            );
            assert!(
                !args.iter().any(|arg| arg == &prompt),
                "{kind:?} must not keep the full prompt in argv"
            );
        }
    }
}
