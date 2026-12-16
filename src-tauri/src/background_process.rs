use std::ffi::OsStr;
use tokio::process::Command;

/// Run CLI helpers without opening a console window in the Windows GUI app.
/// Standard input/output and browser-based authentication are unaffected.
pub(crate) fn command(program: impl AsRef<OsStr>) -> Command {
    let command = Command::new(program);
    #[cfg(windows)]
    {
        let mut command = command;
        command.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        command
    }
    #[cfg(not(windows))]
    {
        command
    }
}

#[cfg(windows)]
pub(crate) fn wrap_job(command: Command) -> process_wrap::tokio::CommandWrap {
    use process_wrap::tokio::{CommandWrap, CreationFlags, JobObject, KillOnDrop};

    let mut wrapped = CommandWrap::from(command);
    wrapped.wrap(CreationFlags(
        windows_sys::Win32::System::Threading::CREATE_NO_WINDOW,
    ));
    wrapped.wrap(JobObject);
    wrapped.wrap(KillOnDrop);
    wrapped
}

pub(crate) async fn output(mut command: Command) -> std::io::Result<std::process::Output> {
    #[cfg(windows)]
    {
        command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let child = wrap_job(command).spawn()?;
        Box::into_pin(child.wait_with_output()).await
    }
    #[cfg(not(windows))]
    {
        command.output().await
    }
}

#[cfg(test)]
mod tests {
    fn strip_rust_comments_and_strings(source: &str) -> String {
        let bytes = source.as_bytes();
        let mut out = String::with_capacity(source.len());
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'/') {
                out.push_str("  ");
                i += 2;
                while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                    out.push(' ');
                    i += 1;
                }
                continue;
            }
            if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                let mut depth = 1usize;
                out.push_str("  ");
                i += 2;
                while i < bytes.len() && depth > 0 {
                    if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                        depth += 1;
                        out.push_str("  ");
                        i += 2;
                    } else if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                        depth -= 1;
                        out.push_str("  ");
                        i += 2;
                    } else {
                        out.push(if bytes[i] == b'\n' || bytes[i] == b'\r' {
                            bytes[i] as char
                        } else {
                            ' '
                        });
                        i += 1;
                    }
                }
                continue;
            }
            let prev_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
            let raw_start = if prev_ok && bytes[i] == b'r' {
                Some(i + 1)
            } else if prev_ok && (bytes[i] == b'b' || bytes[i] == b'c') && bytes.get(i + 1) == Some(&b'r') {
                Some(i + 2)
            } else {
                None
            };
            if let Some(mut hash_pos) = raw_start {
                let mut hashes = 0usize;
                while bytes.get(hash_pos) == Some(&b'#') {
                    hashes += 1;
                    hash_pos += 1;
                }
                if bytes.get(hash_pos) == Some(&b'"') {
                    let prefix_end = hash_pos + 1;
                    let mut j = prefix_end;
                    let mut matched = false;
                    while j < bytes.len() {
                        if bytes[j] == b'"' && j + 1 + hashes <= bytes.len() && bytes[j + 1..j + 1 + hashes].iter().all(|b| *b == b'#') {
                            let end = j + 1 + hashes;
                            for &b in &bytes[i..end] {
                                out.push(if b == b'\n' || b == b'\r' { b as char } else { ' ' });
                            }
                            i = end;
                            matched = true;
                            break;
                        }
                        j += 1;
                    }
                    if matched {
                        continue;
                    }
                }
            }
            if bytes[i] == b'"' {
                let start = i;
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' && i + 1 < bytes.len() {
                        i += 2;
                        continue;
                    }
                    let done = bytes[i] == b'"';
                    i += 1;
                    if done {
                        break;
                    }
                }
                for &b in &bytes[start..i] {
                    out.push(if b == b'\n' || b == b'\r' { b as char } else { ' ' });
                }
                continue;
            }
            if bytes[i] == b'\'' {
                if bytes.get(i + 1) == Some(&b'\\') {
                    if let Some(rel) = bytes[i + 2..].iter().take(8).position(|b| *b == b'\'') {
                        let end = i + 2 + rel + 1;
                        out.push_str(&" ".repeat(end - i));
                        i = end;
                        continue;
                    }
                } else if i + 2 < bytes.len() && bytes[i + 2] == b'\'' && bytes[i + 1] != b'\n' && bytes[i + 1] != b'\r' {
                    out.push_str("   ");
                    i += 3;
                    continue;
                }
            }
            let ch = source[i..].chars().next().expect("valid utf8 boundary");
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    #[cfg(windows)]
    #[test]
    fn disables_antigravity_auto_update_for_child_processes() {
        use super::{command, output};
        let mut child = command("cmd.exe");
        child.args(["/C", "echo %AGY_CLI_DISABLE_AUTO_UPDATE%"]);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("tokio runtime");
        let result = runtime.block_on(output(child)).expect("run echo");
        assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "true");
    }

    #[test]
    fn strip_rust_comments_and_strings_ignores_comments_and_raw_strings() {
        let cleaned = strip_rust_comments_and_strings(
            "/* Stdio::inherit() */\n// Command::new(\"cmd\")\nlet s = br#\"Stdio::inherit()\"#;\nreal_call();",
        );
        assert!(!cleaned.contains("Stdio::inherit"));
        assert!(!cleaned.contains("Command::new"));
        assert!(cleaned.contains("real_call();"));
    }

    #[test]
    fn all_windows_job_wraps_use_background_process_helper() {
        fn check_dir(dir: &std::path::Path, violations: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    check_dir(&path, violations);
                } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs")
                    && path.file_name().and_then(|name| name.to_str()) != Some("background_process.rs")
                {
                    let source = strip_rust_comments_and_strings(&std::fs::read_to_string(&path).unwrap());
                    if source.contains("CommandWrap::from") || source.contains("CommandWrap::with_new") {
                        violations.push(path.display().to_string());
                    }
                }
            }
        }

        let mut violations = Vec::new();
        let src_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        check_dir(&src_dir, &mut violations);
        assert!(
            violations.is_empty(),
            "All JobObject wraps must go through background_process::wrap_job: {violations:?}"
        );
    }

    #[test]
    fn all_process_commands_use_background_process_helper() {
        fn check_dir(dir: &std::path::Path, violations: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    check_dir(&path, violations);
                } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs")
                    && path.file_name().and_then(|name| name.to_str()) != Some("background_process.rs")
                {
                    let source = strip_rust_comments_and_strings(&std::fs::read_to_string(&path).unwrap());
                    // 새 프로세스는 반드시 CREATE_NO_WINDOW가 설정된 helper로 만들어야 한다.
                    if source.contains("Command::new(")
                        || source.contains("std::process::Command")
                        || source.contains("tokio::process::Command::new")
                    {
                        violations.push(path.display().to_string());
                    }
                }
            }
        }

        let mut violations = Vec::new();
        let src_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        check_dir(&src_dir, &mut violations);
        assert!(
            violations.is_empty(),
            "All subprocess commands must use background_process::command: {violations:?}"
        );
    }

    #[test]
    fn no_console_bypass_flags_or_inherited_stdio_outside_background_process() {
        fn check_dir(dir: &std::path::Path, violations: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    check_dir(&path, violations);
                } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs")
                    && path.file_name().and_then(|name| name.to_str()) != Some("background_process.rs")
                {
                    let source = strip_rust_comments_and_strings(&std::fs::read_to_string(&path).unwrap());
                    if source.contains(".creation_flags(")
                        || source.contains("Stdio::inherit")
                        || source.contains("CREATE_NEW_CONSOLE")
                        || source.contains("DETACHED_PROCESS")
                    {
                        violations.push(path.display().to_string());
                    }
                }
            }
        }

        let mut violations = Vec::new();
        let src_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        check_dir(&src_dir, &mut violations);
        assert!(
            violations.is_empty(),
            "No direct creation_flags, Stdio::inherit, or console flags outside background_process.rs: {violations:?}"
        );
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn background_process_has_no_console_and_keeps_output() {
        const CHILD: &str = "ADR_NOTE_TEST_NO_CONSOLE_CHILD";
        if std::env::var_os(CHILD).is_some() {
            assert!(unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() }.is_null());
            println!("background output preserved");
            return;
        }

        for mode in ["direct", "wrap_job", "output"] {
            let mut command = super::command(std::env::current_exe().unwrap());
            command.args(["--exact", "background_process::tests::background_process_has_no_console_and_keeps_output", "--nocapture"])
                .env(CHILD, "1")
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            let output = match mode {
                "wrap_job" => {
                    let child = super::wrap_job(command).spawn().unwrap();
                    Box::into_pin(child.wait_with_output()).await.unwrap()
                }
                "output" => super::output(command).await.unwrap(),
                _ => command.output().await.unwrap(),
            };
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            assert!(String::from_utf8_lossy(&output.stdout).contains("background output preserved"));
        }
    }
}
