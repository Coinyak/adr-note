import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { compileRules } from '../domain/governance/ruleCompiler';
import {
  applyDeterministicOpinionToolRules,
  hasToolMentionConflict,
  parseToolMentionDirectives,
  resolveToolMentionPolicy,
} from '../domain/governance/toolMentionPolicy';
import { buildLocalProseOpinion } from '../utils/ruleEngine';
import { runLongEmrPipeline } from '../workspace/ai/longEmrPipeline';
import { indexEmrLocal } from '../domain/emrIndex/index';

const configWithRules = (texts: string[], enabled = true) => ({
  ...DEFAULT_REPORT_CONFIG,
  customRules: texts.map((text, idx) => ({ id: `r_${idx}`, text, enabled })),
});

describe('PR D: 평가 도구 명칭 규칙의 독립 해석·충돌 제거·사후 적용', () => {
  test('Codex 반례 8종을 규칙별로 정확히 해석한다', () => {
    expect(parseToolMentionDirectives('검토의견에 WHO-UMC라는 단어를 빼 주세요.')).toEqual({ who: 'suppress' });
    expect(parseToolMentionDirectives('WHO-UMC로 평가하되 명칭은 생략해.')).toEqual({ who: 'suppress' });
    expect(parseToolMentionDirectives('WHO UMC 명칭은 생략해.')).toEqual({ who: 'suppress' });
    expect(parseToolMentionDirectives('WHO-UMC를 반드시 언급해.')).toEqual({ who: 'mention' });
    expect(parseToolMentionDirectives('WHO-UMC는 생략하지 마.')).toEqual({ who: 'mention' });
    expect(parseToolMentionDirectives('WHO-UMC는 유지하고 Naranjo만 빼줘.')).toEqual({ who: 'mention', naranjo: 'suppress' });
    expect(parseToolMentionDirectives('WHO-UMC 기준은 설명하되 등급은 영문으로 작성해.')).toEqual({});

    // 독립된 두 규칙: '마지막'의 '마'가 WHO-UMC 규칙에 섞이지 않는다.
    const compiled = compileRules({
      reportConfig: configWithRules(['WHO-UMC로 평가해.', '마지막 문장은 짧게 써줘.']),
      requestScope: 'review',
    });
    expect(resolveToolMentionPolicy(compiled).who).toBe('default');

    // 서로 다른 도구에 대한 유지/생략은 충돌이 아니다.
    expect(hasToolMentionConflict(
      parseToolMentionDirectives('WHO-UMC는 유지해.'),
      parseToolMentionDirectives('Naranjo만 빼줘.'),
    )).toBe(false);
    expect(hasToolMentionConflict(
      parseToolMentionDirectives('WHO-UMC는 유지해.'),
      parseToolMentionDirectives('WHO-UMC는 빼줘.'),
    )).toBe(true);
  });

  test('사용자 생략 규칙이 있으면 toolMention 폴백 충돌 문구가 프롬프트에서 제거되고 비활성화 시 복원된다', () => {
    const active = compileRules({
      reportConfig: configWithRules(['검토의견에 WHO-UMC라는 단어를 빼 주세요.']),
      requestScope: 'review',
    });
    const slot = active.slots.find((s) => s.slot === 'toolMention');
    expect(slot?.overridden).toBe(true);
    expect(slot?.value).toContain('WHO-UMC');
    expect(slot?.value).toContain('생략');
    expect(active.promptBlock).not.toContain('toolMention [fallback');

    const disabled = compileRules({
      reportConfig: configWithRules(['검토의견에 WHO-UMC라는 단어를 빼 주세요.'], false),
      requestScope: 'review',
    });
    expect(resolveToolMentionPolicy(disabled).who).toBe('default');
    expect(disabled.slots.find((s) => s.slot === 'toolMention')?.source).toBe('fallback');
  });

  test('AI 응답이 규칙을 어겨도 V5 이후 최종 검토의견에서 안전하게 명칭만 제거하고 등급·문법·구조화 데이터는 보존한다', async () => {
    const compiled = compileRules({
      reportConfig: configWithRules(['WHO-UMC로 평가하되 명칭은 생략해.']),
      requestScope: 'review',
    });
    const cleaned = applyDeterministicOpinionToolRules(
      '합성약 A 및 합성약 B의 인과성은 WHO-UMC Possible로 평가합니다.',
      compiled,
    );
    expect(cleaned).not.toMatch(/WHO[-\s]?UMC/i);
    expect(cleaned).toBe('합성약 A 및 합성약 B의 인과성은 Possible로 평가합니다.');

    // 로컬 의견 생성기(ruleEngine)도 같은 해석 결과를 사용한다.
    const c = {
      ...createBlankCase(),
      isBlank: false,
      adrRows: [{ term: '발진', meddra: '', startDate: '2026-12-02', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' }],
      suspectRows: [{ drug: '합성약 A 10mg', kpicQuery: '', dose: '10mg', doseNote: '', freq: '1', interval: '1', startDate: '2026-12-01', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '모름', lot: '' }],
      evalSummary: { ...createBlankCase().evalSummary, who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '2점 (Possible)' },
    };
    const localWithSuppress = buildLocalProseOpinion(c, configWithRules(['WHO-UMC라는 단어를 빼 주세요.']));
    expect(localWithSuppress).not.toMatch(/WHO[-\s]?UMC/i);
    const localWithTwoRules = buildLocalProseOpinion(c, configWithRules(['WHO-UMC로 평가해.', '마지막 문장은 짧게 써줘.']));
    expect(localWithTwoRules).toMatch(/WHO-UMC/);

    // 장문 파이프라인에서도 V5 검증 후 최종 의견에만 적용하고 aiWho 구조화 값은 유지하며 추가 호출이 없다.
    const raw = '2026-12-01 합성약 A 10mg 투여 후 2026-12-02 발진 발생.';
    const doc = indexEmrLocal(raw, 'case_pr_d', { referenceDate: '2026-12-16' });
    const span = doc.spans[0];
    const quote = span.rawExcerpt.trim().slice(0, 10);
    const out = await runLongEmrPipeline({
      rawEmr: raw,
      caseId: 'case_pr_d',
      reportConfig: configWithRules(['검토의견에 WHO-UMC라는 단어를 빼 주세요.']),
      doc,
      skipLiterature: true,
      callAi: async (_prompt, meta) => {
        if (meta.stage === 'extract') {
          return JSON.stringify({
            adrRows: [{ term: '발진', startDate: '2026-12-02', endDate: '', outcome: '회복됨', sae: '비중대', action: '', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            suspectRows: [{ drug: '합성약 A 10mg', dose: '10mg', startDate: '2026-12-01', endDate: '', indication: '', action: '투여중지', rechallenge: '모름', evidenceSpans: [{ spanId: span.spanId, quote }] }],
            concomRows: [],
            clinicalReasoning: { onset: '투여 후 발진' },
            questions: [],
          });
        }
        return JSON.stringify({
          opinion: '합성약 A의 인과성은 WHO-UMC Possible로 평가합니다.',
          causality: { who: 'Possible (가능함)' },
        });
      },
    });
    expect(out.repairCalls).toBe(0);
    expect(out.aiWho).toBe('Possible (가능함)');
    expect(out.opinion).not.toMatch(/WHO[-\s]?UMC/i);
    expect(out.opinion).toContain('Possible');
  });

  test('도구 명칭 제거 시 뒤따르는 단어의 첫 음절을 자르지 않고 타 명사 수식 제외 지시를 오인하지 않는다', () => {
    const compiled = compileRules({
      reportConfig: configWithRules(['WHO-UMC 명칭은 빼줘']),
      requestScope: 'review',
    });
    expect(applyDeterministicOpinionToolRules('WHO-UMC 가능함으로 평가함.', compiled)).toBe('가능함으로 평가함.');
    expect(applyDeterministicOpinionToolRules('WHO-UMC 이상반응 인과성은 가능함으로 판단함.', compiled))
      .toBe('이상반응 인과성은 가능함으로 판단함.');
    expect(applyDeterministicOpinionToolRules('WHO-UMC 기준으로 Probable로 평가함.', compiled))
      .toBe('Probable로 평가함.');
    expect(applyDeterministicOpinionToolRules('WHO-UMC 기준치에 해당함.', compiled))
      .toBe('기준치에 해당함.');

    expect(parseToolMentionDirectives('WHO-UMC로 평가하되 검토의견에서 환자 이름은 제외해')).toEqual({});
    expect(parseToolMentionDirectives('WHO-UMC로 평가하되 검토의견에서 환자의 이름은 제외해')).toEqual({});
    expect(parseToolMentionDirectives('WHO-UMC로 평가하되 병원 명칭은 제외해')).toEqual({});
    expect(parseToolMentionDirectives('WHO-UMC로 평가하되 검토의견에서 명칭은 제외해')).toEqual({ who: 'suppress' });
    expect(parseToolMentionDirectives('WHO-UMC로 평가하되 그 이름은 빼줘')).toEqual({ who: 'suppress' });
  });
});
