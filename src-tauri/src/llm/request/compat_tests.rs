use super::compat::{
    is_ollama_think_rejection, is_openai_reasoning_effort_rejection, is_openai_stream_rejection,
    ollama_think_value, send_ollama_chat_request, send_openai_chat_request,
};
use super::{build_ollama_request_body, send_llm_chat};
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
fn detects_ollama_think_rejections_without_matching_unrelated_errors() {
    for (status, body) in [
        (400, r#"{"error":"\"qwen2.5:14b\" does not support thinking"}"#),
        (400, r#"{"error":"think value \"medium\" is unsupported"}"#),
        (400, r#"{"error":"cannot disable thinking for this model"}"#),
        (400, r#"{"error":"unknown field \"think\" in request"}"#),
        (422, r#"{"detail":[{"type":"extra_forbidden","loc":["body","think"],"msg":"Extra inputs are not permitted"}]}"#),
        (400, r#"{"error":{"message":"invalid value","param":"think"}}"#),
    ] {
        assert!(is_ollama_think_rejection(status, body), "{status}: {body}");
    }

    for (status, body) in [
        (400, r#"{"error":"my-think-model:latest invalid image data"}"#),
        (404, r#"{"error":"model \"qwen2.5:14b\" not found"}"#),
        (500, r#"{"error":"does not support thinking"}"#),
        (401, r#"{"error":"unauthorized think"}"#),
    ] {
        assert!(!is_ollama_think_rejection(status, body), "{status}: {body}");
    }
}

#[test]
fn detects_openai_reasoning_effort_and_stream_rejections() {
    assert!(is_openai_reasoning_effort_rejection(
        400,
        r#"{"error":{"message":"invalid value","param":"reasoning_effort"}}"#
    ));
    assert!(is_openai_reasoning_effort_rejection(
        422,
        r#"{"detail":[{"type":"extra_forbidden","loc":["body","reasoning_effort"],"msg":"Extra inputs are not permitted"}]}"#
    ));
    assert!(!is_openai_reasoning_effort_rejection(
        400,
        r#"{"error":{"message":"context_length_exceeded","code":"context_length_exceeded"}}"#
    ));
    assert!(!is_openai_reasoning_effort_rejection(
        500,
        r#"{"error":"unsupported parameter reasoning_effort"}"#
    ));

    assert!(is_openai_stream_rejection(
        400,
        r#"{"error":"stream parameter is not supported"}"#
    ));
    assert!(!is_openai_stream_rejection(
        400,
        r#"{"error":"invalid image in stream"}"#
    ));
}

#[tokio::test]
async fn send_llm_chat_retries_ollama_local_without_think_on_rejection() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (400, r#"{"error":"\"qwen2.5:14b\" does not support thinking"}"#),
        (200, r#"{"message":{"content":"합성 응답"},"done":true}"#),
    ])
    .await;

    let req = LlmChatRequest {
        config: LlmConfig {
            provider: ProviderKind::OllamaLocal,
            model: "qwen2.5:14b".into(),
            ollama_local_url: base_url,
            reasoning_effort: "low".into(),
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
    };

    let resp = send_llm_chat(req, None).await.expect("should succeed after retry");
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

    let req = LlmChatRequest {
        config: LlmConfig {
            provider: ProviderKind::OllamaLocal,
            model: "gpt-oss:20b".into(),
            ollama_local_url: base_url,
            reasoning_effort: "medium".into(),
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
    };

    let resp = send_llm_chat(req, None).await.expect("single request succeeds");
    handle.await.expect("server task");
    assert_eq!(resp.reply, "gpt-oss 응답");

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].body["think"], serde_json::json!("medium"));
}

#[tokio::test]
async fn send_llm_chat_does_not_retry_unrelated_400_for_think_named_model() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (400, r#"{"error":"my-think-model:latest invalid image"}"#),
    ])
    .await;

    let req = LlmChatRequest {
        config: LlmConfig {
            provider: ProviderKind::OllamaLocal,
            model: "my-think-model:latest".into(),
            ollama_local_url: base_url,
            reasoning_effort: "high".into(),
            mask_phi_for_cloud: false,
            ..Default::default()
        },
        system_prompt: "sys".into(),
        user_prompt: "usr".into(),
        messages: vec![],
        patient_names: vec![],
        extra_mask_terms: vec![],
        structured_mask_terms: vec![],
        images_base64: vec![],
        proofread: false,
        allow_cloud_images: false,
        inject_stream_review_brief: Some(false),
        case_id: None,
    };

    let err = send_llm_chat(req, None).await.unwrap_err();
    handle.await.expect("server task");
    assert!(err.contains("400"));
    assert_eq!(captured.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn send_ollama_chat_request_preserves_bearer_token_on_think_retry() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (400, r#"{"error":"model does not support thinking"}"#),
        (200, r#"{"message":{"content":"ok"},"done":true}"#),
    ])
    .await;
    let client = reqwest::Client::new();
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!("cloud-model"));
    body.insert("think".into(), serde_json::json!(true));
    let report = |_: String| {};

    let resp = send_ollama_chat_request(
        &client,
        &format!("{base_url}/api/chat"),
        Some("test-token"),
        &mut body,
        &report,
    )
    .await
    .expect("retry succeeds");
    handle.await.expect("server task");
    assert!(resp.status().is_success());

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0].auth_header.as_deref(), Some("Bearer test-token"));
    assert_eq!(reqs[1].auth_header.as_deref(), Some("Bearer test-token"));
    assert_eq!(reqs[0].body["think"], serde_json::json!(true));
    assert!(reqs[1].body.get("think").is_none());
}

#[tokio::test]
async fn send_openai_chat_request_strips_reasoning_effort_then_stream_for_custom_server() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (422, r#"{"detail":[{"type":"extra_forbidden","loc":["body","reasoning_effort"],"msg":"Extra inputs are not permitted"}]}"#),
        (400, r#"{"error":"stream is not supported"}"#),
        (200, r#"{"choices":[{"message":{"content":"ok"}}]}"#),
    ])
    .await;
    let client = reqwest::Client::new();
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!("gpt-5"));
    body.insert("reasoning_effort".into(), serde_json::json!("medium"));
    body.insert("stream".into(), serde_json::json!(true));
    let events = Arc::new(Mutex::new(Vec::new()));
    let events_clone = Arc::clone(&events);
    let report = move |msg: String| events_clone.lock().unwrap().push(msg);

    let (resp, read_stream) = send_openai_chat_request(
        &client,
        &format!("{base_url}/chat/completions"),
        Some("custom-key"),
        &mut body,
        true,
        true,
        &report,
    )
    .await
    .expect("compat retries succeed");
    handle.await.expect("server task");
    assert!(resp.status().is_success());
    assert!(!read_stream);

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 3);
    assert_eq!(reqs[0].auth_header.as_deref(), Some("Bearer custom-key"));
    assert_eq!(reqs[1].auth_header.as_deref(), Some("Bearer custom-key"));
    assert_eq!(reqs[2].auth_header.as_deref(), Some("Bearer custom-key"));
    assert_eq!(reqs[0].body["reasoning_effort"], serde_json::json!("medium"));
    assert_eq!(reqs[0].body["stream"], serde_json::json!(true));
    assert!(reqs[1].body.get("reasoning_effort").is_none());
    assert_eq!(reqs[1].body["stream"], serde_json::json!(true));
    assert!(reqs[2].body.get("reasoning_effort").is_none());
    assert!(reqs[2].body.get("stream").is_none());
    assert_eq!(events.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn send_openai_chat_request_skips_compat_fallback_when_disabled() {
    let (base_url, captured, handle) = spawn_mock_server(vec![
        (400, r#"{"error":{"message":"unsupported parameter","param":"reasoning_effort"}}"#),
    ])
    .await;
    let client = reqwest::Client::new();
    let mut body = serde_json::Map::new();
    body.insert("model".into(), serde_json::json!("gpt-5"));
    body.insert("reasoning_effort".into(), serde_json::json!("medium"));
    let report = |_: String| {};

    let err = send_openai_chat_request(
        &client,
        &format!("{base_url}/chat/completions"),
        Some("openai-key"),
        &mut body,
        false,
        false,
        &report,
    )
    .await
    .unwrap_err();
    handle.await.expect("server task");
    assert!(err.contains("400"));
    assert_eq!(captured.lock().unwrap().len(), 1);
}
