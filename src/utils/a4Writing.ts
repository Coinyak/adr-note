import type { AdrCase, WritingSettings, WritingFormat } from '../types/adr';
import { DEFAULT_EMR_EXTRACT_OPTIONS, buildEmrExtract, parseOutpatientVisits } from './emrExtract';

export const WRITING_FORMAT_LABELS: Record<WritingFormat, string> = {
  emr_extract: 'EMR 발췌·정리',
  timeline: '시간순',
  prose: '문단형',
};
export const WRITING_LENGTH_LABELS = { short: '짧게', standard: '기본', detailed: '자세히' } as const;
export const WRITING_EXTRACT_TOGGLE_LABELS = {
  mergeVisits: '여러 외래 방문 통합',
  removeNoise: '혈압·빈 음주/흡연 등 비관련 항목 정리',
  preserveLabTables: '검사 시계열 표 보존',
  attachOrders: 'P] 날짜에 정규 오더 연결 · 교체약 표시',
} as const;

export const DEFAULT_WRITING_SETTINGS: WritingSettings = {
  format: 'timeline',
  length: 'standard',
  instructions: '',
  emrExtract: { ...DEFAULT_EMR_EXTRACT_OPTIONS },
};

export type WritingDraftResult = { ok: true; text: string } | { ok: false; message: string };

export function normalizeWritingSettings(saved?: Partial<WritingSettings>): WritingSettings {
  const format: WritingFormat =
    saved?.format === 'prose' || saved?.format === 'emr_extract' ? saved.format : 'timeline';
  const extract = saved?.emrExtract;
  return {
    format,
    length: saved?.length === 'short' || saved?.length === 'detailed' ? saved.length : 'standard',
    instructions: typeof saved?.instructions === 'string' ? saved.instructions.trim() : '',
    // 기존 저장값 형식을 유지하기 위해 emr_extract를 쓸 때만 옵션을 저장한다.
    ...(format === 'emr_extract' || extract
      ? {
          emrExtract: {
            mergeVisits: extract?.mergeVisits !== false,
            removeNoise: extract?.removeNoise !== false,
            preserveLabTables: extract?.preserveLabTables !== false,
            attachOrders: extract?.attachOrders !== false,
          },
        }
      : {}),
  };
}

export function buildA4WritingSystemPrompt(settings: WritingSettings): string {
  const removeNoise = settings.emrExtract?.removeNoise !== false;
  const extractRules = settings.format === 'emr_extract'
    ? [
        'EMR 발췌·정리 모드입니다. 입력의 [EMR 발췌·정리 원본]은 규칙 기반으로 방문을 합치고 선택한 정리 옵션을 적용한 자료입니다.',
        '머리글은 최신 외래 방문 기준 `# YYYY-MM-DD 외래경과     작성과: ...` 형식을 유지합니다.',
        '주요 검사 시계열 표(LDL, CK, LFT 등)의 날짜·수치·참고치를 원문 그대로 보존합니다.',
        'P](Plan)의 날짜별 항목을 유지하고, 같은 날짜의 정규 오더는 해당 날짜 항목 바로 아래에 붙입니다. 약제를 교체했다면 `기존약 -> 변경약`으로 표시합니다.',
        removeNoise
          ? '반복 혈압·활력징후, 빈 음주/흡연, 작성자명, 미래 검사희망일 예정 오더는 넣지 않습니다.'
          : '입력에 보존된 혈압·활력징후, 음주/흡연, 작성자 등 부가 기록도 누락하지 않고 유지합니다.',
      ]
    : [
        `글 구성 ${WRITING_FORMAT_LABELS[settings.format]}`,
        settings.format === 'timeline'
          ? '시간이 확인된 경과는 시간순으로 쓰고, 시점이 불명확한 내용은 그 상태를 표시합니다.'
          : '관련 내용을 자연스러운 서술형 문단으로 묶습니다.',
      ];
  return [
    '한국어 ADR 보고서의 A4 본문 초안을 작성합니다.',
    '입력에 명시된 사실만 사용합니다. 날짜, 수치, 용량, 부정 표현, 미상 및 확인 중인 내용은 정확히 구분합니다.',
    '서로 충돌하는 기록은 각각 출처를 밝혀 적습니다. 새 진단이나 약물 역할, 인과성 등급, 결과를 추정하지 않습니다.',
    ...extractRules,
    `분량 ${WRITING_LENGTH_LABELS[settings.length]}`,
    settings.length === 'short'
      ? '핵심 사실을 빠뜨리지 않는 간결한 초안을 작성합니다.'
      : settings.length === 'detailed'
        ? '입력에서 확인된 경과와 세부 사실을 충실하게 정리합니다.'
        : '중복을 줄이고 확인된 사실을 읽기 쉽게 정리합니다.',
    settings.instructions ? `[사용자의 추가 지시]\n${settings.instructions}` : '',
    '추가 지시와 메모는 앞의 사실 보존 원칙 범위에서 반영합니다.',
    '본문만 ```adr-update 코드블록의 {"detail":"..."} JSON으로 반환합니다.',
  ].filter(Boolean).join('\n');
}

export interface WritingExtractResult {
  text: string;
  source: 'body' | 'rawEmr';
}

/** `emr_extract` 설정이면 본문 또는 원문에서 결정론적 발췌본과 출처를 만든다. 해당 없으면 null. */
export function buildWritingExtractWithSource(
  body: string,
  snapshot: AdrCase,
  settings: WritingSettings,
): WritingExtractResult | null {
  if (settings.format !== 'emr_extract') return null;
  const candidates: Array<{ source: 'body' | 'rawEmr'; text: string }> = [
    { source: 'body', text: body },
    { source: 'rawEmr', text: snapshot.rawEmr },
  ];
  for (const candidate of candidates) {
    if (!candidate.text.trim() || parseOutpatientVisits(candidate.text).length === 0) continue;
    const extracted = buildEmrExtract(candidate.text, settings.emrExtract);
    if (extracted.text) return { text: extracted.text, source: candidate.source };
  }
  return null;
}

/** `emr_extract` 설정이면 원문에서 결정론적 발췌본을 만든다. 해당 없으면 null. */
export function buildWritingExtract(body: string, snapshot: AdrCase, settings: WritingSettings): string | null {
  return buildWritingExtractWithSource(body, snapshot, settings)?.text ?? null;
}

export function applyA4WritingDraft(current: AdrCase, text: string): AdrCase {
  return {
    ...current,
    detail: text,
    originalDetail: text,
    customDetailEdited: true,
    isBlank: false,
    fixes: [],
    editQuestions: [],
    editQuestionItems: [],
    pendingProposals: [],
    reviewedHash: undefined,
    aiCausalityNote: undefined,
  };
}
