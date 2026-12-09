use serde_json::Value;

#[derive(Copy, Clone, PartialEq, Eq)]
pub(super) enum ApiFormat {
    Ollama,
    OpenAi,
    Anthropic,
    Gemini,
}

pub(super) struct ReviewReply<'a> {
    pub reply: String,
    report: &'a (dyn Fn(String) + Sync),
    thinking: bool,
    brief_checked: bool,
}

impl<'a> ReviewReply<'a> {
    pub fn new(report: &'a (dyn Fn(String) + Sync)) -> Self {
        Self {
            reply: String::new(),
            report,
            thinking: false,
            brief_checked: false,
        }
    }

    pub fn thinking(&mut self) {
        if !self.thinking && self.reply.is_empty() {
            self.thinking = true;
            (self.report)("AI 추론 중".into());
        }
    }

    pub fn text(&mut self, fragment: &str) {
        if fragment.is_empty() {
            return;
        }
        if self.reply.is_empty() {
            (self.report)("AI 검토의견 작성 중".into());
        }
        self.reply.push_str(fragment);
        if !self.brief_checked {
            let reply = self.reply.trim_start();
            if reply.contains('\n') || reply.len() > 512 {
                self.check_brief();
            }
        }
    }

    pub fn check_brief(&mut self) {
        if self.brief_checked {
            return;
        }
        self.brief_checked = true;
        let first_line = self
            .reply
            .trim()
            .lines()
            .next()
            .unwrap_or_default()
            .replace("**", "");
        let brief = first_line
            .strip_prefix("검토 요지:")
            .or_else(|| first_line.strip_prefix("검토 요지："));
        if let Some(brief) = brief.map(str::trim).filter(|text| !text.is_empty()) {
            let brief: String = brief.chars().take(240).collect();
            (self.report)(format!("AI 검토 요지 · {brief}"));
        }
    }

    pub fn tool(&self, operation: &str, name: &Value) {
        if let Some(name) = name.as_str().filter(|name| !name.is_empty()) {
            let name: String = name
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(100)
                .collect();
            (self.report)(format!("AI 도구 {operation} · {name}"));
        }
    }
}

pub(super) async fn read_http(
    mut response: reqwest::Response,
    format: ApiFormat,
    streaming: bool,
    report: &(dyn Fn(String) + Sync),
) -> Result<String, String> {
    let mime = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let sse = streaming && mime.starts_with("text/event-stream");
    if !sse && (!streaming || format != ApiFormat::Ollama) {
        let value = response
            .json::<Value>()
            .await
            .map_err(|err| err.to_string())?;
        return Ok(match format {
            ApiFormat::Ollama => text(&value["message"]["content"]),
            ApiFormat::OpenAi => text(&value["choices"][0]["message"]["content"]),
            ApiFormat::Anthropic => visible_parts(&value["content"]),
            ApiFormat::Gemini => visible_parts(&value["candidates"][0]["content"]["parts"]),
        });
    }

    let mut buffer = Vec::new();
    let mut decoder = StreamDecoder::new(format, sse, report);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| format!("AI 응답 수신 실패: {}", super::error_with_sources(&err)))?
    {
        buffer.extend_from_slice(&chunk);
        let mut consumed = 0;
        for line in buffer.split_inclusive(|byte| *byte == b'\n') {
            if !line.ends_with(b"\n") {
                break;
            }
            consumed += line.len();
            if decoder.line(line)? {
                return Ok(decoder.finish());
            }
        }
        buffer.drain(..consumed);
    }
    if (!buffer.is_empty() && decoder.line(&buffer)?) || decoder.line(b"")? {
        return Ok(decoder.finish());
    }
    Err("AI 응답 스트림이 완료 신호 전에 종료되었습니다.".into())
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or_default().to_owned()
}

fn visible_parts(parts: &Value) -> String {
    parts
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| {
            part["thought"] != true
                && !matches!(
                    part["type"].as_str(),
                    Some("thinking" | "redacted_thinking")
                )
        })
        .filter_map(|part| part["text"].as_str())
        .collect()
}

struct StreamDecoder<'a> {
    format: ApiFormat,
    sse: bool,
    frame: String,
    reply: ReviewReply<'a>,
}

impl<'a> StreamDecoder<'a> {
    fn new(format: ApiFormat, sse: bool, report: &'a (dyn Fn(String) + Sync)) -> Self {
        Self {
            format,
            sse,
            frame: String::new(),
            reply: ReviewReply::new(report),
        }
    }

    fn line(&mut self, line: &[u8]) -> Result<bool, String> {
        let line = std::str::from_utf8(line)
            .map_err(|_| "AI 응답 인코딩을 읽을 수 없습니다.")?
            .trim();
        let payload = if self.sse {
            if let Some(data) = line.strip_prefix("data:") {
                self.frame.push_str(data.trim_start());
                self.frame.push('\n');
                return Ok(false);
            }
            if !line.is_empty() {
                return Ok(false);
            }
            std::mem::take(&mut self.frame)
        } else {
            line.to_owned()
        };
        if payload.trim().is_empty() {
            return Ok(false);
        }
        if payload.trim() == "[DONE]" {
            return Ok(true);
        }
        let value: Value = serde_json::from_str(&payload)
            .map_err(|err| format!("AI 응답 스트림 형식 오류: {err}"))?;
        if !value["error"].is_null() {
            let error = value["error"]
                .as_str()
                .or_else(|| value["error"]["message"].as_str())
                .unwrap_or("제공자 응답 오류");
            return Err(format!("AI 응답 오류: {error}"));
        }
        Ok(match self.format {
            ApiFormat::Ollama => {
                let message = &value["message"];
                if message["thinking"]
                    .as_str()
                    .is_some_and(|value| !value.is_empty())
                {
                    self.reply.thinking();
                }
                if let Some(content) = message["content"].as_str() {
                    self.reply.text(content);
                }
                value["done"] == true
            }
            ApiFormat::OpenAi => {
                let choice = &value["choices"][0];
                let delta = &choice["delta"];
                if delta["reasoning"]
                    .as_str()
                    .is_some_and(|value| !value.is_empty())
                    || delta["reasoning_content"]
                        .as_str()
                        .is_some_and(|value| !value.is_empty())
                {
                    self.reply.thinking();
                }
                if let Some(content) = delta["content"].as_str() {
                    self.reply.text(content);
                }
                choice["finish_reason"].is_string()
            }
            ApiFormat::Anthropic => anthropic_event(&value, &mut self.reply),
            ApiFormat::Gemini => {
                let candidate = &value["candidates"][0];
                for part in candidate["content"]["parts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    if part["thought"] == true {
                        // Gemini explicitly marks these fragments as thought summaries.
                        self.reply.thinking();
                    } else if let Some(content) = part["text"].as_str() {
                        self.reply.text(content);
                    }
                }
                candidate["finishReason"].is_string()
            }
        })
    }

    fn finish(mut self) -> String {
        self.reply.check_brief();
        self.reply.reply
    }
}

pub(super) fn anthropic_event(event: &Value, reply: &mut ReviewReply<'_>) -> bool {
    let delta = &event["delta"];
    let block = &event["content_block"];
    match event["type"].as_str() {
        Some("content_block_delta") => match delta["type"].as_str() {
            Some("thinking_delta") => reply.thinking(),
            Some("text_delta") => {
                if let Some(content) = delta["text"].as_str() {
                    reply.text(content);
                }
            }
            _ => {}
        },
        Some("content_block_start") => match block["type"].as_str() {
            Some("thinking" | "redacted_thinking") => reply.thinking(),
            Some("tool_use" | "server_tool_use") => reply.tool("실행", &block["name"]),
            Some("text") => {
                if let Some(content) = block["text"].as_str() {
                    reply.text(content);
                }
            }
            _ => {}
        },
        Some("message_stop") => return true,
        _ => {}
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn displays_observed_progress_without_forwarding_thinking_contents() {
        let events = Mutex::new(Vec::new());
        let report = |event| events.lock().unwrap().push(event);
        let mut stream = StreamDecoder::new(ApiFormat::Ollama, false, &report);
        assert!(!stream
            .line(r#"{"message":{"thinking":"private details"}}"#.as_bytes())
            .unwrap());
        assert!(!stream
            .line(r#"{"message":{"content":"검토 요"}}"#.as_bytes())
            .unwrap());
        assert!(!stream
            .line(r#"{"message":{"content":"지: 합성 근거\n답변"}}"#.as_bytes())
            .unwrap());
        assert_eq!(
            *events.lock().unwrap(),
            [
                "AI 추론 중",
                "AI 검토의견 작성 중",
                "AI 검토 요지 · 합성 근거"
            ]
        );
        assert!(stream.line(br#"{"done":true}"#).unwrap());
        assert_eq!(stream.finish(), "검토 요지: 합성 근거\n답변");
    }

    #[test]
    fn hides_anthropic_thinking_blocks_from_streamed_and_full_replies() {
        let mut stream = StreamDecoder::new(ApiFormat::Anthropic, false, &|_| {});
        assert!(!stream
            .line(br#"{"type":"content_block_start","content_block":{"type":"thinking","thinking":""}}"#)
            .unwrap());
        assert!(!stream
            .line(br#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"private"}}"#)
            .unwrap());
        assert!(!stream
            .line(br#"{"type":"content_block_start","content_block":{"type":"redacted_thinking"}}"#)
            .unwrap());
        let text_start = r#"{"type":"content_block_start","content_block":{"type":"text","text":"검토 요지: 합성 근거\n"}}"#;
        assert!(!stream.line(text_start.as_bytes()).unwrap());
        assert!(stream.line(br#"{"type":"message_stop"}"#).unwrap());
        assert_eq!(stream.finish(), "검토 요지: 합성 근거\n");

        let full = serde_json::json!({
            "content": [
                { "type": "thinking", "thinking": "private" },
                { "type": "redacted_thinking", "data": "synthetic" },
                { "type": "text", "text": "검토 요지: 합성 근거\n답변" }
            ]
        });
        assert_eq!(visible_parts(&full["content"]), "검토 요지: 합성 근거\n답변");
    }

    #[test]
    fn decodes_partial_sse_frames_for_each_api() {
        let samples = [
            (
                ApiFormat::Anthropic,
                r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"reply"}}"#,
                r#"{"type":"message_stop"}"#,
            ),
            (
                ApiFormat::OpenAi,
                r#"{"choices":[{"delta":{"content":"reply"}}]}"#,
                "[DONE]",
            ),
            (
                ApiFormat::Gemini,
                r#"{"candidates":[{"content":{"parts":[{"text":"reply"}]}}]}"#,
                r#"{"candidates":[{"finishReason":"STOP"}]}"#,
            ),
        ];
        for (format, output, end) in samples {
            let mut stream = StreamDecoder::new(format, true, &|_| {});
            assert!(!stream.line(format!("data: {output}").as_bytes()).unwrap());
            assert!(!stream.line(b"").unwrap());
            assert!(!stream.line(format!("data: {end}").as_bytes()).unwrap());
            assert!(stream.line(b"").unwrap());
            assert_eq!(stream.finish(), "reply");
        }
    }
}
