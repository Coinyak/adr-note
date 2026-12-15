use super::discovery::{detect_providers, fetch_antigravity_models, resolve_binary};
use super::stream_progress::ApiFormat;
use super::{
    antigravity_effort_suffix, antigravity_tier_model, build_antigravity_args_with_available,
    build_cli_args_with_options, build_ollama_chat_endpoint, cli_progress, ensure_data_url,
    error_with_sources, is_ollama_cloud_tag,
    load_secret, parse_data_url_image, prepare_cli_stdin, stream_progress,
    strip_data_url_prefix, validate_provider_url, LlmChatRequest, LlmChatResponse, ProviderKind,
};
use crate::clinical::phi::{mask_phi_with_terms, unmask_phi};
use base64::Engine;
use std::path::{Path, PathBuf};
use std::process::Stdio;
#[cfg(windows)]
use tokio::io::AsyncWriteExt;

mod providers;
pub(super) use providers::*;

const MAX_TEMP_IMAGES: usize = 10;
const MAX_TEMP_IMAGE_BYTES: usize = 15 * 1024 * 1024;

pub(super) struct TempImageDir(PathBuf);

impl TempImageDir {
    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempImageDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

const MAX_PNG_DECOMPRESSED_BYTES: usize = 64 * 1024 * 1024;

fn validate_png_bytes(bytes: &[u8]) -> Result<(), String> {
    const SIG: [u8; 8] = [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n'];
    if bytes.len() < SIG.len() + 12 || !bytes.starts_with(&SIG) {
        return Err("올바른 PNG 이미지 파일이 아닙니다.".into());
    }
    let mut pos = SIG.len();
    let mut chunk_idx = 0usize;
    let mut seen_ihdr = false;
    let mut seen_iend = false;
    let mut idat = Vec::new();
    while pos < bytes.len() {
        let len_end = pos.checked_add(8).ok_or_else(|| "손상된 PNG 청크입니다.".to_string())?;
        if len_end + 4 > bytes.len() {
            return Err("손상된 PNG 청크 헤더입니다.".into());
        }
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        let kind = &bytes[pos + 4..pos + 8];
        let data_start = len_end;
        let data_end = data_start.checked_add(len).ok_or_else(|| "손상된 PNG 데이터입니다.".to_string())?;
        let next_pos = data_end.checked_add(4).ok_or_else(|| "손상된 PNG CRC입니다.".to_string())?;
        if next_pos > bytes.len() {
            return Err("PNG 이미지 데이터가 중간에 잘려 있습니다.".into());
        }
        let data = &bytes[data_start..data_end];
        if chunk_idx == 0 {
            if kind != b"IHDR" || len != 13 {
                return Err("PNG IHDR 헤더가 올바르지 않습니다.".into());
            }
            let width = u32::from_be_bytes([data[0], data[1], data[2], data[3]]);
            let height = u32::from_be_bytes([data[4], data[5], data[6], data[7]]);
            if width == 0 || height == 0 {
                return Err("PNG 이미지 크기가 올바르지 않습니다.".into());
            }
            seen_ihdr = true;
        } else if kind == b"IDAT" {
            idat.extend_from_slice(data);
        } else if kind == b"IEND" {
            if len != 0 {
                return Err("PNG IEND 청크가 올바르지 않습니다.".into());
            }
            seen_iend = true;
            break;
        }
        pos = next_pos;
        chunk_idx += 1;
    }
    if !seen_ihdr || !seen_iend || idat.is_empty() {
        return Err("PNG 이미지 구조가 완전하지 않습니다.".into());
    }
    let mut decoder = flate2::read::ZlibDecoder::new(&idat[..]);
    let mut buf = [0u8; 8192];
    let mut total = 0usize;
    loop {
        let n = std::io::Read::read(&mut decoder, &mut buf)
            .map_err(|_| "PNG 이미지 압축 스트림이 손상되었습니다.".to_string())?;
        if n == 0 {
            break;
        }
        total = total.saturating_add(n);
        if total > MAX_PNG_DECOMPRESSED_BYTES {
            return Err("PNG 이미지 디코딩 크기가 허용 범위를 초과했습니다.".into());
        }
    }
    if total == 0 {
        return Err("PNG 이미지 데이터가 비어 있습니다.".into());
    }
    Ok(())
}

fn validate_jpeg_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return Err("올바른 JPEG 이미지 파일이 아닙니다.".into());
    }
    let mut pos = 2usize;
    let mut seen_sof = false;
    let mut seen_sos = false;
    let mut seen_eoi = false;
    while pos < bytes.len() {
        if bytes[pos] != 0xFF {
            return Err("손상된 JPEG 마커입니다.".into());
        }
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        let marker = bytes[pos];
        pos += 1;
        if marker == 0xD9 {
            seen_eoi = true;
            break;
        }
        if marker == 0x00 || marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            continue;
        }
        if pos + 2 > bytes.len() {
            return Err("JPEG 세그먼트 길이가 손상되었습니다.".into());
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > bytes.len() {
            return Err("JPEG 이미지 세그먼트가 중간에 잘려 있습니다.".into());
        }
        let payload = &bytes[pos + 2..pos + seg_len];
        if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) {
            if payload.len() < 5 {
                return Err("JPEG SOF 헤더가 손상되었습니다.".into());
            }
            let height = u16::from_be_bytes([payload[1], payload[2]]);
            let width = u16::from_be_bytes([payload[3], payload[4]]);
            if width == 0 || height == 0 {
                return Err("JPEG 이미지 크기가 올바르지 않습니다.".into());
            }
            seen_sof = true;
        }
        pos += seg_len;
        if marker == 0xDA {
            seen_sos = true;
            while pos + 1 < bytes.len() {
                if bytes[pos] == 0xFF {
                    let next = bytes[pos + 1];
                    if next != 0x00 && !(0xD0..=0xD7).contains(&next) {
                        break;
                    }
                    pos += 2;
                    continue;
                }
                pos += 1;
            }
        }
    }
    if !seen_sof || !seen_sos || !seen_eoi {
        return Err("JPEG 이미지 구조가 완전하지 않습니다.".into());
    }
    Ok(())
}

fn validate_gif_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 14 || !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return Err("올바른 GIF 이미지 파일이 아닙니다.".into());
    }
    let width = u16::from_le_bytes([bytes[6], bytes[7]]);
    let height = u16::from_le_bytes([bytes[8], bytes[9]]);
    if width == 0 || height == 0 || bytes.last() != Some(&0x3B) {
        return Err("GIF 이미지 구조가 완전하지 않습니다.".into());
    }
    Ok(())
}

fn validate_webp_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 20 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return Err("올바른 WEBP 이미지 파일이 아닙니다.".into());
    }
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    if riff_size < 12 || riff_size.checked_add(8).is_none_or(|n| n > bytes.len()) {
        return Err("WEBP 컨테이너 크기가 손상되었습니다.".into());
    }
    let fourcc = &bytes[12..16];
    let chunk_len = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) as usize;
    if 20usize.checked_add(chunk_len).is_none_or(|n| n > bytes.len()) {
        return Err("WEBP 이미지 청크가 손상되었습니다.".into());
    }
    match fourcc {
        b"VP8 " => {
            if chunk_len < 10 || (bytes[20] & 1) != 0 || bytes[23..26] != [0x9D, 0x01, 0x2A] {
                return Err("WEBP VP8 프레임이 올바르지 않습니다.".into());
            }
            let width = u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF;
            let height = u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF;
            if width == 0 || height == 0 {
                return Err("WEBP 이미지 크기가 올바르지 않습니다.".into());
            }
        }
        b"VP8L" => {
            if chunk_len < 5 || bytes[20] != 0x2F {
                return Err("WEBP VP8L 헤더가 올바르지 않습니다.".into());
            }
        }
        b"VP8X" => {
            if chunk_len < 10 {
                return Err("WEBP VP8X 헤더가 올바르지 않습니다.".into());
            }
        }
        _ => return Err("지원하지 않는 WEBP 청크 형식입니다.".into()),
    }
    Ok(())
}

fn validate_image_bytes(mime: &str, bytes: &[u8]) -> Result<&'static str, String> {
    match mime {
        "image/png" => {
            validate_png_bytes(bytes)?;
            Ok("png")
        }
        "image/jpeg" | "image/jpg" => {
            validate_jpeg_bytes(bytes)?;
            Ok("jpg")
        }
        "image/webp" => {
            validate_webp_bytes(bytes)?;
            Ok("webp")
        }
        "image/gif" => {
            validate_gif_bytes(bytes)?;
            Ok("gif")
        }
        _ => Err(format!("지원하지 않는 이미지 형식입니다: {mime}")),
    }
}

pub(super) fn write_temp_images(images: &[String]) -> Result<(TempImageDir, Vec<String>), String> {
    if images.len() > MAX_TEMP_IMAGES {
        return Err(format!("첨부 이미지는 한 번에 최대 {MAX_TEMP_IMAGES}장까지 전송할 수 있습니다."));
    }
    let dir_path = std::env::temp_dir().join(format!("adr-note-img-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir_path)
        .map_err(|e| format!("임시 이미지 폴더를 준비하지 못했습니다: {e}"))?;
    let guard = TempImageDir(dir_path);
    let mut filenames = Vec::with_capacity(images.len());
    for (idx, raw) in images.iter().enumerate() {
        let (mime, b64) = parse_data_url_image(raw);
        let cleaned: String = b64.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(cleaned.as_bytes())
            .map_err(|_| "첨부 이미지 데이터(base64)를 디코딩하지 못했습니다.".to_string())?;
        if bytes.is_empty() || bytes.len() > MAX_TEMP_IMAGE_BYTES {
            return Err("첨부 이미지 크기가 올바르지 않거나 15MB 제한을 초과했습니다.".into());
        }
        let ext = validate_image_bytes(mime, &bytes)?;
        let filename = format!("attachment_{}.{ext}", idx + 1);
        std::fs::write(guard.path().join(&filename), bytes)
            .map_err(|e| format!("임시 이미지 저장에 실패했습니다: {e}"))?;
        filenames.push(filename);
    }
    Ok((guard, filenames))
}

/// 시스템·모든 대화 턴·현재 사용자 요청을 하나의 마스킹 토큰 집합으로 치환한다.
/// 턴마다 따로 마스킹하면 `[MASK_1]`이 서로 다른 원문을 가리켜 복원이 틀어지므로,
/// 고유 구분자로 합쳐 한 번에 마스킹한 뒤 다시 나눈다.
fn mask_chat_parts(
    system: &str,
    history: &[super::LlmChatMessage],
    user: &str,
    names: &[&str],
    extra: &[&str],
    structured: &[crate::clinical::phi::StructuredPhiTerm],
) -> (String, Vec<super::LlmChatMessage>, String, std::collections::HashMap<String, String>) {
    let separator = format!("\n\u{1e}ADR_NOTE_TURN_{}\u{1e}\n", uuid::Uuid::new_v4().simple());
    let mut parts: Vec<String> = Vec::with_capacity(history.len() + 2);
    parts.push(system.to_string());
    parts.extend(history.iter().map(|message| message.content.clone()));
    parts.push(user.to_string());
    let masked = mask_phi_with_terms(&parts.join(&separator), names, extra, structured);
    let split: Vec<&str> = masked.masked_text.split(&separator).collect();
    if split.len() == parts.len() {
        let masked_system = split.first().copied().unwrap_or_default().to_string();
        let masked_user = split.last().copied().unwrap_or_default().to_string();
        let masked_history = history
            .iter()
            .enumerate()
            .map(|(index, message)| super::LlmChatMessage {
                role: message.role.clone(),
                content: split.get(index + 1).copied().unwrap_or_default().to_string(),
            })
            .collect();
        return (masked_system, masked_history, masked_user, masked.tokens);
    }
    // 구분자가 원문과 충돌한 드문 경우에는 턴을 포기하고 기존 단일 프롬프트로
    // 마스킹한다. 원문이 그대로 전송되는 것보다 안전하다.
    let combined = format!("{system}\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n{user}");
    let masked = mask_phi_with_terms(&combined, names, extra, structured);
    let (sys_part, usr_part) = masked
        .masked_text
        .split_once("\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n")
        .unwrap_or(("", masked.masked_text.as_str()));
    (sys_part.to_string(), Vec::new(), usr_part.to_string(), masked.tokens)
}

pub async fn send_llm_chat(
    req: LlmChatRequest,
    progress: Option<tauri::ipc::Channel<String>>,
) -> Result<LlmChatResponse, String> {
    let effective = if req.config.provider == ProviderKind::Auto {
        let statuses = detect_providers(&req.config).await;
        let has_images = !req.images_base64.is_empty();
        choose_auto_provider(&statuses, has_images).ok_or_else(|| {
            if has_images && statuses.iter().any(|s| s.available) {
                "첨부 이미지를 처리할 수 있는 멀티모달 AI(Antigravity CLI, API 키 또는 로컬 Ollama 비전 모델)가 연결되어 있지 않습니다.".to_string()
            } else {
                "연결된 AI가 없습니다. 상단 [LLM · API]에서 사용할 AI를 연결하세요.".to_string()
            }
        })?
    } else {
        req.config.provider.clone()
    };

    validate_provider_url(&effective, &req.config)?;

    let configured_local_model = if !req.config.model.trim().is_empty() {
        req.config.model.trim().to_string()
    } else {
        preferred_visible_model(&req.config, &effective).unwrap_or_default()
    };
    let is_local =
        effective == ProviderKind::OllamaLocal && !is_ollama_cloud_tag(&configured_local_model);
    let phi_active = !is_local && req.config.mask_phi_for_cloud;
    if phi_active && !req.images_base64.is_empty() && !req.allow_cloud_images {
        return Err(
            "클라우드 PHI 마스킹이 켜져 있습니다. 전송 전 확인 창에서 첨부 이미지의 개인정보를 확인·가린 뒤 전송하거나 로컬 Ollama를 사용해 주세요.".into(),
        );
    }
    let names_ref: Vec<&str> = req.patient_names.iter().map(String::as_str).collect();
    let extra_ref: Vec<&str> = req.extra_mask_terms.iter().map(String::as_str).collect();
    // 모든 대화 턴을 같은 마스킹 토큰 집합으로 치환해 API·CLI 어느 경로로도
    // 이전 턴의 환자 정보가 원문 그대로 나가지 않게 한다.
    let history_input: Vec<super::LlmChatMessage> = req
        .messages
        .iter()
        .filter(|message| {
            let role = message.role.trim().to_ascii_lowercase();
            (role == "user" || role == "assistant") && !message.content.trim().is_empty()
        })
        .take(40)
        .cloned()
        .collect();
    let (mut masked_system, masked_history, masked_user, mask_tokens) = if phi_active {
        mask_chat_parts(
            &req.system_prompt,
            &history_input,
            &req.user_prompt,
            &names_ref,
            &extra_ref,
            &req.structured_mask_terms,
        )
    } else {
        (
            req.system_prompt.clone(),
            history_input.clone(),
            req.user_prompt.clone(),
            Default::default(),
        )
    };

    let streaming = progress.is_some();
    if should_inject_stream_review_brief(
        streaming,
        &effective,
        &masked_system,
        req.inject_stream_review_brief,
    ) {
        masked_system.push_str(STREAM_REVIEW_BRIEF);
    }
    let report = |message: String| {
        if let Some(channel) = &progress {
            let message = if phi_active {
                mask_phi_with_terms(
                    &message,
                    &names_ref,
                    &extra_ref,
                    &req.structured_mask_terms,
                )
                .masked_text
            } else {
                message
            };
            let _ = channel.send(message);
        }
    };
    let cli_guard = if matches!(
        effective,
        ProviderKind::CodexCli
            | ProviderKind::ClaudeCli
            | ProviderKind::GeminiCli
            | ProviderKind::AntigravityCli
    ) {
        if req.images_base64.is_empty() {
            "\n\n[도구 사용 제한]\n이 요청은 ADR Note 앱 내부 텍스트 전용 호출입니다. 웹 검색·브라우저·터미널·파일·MCP 등 외부 도구를 호출하지 말고, 제공된 프롬프트 내용만으로 즉시 답변하세요."
        } else {
            "\n\n[도구 사용 제한]\n이 요청은 ADR Note 앱 내부 호출입니다. 첨부 이미지 확인을 위한 read_file 외에 웹 검색·브라우저·터미널·MCP 등 다른 외부 도구는 호출하지 마세요."
        }
    } else {
        ""
    };
    let history_transcript = masked_history
        .iter()
        .map(|message| {
            format!(
                "{}: {}",
                if message.role.eq_ignore_ascii_case("user") { "사용자" } else { "AI" },
                message.content
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let history_block = if history_transcript.is_empty() {
        String::new()
    } else {
        format!("\n\n[이전 대화]\n{history_transcript}")
    };
    let full_prompt = format!("{masked_system}{history_block}\n\n[사용자 요청]\n{masked_user}{cli_guard}");

    let resolved_model = if !req.config.model.trim().is_empty() {
        req.config.model.trim().to_string()
    } else {
        preferred_visible_model(&req.config, &effective).unwrap_or_default()
    };
    // Antigravity는 감지·설정된 모델 목록에 대상 티어가 없으면 접미사를 바꾸지 않는다.
    let mut antigravity_available: Vec<String> = req
        .config
        .visible_models
        .get("antigravityCli")
        .cloned()
        .unwrap_or_default();
    if effective == ProviderKind::AntigravityCli
        && antigravity_available.is_empty()
        && antigravity_effort_suffix(&resolved_model).is_some()
    {
        if let Some(bin) = resolve_binary("agy") {
            antigravity_available = fetch_antigravity_models(&bin).await.unwrap_or_default();
        }
    }
    let resolved_model = if effective == ProviderKind::AntigravityCli {
        antigravity_tier_model(
            &resolved_model,
            &req.config.reasoning_effort,
            &antigravity_available,
        )
    } else {
        resolved_model
    };

    // Subscription CLI path (Antigravity supports workspace-isolated image files; others stay text-only)
    if let Some((bin_name, mut args)) = build_cli_args_with_options(
        &effective,
        &full_prompt,
        &resolved_model,
        &req.config.reasoning_effort,
    ) {
        if !req.images_base64.is_empty() && effective != ProviderKind::AntigravityCli {
            return Err("이 구독 CLI 경로는 이미지 첨부를 지원하지 않습니다. Google Antigravity CLI(agy), API 키 또는 로컬 Ollama 멀티모달 모델을 선택해 주세요.".into());
        }
        let bin = if effective == ProviderKind::CodexCli {
            crate::managed_codex::select_local(resolve_binary(&bin_name)).await
        } else { resolve_binary(&bin_name) }
            .ok_or_else(|| format!("'{bin_name}' 구독 CLI가 설치되어 있지 않습니다. 터미널에서 로그인하거나 API/Ollama를 선택하세요."))?;
        if effective == ProviderKind::CodexCli {
            let local_mcps = crate::codex_proofread::configured_codex_mcp_server_names();
            crate::codex_proofread::disable_configured_mcp_servers(&mut args, &local_mcps)
                .map_err(str::to_owned)?;
        }
        if effective == ProviderKind::CodexCli && req.proofread {
            // `codex mcp list` 서브프로세스 없이 로컬 config.toml에서 읽은 이름을 쓴다.
            let names = crate::codex_proofread::configured_codex_mcp_server_names();
            crate::codex_proofread::configure(&mut args, &req.config.reasoning_effort, &names)
                .map_err(str::to_owned)?;
        }
        let is_windows_batch = cfg!(windows)
            && bin.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| {
                ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
            });
        let _use_stdin = prepare_cli_stdin(&effective, &mut args, cfg!(windows), is_windows_batch);

        let mut command = crate::background_process::command(bin);
        command.stdin(Stdio::null()).kill_on_drop(true);
        let raw_reply = if effective == ProviderKind::AntigravityCli {
            let (_image_dir, agy_prompt, agy_args) = if !req.images_base64.is_empty() {
                let (dir, filenames) = write_temp_images(&req.images_base64)?;
                command.current_dir(dir.path());
                let prompt_with_images = format!(
                    "[첨부 이미지]\n현재 작업 폴더의 이미지 파일만 read_file로 확인해 요청에 반영하세요: {}\n\n{full_prompt}",
                    filenames.join(", ")
                );
                let img_args = build_antigravity_args_with_available(
                    &resolved_model,
                    &req.config.reasoning_effort,
                    true,
                    &antigravity_available,
                );
                (Some(dir), prompt_with_images, img_args)
            } else {
                command.current_dir(std::env::temp_dir());
                let text_args = build_antigravity_args_with_available(
                    &resolved_model,
                    &req.config.reasoning_effort,
                    false,
                    &antigravity_available,
                );
                (None, full_prompt.clone(), text_args)
            };
            command.args(&agy_args);
            let agy_stdin = format!(
                "{}\n",
                serde_json::json!({
                    "event": "user",
                    "message": { "content": agy_prompt }
                })
            );
            cli_progress::run(command, Some(agy_stdin.as_str()), &effective, report).await?
        } else if streaming {
            match effective {
                ProviderKind::CodexCli => {
                    command.arg("exec").args(["--json", "-c", r#"model_reasoning_summary="auto""#]).args(&args[1..]);
                }
                ProviderKind::ClaudeCli => {
                    command.args(["--output-format", "stream-json", "--verbose", "--include-partial-messages"]).args(&args);
                }
                ProviderKind::GeminiCli => {
                    command.args(["--output-format", "stream-json"]).args(&args);
                }
                _ => unreachable!("only subscription CLI providers build command arguments"),
            }
            cli_progress::run(command, _use_stdin.then_some(full_prompt.as_str()), &effective, report).await?
        } else {
            command.args(&args);
            let run = async {
                #[cfg(not(windows))]
                {
                    command.output().await
                }
                #[cfg(windows)]
                {
                    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
                    let mut child = crate::background_process::wrap_job(command).spawn()?;
                    let mut stdin = child.stdin().take().expect("piped CLI stdin");
                    let prompt = if _use_stdin { full_prompt.as_bytes() } else { b"" };
                    let (write_result, output) = tokio::join!(
                        async move { stdin.write_all(prompt).await },
                        Box::into_pin(child.wait_with_output()),
                    );
                    let output = output?;
                    if output.status.success() {
                        write_result?;
                    }
                    Ok::<_, std::io::Error>(output)
                }
            };
            let output = run.await
                .map_err(|e| format!("CLI 실행 오류: {e}"))?;
            if !output.status.success() {
                let err = String::from_utf8_lossy(&output.stderr);
                return Err(format!("구독 CLI 오류: {err}"));
            }
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        };
        let reply = if phi_active {
            unmask_phi(&raw_reply, &mask_tokens)
        } else {
            raw_reply
        };
        return Ok(LlmChatResponse {
            reply,
            provider_used: format!("{effective:?}"),
            model_used: (!resolved_model.is_empty()).then_some(resolved_model.clone()),
            phi_masked: phi_active,
        });
    }

    // 생성 시간은 제한하지 않고 연결 실패만 빠르게 감지한다.
    let mut client_builder = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10));
    if is_local {
        client_builder = client_builder
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy();
    }
    let client = client_builder.build().map_err(|e| e.to_string())?;

    let mut model_used = String::new();
    let raw_reply = match &effective {
        ProviderKind::OllamaLocal | ProviderKind::OllamaCloud => {
            let endpoint = build_ollama_chat_endpoint(&effective, &req.config);
            let model: String = if !resolved_model.is_empty() {
                resolved_model.clone()
            } else if effective == ProviderKind::OllamaCloud {
                "gemma4:31b".into()
            } else {
                let tags_url = format!("{}/api/tags", req.config.ollama_local_url.trim_end_matches('/'));
                let mut first_local = None;
                if let Ok(probe) = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_millis(2000))
                    .redirect(reqwest::redirect::Policy::none())
                    .no_proxy()
                    .build()
                {
                    if let Ok(resp) = probe.get(&tags_url).send().await {
                        if resp.status().is_success() {
                            if let Ok(json) = resp.json::<serde_json::Value>().await {
                                let tags: Vec<String> = json["models"]
                                    .as_array()
                                    .map(|arr| {
                                        arr.iter()
                                            .filter_map(|m| m["name"].as_str().map(String::from))
                                            .collect()
                                    })
                                    .unwrap_or_default();
                                first_local = select_ollama_local_model(
                                    &tags,
                                    !req.images_base64.is_empty(),
                                );
                            }
                        }
                    }
                }
                first_local.unwrap_or_else(|| "qwen2.5:14b".into())
            };
            model_used.clone_from(&model);
            let user_msg = if req.images_base64.is_empty() {
                serde_json::json!({ "role": "user", "content": masked_user })
            } else {
                let imgs: Vec<String> = req.images_base64.iter().map(|s| strip_data_url_prefix(s)).collect();
                serde_json::json!({ "role": "user", "content": masked_user, "images": imgs })
            };
            let ollama_options = ollama_local_options(
                &effective,
                &model,
                full_prompt.chars().count(),
            );
            let body = build_ollama_request_body_with_history(
                &model,
                &masked_system,
                &masked_history,
                &user_msg,
                streaming,
                &req.config.reasoning_effort,
                ollama_options,
            );
            let mut builder = client.post(&endpoint).json(&body);
            if effective == ProviderKind::OllamaCloud {
                let key = load_secret("ollama_cloud_key")?
                    .ok_or("Ollama Cloud API 키가 설정되지 않았습니다. LLM·구독 설정에서 키를 입력하세요.")?;
                builder = builder.bearer_auth(key);
            }
            let resp = builder.send().await.map_err(|e| format!("Ollama 호출 실패: {}", error_with_sources(&e)))?;
            if !resp.status().is_success() {
                return Err(format!("Ollama 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::Ollama, streaming, &report).await?
        }
        ProviderKind::OpenAiApi | ProviderKind::OpenRouterApi | ProviderKind::CustomOpenAi => {
            let (url, secret_name, default_model) = match effective {
                ProviderKind::OpenRouterApi => ("https://openrouter.ai/api/v1/chat/completions".to_string(), "openrouter_api_key", "openai/gpt-4o"),
                ProviderKind::CustomOpenAi => (
                    format!("{}/chat/completions", req.config.custom_base_url.trim_end_matches('/')),
                    "custom_api_key",
                    "gpt-4o",
                ),
                _ => ("https://api.openai.com/v1/chat/completions".to_string(), "openai_api_key", "gpt-6.2-sol"),
            };
            let optional_key = if effective == ProviderKind::CustomOpenAi {
                load_secret(secret_name)?
            } else {
                Some(
                    load_secret(secret_name)?
                        .ok_or("선택한 API 키가 설정되지 않았습니다. [설정 → AI · 모델]에서 키를 입력하세요.")?,
                )
            };
            let model: String = if resolved_model.is_empty() { default_model.into() } else { resolved_model.clone() };
            model_used.clone_from(&model);
            let user_content = if req.images_base64.is_empty() {
                serde_json::Value::String(masked_user.clone())
            } else {
                let mut parts = vec![serde_json::json!({ "type": "text", "text": masked_user })];
                for img in &req.images_base64 {
                    parts.push(serde_json::json!({
                        "type": "image_url",
                        "image_url": { "url": ensure_data_url(img) }
                    }));
                }
                serde_json::Value::Array(parts)
            };
            let mut body_map = build_openai_request_body_with_history(
                &model,
                &masked_system,
                &masked_history,
                &user_content,
                &req.config.reasoning_effort,
                streaming,
            );
            let post = |body: &serde_json::Map<String, serde_json::Value>| {
                let mut builder = client.post(&url);
                if let Some(key) = &optional_key {
                    builder = builder.bearer_auth(key);
                }
                builder.json(body).send()
            };
            let mut resp = post(&body_map).await
                .map_err(|e| format!("API 호출 실패: {}", error_with_sources(&e)))?;
            let mut read_stream = streaming;
            if !resp.status().is_success() && streaming && effective == ProviderKind::CustomOpenAi {
                let status = resp.status();
                let error = resp.text().await.unwrap_or_default();
                let message = error.to_ascii_lowercase();
                if matches!(status.as_u16(), 400 | 422) && message.contains("stream")
                    && ["not support", "unsupported", "not allowed", "unexpected"].iter().any(|text| message.contains(text))
                {
                    report("AI 연결 · 전체 응답 방식으로 전환".into());
                    body_map.remove("stream");
                    resp = post(&body_map).await
                        .map_err(|e| format!("API 호출 실패: {}", error_with_sources(&e)))?;
                    read_stream = false;
                } else {
                    return Err(format!("API 오류 ({status}): {error}"));
                }
            }
            if !resp.status().is_success() {
                return Err(format!("API 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::OpenAi, read_stream, &report).await?
        }
        ProviderKind::AnthropicApi => {
            let key = load_secret("anthropic_api_key")?
                .ok_or("Anthropic API 키가 설정되지 않았습니다.")?;
            let model: String = if resolved_model.is_empty() { "claude-sonnet-4-20250514".into() } else { resolved_model.clone() };
            model_used.clone_from(&model);
            let user_content = if req.images_base64.is_empty() {
                serde_json::Value::String(masked_user.clone())
            } else {
                let mut parts = Vec::new();
                for img in &req.images_base64 {
                    let (mime, b64) = parse_data_url_image(img);
                    parts.push(serde_json::json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": mime,
                            "data": b64
                        }
                    }));
                }
                parts.push(serde_json::json!({ "type": "text", "text": masked_user }));
                serde_json::Value::Array(parts)
            };
            let body = build_anthropic_request_body_with_history(
                &model,
                &masked_system,
                &masked_history,
                &user_content,
                streaming,
                &req.config.reasoning_effort,
            );
            let mut builder = client
                .post("https://api.anthropic.com/v1/messages")
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01");
            if let Some(beta) = anthropic_effort_beta_header(&model, &body) {
                builder = builder.header("anthropic-beta", beta);
            }
            let resp = builder
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Anthropic 호출 실패: {}", error_with_sources(&e)))?;
            if !resp.status().is_success() {
                return Err(format!("Anthropic 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::Anthropic, streaming, &report).await?
        }
        ProviderKind::GeminiApi => {
            let key = load_secret("gemini_api_key")?
                .ok_or("Gemini API 키가 설정되지 않았습니다.")?;
            let model: String = if resolved_model.is_empty() { "gemini-2.5-flash".into() } else { resolved_model.clone() };
            model_used.clone_from(&model);
            if !model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
                return Err("올바르지 않은 Gemini 모델명입니다.".into());
            }
            let method = if streaming { "streamGenerateContent?alt=sse" } else { "generateContent" };
            let url = format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:{method}");
            let mut parts = vec![serde_json::json!({ "text": masked_user })];
            for img in &req.images_base64 {
                let (mime, b64) = parse_data_url_image(img);
                parts.push(serde_json::json!({
                    "inline_data": {
                        "mime_type": mime,
                        "data": b64
                    }
                }));
            }
            let resp = client
                .post(&url)
                .header("x-goog-api-key", key)
                .json(&build_gemini_request_body_with_history(
                    &masked_system,
                    &masked_history,
                    parts,
                    &req.config.reasoning_effort,
                    &model,
                ))
                .send()
                .await
                .map_err(|e| format!("Gemini 호출 실패: {}", error_with_sources(&e)))?;
            if !resp.status().is_success() {
                return Err(format!("Gemini 오류 ({}): {}", resp.status(), resp.text().await.unwrap_or_default()));
            }
            stream_progress::read_http(resp, ApiFormat::Gemini, streaming, &report).await?
        }
        _ => return Err("지원되지 않는 프로바이더입니다.".into()),
    };

    let reply = if phi_active {
        unmask_phi(&raw_reply, &mask_tokens)
    } else {
        raw_reply
    };

    if reply.trim().is_empty() {
        return Err("AI 응답이 비어 있습니다. 모델명이나 연결 상태를 확인하세요.".into());
    }

    Ok(LlmChatResponse {
        reply,
        provider_used: format!("{effective:?}"),
        model_used: (!model_used.is_empty()).then_some(model_used),
        phi_masked: phi_active,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        anthropic_effort_beta_header, build_anthropic_request_body,
        build_anthropic_request_body_with_history, build_gemini_request_body,
        build_gemini_request_body_with_history, build_ollama_request_body,
        build_ollama_request_body_with_history, build_openai_request_body,
        build_openai_request_body_with_history, choose_auto_provider, gemini_thinking_config,
        mask_chat_parts, ollama_local_options, openai_reasoning_effort,
        select_ollama_local_model, should_inject_stream_review_brief,
    };
    use crate::llm::{LlmChatMessage, ProviderKind, ProviderStatus};

    #[test]
    fn raises_anthropic_max_tokens_and_maps_effort_only_for_supported_models() {
        let user = serde_json::json!("합성 요청");

        // 최신 모델: 상향된 출력 상한, effort, adaptive thinking을 함께 보낸다.
        let modern =
            build_anthropic_request_body("claude-sonnet-5-5", "sys", &user, true, "medium");
        assert_eq!(modern["max_tokens"], 16_384);
        assert_eq!(modern["stream"], true);
        assert_eq!(modern["output_config"]["effort"], "medium");
        assert_eq!(modern["thinking"]["type"], "adaptive");

        // Opus 4.5는 effort만 지원하고 adaptive thinking은 모른다.
        let opus45 = build_anthropic_request_body(
            "claude-opus-4-5-20251101",
            "sys",
            &user,
            false,
            "low",
        );
        assert_eq!(opus45["max_tokens"], 16_384);
        assert_eq!(opus45["output_config"]["effort"], "low");
        assert!(opus45.get("thinking").is_none());

        // 미지원 모델·auto·빈 값에는 output_config와 thinking을 붙이지 않는다.
        for (model, effort) in [
            ("claude-sonnet-4-5-20250929", "high"),
            ("claude-3-5-sonnet-20241022", "high"),
            ("claude-haiku-4-5", "medium"),
            ("claude-opus-5-5", "auto"),
            ("claude-opus-5-5", ""),
        ] {
            let body = build_anthropic_request_body(model, "sys", &user, true, effort);
            assert!(body.get("output_config").is_none(), "{model}/{effort}");
            assert!(body.get("thinking").is_none(), "{model}/{effort}");
        }

        // 구형 계열은 모델별 출력 상한을 유지해 400을 피한다.
        assert_eq!(
            build_anthropic_request_body("claude-3-5-sonnet-20241022", "sys", &user, false, "")
                ["max_tokens"],
            8_192
        );
        assert_eq!(
            build_anthropic_request_body("claude-3-haiku-20240307", "sys", &user, false, "")
                ["max_tokens"],
            4_096
        );
        assert_eq!(
            build_anthropic_request_body("claude-3-7-sonnet-20250219", "sys", &user, false, "")
                ["max_tokens"],
            16_384
        );
    }

    #[test]
    fn injects_stream_review_brief_only_for_adr_update_requests() {
        let edit_prompt = "첨삭\n```adr-update\n{\"title\":\"\"}\n```";
        let review_prompt = "리뷰\n```adr-update\n{}\n```";
        assert!(should_inject_stream_review_brief(
            true,
            &ProviderKind::ClaudeCli,
            edit_prompt,
            None
        ));
        assert!(should_inject_stream_review_brief(
            true,
            &ProviderKind::AnthropicApi,
            review_prompt,
            None
        ));

        // 읽기 전용·일반 질문은 `adr-update`를 언급해도 JSON 블록을 요구하지 않는다.
        let read_only = "이번 요청은 읽기 전용이다. JSON 블록(`adr-update`)을 출력하지 않는다.";
        assert!(!should_inject_stream_review_brief(
            true,
            &ProviderKind::ClaudeCli,
            read_only,
            None
        ));
        let question = "약물·이상반응에 관한 일반 질문이다. 첫 문장부터 바로 본론을 말한다.";
        assert!(!should_inject_stream_review_brief(
            true,
            &ProviderKind::ClaudeCli,
            question,
            None
        ));

        // 명시 플래그는 프롬프트 문자열 패턴보다 우선한다.
        assert!(!should_inject_stream_review_brief(
            true,
            &ProviderKind::ClaudeCli,
            edit_prompt,
            Some(false)
        ));
        assert!(should_inject_stream_review_brief(
            true,
            &ProviderKind::ClaudeCli,
            question,
            Some(true)
        ));

        // 비스트리밍과 Codex CLI에는 붙이지 않는다.
        assert!(!should_inject_stream_review_brief(
            false,
            &ProviderKind::ClaudeCli,
            edit_prompt,
            Some(true)
        ));
        assert!(!should_inject_stream_review_brief(
            true,
            &ProviderKind::CodexCli,
            edit_prompt,
            Some(true)
        ));
    }

    #[test]
    fn maps_reasoning_effort_to_gemini_thinking_config() {
        let low = gemini_thinking_config("gemini-4-hydrogen", "low").unwrap();
        assert_eq!(low["thinkingLevel"], "low");
        assert_eq!(low["includeThoughts"], false);

        let high = gemini_thinking_config("gemini-4-hydrogen", "high").unwrap();
        assert_eq!(high["thinkingLevel"], "high");

        let mixed_case = gemini_thinking_config("Gemini-3-Pro-Preview", "medium").unwrap();
        assert_eq!(mixed_case["thinkingLevel"], "high");
        assert_eq!(
            gemini_thinking_config("Gemini-2.5-Flash", "low").unwrap()["thinkingBudget"],
            1024
        );

        let gemini3_pro_med = gemini_thinking_config("gemini-3-pro-preview", "medium").unwrap();
        assert_eq!(gemini3_pro_med["thinkingLevel"], "high");

        let flash = gemini_thinking_config("gemini-2.5-flash", "medium").unwrap();
        assert_eq!(flash["thinkingBudget"], 8192);
        assert!(flash.get("thinkingLevel").is_none());

        assert!(gemini_thinking_config("gemini-4-hydrogen", "").is_none());
        assert!(gemini_thinking_config("gemini-4-hydrogen", "auto").is_none());
        assert!(gemini_thinking_config("gemini-4-hydrogen", "xhigh").is_none());
        assert!(gemini_thinking_config("gemini-4-hydrogen", "max").is_none());

        // thinkingConfig를 지원하지 않는 구모델에는 아무 값도 보내지 않는다.
        assert!(gemini_thinking_config("gemini-2.0-flash", "low").is_none());
        assert!(gemini_thinking_config("gemini-1.5-pro", "high").is_none());
    }

    #[test]
    fn configures_num_ctx_only_for_local_ollama_weights() {
        // 로컬 가중치 기본값: 16GB RAM을 고려한 16K 컨텍스트.
        let short = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 2_000).unwrap();
        assert_eq!(short["num_ctx"], 16_384);

        // 입력이 길어지면 4K 단위로 올린다(16K → 20K).
        let medium = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 20_000).unwrap();
        assert_eq!(medium["num_ctx"], 20_480);

        // 앱 자체 상한 없이 입력이 길어질수록 컨텍스트도 커진다.
        let long = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 200_000).unwrap();
        assert_eq!(long["num_ctx"], 131_072);

        // 서버 측 대형 컨텍스트를 쓰는 클라우드 모델에는 options를 보내지 않는다.
        for model in ["gemma4:31b-cloud", "gpt-oss:120b:cloud", "qwen3:cloud"] {
            assert!(
                ollama_local_options(&ProviderKind::OllamaLocal, model, 50_000).is_none(),
                "{model}"
            );
        }
        assert!(
            ollama_local_options(&ProviderKind::OllamaCloud, "gemma4:31b", 50_000).is_none()
        );
    }

    #[test]
    fn matches_openai_effort_and_anthropic_beta_header_case_insensitively() {
        assert_eq!(openai_reasoning_effort("GPT-6.2-sol", "auto"), Some("medium"));
        assert_eq!(openai_reasoning_effort("GPT-6.2-sol", "low"), Some("low"));
        assert_eq!(openai_reasoning_effort("O3-mini", "high"), Some("high"));
        assert_eq!(openai_reasoning_effort("gpt-4o", "high"), None);
    }

    #[test]
    fn provider_request_bodies_keep_their_native_shape() {
        let openai = build_openai_request_body(
            "gpt-6.2-sol",
            "system",
            &serde_json::json!("user"),
            "auto",
            true,
        );
        assert_eq!(openai["stream"], serde_json::json!(true));
        assert_eq!(openai["messages"][0]["content"], serde_json::json!("system"));
        assert_eq!(openai["messages"][1]["content"], serde_json::json!("user"));
        assert_eq!(openai["reasoning_effort"], serde_json::json!("medium"));
        assert!(openai.get("think").is_none());

        let ollama = build_ollama_request_body(
            &ProviderKind::OllamaLocal,
            "gemma4:e4b",
            "system",
            &serde_json::json!({ "role": "user", "content": "user", "images": ["abc"] }),
            false,
            "high",
            20_000,
        );
        assert_eq!(ollama["stream"], serde_json::json!(false));
        assert_eq!(ollama["messages"][1]["images"], serde_json::json!(["abc"]));
        assert_eq!(ollama["think"], serde_json::json!(true));
        assert!(ollama["options"]["num_ctx"].as_u64().unwrap() >= 16_384);

        let gemini = build_gemini_request_body(
            "system",
            vec![serde_json::json!({ "text": "user" })],
            "medium",
            "gemini-3-pro-preview",
        );
        assert_eq!(
            gemini["systemInstruction"]["parts"][0]["text"],
            serde_json::json!("system")
        );
        assert_eq!(
            gemini["contents"][0]["parts"][0]["text"],
            serde_json::json!("user")
        );
        assert!(gemini["generationConfig"]["thinkingConfig"].is_object());

        let user = serde_json::json!("합성 요청");
        let opus45 = build_anthropic_request_body("Claude-Opus-4-5-20251101", "sys", &user, false, "high");
        assert_eq!(
            anthropic_effort_beta_header("Claude-Opus-4-5-20251101", &opus45),
            Some("effort-2025-11-24")
        );
        let sonnet55 = build_anthropic_request_body("claude-sonnet-5-5", "sys", &user, false, "high");
        assert_eq!(anthropic_effort_beta_header("claude-sonnet-5-5", &sonnet55), None);
    }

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
    fn skips_ollama_embedding_and_text_only_models_appropriately() {
        let tags = vec![
            "nomic-embed-text:latest".to_string(),
            "qwen3-vl:235b-cloud".to_string(),
            "qwen2.5:14b".to_string(),
            "qwen2.5vl:7b".to_string(),
        ];
        assert_eq!(select_ollama_local_model(&tags, false).as_deref(), Some("qwen2.5:14b"));
        assert_eq!(select_ollama_local_model(&tags, true).as_deref(), Some("qwen2.5vl:7b"));

        let cloud_tag_only_vision = ProviderStatus {
            id: "ollamaLocal".into(),
            label: "Ollama".into(),
            category: "ollama".into(),
            installed: true,
            authenticated: None,
            available: true,
            detail: "ok".into(),
            models: vec!["qwen2.5:14b".into(), "qwen3-vl:235b-cloud".into()],
        };
        assert_eq!(choose_auto_provider(&[cloud_tag_only_vision], true), None);

        let text_only = ProviderStatus {
            id: "ollamaLocal".into(),
            label: "Ollama".into(),
            category: "ollama".into(),
            installed: true,
            authenticated: None,
            available: true,
            detail: "ok".into(),
            models: vec!["nomic-embed-text:latest".into(), "qwen2.5:14b".into()],
        };
        let gemini_api = ProviderStatus {
            id: "geminiApi".into(),
            label: "Gemini".into(),
            category: "api_key".into(),
            installed: true,
            authenticated: None,
            available: true,
            detail: "ok".into(),
            models: vec!["gemini-2.5-flash".into()],
        };
        assert_eq!(choose_auto_provider(&[text_only.clone(), gemini_api.clone()], false), Some(ProviderKind::GeminiApi));
        assert_eq!(choose_auto_provider(&[text_only], true), None);
        assert_eq!(
            choose_auto_provider(
                &[
                    ProviderStatus {
                        id: "ollamaLocal".into(),
                        label: "Ollama".into(),
                        category: "ollama".into(),
                        installed: true,
                        authenticated: None,
                        available: true,
                        detail: "ok".into(),
                        models: vec!["qwen2.5:14b".into()],
                    },
                    gemini_api,
                ],
                true,
            ),
            Some(ProviderKind::GeminiApi)
        );
    }
}
