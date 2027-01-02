import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { applyStructuredProposal, parseAdrUpdateResponse } from '../domain/adrUpdate';
import { keepMeasures } from '../domain/patientMeasures';
import { compileRules } from '../domain/governance/ruleCompiler';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import { EXTRACT_PATIENT_RULE, REVIEW_PATIENT_RULE } from '../utils/patientFields';
import { buildStepAPrompt } from '../utils/promptStages';
import { normalizeStepAExtraction } from '../workspace/ai/longEmrPipelineSupport';
import { buildParsedReview } from '../workspace/ai/reviewReplySpans';
import { applyParsedReview } from '../workspace/reviewResult';

const shortPrompt = () => buildReportSystemPrompt({
  scope: 'review', history: '', reportConfig: DEFAULT_REPORT_CONFIG,
  userRefs: [], pathBCases: [], curCase: createBlankCase(),
});

describe('리뷰의 환자 항목과 표 전달', () => {
  test.each([
    ['단문', shortPrompt(), REVIEW_PATIENT_RULE],
    ['장문 추출', buildStepAPrompt({ spans: [] }), EXTRACT_PATIENT_RULE],
  ])('%s에서 키·체중·병동까지 같은 환자 항목을 한 번씩 요청한다', (_, prompt, rule) => {
    const example = prompt.slice(prompt.lastIndexOf('"patient"')).split('}')[0];
    for (const field of ['height', 'weight', 'ward', 'dept']) {
      expect(example).toContain('"' + field + '"');
    }
    expect(prompt.split(rule)).toHaveLength(2);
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

  test('장문 추출은 보고일과 보고자를 요청하지 않고, 적어 둔 병동·보고일·보고자는 AI 값으로 바꾸지 않는다', () => {
    const stepA = buildStepAPrompt({ spans: [] });
    for (const field of ['reportDate', 'reporter']) expect(stepA).not.toContain(field);

    const mine = [{ k: '병동', v: '72병동' }, { k: '보고일', v: '2026-12-01' }, { k: '보고자', v: '약사 B' }];
    const { rest, warning } = keepMeasures(mine, { ward: '11병동', reportDate: '2025-11-22', reporter: '간호사 A', dept: '내과' });
    expect(rest).toEqual({ dept: '내과' });
    expect(warning).toContain('병동 72병동(AI 값 11병동), 보고일 2026-12-01(AI 값 2025-11-22), 보고자 약사 B(AI 값 간호사 A)');
    expect(keepMeasures(mine, { ward: '72', reporter: '약사B' })).toEqual({ rest: {} });
    expect(keepMeasures([], { ward: '11병동' })).toEqual({ rest: { ward: '11병동' } });
    expect(keepMeasures([{ k: '병동', v: '172병동' }], { ward: '72' }).warning).toContain('172병동');

    // 실제로 반영한 뒤에도 적어 둔 표기가 그대로다.
    const before = { ...createBlankCase(), meta: mine };
    const apply = (patient: Record<string, string>) => applyStructuredProposal(before, {
      id: 'p', kind: 'patient', label: '', summary: '', payload: { patient }, applied: false,
    }).meta.map(({ v }) => v);
    expect(apply({ ward: '72', reporter: '약사B' })).toEqual(['72병동', '2026-12-01', '약사 B']);
    expect(apply({ ward: '11병동', dept: '내과' })).toEqual(['72병동', '2026-12-01', '약사 B', '내과']);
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
