use super::compat::{
    is_ollama_think_rejection, ollama_think_value, send_ollama_chat_request,
    should_retry_ollama_local_think,
};
use super::{build_ollama_request_body, is_ollama_decision_model_error, send_llm_chat};
use crate::llm::{LlmChatRequest, LlmConfig, ProviderKind};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Debug, Clone)]
struct CapturedRequest {
    auth_header: Option<String>,
    body: serde_json::Value,
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> CapturedRequest {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).await.expect("read request headers");
        assert!(n > 0, "unexpected EOF reading headers");
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let headers_str = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut content_length = 0usize;
    let mut auth_header = None;
    for line in headers_str.lines().skip(1) {
        if let Some((name, value)) = line.split_once(':') {
            let lower = name.trim().to_ascii_lowercase();
            if lower == "content-length" {
                content_length = value.trim().parse().expect("valid content-length");
            } else if lower == "authorization" {
                auth_header = Some(value.trim().to_string());
            }
        }
    }
    while buf.len() - header_end < content_length {
        let n = stream.read(&mut chunk).await.expect("read request body");
        assert!(n > 0, "unexpected EOF reading body");
        buf.extend_from_slice(&chunk[..n]);
    }
    let body_bytes = &buf[header_end..header_end + content_length];
    let body = serde_json::from_slice(body_bytes).expect("valid JSON request body");
    CapturedRequest { auth_header, body }
}

async fn spawn_mock_server(
    responses: Vec<(u16, &'static str)>,
) -> (String, Arc<Mutex<Vec<CapturedRequest>>>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind loopback");
    let addr = listener.local_addr().expect("local addr");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let captured_clone = Arc::clone(&captured);
    let handle = tokio::spawn(async move {
        for (status, body) in responses {
            let (mut stream, _) = listener.accept().await.expect("accept connection");
            let req = read_http_request(&mut stream).await;
            captured_clone.lock().unwrap().push(req);
            let reason = match status {
                200 => "OK",
                400 => "Bad Request",
                422 => "Unprocessable Entity",
                _ => "Error",
            };
            let reply = format!(
                "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).await.expect("write response");
            let _ = stream.shutdown().await;
        }
    });
    (format!("http://{addr}"), captured, handle)
}

fn local_ollama_request(base_url: String, model: &str, effort: &str) -> LlmChatRequest {
    LlmChatRequest {
        config: LlmConfig {
            provider: ProviderKind::OllamaLocal,
            model: model.into(),
            ollama_local_url: base_url,
            reasoning_effort: effort.into(),
            mask_phi_for_cloud: false,
            ..Default::default()
        },
        system_prompt: "합성 시스템".into(),
        user_prompt: "합성 요청".into(),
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

#[test]
fn maps_ollama_think_value_by_model_family_and_effort() {
    assert_eq!(ollama_think_value("gemma4:e4b", "high"), Some(serde_json::json!(true)));
    assert_eq!(ollama_think_value("qwen3:32b", "medium"), Some(serde_json::json!(true)));
    assert_eq!(ollama_think_value("qwen2.5:14b", "low"), Some(serde_json::json!(false)));
    assert_eq!(ollama_think_value("gemma4:e4b", "auto"), None);
    assert_eq!(ollama_think_value("gemma4:e4b", ""), None);

    for (model, effort, expected) in [
        ("gpt-oss:20b", "low", "low"),
        ("GPT-OSS:120b:cloud", "medium", "medium"),
        ("library/gpt-oss:20b", "high", "high"),
        ("gpt-oss-safeguard:20b", "medium", "medium"),
        ("gpt-oss", "low", "low"),
    ] {
        assert_eq!(
            ollama_think_value(model, effort),
            Some(serde_json::json!(expected)),
            "{model}/{effort}"
        );
    }
    assert_eq!(ollama_think_value("gpt-oss:20b", "auto"), None);
    assert_eq!(ollama_think_value("gpt-ossify:7b", "medium"), Some(serde_json::json!(true)));
    assert_eq!(ollama_think_value("gpt-ossify:7b", "low"), Some(serde_json::json!(false)));

    let body = build_ollama_request_body(
        &ProviderKind::OllamaLocal,
        "gpt-oss:20b",
        "sys",
        &serde_json::json!({ "role": "user", "content": "usr" }),
        false,
        "medium",
        1_000,
    );
    assert_eq!(body["think"], serde_json::json!("medium"));
}

#[test]
fn restricts_think_retry_to_local_ollama_weights() {
    assert!(should_retry_ollama_local_think(&ProviderKind::OllamaLocal, "qwen2.5:14b"));
    assert!(should_retry_ollama_local_think(&ProviderKind::OllamaLocal, "gpt-oss:20b"));
    assert!(!should_retry_ollama_local_think(&ProviderKind::OllamaLocal, "gemma4:31b:cloud"));
    assert!(!should_retry_ollama_local_think(&ProviderKind::OllamaLocal, "qwen3:32b-cloud"));
    assert!(!should_retry_ollama_local_think(&ProviderKind::OllamaCloud, "gemma4:31b"));
    assert!(!should_retry_ollama_local_think(&ProviderKind::OllamaCloud, "gpt-oss:120b"));
}

#[test]
fn detects_only_explicit_ollama_think_rejection_http_400() {
    for body in [
        r#"{"error":"\"qwen2.5:14b\" does not support thinking"}"#,
        r#"{"error":"think value \"medium\" is unsupported"}"#,
        r#"{"error":"cannot disable thinking for this model"}"#,
        r#"{"error":"unknown field \"think\" in request"}"#,
        r#"{"error":"thinking is not supported"}"#,
        r#"{"error":"invalid think value for model"}"#,
    ] {
        assert!(is_ollama_think_rejection(400, body), "400: {body}");
    }

    for (status, body) in [
        (400, r#"{"error":"invalid image data for thinking-model:latest"}"#),
        (400, r#"{"error":"invalid context length for thinking model"}"#),
        (400, r#"{"error":"invalid API token for think endpoint"}"#),
        (400, r#"{"error":"unsupported thinking-model:latest"}"#),
        (400, r#"{"error":"unsupported thinking-model:latest: invalid image data"}"#),
        (400, r#"{"error":"my-think-model:latest invalid image data"}"#),
        (422, r#"{"error":"\"qwen2.5:14b\" does not support thinking"}"#),
        (422, r#"{"detail":[{"type":"extra_forbidden","loc":["body","think"],"msg":"Extra inputs are not permitted"}]}"#),
        (404, r#"{"error":"model \"qwen2.5:14b\" not found"}"#),
        (500, r#"{"error":"does not support thinking"}"#),
        (401, r#"{"error":"unauthorized think"}"#),
    ] {
        assert!(!is_ollama_think_rejection(status, body), "{status}: {body}");
    }
}

#[tokio::test]
async fn send_llm_chat_retries_ollama_local_without_think_on_rejection() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (400, r#"{"error":"\"qwen2.5:14b\" does not support thinking"}"#),
        (200, r#"{"message":{"content":"합성 응답"},"done":true}"#),
    ])
    .await;

    let resp = send_llm_chat(local_ollama_request(base_url, "qwen2.5:14b", "low"), None)
        .await
        .expect("should succeed after retry");
    handle.await.expect("server task");
    assert_eq!(resp.reply, "합성 응답");

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0].body["think"], serde_json::json!(false));
    assert!(reqs[1].body.get("think").is_none());
    assert_eq!(reqs[1].body["model"], reqs[0].body["model"]);
    assert_eq!(reqs[1].body["messages"], reqs[0].body["messages"]);
    assert_eq!(reqs[1].body["options"]["num_ctx"], reqs[0].body["options"]["num_ctx"]);
    assert_eq!(reqs[1].body["stream"], reqs[0].body["stream"]);
}

#[tokio::test]
async fn send_llm_chat_sends_string_think_for_gpt_oss_in_single_request() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (200, r#"{"message":{"content":"gpt-oss 응답"},"done":true}"#),
    ])
    .await;

    let resp = send_llm_chat(local_ollama_request(base_url, "gpt-oss:20b", "medium"), None)
        .await
        .expect("single request succeeds");
    handle.await.expect("server task");
    assert_eq!(resp.reply, "gpt-oss 응답");

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].body["think"], serde_json::json!("medium"));
}

#[tokio::test]
async fn send_llm_chat_does_not_retry_unrelated_400_for_thinking_named_model() {
    for body in [
        r#"{"error":"invalid image data for thinking-model:latest"}"#,
        r#"{"error":"unsupported thinking-model:latest"}"#,
        r#"{"error":"unsupported thinking-model:latest: invalid image data"}"#,
    ] {
        let (base_url, captured, handle) = spawn_mock_server(vec![(400, body)]).await;

        let err = send_llm_chat(local_ollama_request(base_url, "thinking-model:latest", "high"), None)
            .await
            .unwrap_err();
        handle.await.expect("server task");
        assert!(err.contains("400"), "{body}: {err}");
        assert_eq!(captured.lock().unwrap().len(), 1, "{body}");
    }
}

#[tokio::test]
async fn send_llm_chat_does_not_retry_ollama_local_cloud_tags() {
    for model in ["gemma4:31b:cloud", "qwen3:32b-cloud"] {
        let (base_url, captured, handle) = spawn_mock_server(vec![
            (400, r#"{"error":"model does not support thinking"}"#),
        ])
        .await;

        let err = send_llm_chat(local_ollama_request(base_url, model, "high"), None)
            .await
            .unwrap_err();
        handle.await.expect("server task");
        assert!(err.contains("400"), "{model}: {err}");
        assert_eq!(captured.lock().unwrap().len(), 1, "{model}");
    }
}

#[tokio::test]
async fn send_ollama_chat_request_does_not_retry_ollama_cloud_provider() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (400, r#"{"error":"model does not support thinking"}"#),
    ])
    .await;
    let client = reqwest::Client::new();
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!("gemma4:31b"));
    body.insert("think".into(), serde_json::json!(true));
    let report = |_: String| {};
    let allow = should_retry_ollama_local_think(&ProviderKind::OllamaCloud, "gemma4:31b");
    assert!(!allow);

    let err = send_ollama_chat_request(
        &client,
        &format!("{base_url}/api/chat"),
        Some("test-token"),
        &mut body,
        allow,
        &report,
    )
    .await
    .unwrap_err();
    handle.await.expect("server task");
    assert!(err.contains("400"));

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].auth_header.as_deref(), Some("Bearer test-token"));
    assert_eq!(reqs[0].body["think"], serde_json::json!(true));
}

#[tokio::test]
async fn blocks_saved_decision_model_before_calling_ollama_and_formats_server_400() {
    let err = send_llm_chat(
        local_ollama_request("http://127.0.0.1:9".into(), "clef:27b", "medium"),
        None,
    )
    .await
    .unwrap_err();
    assert!(err.contains("400"), "{err}");
    assert!(err.contains("의사결정 전용"), "{err}");
    assert!(err.contains("clef:27b"), "{err}");

    let raw_400 = r#"{"error":"router-x:latest is a decision model and only supports /v1/systemone"}"#;
    assert!(is_ollama_decision_model_error(400, raw_400));
    assert!(!is_ollama_decision_model_error(500, raw_400));
    assert!(!is_ollama_think_rejection(400, raw_400));

    let (base_url, captured, handle) = spawn_mock_server(vec![(400, raw_400)]).await;
    let client = reqwest::Client::new();
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!("router-x:latest"));
    body.insert("think".into(), serde_json::json!(true));
    let report = |_: String| {};
    let server_err = send_ollama_chat_request(
        &client,
        &format!("{base_url}/api/chat"),
        Some("test-token"),
        &mut body,
        true,
        &report,
    )
    .await
    .unwrap_err();
    handle.await.expect("server task");
    assert!(server_err.contains("400"), "{server_err}");
    assert!(server_err.contains("의사결정 전용"), "{server_err}");
    assert!(server_err.contains("router-x:latest"), "{server_err}");
    assert_eq!(captured.lock().unwrap().len(), 1);
}
