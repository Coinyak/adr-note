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
    let result = {
        let mut stdin = child.stdin.take().expect("piped CLI stdin");
        let prompt = prompt.to_vec();
        let write = async move {
            stdin.write_all(&prompt).await?;
            stdin.shutdown().await
        };
        let (write_result, output) = tokio::join!(write, child.wait_with_output());
        (write_result, output)
    };
    #[cfg(windows)]
    let result = {
        let mut stdin = child.stdin().take().expect("piped CLI stdin");
        let prompt = prompt.to_vec();
        let write = async move {
            stdin.write_all(&prompt).await?;
            stdin.shutdown().await
        };
        let wait = Box::into_pin(child.wait_with_output());
        let (write_result, output) = tokio::join!(write, wait);
        (write_result, output)
    };
    let (write_result, output) = result;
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
        let directory = tempfile::tempdir().expect("temporary test directory");
        let script = directory.path().join("probe.sh");
        let output_path = directory.path().join("stdout");
        std::fs::write(
            &script,
            format!("#!/bin/sh\ncat > '{}'\n", output_path.display()),
        )
        .expect("write stdin probe");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut permissions = std::fs::metadata(&script)
                .expect("probe metadata")
                .permissions();
            permissions.set_mode(0o755);
            std::fs::set_permissions(&script, permissions).expect("probe permissions");
        }

        let output = execute(
            crate::background_process::command(script),
            b"synthetic prompt\n",
        )
        .await
        .expect("run stdin probe");
        assert!(output.status.success());
        assert_eq!(
            std::fs::read(output_path).expect("read stdin probe output"),
            b"synthetic prompt\n"
        );
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_batch_wrapper_receives_prompt_through_stdin() {
        let directory = tempfile::tempdir().expect("temporary test directory");
        let script = directory.path().join("probe.cmd");
        let helper = directory.path().join("probe.mjs");
        let output_path = directory.path().join("stdout");
        std::fs::write(
            &helper,
            "import { writeFileSync } from 'node:fs';\n\
             const chunks = [];\n\
             for await (const chunk of process.stdin) chunks.push(chunk);\n\
             writeFileSync(process.argv[2], Buffer.concat(chunks));\n",
        )
        .expect("write stdin helper");
        std::fs::write(
            &script,
            "@echo off\r\nnode \"%~dp0probe.mjs\" \"%~dp0stdout\"\r\n",
        )
        .expect("write batch wrapper");

        let output = execute(
            crate::background_process::command(script),
            b"synthetic prompt\n",
        )
        .await
        .expect("run stdin probe");
        assert!(
            output.status.success(),
            "stderr: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            std::fs::read(output_path).expect("read stdin probe output"),
            b"synthetic prompt\n"
        );
    }
}
