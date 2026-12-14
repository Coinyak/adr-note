use std::process::Stdio;
use tokio::io::AsyncWriteExt;

#[derive(Debug)]
pub(super) struct Output {
    pub status: std::process::ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

pub(super) async fn execute(
    mut command: tokio::process::Command,
    prompt: &[u8],
) -> std::io::Result<Output> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(not(windows))]
    let mut child = command.spawn()?;
    #[cfg(windows)]
    let mut child = crate::background_process::wrap_job(command).spawn()?;

    #[cfg(not(windows))]
    let output = {
        let mut stdin = child.stdin.take().expect("piped CLI stdin");
        let (write_result, output) = tokio::join!(
            stdin.write_all(prompt),
            child.wait_with_output(),
        );
        (write_result, output)
    };
    #[cfg(windows)]
    let output = {
        let mut stdin = child.stdin().take().expect("piped CLI stdin");
        let (write_result, output) = tokio::join!(
            stdin.write_all(prompt),
            Box::into_pin(child.wait_with_output()),
        );
        (write_result, output)
    };
    let (write_result, output) = output;
    let output = output?;
    if output.status.success() {
        write_result?;
    }
    Ok(Output {
        status: output.status,
        stdout: output.stdout,
        stderr: output.stderr,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn non_windows_non_streaming_child_receives_prompt_through_stdin() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        let mut script = tempfile::NamedTempFile::new().expect("temporary stdin probe");
        script.write_all(b"#!/bin/sh\ncat\n").expect("write stdin probe");
        script.flush().expect("flush stdin probe");
        let mut permissions = script.as_file().metadata().expect("stdin probe metadata").permissions();
        permissions.set_mode(0o700);
        script.as_file().set_permissions(permissions).expect("make stdin probe executable");
        let path = script.into_temp_path();
        let mut command = crate::background_process::command(path.to_path_buf());
        command.args(std::iter::empty::<&str>());
        let output = execute(command, b"synthetic prompt\n")
            .await
            .expect("run stdin probe");
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8_lossy(&output.stdout),
            "synthetic prompt\n"
        );
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_non_streaming_child_receives_prompt_through_stdin() {
        let executable = std::env::current_exe().expect("current test executable");
        let mut command = crate::background_process::command(executable);
        command.args(["--list"]);
        command.env("ADR_TEST_CHILD_HELPER", "1");
        let output = execute(command, b"synthetic prompt\n")
            .await
            .expect("run stdin probe");
        assert!(
            output.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(!output.stdout.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn child_stdin_probe_is_not_a_test() {
        if std::env::var_os("ADR_TEST_CHILD_HELPER").is_none() {
            return;
        }
        use std::io::Read;
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).expect("read prompt");
        print!("{input}");
    }
}
