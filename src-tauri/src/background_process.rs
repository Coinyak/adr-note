use std::ffi::OsStr;
use tokio::process::Command;

/// Run CLI helpers without opening a console window in the Windows GUI app.
/// Standard input/output and browser-based authentication are unaffected.
pub(crate) fn command(program: impl AsRef<OsStr>) -> Command {
    let command = Command::new(program);
    #[cfg(windows)]
    {
        let mut command = command;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
        command
    }
    #[cfg(not(windows))]
    {
        command
    }
}

#[cfg(all(test, windows))]
mod tests {
    #[tokio::test]
    async fn background_process_has_no_console_and_keeps_output() {
        const CHILD: &str = "ADR_NOTE_TEST_NO_CONSOLE_CHILD";
        if std::env::var_os(CHILD).is_some() {
            assert!(unsafe { windows_sys::Win32::System::Console::GetConsoleWindow() }.is_null());
            println!("background output preserved");
            return;
        }

        for use_job in [false, true] {
            let mut command = super::command(std::env::current_exe().unwrap());
            command.args(["--exact", "background_process::tests::background_process_has_no_console_and_keeps_output", "--nocapture"])
                .env(CHILD, "1")
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped());
            let output = if use_job {
                use process_wrap::tokio::{CommandWrap, CreationFlags, JobObject, KillOnDrop};
                let mut wrapped = CommandWrap::from(command);
                wrapped.wrap(CreationFlags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW));
                wrapped.wrap(JobObject);
                wrapped.wrap(KillOnDrop);
                let child = wrapped.spawn().unwrap();
                Box::into_pin(child.wait_with_output()).await.unwrap()
            } else {
                command.output().await.unwrap()
            };
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            assert!(String::from_utf8_lossy(&output.stdout).contains("background output preserved"));
        }
    }
}
