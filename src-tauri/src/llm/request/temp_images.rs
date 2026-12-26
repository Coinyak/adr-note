use super::parse_data_url_image;
use base64::Engine;
use std::path::{Path, PathBuf};

const MAX_TEMP_IMAGES: usize = 10;
const MAX_TEMP_IMAGE_BYTES: usize = 15 * 1024 * 1024;
const MAX_PNG_DECOMPRESSED_BYTES: usize = 64 * 1024 * 1024;

pub(in crate::llm) struct TempImageDir(PathBuf);

impl TempImageDir {
    pub(in crate::llm) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempImageDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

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

pub(in crate::llm) fn write_temp_images(images: &[String]) -> Result<(TempImageDir, Vec<String>), String> {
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
