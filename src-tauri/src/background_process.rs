use std::ffi::OsStr;
use tokio::process::Command;

/// Run CLI helpers without opening a console window in the Windows GUI app.
/// Standard input/output and browser-based authentication are unaffected.
pub(crate) fn command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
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
                    let source = std::fs::read_to_string(&path).unwrap();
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
                    let source = std::fs::read_to_string(&path).unwrap();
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
                    let source = std::fs::read_to_string(&path).unwrap();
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
