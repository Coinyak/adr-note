import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase } from '../types/adr';
import {
  applyDeterministicOpinionStyle,
  countOpinionMetrics,
  parseStyleRuleConstraints,
  suggestEndingRuleFromDiff,
  validateStyleOnlyRewrite,
} from '../utils/opinionStyle';

function buildSyntheticAugmentinCase(): AdrCase {
  const opinion = [
    '오구멘틴 625mg은 10/15 점심 시작 후 10/17 중단되었고, 10/16 20:00경 가려움이 시작되어 10/17 02:15 전신 발진과 눈꺼풀 부종이 관찰되었다.',
    '록소프로펜 60mg은 발진 전 투여되어 대체 원인으로 배제할 수 없으나 동시 중단과 스테로이드 처치가 초기 호전 해석에 영향을 주며, 10/20 20:00 오구멘틴 재복용 약 1시간 50분 만에 두드러기와 눈·입술 부종이 재발하였다.',
    '2016년 치과 항생제 복용 후 두드러기 병력은 약명이 미상이고 허가사항·문헌 자료는 제공되지 않았으며, 오구멘틴은 WHO-UMC Certain (확실함), 록소프로펜은 WHO-UMC Possible (가능함)으로 판단된다.',
  ].join(' ');

  return {
    ...createBlankCase(),
    id: 'synth_augmentin_case',
    title: '합성 사례 — 오구멘틴 재노출 과민반응',
    detail: '합성 경과기록: 오구멘틴 625mg 10/15 시작, 10/17 중단, 10/20 재복용 후 1시간 50분 만에 두드러기 재발.',
    opinion,
    adrRows: [
      {
        term: '전신 두드러기 및 혈관부종',
        meddra: '',
        startDate: '2026-10-16',
        endDate: '2026-10-21',
        timeNote: '',
        outcome: '회복중',
        sae: '중대 (의학적으로 중요)',
        action: '약물 중단 및 스테로이드·항히스타민 투여',
      },
    ],
    suspectRows: [
      {
        drug: '오구멘틴 (아목시실린/클라불란산 625mg, PO)',
        kpicQuery: '오구멘틴',
        dose: '1',
        doseNote: '625mg',
        freq: '3',
        interval: '1',
        startDate: '2026-10-15',
        endDate: '2026-10-17',
        indication: '봉와직염',
        meddraCode: '',
        action: '투여중지',
        rechallenge: '재투여함 - 이상사례 재발',
        lot: '',
      },
      {
        drug: '록소프로펜 60mg, PO',
        kpicQuery: '록소프로펜',
        dose: '1',
        doseNote: '60mg',
        freq: '3',
        interval: '1',
        startDate: '2026-10-14',
        endDate: '2026-10-17',
        indication: '통증',
        meddraCode: '',
        action: '투여중지',
        rechallenge: '재투여하지 않음',
        lot: '',
      },
    ],
    evalSummary: {
      who: 'Probable (상당히 확실함)',
      kor: '9점 (Probable)',
      naranjo: '6점 (Probable)',
      ctcae: 'CTCAE 미평가 · 중대성(SAE) 해당',
      conditions: [],
      kaersBox: '',
      emrBox: 'EMR 이상반응 알레르기 등록 권고',
      doubts: [],
      pairEvals: [
        {
          id: 'p_aug',
          term: '전신 두드러기 및 혈관부종',
          drug: '오구멘틴 (아목시실린/클라불란산 625mg, PO)',
          who: 'Certain (확실함)',
          kor: '12점 (Certain)',
          naranjo: '9점 (Definite)',
          ctcae: 'CTCAE 미평가 · 중대성(SAE) 해당',
          sae: '중대 (의학적으로 중요)',
          outcome: '회복중',
        },
        {
          id: 'p_lox',
          term: '전신 두드러기 및 혈관부종',
          drug: '록소프로펜 60mg, PO',
          who: 'Possible (가능함)',
          kor: '5점 (Possible)',
          naranjo: '4점 (Possible)',
          ctcae: 'CTCAE 미평가 · 중대성(SAE) 해당',
          sae: '중대 (의학적으로 중요)',
          outcome: '회복중',
        },
      ],
    },
  };
}

describe('opinionStyle — 표현만 다듬기 vs 근거 보존 검증', () => {
  test('문장 수·글자 수 계산 시 소수점과 날짜 점을 문장 끝으로 세지 않는다', () => {
    const sample = 'Cr 0.89 및 26.10.17 검사 후 안정되었습니다. 오구멘틴은 Certain으로 평가합니다.';
    const metrics = countOpinionMetrics(sample);
    expect(metrics.sentences).toBe(2);
    expect(metrics.chars).toBe(sample.length);
  });

  test('규칙 제약을 파싱하고 수동 수정 차이에서 어미 규칙을 제안한다', () => {
    const c = parseStyleRuleConstraints("검토의견은 2문장, 200자 이내, 마지막 문장을 '평가합니다.'로 끝냅니다.");
    expect(c.exactSentences).toBe(2);
    expect(c.maxChars).toBe(200);
    expect(c.endingSuffix).toBe('평가합니다.');
    expect(c.polite).toBe(true);

    const suggested = suggestEndingRuleFromDiff(
      '오구멘틴은 Certain으로 판단된다.',
      '오구멘틴은 Certain으로 평가합니다.',
    );
    expect(suggested).toBe("검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다.");
  });

  test('가상 오구멘틴/록소프로펜 사례에서 어미·존댓말 변경은 등급·불확실성을 유지하며 AI 호출 없이 처리된다', () => {
    const synthCase = buildSyntheticAugmentinCase();
    const rule = "검토의견을 존댓말로 쓰고 마지막 문장을 '평가합니다.'로 끝냅니다.";
    const res = applyDeterministicOpinionStyle(synthCase.opinion, rule);

    expect(res.needsAi).toBe(false);
    expect(res.changed).toBe(true);
    expect(res.text.endsWith('평가합니다.')).toBe(true);
    expect(res.text).toContain('관찰되었습니다.');

    const check = validateStyleOnlyRewrite({
      beforeCase: synthCase,
      beforeOpinion: synthCase.opinion,
      afterOpinion: res.text,
      ruleText: rule,
    });
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  test('표현 다듬기 결과에서 Possible→Certain 변경, 약물별 등급 뒤바뀜, 미상/배제 한계 삭제를 차단한다', () => {
    const synthCase = buildSyntheticAugmentinCase();

    // 1) 록소프로펜 Possible이 Certain으로 승격되고 미상/배제 한계가 빠진 경우
    const drifted =
      '오구멘틴과 록소프로펜 모두 10/17 중단 후 재발하여 WHO-UMC Certain (확실함)으로 평가합니다.';
    const driftCheck = validateStyleOnlyRewrite({
      beforeCase: synthCase,
      beforeOpinion: synthCase.opinion,
      afterOpinion: drifted,
    });
    expect(driftCheck.ok).toBe(false);
    expect(driftCheck.violations.some((v) => v.includes('Possible'))).toBe(true);
    expect(driftCheck.violations.some((v) => v.includes('미상'))).toBe(true);
    expect(driftCheck.violations.some((v) => v.includes('대체원인'))).toBe(true);

    // 2) 두 약물의 등급이 서로 바뀐 경우
    const swapped = [
      '2016년 병력은 약명이 미상이고 대체원인은 배제할 수 없으며 문헌 자료는 제공되지 않았습니다.',
      '오구멘틴은 WHO-UMC Possible (가능함), 록소프로펜은 WHO-UMC Certain (확실함)으로 평가합니다.',
    ].join(' ');
    const swapCheck = validateStyleOnlyRewrite({
      beforeCase: synthCase,
      beforeOpinion: synthCase.opinion,
      afterOpinion: swapped,
    });
    expect(swapCheck.ok).toBe(false);
    expect(swapCheck.violations.some((v) => v.includes('오구멘틴'))).toBe(true);

    // 3) 모든 등급과 불확실성이 유지되면서 200자를 초과하면 적용은 허용(ok=true)하되 경고만 표시
    const checkWithLimit = validateStyleOnlyRewrite({
      beforeCase: synthCase,
      beforeOpinion: synthCase.opinion,
      afterOpinion: synthCase.opinion.replace(/판단된다\.$/, '평가합니다.'),
      ruleText: "200자 이내로 쓰고 마지막 문장을 '평가합니다.'로 끝냅니다.",
    });
    expect(checkWithLimit.ok).toBe(true);
    expect(checkWithLimit.warnings.some((w) => w.includes('200자'))).toBe(true);
  });
});
