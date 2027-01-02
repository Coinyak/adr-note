use super::chat_history::mask_chat_parts;
use super::{
    build_anthropic_request_body_with_history, build_gemini_request_body_with_history,
    build_ollama_request_body_with_history, build_openai_request_body_with_history,
};
use crate::llm::LlmChatMessage;

    #[test]
    fn native_provider_bodies_include_history_and_keep_alignment() {
        let history = vec![
            LlmChatMessage { role: "user".into(), content: "첫 질문".into() },
            LlmChatMessage { role: "assistant".into(), content: "첫 답변".into() },
            LlmChatMessage { role: "user".into(), content: "후속 질문".into() },
        ];
        let openai = build_openai_request_body_with_history(
            "gpt-6.2-sol",
            "system",
            &history,
            &serde_json::json!("이번 요청"),
            "auto",
            false,
        );
        let messages = openai["messages"].as_array().unwrap();
        assert_eq!(messages.len(), 5);
        assert_eq!(messages[1]["content"], serde_json::json!("첫 질문"));
        assert_eq!(messages[2]["content"], serde_json::json!("첫 답변"));
        assert_eq!(messages[4]["content"], serde_json::json!("이번 요청"));

        let ollama = build_ollama_request_body_with_history(
            "gemma4:e4b",
            "system",
            &history,
            &serde_json::json!({ "role": "user", "content": "이번 요청" }),
            false,
            "medium",
            Some(serde_json::json!({ "num_ctx": 16_384 })),
        );
        assert_eq!(ollama["messages"].as_array().unwrap().len(), 5);

        // Anthropic·Gemini는 user/model 교대가 필요하므로 마지막 user history를
        // 현재 user 메시지와 합친다.
        let anthropic = build_anthropic_request_body_with_history(
            "claude-sonnet-5-5",
            "system",
            &history,
            &serde_json::json!("이번 요청"),
            false,
            "auto",
        );
        let anthropic_messages = anthropic["messages"].as_array().unwrap();
        assert_eq!(anthropic_messages.len(), 3);
        assert_eq!(anthropic_messages[2]["role"], serde_json::json!("user"));
        assert!(anthropic_messages[2]["content"].as_str().unwrap().contains("후속 질문"));
        assert!(anthropic_messages[2]["content"].as_str().unwrap().contains("이번 요청"));

        let gemini = build_gemini_request_body_with_history(
            "system",
            &history,
            vec![serde_json::json!({ "text": "이번 요청" })],
            "auto",
            "gemini-4-hydrogen",
        );
        let contents = gemini["contents"].as_array().unwrap();
        assert_eq!(contents.len(), 3);
        assert_eq!(contents[1]["role"], serde_json::json!("model"));
        assert_eq!(contents[2]["parts"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn masks_patient_identifiers_in_every_history_turn() {
        let history = vec![
            LlmChatMessage {
                role: "user".into(),
                content: "환자 박민수 등록번호 2405-8831".into(),
            },
            LlmChatMessage {
                role: "assistant".into(),
                content: "박민수님의 2405-8831 기록을 확인했습니다.".into(),
            },
        ];
        let (system, masked_history, user, tokens) = mask_chat_parts(
            "system",
            &history,
            "박민수 이번 요청",
            &["박민수"],
            &[],
            &[],
            None,
        );
        assert!(!system.contains("박민수"));
        assert_eq!(masked_history.len(), 2);
        for turn in &masked_history {
            assert!(!turn.content.contains("박민수"), "{}", turn.content);
            assert!(!turn.content.contains("2405-8831"), "{}", turn.content);
        }
        assert!(!user.contains("박민수"));
        assert!(!tokens.is_empty());
    }

    #[test]
    fn custom_phi_term_adr_does_not_corrupt_turn_separator() {
        let history = vec![
            LlmChatMessage {
                role: "user".into(),
                content: "ADR 보고 관련 첫 질문".into(),
            },
            LlmChatMessage {
                role: "assistant".into(),
                content: "ADR 평가 기준 답변".into(),
            },
        ];
        let (system, masked_history, user, tokens) = mask_chat_parts(
            "system ADR",
            &history,
            "ADR 후속 요청",
            &[],
            &["ADR"],
            &[],
            None,
        );
        assert!(!system.contains("ADR"));
        assert_eq!(masked_history.len(), 2);
        assert!(!masked_history[0].content.contains("ADR"));
        assert!(!masked_history[1].content.contains("ADR"));
        assert!(!user.contains("ADR"));
        assert!(!tokens.is_empty());
    }

    #[tokio::test]
    async fn loopback_wire_masks_labeled_structured_and_manual_phi_and_isolates_case_sessions() {
        use std::sync::{Arc, Mutex};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;
        use crate::clinical::phi_session::CasePhiSession;
        use crate::llm::{LlmChatRequest, LlmConfig, ProviderKind};
        use super::send_llm_chat_with_session;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let received = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
        let rec_clone = Arc::clone(&received);
        let server = tokio::spawn(async move {
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                let header_end = loop {
                    let n = stream.read(&mut chunk).await.unwrap();
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let headers = String::from_utf8_lossy(&buf[..header_end]);
                let content_len = headers
                    .lines()
                    .find_map(|line| {
                        let lower = line.to_ascii_lowercase();
                        lower.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                while buf.len() < header_end + content_len {
                    let n = stream.read(&mut chunk).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                let body: serde_json::Value = serde_json::from_slice(&buf[header_end..header_end + content_len]).unwrap();
                let echo = body["messages"].as_array().unwrap().last().unwrap()["content"].as_str().unwrap_or("").to_string();
                rec_clone.lock().unwrap().push(body);
                let resp_json = serde_json::json!({
                    "message": { "role": "assistant", "content": echo },
                    "done": true
                })
                .to_string();
                let http_resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_json.len(),
                    resp_json
                );
                stream.write_all(http_resp.as_bytes()).await.unwrap();
            }
        });

        let base_url = format!("http://127.0.0.1:{}", addr.port());
        let make_config = || LlmConfig {
            provider: ProviderKind::OllamaLocal,
            model: "gemma4:31b-cloud".into(),
            ollama_local_url: base_url.clone(),
            ollama_cloud_url: base_url.clone(),
            custom_base_url: base_url.clone(),
            mask_phi_for_cloud: true,
            confirm_phi_before_send: true,
            ..Default::default()
        };

        let cases = [
            ("환자명: 가명갑, 등록번호 0000-1111, 가상제제 10mg/ml 2026-10-12", vec![], vec![]),
            ("합성 기록 가명갑, 등록번호 0000-1111, 가상제제 10mg/ml 2026-10-12", vec!["가명갑".to_string()], vec![]),
            ("합성 기록 가명갑, 등록번호 0000-1111, 추가가림어, 가상제제 10mg/ml 2026-10-12", vec![], vec!["가명갑".to_string(), "추가가림어".to_string()]),
        ];
        for (plain, patient_names, extra_mask_terms) in cases {
            let names_ref: Vec<&str> = patient_names.iter().map(String::as_str).collect();
            let extra_ref: Vec<&str> = extra_mask_terms.iter().map(String::as_str).collect();
            let sess = Arc::new(Mutex::new(CasePhiSession::default()));
            let preview = sess.lock().unwrap().mask_text(plain, &names_ref, &extra_ref, &[]);
            let req = LlmChatRequest {
                config: make_config(),
                system_prompt: plain.into(),
                user_prompt: plain.into(),
                messages: vec![
                    LlmChatMessage { role: "user".into(), content: plain.into() },
                    LlmChatMessage { role: "assistant".into(), content: plain.into() },
                ],
                patient_names: patient_names.clone(),
                extra_mask_terms: extra_mask_terms.clone(),
                structured_mask_terms: vec![],
                images_base64: vec![],
                proofread: false,
                allow_cloud_images: false,
                inject_stream_review_brief: Some(false),
                case_id: Some("loopback_mode".into()),
            };
            let resp = send_llm_chat_with_session(req, None, Some(sess)).await.unwrap();
            assert!(resp.phi_masked);
            assert_eq!(resp.reply, plain);
            let wire = received.lock().unwrap().last().unwrap().clone();
            let msgs = wire["messages"].as_array().unwrap();
            assert_eq!(msgs.len(), 4);
            for msg in msgs {
                let content = msg["content"].as_str().unwrap();
                assert_eq!(content, preview.masked_text);
                assert!(!content.contains("가명갑"));
                assert!(!content.contains("0000-1111"));
                assert!(!content.contains("추가가림어"));
                assert!(content.contains("10mg/ml"));
                assert!(content.contains("2026-10-12"));
            }
        }

        // A -> B -> A token isolation across independent CasePhiSession instances
        let session_a = Arc::new(Mutex::new(CasePhiSession::default()));
        let session_b = Arc::new(Mutex::new(CasePhiSession::default()));
        let plain_a = "환자명: 가명갑, 등록번호 0000-2222, 가상약 10mg/ml 2026-10-12";
        let plain_b = "환자명: 가명을, 등록번호 0000-3333, 가상약 10mg/ml 2026-10-12";
        for (plain, name, sess, forbidden) in [
            (plain_a, "가명갑", Arc::clone(&session_a), "가명을"),
            (plain_b, "가명을", Arc::clone(&session_b), "가명갑"),
        ] {
            let req = LlmChatRequest {
                config: make_config(),
                system_prompt: plain.into(),
                user_prompt: plain.into(),
                messages: vec![],
                patient_names: vec![name.into()],
                extra_mask_terms: vec![],
                structured_mask_terms: vec![],
                images_base64: vec![],
                proofread: false,
                allow_cloud_images: false,
                inject_stream_review_brief: Some(false),
                case_id: Some(name.into()),
            };
            let resp = send_llm_chat_with_session(req, None, Some(sess)).await.unwrap();
            assert_eq!(resp.reply, plain);
            assert!(!resp.reply.contains(forbidden));
            let wire = received.lock().unwrap().last().unwrap().clone();
            for msg in wire["messages"].as_array().unwrap() {
                let content = msg["content"].as_str().unwrap();
                assert!(!content.contains("가명갑"));
                assert!(!content.contains("가명을"));
                assert!(!content.contains("0000-2222"));
                assert!(!content.contains("0000-3333"));
                assert!(content.contains("10mg/ml"));
            }
        }
        server.await.unwrap();
    }
