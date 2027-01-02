// 개발 위키 '정규화 지도'의 반례 2와 5~7을 지금 동작으로 고정한다. 동작을 바꾸면 위키 표도 함께 고친다.
import { describe, expect, it } from 'vitest';
import { drugIdentityKey as verificationDrugKey } from '../domain/verification/drugIdentity';
import { resolveSentencePairAttribution } from '../domain/opinionPairAttribution';
import { parseAdrUpdateResponse } from '../utils/adrResponseParser';
import { classifyDrugMatch, drugIdentityKey } from '../utils/drugStructure';
import { normalizeModelText } from '../utils/modelText';
import { parseStepCReply } from '../workspace/ai/longEmrPipelineSupport';
import { mergeClarificationQuestions } from '../workspace/clarification';
import { pairKey } from '../workspace/pairEvaluation';
import type { EditQuestionItem } from '../types/adr';

describe('정규화 지도 2: 확인 질문의 답변 승계', () => {
  const ask = (unit: string, extra: Partial<EditQuestionItem>): EditQuestionItem => ({
    id: unit, question: `가상 수치 ${unit} 맞습니까?`, options: [{ label: '확인', value: '확인' }], targetDrug: '합성약 A', targetAdr: '발진', ...extra,
  });
  const statusAfter = (extra: Partial<EditQuestionItem>) => mergeClarificationQuestions(
    [ask('10⁹/L', { ...extra, status: 'answered', selectedOption: '확인' })], [ask('109/L', { ...extra, status: 'open' })],
  ).find((item) => item.question.includes('109/L'))?.status;

  it('일반 질문은 단위 표기가 바뀌면 다시 묻는다', () => {
    expect(statusAfter({ slot: 'onset' })).toBe('open');
  });

  it('귀속 질문과 key가 있는 질문은 문구를 비교하지 않아 이전 답이 이어진다', () => {
    expect(statusAfter({ slot: 'attribution' })).toBe('answered');
    expect(statusAfter({ slot: 'onset', key: 'k1' })).toBe('answered');
  });
});

describe('정규화 지도 5: WHO 의견 귀속', () => {
  const pairs = [{ drug: '합성정 하늘 8mg (성분나)', term: '발진' }];

  // 아직 남은 결함이다. 고치면 이 테스트가 실패하므로 it로 바꾸고 위키 표를 갱신한다.
  it.fails('함량 없이 적은 다른 약의 문장을 표의 약에 연결하지 않는다', () => {
    const sentence = '발진은 가상약 바다와 관련하여 WHO-UMC Probable로 판단한다.';
    expect(resolveSentencePairAttribution(sentence, pairs).kind).not.toBe('pair');
  });
});

describe('정규화 지도 6: 약물 키의 용도', () => {
  const tight = '가상제제 모래 8mg';
  const spaced = '가상제제 모래 8 mg';
  const other = '가상제제 모래 4mg';

  it('띄어쓰기만 다른 함량은 구조상 같지만 쌍 키는 다르다', () => {
    expect(classifyDrugMatch(tight, spaced)).toBe('exact');
    expect(drugIdentityKey(tight)).toBe(drugIdentityKey(spaced));
    expect(pairKey('발진', tight)).not.toBe(pairKey('발진', spaced));
  });

  it('함량이 다른 약은 구조상 충돌이지만 검증용 약물 키는 같다', () => {
    expect(classifyDrugMatch(tight, other)).toBe('conflict');
    expect(verificationDrugKey(tight)).toBe(verificationDrugKey(other));
  });
});

describe('정규화 지도 7: AI 응답과 원문', () => {
  const short = (text: string) => {
    const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({ opinion: text }) + '\n```');
    return parsed.ok ? parsed.data.opinion : undefined;
  };
  const stepC = (text: string) => parseStepCReply(JSON.stringify({ opinion: text, detail: text }));

  it('특수 공백과 일부 줄표는 ASCII로 바뀌고 위첨자와 긴 줄표는 남는다', () => {
    expect(normalizeModelText('수치\u00a0\u22121 A\u2013B A\u2014B 10⁹/L')).toBe('수치 -1 A-B A\u2014B 10⁹/L');
  });

  it('같은 모델 문장도 읽는 파서에 따라 결과가 다르다', () => {
    const text = '문장  사이 원문 (S003)';
    expect(short(text)).toBe(text);
    expect(stepC(text).opinion).toBe('문장 사이 원문');
    expect(stepC(text).detail).toBe(text);
  });
});
