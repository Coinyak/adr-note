use super::super::{ProviderKind, is_ollama_cloud_tag};

/// 로컬 Ollama 가중치 모델의 문맥 길이 상한. 호스트 메모리(16GB 등)에서
/// 초장문 프롬프트가 KV 캐시를 무한정 키워 OOM으로 이어지지 않게 제한한다.
pub(crate) const MAX_OLLAMA_LOCAL_CTX: usize = 32_768;

/// 로컬 Ollama(로컬 가중치) 요청에 적용할 `options`를 만든다.
/// Ollama 기본 컨텍스트(4K)는 한국어 첨삭·리뷰 프롬프트를 잘라낼 수 있으므로
/// 입력 길이에 맞춰 4K 단위로 키우되, 16K~`MAX_OLLAMA_LOCAL_CTX` 범위에서 제한한다.
/// 서버 측 대형 컨텍스트를 쓰는 Ollama Cloud와 `*:cloud`·`*-cloud` 모델에는
/// 아무 값도 보내지 않는다.
pub(crate) fn ollama_local_options(
    provider: &ProviderKind,
    model: &str,
    prompt_chars: usize,
) -> Option<serde_json::Value> {
    if *provider != ProviderKind::OllamaLocal {
        return None;
    }
    let normalized = model.trim().to_ascii_lowercase();
    if is_ollama_cloud_tag(&normalized) {
        return None;
    }
    const MIN_CTX: usize = 16_384;
    const CTX_STEP: usize = 4_096;
    const OUTPUT_RESERVE_TOKENS: usize = 4_096;
    // 한국어·영문 혼합 임상 문장은 대략 1.5~2자당 1토큰이다. 잘림을 막기 위해
    // 0.625토큰/자(5/8)로 보수적으로 추정한다.
    let estimated_tokens = prompt_chars.saturating_mul(5) / 8;
    let required = estimated_tokens.saturating_add(OUTPUT_RESERVE_TOKENS);
    let rounded = required.max(MIN_CTX).div_ceil(CTX_STEP) * CTX_STEP;
    let num_ctx = rounded.min(MAX_OLLAMA_LOCAL_CTX);
    Some(serde_json::json!({ "num_ctx": num_ctx }))
}

#[cfg(test)]
mod tests {
    use super::{MAX_OLLAMA_LOCAL_CTX, ollama_local_options};
    use crate::llm::ProviderKind;

    #[test]
    fn clamps_local_ollama_context_for_very_long_prompts() {
        let options = ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 500_000)
            .expect("local options");
        assert_eq!(options["num_ctx"], MAX_OLLAMA_LOCAL_CTX as u64);
        assert_eq!(
            ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:e4b", 2_000)
                .expect("short options")["num_ctx"],
            16_384
        );
        assert!(ollama_local_options(&ProviderKind::OllamaLocal, "gemma4:31b:cloud", 50_000).is_none());
        assert!(ollama_local_options(&ProviderKind::OllamaCloud, "gemma4:31b", 50_000).is_none());
    }
}
