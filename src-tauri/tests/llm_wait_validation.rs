use adr_note_lib::llm::{send_llm_chat, LlmChatRequest, LlmChatResponse, LlmConfig, ProviderKind};
use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
#[cfg(windows)]
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::watch;

fn ollama_config(port: u16) -> LlmConfig {
    LlmConfig {
        provider: ProviderKind::OllamaLocal,
        model: "mock-model".into(),
        ollama_local_url: format!("http://127.0.0.1:{port}"),
        mask_phi_for_cloud: false,
        ..LlmConfig::default()
    }
}

#[cfg(windows)]
fn cli_config() -> LlmConfig {
    LlmConfig {
        provider: ProviderKind::ClaudeCli,
        model: "mock-model".into(),
        mask_phi_for_cloud: false,
        ..LlmConfig::default()
    }
}

fn request(config: LlmConfig) -> LlmChatRequest {
    LlmChatRequest {
        config,
        system_prompt: "합성 시스템 프롬프트".into(),
        user_prompt: "합성 사용자 요청".into(),
        messages: vec![],
        patient_names: vec![],
        extra_mask_terms: vec![],
        structured_mask_terms: vec![],
        images_base64: vec![],
        proofread: false,
        allow_cloud_images: false,
        inject_stream_review_brief: Some(false),
        case_id: None,
    }
}

fn progress_channel() -> (Channel<String>, Arc<Mutex<Vec<String>>>) {
    let messages = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&messages);
    let channel = Channel::<String>::new(move |body| {
        let text = match body {
            InvokeResponseBody::Json(json) => {
                serde_json::from_str::<String>(&json).unwrap_or(json)
            }
            InvokeResponseBody::Raw(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        };
        sink.lock().expect("progress sink").push(text);
        Ok(())
    });
    (channel, messages)
}

async fn wait_until(mut ready: impl FnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !ready() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("mock produced its first event");
}

fn read_request(stream: &mut TcpStream) {
    let mut data = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let read = stream.read(&mut buf).unwrap_or(0);
        if read == 0 {
            return;
        }
        data.extend_from_slice(&buf[..read]);
        if let Some(end) = data.windows(4).position(|window| window == b"\r\n\r\n") {
            let headers = String::from_utf8_lossy(&data[..end]).to_lowercase();
            let content_length = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if data.len() >= end + 4 + content_length {
                return;
            }
        }
    }
}

fn write_chunk(stream: &mut TcpStream, body: &[u8]) -> std::io::Result<()> {
    write!(stream, "{:X}\r\n", body.len())?;
    stream.write_all(body)?;
    stream.write_all(b"\r\n")
}

struct HttpScript {
    header_delay: Duration,
    chunks: Vec<(Duration, String)>,
    probe_after_first_chunk: bool,
}

fn client_closed(stream: &mut TcpStream) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
    let mut probe = [0u8; 1];
    match stream.read(&mut probe) {
        Ok(0) => true,
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
            ) =>
        {
            false
        }
        Err(_) => true,
        Ok(_) => false,
    }
}

fn spawn_http(script: HttpScript) -> (u16, std::thread::JoinHandle<bool>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind http");
    let port = listener.local_addr().expect("local addr").port();
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        stream.set_read_timeout(Some(Duration::from_secs(5))).expect("request timeout");
        read_request(&mut stream);
        std::thread::sleep(script.header_delay);
        let disconnect = stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
            )
            .is_err();
        if disconnect {
            return true;
        }
        for (index, (delay, body)) in script.chunks.into_iter().enumerate() {
            std::thread::sleep(delay);
            if script.probe_after_first_chunk && index > 0 && client_closed(&mut stream) {
                return true;
            }
            if write_chunk(&mut stream, body.as_bytes()).is_err() {
                return true;
            }
        }
        let _ = stream.write_all(b"0\r\n\r\n");
        false
    });
    (port, handle)
}

async fn send_with_cancel(
    request: LlmChatRequest,
    progress: Option<Channel<String>>,
    mut cancelled: watch::Receiver<bool>,
) -> Result<LlmChatResponse, String> {
    tokio::select! {
        biased;
        _ = cancelled.changed() => Err("사용자가 작업을 중단했습니다.".into()),
        result = send_llm_chat(request, progress) => result,
    }
}

fn ollama_chunk(content: &str, done: bool) -> String {
    json!({ "message": { "content": content }, "done": done }).to_string() + "\n"
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "manual wait-policy validation"]
async fn http_first_byte_delay_is_not_a_generation_timeout() {
    let (port, server) = spawn_http(HttpScript {
        header_delay: Duration::from_secs(12),
        chunks: vec![
            (Duration::ZERO, ollama_chunk("늦은 첫 응답", false)),
            (Duration::ZERO, ollama_chunk("", true)),
        ],
        probe_after_first_chunk: false,
    });
    let (channel, _messages) = progress_channel();
    let started = Instant::now();
    let result = send_llm_chat(request(ollama_config(port)), Some(channel)).await;
    let elapsed = started.elapsed();
    assert!(result.is_ok(), "{result:?}");
    println!("HTTP first-byte delay 12s -> elapsed {:?}", elapsed);
    assert!(elapsed >= Duration::from_secs(11), "elapsed {elapsed:?}");
    assert_eq!(result.expect("reply").reply, "늦은 첫 응답");
    assert!(!server.join().expect("server"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "manual wait-policy validation"]
async fn http_slow_stream_keeps_progressing_until_completion() {
    let mut chunks = Vec::new();
    for index in 0..4 {
        chunks.push((
            Duration::from_millis(700),
            ollama_chunk(&format!("조각{index}"), false),
        ));
    }
    chunks.push((Duration::ZERO, ollama_chunk("", true)));
    let (port, server) = spawn_http(HttpScript {
        header_delay: Duration::ZERO,
        chunks,
        probe_after_first_chunk: false,
    });
    let (channel, messages) = progress_channel();
    let started = Instant::now();
    let result = send_llm_chat(request(ollama_config(port)), Some(channel)).await;
    let elapsed = started.elapsed();
    let progress = messages.lock().expect("progress").clone();
    println!("HTTP slow stream elapsed {:?}, progress {:?}", elapsed, progress);
    assert!(result.is_ok(), "{result:?}");
    assert_eq!(result.expect("reply").reply, "조각0조각1조각2조각3");
    assert!(elapsed >= Duration::from_millis(2100), "elapsed {elapsed:?}");
    assert!(progress.iter().any(|line| line.contains("작성 중")));
    assert!(!server.join().expect("server"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "manual wait-policy validation"]
async fn http_stall_is_cancelled_and_the_next_request_succeeds() {
    let (port, server) = spawn_http(HttpScript {
        header_delay: Duration::ZERO,
        chunks: vec![
            (Duration::ZERO, ollama_chunk("첫 조각", false)),
            (Duration::from_secs(12), ollama_chunk("멈춘 뒤 조각", false)),
            (Duration::ZERO, ollama_chunk("", true)),
        ],
        probe_after_first_chunk: true,
    });
    let (channel, messages) = progress_channel();
    let (cancel, cancelled) = watch::channel(false);
    let mut call = tokio::spawn(send_with_cancel(
        request(ollama_config(port)),
        Some(channel),
        cancelled,
    ));
    wait_until(|| messages.lock().expect("progress sink").iter().any(|line| line.contains("작성 중"))).await;
    assert!(tokio::time::timeout(Duration::from_millis(10_500), &mut call).await.is_err(),
        "request ended while the mock was silent");
    let cancelled_at = Instant::now();
    cancel.send_replace(true);
    let result = tokio::time::timeout(Duration::from_secs(2), call)
        .await
        .expect("cancel returns promptly")
        .expect("join");
    println!(
        "HTTP stall cancelled after 10.5s without data, in {:?}: {:?}",
        cancelled_at.elapsed(),
        result
    );
    assert_eq!(
        result.expect_err("cancelled"),
        "사용자가 작업을 중단했습니다."
    );
    assert!(cancelled_at.elapsed() < Duration::from_secs(2));
    assert!(server.join().expect("server disconnected"));

    let (next_port, next_server) = spawn_http(HttpScript {
        header_delay: Duration::ZERO,
        chunks: vec![
            (Duration::ZERO, ollama_chunk("다음 응답", false)),
            (Duration::ZERO, ollama_chunk("", true)),
        ],
        probe_after_first_chunk: false,
    });
    let (next_channel, _next_messages) = progress_channel();
    let next = send_llm_chat(request(ollama_config(next_port)), Some(next_channel)).await;
    assert_eq!(next.expect("next reply").reply, "다음 응답");
    assert!(!next_server.join().expect("next server"));
}

#[cfg(windows)]
struct EnvGuard(Vec<(&'static str, Option<std::ffi::OsString>)>);

#[cfg(windows)]
impl EnvGuard {
    fn set(values: &[(&'static str, String)]) -> Self {
        let previous = values
            .iter()
            .map(|(key, _)| (*key, std::env::var_os(key)))
            .collect();
        for (key, value) in values {
            std::env::set_var(key, value);
        }
        Self(previous)
    }
}

#[cfg(windows)]
impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, value) in &self.0 {
            match value {
                Some(value) => std::env::set_var(key, value),
                None => std::env::remove_var(key),
            }
        }
    }
}

#[cfg(windows)]
fn write_cli_mock(dir: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
    let script = dir.join("mock-claude.js");
    std::fs::write(
        &script,
        r#"
const fs = require('fs');
const scenario = process.env.MOCK_CLI_SCENARIO || 'fast';
const marker = process.env.MOCK_CLI_MARKER;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const text = (value) => emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: value } } });
(async () => {
  if (scenario === 'delayed') {
    await sleep(2000);
    text('검토 요지: 합성 근거\n');
    await sleep(1000);
    text('본문 조각');
    await sleep(300);
    emit({ type: 'result', is_error: false, result: '검토 요지: 합성 근거\n본문 조각' });
  } else if (scenario === 'stall') {
    text('첫 조각');
    fs.writeFileSync(marker, 'started');
    await sleep(5000);
    if (marker) fs.writeFileSync(marker, 'alive');
    await sleep(55000);
  } else {
    emit({ type: 'result', is_error: false, result: '빠른 응답' });
  }
})();
"#,
    )
    .expect("write mock script");
    let cmd = dir.join("claude.cmd");
    std::fs::write(
        &cmd,
        format!("@echo off\r\nnode \"{}\" %*\r\n", script.display()),
    )
    .expect("write mock cmd");
    (script, cmd)
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "manual wait-policy validation"]
async fn cli_first_event_delay_stall_cancel_and_next_request() {
    let temp = tempfile::tempdir().expect("tempdir");
    let (_script, _cmd) = write_cli_mock(temp.path());
    let marker = temp.path().join("stall-marker.txt");
    let path = std::env::var("PATH").unwrap_or_default();
    let _env = EnvGuard::set(&[
        ("HOME", temp.path().display().to_string()),
        ("USERPROFILE", temp.path().display().to_string()),
        ("LOCALAPPDATA", temp.path().display().to_string()),
        (
            "PATH",
            format!("{};{}", temp.path().display(), path),
        ),
        ("MOCK_CLI_MARKER", marker.display().to_string()),
    ]);

    std::env::set_var("MOCK_CLI_SCENARIO", "delayed");
    let (channel, messages) = progress_channel();
    let started = Instant::now();
    let delayed = send_llm_chat(request(cli_config()), Some(channel)).await;
    let elapsed = started.elapsed();
    let progress = messages.lock().expect("progress").clone();
    println!(
        "CLI delayed first event elapsed {:?}, progress {:?}",
        elapsed, progress
    );
    assert!(delayed.is_ok(), "{delayed:?}");
    assert!(elapsed >= Duration::from_secs(2), "elapsed {elapsed:?}");
    assert!(delayed.expect("reply").reply.contains("합성 근거"));
    assert!(progress.iter().any(|line| line.contains("첫 응답 대기")));
    assert!(progress.iter().any(|line| line.contains("검토 요지")));

    std::env::set_var("MOCK_CLI_SCENARIO", "stall");
    let (stall_channel, _stall_messages) = progress_channel();
    let (cancel, cancelled) = watch::channel(false);
    let mut call = tokio::spawn(send_with_cancel(
        request(cli_config()),
        Some(stall_channel),
        cancelled,
    ));
    wait_until(|| marker.exists()).await;
    assert!(tokio::time::timeout(Duration::from_millis(1200), &mut call).await.is_err(),
        "CLI request ended while the mock was silent");
    let cancelled_at = Instant::now();
    cancel.send_replace(true);
    let result = tokio::time::timeout(Duration::from_secs(2), call)
        .await
        .expect("cancel returns promptly")
        .expect("join");
    println!(
        "CLI stall cancelled after {:?}: {:?}",
        cancelled_at.elapsed(),
        result
    );
    assert_eq!(
        result.expect_err("cancelled"),
        "사용자가 작업을 중단했습니다."
    );
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(std::fs::read_to_string(&marker).expect("started marker"), "started",
        "CLI child kept running after cancel");

    std::env::set_var("MOCK_CLI_SCENARIO", "fast");
    let (next_channel, _next_messages) = progress_channel();
    let next = send_llm_chat(request(cli_config()), Some(next_channel)).await;
    println!("CLI next request after cancel: {:?}", next);
    assert_eq!(next.expect("next reply").reply, "빠른 응답");
}
