import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { parseAdrUpdateResponse } from '../domain/adrUpdate';
import { compileRules } from '../domain/governance/ruleCompiler';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { buildStepAPrompt } from '../utils/promptStages';
import { normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyParsedReview } from '../workspace/reviewResult';

const shortPrompt = (scope: 'review' | 'edit' | 'write') => buildReportSystemPrompt({
  scope, history: '', reportConfig: DEFAULT_REPORT_CONFIG,
  userRefs: [], pathBCases: [], curCase: createBlankCase(),
});

describe('리뷰 표의 근거와 입력 필드', () => {
  test.each([
    ['단문', shortPrompt('review')],
    ['장문 추출', buildStepAPrompt({ spans: [] })],
  ])('%s에서 환자 필드와 약물별 기록 기준을 한 번씩 제시한다', (_, prompt) => {
    const example = prompt.slice(prompt.lastIndexOf('"patient"')).split('}')[0];
    for (const field of ['height', 'weight', 'ward', 'dept', 'reportDate', 'reporter']) {
      expect(example).toContain('"' + field + '"');
    }
    for (const rule of [
      '실제 투여·복용 시작일', '입원일이나 처방일로 대신하지 않는다',
      '재투여 뒤 최종 종료일', '전처치 후 다시 투여', '재발 여부가 기록되지 않으면',
      '처방만 있거나 미투여', '보류한 기저 복용약', '투여 중이던 수액',
      '목적이 여러 개로 해석되면', '약 이름만으로',
    ]) {
      expect(prompt.split(rule), rule).toHaveLength(2);
    }
  });

  test('첨삭과 쓰기에는 리뷰 전용 지시를 붙이지 않는다', () => {
    for (const scope of ['edit', 'write'] as const) {
      expect(shortPrompt(scope)).not.toContain('재투여 뒤 최종 종료일');
    }
  });

  test('키와 체중의 정수·소수 JSON 값도 단문과 장문에서 동일하게 읽는다', () => {
    const patient = { height: 181, weight: 72.5, regNo: 991, ward: false };
    const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({ patient }) + '\n```');
    const expected = { height: '181', weight: '72.5' };
    if (!parsed.ok) throw new Error('환자 필드가 있는 응답을 읽지 못했습니다.');
    expect(parsed.data.patient).toMatchObject(expected);
    expect(parsed.data.patient?.regNo).toBeFalsy();
    expect(parsed.data.patient?.ward).toBeFalsy();
    expect(normalizeStepAExtraction({ patient }).patient).toEqual(expected);
  });

  test('검증할 수 없는 숫자와 구조화되지 않은 값은 측정치로 사용하지 않는다', () => {
    for (const bad of [-1, 0, Infinity, Number.MAX_SAFE_INTEGER + 1, null, ['160'], { value: 160 }]) {
      const patient = { height: bad, weight: bad, ward: '연습병동' };
      const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({ patient }) + '\n```');
      expect(parsed.ok && parsed.data.patient?.ward).toBe('연습병동');
      expect(parsed.ok && parsed.data.patient?.height).toBeFalsy();
      expect(parsed.ok && parsed.data.patient?.weight).toBeFalsy();
      expect(normalizeStepAExtraction({ patient }).patient).toEqual({ ward: '연습병동' });
    }
  });

  test.each(['short', 'long'])('%s 응답에서 보류 상태와 시작일 공란, 재투여 결과, 환자 값이 유지된다', (path) => {
    const source = '별관병동. 키 162cm, 체중 58kg. 합성정은 어지럼 중단 후 전처치하고 재투여, 재발 없음. 지참약 합성캡슐 보류.';
    const answer = {
      patient: { height: '162', weight: '58', ward: '별관병동' },
      adrRows: [{ term: '어지럼' }],
      drugRows: [
        { drug: '합성정', role: 'suspect', rechallenge: '재투여함 - 재발 안됨', endDate: '' },
        { drug: '합성캡슐', role: 'concomitant', startDate: '', indication: '', note: '보류' },
      ],
      opinion: '재투여 전 전처치가 있었다.',
    };
    const parsed = path === 'short'
      ? parseAdrUpdateResponse('```adr-update\n' + JSON.stringify(answer) + '\n```')
      : buildParsedReview({
          ok: true, mode: 'decomposed', rows: normalizeStepAExtraction(answer), opinion: answer.opinion,
          timeline: [], mapCalls: 0, extractCalls: 1, repairCalls: 0, opinionCalls: 1, llmCalls: 2,
          spans: [], annotations: [], pageIndex: [], compiledRules: compileRules({ reportConfig: DEFAULT_REPORT_CONFIG }),
          evidence: [], ruleEval: null, violations: [], verification: [], repullContext: '', repullHits: [],
        });
    if (!parsed?.ok) throw new Error('리뷰 응답을 읽지 못했습니다.');
    const { working } = applyParsedReview({
      working: createBlankCase(), parsed, sourceDetail: source, sourceRawEmr: source, reportProgress: () => {},
    });
    expect(working.suspectRows[0]).toMatchObject({ endDate: '', rechallenge: '재투여함 - 재발 안됨' });
    expect(working.concomRows[0]).toMatchObject({ startDate: '', indication: '', note: '보류' });
    const meta = Object.fromEntries(working.meta.map(({ k, v }) => [k, v]));
    expect(meta).toMatchObject({ 키: '162', 체중: '58', 병동: '별관병동' });
  });
});
