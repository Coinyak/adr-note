use super::{
    stream_progress::{anthropic_event, ReviewReply},
    ProviderKind,
};
use serde_json::Value;
use std::process::Stdio;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

pub(super) async fn run(
    mut command: Command,
    stdin_prompt: Option<&str>,
    provider: &ProviderKind,
    report: impl Fn(String) + Sync,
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
    let stdout = stdout.expect("piped CLI stdout");
    let mut stderr = stderr.expect("piped CLI stderr");
    let mut errors = Vec::new();
    let (status, output, _, write_result) = tokio::try_join!(
        child.wait(),
        read_events(BufReader::new(stdout), provider, report),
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
        let detail = output.turn_error.unwrap_or_else(|| {
            if *provider == ProviderKind::AntigravityCli {
                normalize_antigravity_error(Some(error.trim()))
            } else {
                error.trim().to_owned()
            }
        });
        return Err(format!("구독 CLI 오류: {detail}"));
    }
    write_result.map_err(cli_io_error)?;
    output
        .reply
        .ok_or_else(|| "구독 CLI 오류: 모델 응답이 없습니다.".to_owned())
}

fn cli_io_error(error: std::io::Error) -> String {
    format!("CLI 실행 오류: {error}")
}

#[derive(Default)]
struct CliOutput {
    reply: Option<String>,
    turn_error: Option<String>,
}

async fn read_events(
    source: impl AsyncBufRead + Unpin,
    provider: &ProviderKind,
    report: impl Fn(String) + Sync,
) -> std::io::Result<CliOutput> {
    let mut output = CliOutput::default();
    let mut partial = ReviewReply::new(&report);
    let mut gemini_finished = false;
    let mut lines = source.lines();
    while let Some(line) = lines.next_line().await? {
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if *provider == ProviderKind::AntigravityCli {
            match event["event"].as_str() {
                Some("step_update") => {
                    let su = &event["step_update"];
                    match su["step_type"].as_str() {
                        Some("agent_response") => {
                            if let Some(delta) = su["text_delta"].as_str() {
                                partial.text(delta);
                            }
                        }
                        Some("tool") => {
                            if su["state"] == "ACTIVE" {
                                partial.tool("실행", &su["tool_name"]);
                            } else if su["state"] == "DONE" {
                                report(
                                    if !su["tool_info"]["error"].is_null() {
                                        "AI 도구 오류"
                                    } else {
                                        "AI 도구 완료"
                                    }
                                    .into(),
                                );
                            }
                        }
                        _ => {}
                    }
                }
                Some("result") => {
                    let res = &event["result"];
                    if res["status"] == "SUCCESS" {
                        let response = res["response"]
                            .as_str()
                            .map(|s| s.trim().to_owned())
                            .filter(|s| !s.is_empty());
                        if let Some(reply) = response {
                            output.reply = Some(reply);
                        } else if !partial.reply.trim().is_empty() {
                            partial.check_brief();
                            output.reply = Some(partial.reply.clone());
                        }
                    } else {
                        output.turn_error = Some(normalize_antigravity_error(res["error"].as_str()));
                    }
                }
                _ => {}
            }
            continue;
        }
        if *provider != ProviderKind::CodexCli {
            match (provider, event["type"].as_str()) {
                (ProviderKind::ClaudeCli, Some("stream_event"))
                    if event["parent_tool_use_id"].is_null() =>
                {
                    anthropic_event(&event["event"], &mut partial);
                }
                (ProviderKind::ClaudeCli, Some("result")) => {
                    if event["is_error"] == true {
                        output.turn_error = Some(
                            event["result"]
                                .as_str()
                                .unwrap_or("Claude 작업 실패")
                                .to_owned(),
                        );
                    } else {
                        output.reply = event["result"].as_str().map(str::to_owned);
                    }
                }
                (ProviderKind::GeminiCli, Some("message")) if event["role"] == "assistant" => {
                    if let Some(content) = event["content"].as_str() {
                        partial.text(content);
                    }
                }
                (ProviderKind::GeminiCli, Some("tool_use")) => {
                    partial.tool("실행", &event["tool_name"])
                }
                (ProviderKind::GeminiCli, Some("tool_result")) => {
                    report(
                        if event["status"] == "error" {
                            "AI 도구 오류"
                        } else {
                            "AI 도구 완료"
                        }
                        .into(),
                    );
                }
                (ProviderKind::GeminiCli, Some("result")) if event["status"] == "success" => {
                    gemini_finished = true;
                }
                (ProviderKind::GeminiCli, Some("result")) if event["status"] == "error" => {
                    output.turn_error = Some(
                        event["error"]["message"]
                            .as_str()
                            .unwrap_or("Gemini 작업 실패")
                            .to_owned(),
                    );
                }
                _ => {}
            }
            continue;
        }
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
    if gemini_finished && output.reply.is_none() && !partial.reply.trim().is_empty() {
        partial.check_brief();
        output.reply = Some(partial.reply);
    }
    Ok(output)
}

fn normalize_antigravity_error(raw: Option<&str>) -> String {
    let detail = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Antigravity CLI 작업 실패");
    let lower = detail.to_ascii_lowercase();
    let is_quota = [
        "quota",
        "usage limit",
        "usage_limit",
        "usage exceed",
        "limit reached",
        "rate limit",
        "too many requests",
        "resource exhausted",
        "resource_exhausted",
    ]
    .iter()
    .any(|needle| lower.contains(needle));
    let has_429 = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|tok| tok == "429");
    if is_quota && !has_429 {
        if lower.contains("quota") {
            format!("429 {detail}")
        } else {
            format!("429 quota: {detail}")
        }
    } else {
        detail.to_owned()
    }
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
        let read = tokio::spawn(read_events(
            BufReader::new(input),
            &ProviderKind::CodexCli,
            move |line| {
                let _ = send.send(line);
            },
        ));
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

    #[tokio::test]
    async fn collects_claude_and_gemini_visible_messages() {
        let claude = concat!(
            "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"private\"}}}\n",
            "{\"type\":\"stream_event\",\"event\":{\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"visible\"}}}\n",
            "{\"type\":\"result\",\"is_error\":false,\"result\":\"final Claude reply\"}\n",
        );
        let gemini = concat!(
            "{\"type\":\"message\",\"role\":\"user\",\"content\":\"ignored\"}\n",
            "{\"type\":\"message\",\"role\":\"assistant\",\"content\":\"final Gemini reply\",\"delta\":true}\n",
            "{\"type\":\"result\",\"status\":\"success\"}\n",
        );
        let reports = std::sync::Mutex::new(Vec::new());
        let report = |line| reports.lock().unwrap().push(line);
        let first = read_events(claude.as_bytes(), &ProviderKind::ClaudeCli, report)
            .await
            .unwrap();
        let second = read_events(gemini.as_bytes(), &ProviderKind::GeminiCli, report)
            .await
            .unwrap();
        assert_eq!(first.reply.as_deref(), Some("final Claude reply"));
        assert_eq!(second.reply.as_deref(), Some("final Gemini reply"));
        assert_eq!(
            *reports.lock().unwrap(),
            ["AI 추론 중", "AI 검토의견 작성 중", "AI 검토의견 작성 중"]
        );
    }

    #[tokio::test]
    async fn parses_antigravity_stream_json_events() {
        let agy_ok = concat!(
            "{\"event\":\"init\",\"conversation_id\":\"c1\",\"init\":{\"model\":\"gemini-4-hydrogen-low\"}}\n",
            "{\"event\":\"step_update\",\"step_update\":{\"step_index\":1,\"state\":\"ACTIVE\",\"step_type\":\"agent_response\",\"text_delta\":\"검토 요지: 확인됨\"}}\n",
            "{\"event\":\"result\",\"result\":{\"conversation_id\":\"c1\",\"status\":\"SUCCESS\",\"response\":\"최종 응답\\n\"}}\n",
        );
        let reports = std::sync::Mutex::new(Vec::new());
        let ok_res = read_events(agy_ok.as_bytes(), &ProviderKind::AntigravityCli, |line| {
            reports.lock().unwrap().push(line);
        })
        .await
        .unwrap();
        assert_eq!(ok_res.reply.as_deref(), Some("최종 응답"));
        assert!(ok_res.turn_error.is_none());

        let agy_err = "{\"event\":\"result\",\"result\":{\"status\":\"ERROR\",\"error\":\"quota exceeded\"}}\n";
        let err_res = read_events(agy_err.as_bytes(), &ProviderKind::AntigravityCli, |_| {})
            .await
            .unwrap();
        assert_eq!(err_res.turn_error.as_deref(), Some("429 quota exceeded"));

        assert_eq!(
            normalize_antigravity_error(Some("rate limit reached")),
            "429 quota: rate limit reached"
        );
        assert_eq!(
            normalize_antigravity_error(Some("429 Too Many Requests: quota exceeded")),
            "429 Too Many Requests: quota exceeded"
        );
        assert_eq!(
            normalize_antigravity_error(Some("invalid argument")),
            "invalid argument"
        );
    }
}
