use serde_json::Value;
use std::process::Stdio;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

pub(super) async fn run(
    mut command: Command,
    stdin_prompt: Option<&str>,
    report: impl Fn(String),
) -> Result<String, String> {
    command
        .stdin(if stdin_prompt.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(not(windows))]
    let mut child = command.spawn().map_err(cli_io_error)?;
    #[cfg(windows)]
    let mut child = {
        use process_wrap::tokio::{CommandWrap, JobObject, KillOnDrop};

        let mut wrapped = CommandWrap::from(command);
        wrapped.wrap(JobObject);
        wrapped.wrap(KillOnDrop);
        wrapped.spawn().map_err(cli_io_error)?
    };

    #[cfg(not(windows))]
    let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    #[cfg(windows)]
    let (stdin, stdout, stderr) = (
        child.stdin().take(),
        child.stdout().take(),
        child.stderr().take(),
    );
    let stdout = stdout.expect("piped Codex stdout");
    let mut stderr = stderr.expect("piped Codex stderr");
    let mut errors = Vec::new();
    let (status, output, _, write_result) = tokio::try_join!(
        child.wait(),
        read_events(BufReader::new(stdout), report),
        stderr.read_to_end(&mut errors),
        async {
            Ok(match (stdin, stdin_prompt) {
                (Some(mut stdin), Some(prompt)) => stdin.write_all(prompt.as_bytes()).await,
                _ => Ok(()),
            })
        },
    )
    .map_err(cli_io_error)?;

    if !status.success() || output.turn_error.is_some() {
        let error = String::from_utf8_lossy(&errors);
        let detail = output.turn_error.as_deref().unwrap_or(error.trim());
        return Err(format!("구독 CLI 오류: {detail}"));
    }
    write_result.map_err(cli_io_error)?;
    output
        .reply
        .ok_or_else(|| "구독 CLI 오류: Codex 응답이 없습니다.".to_owned())
}

fn cli_io_error(error: std::io::Error) -> String {
    format!("CLI 실행 오류: {error}")
}

#[derive(Default)]
struct CodexOutput {
    reply: Option<String>,
    turn_error: Option<String>,
}

async fn read_events(
    source: impl AsyncBufRead + Unpin,
    report: impl Fn(String),
) -> std::io::Result<CodexOutput> {
    let mut output = CodexOutput::default();
    let mut lines = source.lines();
    while let Some(line) = lines.next_line().await? {
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let item = &event["item"];
        let item_type = item["type"].as_str();
        match event["type"].as_str() {
            Some("item.started" | "item.completed") => {
                let completed = event["type"] == "item.completed";
                if item_type == Some("agent_message") && completed {
                    output.reply = item["text"].as_str().map(|text| text.trim().to_owned());
                } else if let Some(message) = activity_message(item, completed) {
                    report(message);
                }
            }
            Some("turn.failed") => {
                output.turn_error = event["error"]["message"].as_str().map(str::to_owned);
            }
            _ => {}
        }
    }
    Ok(output)
}

fn activity_message(item: &Value, completed: bool) -> Option<String> {
    let (label, detail) = match item["type"].as_str()? {
        // Codex's JSON reasoning item contains its exported summary.
        "reasoning" if completed => (
            "AI 판단 요약",
            item["text"]
                .as_str()?
                .replace("<!-- -->", "")
                .replace("**", ""),
        ),
        "web_search" => {
            let query = item["action"]["queries"]
                .as_array()
                .map(|queries| {
                    queries
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" / ")
                })
                .filter(|queries| !queries.trim().is_empty())
                .or_else(|| item["action"]["query"].as_str().map(str::to_owned))
                .or_else(|| item["query"].as_str().map(str::to_owned))
                .unwrap_or_default();
            let label = if completed {
                "AI 웹 검색 완료"
            } else {
                "AI 웹 검색 중"
            };
            (label, query)
        }
        "mcp_tool_call" => {
            let label = match item["status"].as_str() {
                Some("failed") => "AI 도구 오류",
                _ if completed => "AI 도구 완료",
                _ => "AI 도구 실행",
            };
            (label, item["tool"].as_str()?.to_owned())
        }
        "command_execution" => {
            let label = match item["status"].as_str() {
                Some("failed") => "AI 명령 오류",
                Some("declined") => "AI 명령 거절됨",
                _ if completed => "AI 명령 완료",
                _ => "AI 명령 실행",
            };
            return Some(label.to_owned());
        }
        _ => return None,
    };
    let detail = detail.split_whitespace().collect::<Vec<_>>().join(" ");
    if detail.is_empty() {
        return (item["type"] == "web_search").then(|| label.to_owned());
    }
    Some(format!("{label} · {detail}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn delivers_search_and_exported_summary_before_final_reply() {
        let (input, mut writer) = tokio::io::duplex(4096);
        let (send, mut received) = tokio::sync::mpsc::unbounded_channel();
        let read = tokio::spawn(read_events(BufReader::new(input), move |line| {
            let _ = send.send(line);
        }));
        writer.write_all(concat!(
            "{\"type\":\"item.started\",\"item\":{\"type\":\"web_search\",\"query\":\"synthetic label\"}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"reasoning\",\"text\":\"**합성** 판단 요약\",\"content\":[\"raw text\"]}}\n",
            "{\"type\":\"item.completed\",\"item\":{\"type\":\"mcp_tool_call\",\"tool\":\"label_lookup\",\"arguments\":{\"key\":\"hidden\"}}}\n",
        ).as_bytes()).await.unwrap();
        for expected in [
            "AI 웹 검색 중 · synthetic label",
            "AI 판단 요약 · 합성 판단 요약",
            "AI 도구 완료 · label_lookup",
        ] {
            let line = tokio::time::timeout(std::time::Duration::from_secs(1), received.recv())
                .await
                .unwrap();
            assert_eq!(line.as_deref(), Some(expected));
        }
        assert!(!read.is_finished());

        writer.write_all(b"{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"final report\"}}\n")
            .await.unwrap();
        writer.shutdown().await.unwrap();
        assert_eq!(
            read.await.unwrap().unwrap().reply.as_deref(),
            Some("final report")
        );
    }
}
