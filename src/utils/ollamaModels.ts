const KNOWN_DECISION_BASES = new Set(['clef', 'clef-2']);

const DECISION_ERROR_PHRASES = [
  'is a decision model',
  '/v1/systemone',
  '의사결정 전용',
] as const;

function ollamaBaseName(model: string): string {
  const lower = model.trim().toLowerCase();
  const name = lower.split('/').pop() ?? lower;
  const colonIdx = name.indexOf(':');
  const rawBase = colonIdx >= 0 ? name.slice(0, colonIdx) : name;
  return rawBase.endsWith('-cloud') ? rawBase.slice(0, -'-cloud'.length) : rawBase;
}

export function isOllamaProviderId(providerId: string): boolean {
  return providerId === 'ollamaLocal' || providerId === 'ollamaCloud';
}

/** Ollama 로컬 목록에 섞인 `:cloud`/`-cloud` 원격 태그를 판별한다. */
export function isOllamaCloudTag(model: string): boolean {
  const lower = model.trim().toLowerCase();
  return lower.endsWith(':cloud') || lower.endsWith('-cloud');
}

/** Ollama 모델명에서 임베딩 전용 모델을 판별한다. */
export function isOllamaEmbeddingModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  const name = lower.split('/').pop() ?? lower;
  return (
    name.includes('embed') ||
    name.startsWith('bge-') ||
    name.startsWith('bge:') ||
    name.startsWith('all-minilm') ||
    name.startsWith('paraphrase-multilingual')
  );
}

/** 지원 기능 메타데이터가 없을 때 확인된 의사결정 전용 모델(`clef`, `clef-2`)만 구분한다. */
export function isOllamaDecisionModel(model: string): boolean {
  const trimmed = (model || '').trim();
  if (!trimmed) return false;
  return KNOWN_DECISION_BASES.has(ollamaBaseName(trimmed));
}

export function isOllamaChatModel(model: string): boolean {
  const trimmed = (model || '').trim();
  return Boolean(trimmed) && !isOllamaEmbeddingModel(trimmed) && !isOllamaDecisionModel(trimmed);
}

/** Ollama 모델명이 이미지 입력을 처리할 수 있는 멀티모달 채팅 모델인지 판별한다. */
export function isOllamaVisionModel(model: string): boolean {
  if (!isOllamaChatModel(model)) return false;
  const lower = model.trim().toLowerCase();
  const name = lower.split('/').pop() ?? lower;
  if (
    name === 'qwen2.5vl' ||
    [
      'vision',
      '-vl',
      '_vl',
      ':vl',
      'vl-',
      'vl:',
      'llava',
      'bakllava',
      'moondream',
      'minicpm-v',
      'pixtral',
      'internvl',
      'multimodal',
      'omni',
    ].some((token) => name.includes(token))
  ) {
    return true;
  }
  if (
    name.startsWith('llama4') ||
    name.startsWith('gemma4') ||
    name.startsWith('mistral-small3.1') ||
    name.startsWith('mistral-small3.2') ||
    name.startsWith('qwen3.5')
  ) {
    return true;
  }
  return name.startsWith('gemma3') && !name.startsWith('gemma3:1b') && !name.startsWith('gemma3:270m');
}

export function isDecisionOnlyModelError(error?: string): boolean {
  const lower = (error || '').trim().toLowerCase();
  if (!lower) return false;
  return DECISION_ERROR_PHRASES.some((phrase) => lower.includes(phrase));
}

export function formatDecisionOnlyModelError(model?: string): string {
  const label = (model || '').trim();
  if (!label) {
    return '선택한 Ollama 모델은 의사결정 전용(/v1/systemone) 모델이어서 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요. (400)';
  }
  return `선택한 Ollama 모델(${label})은 의사결정 전용(/v1/systemone) 모델이어서 리뷰·일반 채팅에 사용할 수 없습니다. [모델 관리…]에서 채팅 가능 모델로 변경해 주세요. (400)`;
}
