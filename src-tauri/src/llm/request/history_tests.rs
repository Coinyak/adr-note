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
