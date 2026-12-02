import type { AdrCase, WritingSettings } from '../types/adr';

export const WRITING_FORMAT_LABELS = { timeline: '시간순', prose: '문단형' } as const;
export const WRITING_LENGTH_LABELS = { short: '짧게', standard: '기본', detailed: '자세히' } as const;

export const DEFAULT_WRITING_SETTINGS: WritingSettings = {
  format: 'timeline',
  length: 'standard',
  instructions: '',
};

export type WritingDraftResult = { ok: true; text: string } | { ok: false; message: string };

export function normalizeWritingSettings(saved?: Partial<WritingSettings>): WritingSettings {
  return {
    format: saved?.format === 'prose' ? 'prose' : 'timeline',
    length: saved?.length === 'short' || saved?.length === 'detailed' ? saved.length : 'standard',
    instructions: typeof saved?.instructions === 'string' ? saved.instructions.trim() : '',
  };
}

export function buildA4WritingSystemPrompt(settings: WritingSettings): string {
  return [
    '한국어 ADR 보고서의 A4 본문 초안을 작성합니다.',
    '입력에 명시된 사실만 사용합니다. 날짜, 수치, 용량, 부정 표현, 미상 및 확인 중인 내용은 정확히 구분합니다.',
    '서로 충돌하는 기록은 각각 출처를 밝혀 적습니다. 새 진단이나 약물 역할, 인과성 등급, 결과를 추정하지 않습니다.',
    `글 구성 ${WRITING_FORMAT_LABELS[settings.format]}`,
    settings.format === 'timeline'
      ? '시간이 확인된 경과는 시간순으로 쓰고, 시점이 불명확한 내용은 그 상태를 표시합니다.'
      : '관련 내용을 자연스러운 서술형 문단으로 묶습니다.',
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
    reviewedAt: undefined,
    reviewedHash: undefined,
    aiCausalityNote: undefined,
  };
}
