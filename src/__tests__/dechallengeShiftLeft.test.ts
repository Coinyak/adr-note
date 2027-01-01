import { afterEach, describe, expect, test, vi } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { KOR_CHECKLIST_LABELS, NARANJO_CHECKLIST_LABELS } from '../domain/causalityScoring';
import { deriveDechallengeImproved } from '../domain/dechallengeFacts';
import { deriveClinicalFacts, deriveClinicalFactsForPair } from '../domain/temporalFacts';
import * as tauriClinical from '../services/tauri/clinical';
import type { AdrCase, CausalityChecklistItem, EditQuestionItem } from '../types/adr';
import { applyCaseCausalityFromFacts } from '../workspace/caseCausality';
import { buildPairEvalsForCase } from '../workspace/pairEvaluation';
import { deriveCaseFactsWithSources } from '../workspace/scopedFactAuthority';
import { parseSavedCases } from '../workspace/workspaceBootstrap';

afterEach(() => {
  vi.restoreAllMocks();
});

const caseFor = (day: string) => [
  '합성 연습 기록. 중재나 타 약물 추가 기록 없음.',
  '투약기록 2026-07-03 07:00 가상정 한솔 4mg 첫 투여.',
  '피부 경과기록 2026-07-06 09:00 두드러기 발생. 2026-07-08 10:00 두드러기 호전 시작.',
  `처치기록 2026-07-${day} 12:00 가상정 한솔 복용 중단.`,
].join('\n');

const makeCase = (
  detail: string,
  opts: {
    id?: string;
    day?: string;
    outcome?: string;
    action?: string;
    endDate?: string;
    editQuestionItems?: EditQuestionItem[];
  } = {},
): AdrCase => ({
  ...createBlankCase(),
  id: opts.id ?? 'synth_shift_left',
  rawEmr: detail,
  detail,
  isBlank: false,
  editQuestionItems: opts.editQuestionItems,
  adrRows: [{
    term: '두드러기',
    startDate: '2026-07-06',
    endDate: opts.endDate ?? '',
    outcome: opts.outcome ?? '회복중',
    sae: '',
    action: '',
    meddra: '',
    timeNote: '',
  }],
  suspectRows: [{
    drug: '가상정 한솔',
    startDate: '2026-07-03',
    endDate: `2026-07-${opts.day ?? '09'}`,
    action: opts.action ?? '투여중지',
    rechallenge: '모름',
    dose: '',
    freq: '',
    indication: '',
    meddraCode: '',
    doseNote: '',
    interval: '',
    kpicQuery: '',
    lot: '',
  }],
});

const checklist = (labels: readonly string[], slot: number, score: number, note: string): CausalityChecklistItem[] =>
  labels.map((label, idx) => ({
    label,
    state: idx === slot ? (score > 0 ? 'ok' : score < 0 ? 'no' : 'na') : 'na',
    score: idx === slot ? score : 0,
    note: idx === slot ? note : '합성 문항',
    locked: false,
  }));

describe('Shift Left — 중단 후 경과(dechallengeImproved) 반례 회귀', () => {
  test('원본 6건 모두 표 결과만으로 중단 후 호전을 확정하지 않는다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);
    const pre = caseFor('09');
    const post = caseFor('07');
    const rows = [
      ['pre', makeCase(pre, { day: '09', outcome: '회복중' })],
      ['post', makeCase(post, { day: '07', outcome: '회복중' })],
      ['unstated', makeCase(pre.replace('2026-07-08 10:00 두드러기 호전 시작.', '두드러기 호전 시작.'), { day: '09', outcome: '회복중' })],
      ['preMiss', makeCase(pre, { day: '09', outcome: '알 수 없음' })],
      ['explicitBefore', makeCase(`${pre} 가상정 한솔 중단 전 두드러기가 호전됨.`, { day: '09', outcome: '회복중' })],
      ['explicitBefore2', makeCase(`${pre} 두드러기는 중단 전 호전됨.`, { day: '09', outcome: '회복중' })],
    ] as const;

    for (const [key, c] of rows) {
      const bundle = deriveCaseFactsWithSources(c)!;
      const msgs: string[] = [];
      const out = await applyCaseCausalityFromFacts(c, 'clinical', DEFAULT_REPORT_CONFIG, undefined, { onProgress: (m) => msgs.push(m) });
      expect(bundle.facts.dechallengeImproved, key).toBeNull();
      expect(bundle.authoritativeFacts.dechallengeImproved, key).toBeNull();
      expect(msgs[0], key).toContain('중단 후 호전 미상');
      expect(out.evalSummary.korItems?.[1].score, key).toBe(0);
      expect(out.evalSummary.naranjoItems?.[2].score, key).toBe(0);
    }
  });

  test('시각만 있는 사례(보류 손실)와 명시적 중단·감량 후 호전/호전 없음을 구분한다', () => {
    expect(deriveDechallengeImproved(true, '회복중', caseFor('07'), '두드러기')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복중', `${caseFor('07')} 가상정 한솔 중단 후 두드러기가 호전됨.`, '두드러기')).toBe(true);
    expect(deriveDechallengeImproved(true, '회복중', '가상정 한솔 감량 후 두드러기 호전됨.', '두드러기')).toBe(true);
    expect(deriveDechallengeImproved(true, '회복됨', '가상정 한솔 감량 후 두드러기 호전됨. 완전 중단 후 두드러기 소실됨.', '두드러기')).toBe(true);
    expect(deriveDechallengeImproved(true, '회복중', '중단 전 두드러기 호전 시작. 중단 후 두드러기 추가 호전됨.', '두드러기')).toBe(true);
    expect(deriveDechallengeImproved(true, '회복되지 않음', '가상정 한솔 중단 후 두드러기 호전 없음.', '두드러기')).toBe(false);
    expect(deriveDechallengeImproved(true, '회복되지 않음', caseFor('09'), '두드러기')).toBeNull();
    expect(deriveDechallengeImproved(true, '회복중', '2026-07-08 두드러기 호전. 2026-07-08 가상정 한솔 중단.', '두드러기')).toBeNull();
  });

  test('2회 투여 회고 퇴원요약과 1차 호전+2차 미상 혼합 사례는 null로 보류한다', () => {
    const retro = [
      '1차 투약 2026-07-01 가상정 한솔 시작. 2026-07-02 두드러기 발생. 2026-07-04 중단.',
      '2차 재투여 2026-07-12 가상정 한솔 시작. 2026-07-13 두드러기 재발. 2026-07-14 중단.',
      '퇴원요약 2026-07-18: 과거 1차 투약 당시 호전 이력 있음. 2차 중단 후 호전 여부 미상.',
    ].join('\n');
    expect(deriveDechallengeImproved(true, '회복중', retro, '두드러기')).toBeNull();

    const mixedRounds = [
      '1차 중단 후 두드러기 호전됨.',
      '2차 중단 후 두드러기 호전 여부 미상.',
    ].join(' ');
    expect(deriveDechallengeImproved(true, '회복중', mixedRounds, '두드러기')).toBeNull();
  });

  test('다중 약물·동일 증상에서 타 약물 중단 후 호전이 현재 약물로 누출되지 않는다', () => {
    const drugA = {
      drug: '가상정 한솔', startDate: '2026-07-01', endDate: '2026-07-04', action: '투여중지',
      rechallenge: '모름', dose: '', freq: '', indication: '', meddraCode: '', doseNote: '', interval: '', kpicQuery: '', lot: '',
    };
    const drugB = { ...drugA, drug: '가상정 백두' };
    const adr = { term: '두드러기', startDate: '2026-07-03', endDate: '', outcome: '회복중', sae: '', action: '', meddra: '', timeNote: '' };

    const namedDrug: AdrCase = {
      ...createBlankCase(),
      isBlank: false,
      detail: '2026-07-01 가상정 한솔 및 가상정 백두 투여. 2026-07-03 두드러기 발생. 가상정 한솔 중단 후 두드러기 호전. 가상정 백두도 중단함.',
      rawEmr: '',
      adrRows: [adr],
      suspectRows: [drugA, drugB],
    };
    expect(deriveClinicalFactsForPair(namedDrug, adr, drugA).dechallengeImproved).toBe(true);
    expect(deriveClinicalFactsForPair(namedDrug, adr, drugB).dechallengeImproved).toBeNull();

    const unnamedDrug: AdrCase = {
      ...namedDrug,
      detail: '2026-07-01 가상정 한솔 및 가상정 백두 투여. 2026-07-03 두드러기 발생. 중단 후 두드러기 호전.',
    };
    expect(deriveClinicalFactsForPair(unnamedDrug, adr, drugA).dechallengeImproved).toBeNull();
    expect(deriveClinicalFactsForPair(unnamedDrug, adr, drugB).dechallengeImproved).toBeNull();
    expect(deriveClinicalFacts(unnamedDrug)?.dechallengeImproved).toBeNull();
  });

  test('무관한 본문과 기록 순서 변경 대조군에서도 판정이 불변이다', () => {
    const base = makeCase(caseFor('09'), { day: '09', outcome: '회복중' });
    const noisy = makeCase(`${caseFor('09')}\n병동 식단 안내: 일반식 제공됨. 보호자 상담 완료.`, { day: '09', outcome: '회복중' });
    const reordered = makeCase(caseFor('09').split('\n').reverse().join('\n'), { day: '09', outcome: '회복중' });
    expect(deriveClinicalFacts(base)?.dechallengeImproved).toBeNull();
    expect(deriveClinicalFacts(noisy)?.dechallengeImproved).toBeNull();
    expect(deriveClinicalFacts(reordered)?.dechallengeImproved).toBeNull();

    const explicitBase = '2026-07-03 투여. 2026-07-06 두드러기 발생. 가상정 한솔 중단 후 두드러기 호전됨.';
    const explicitReordered = '가상정 한솔 중단 후 두드러기 호전됨. 2026-07-06 두드러기 발생. 2026-07-03 투여.';
    expect(deriveClinicalFacts(makeCase(explicitBase))?.dechallengeImproved).toBe(true);
    expect(deriveClinicalFacts(makeCase(explicitReordered))?.dechallengeImproved).toBe(true);
  });

  test('AI 정답·사용자 답변·수동 잠금·미응답/유효 0점·0.1.45 저장본 재열기를 보존한다', async () => {
    vi.spyOn(tauriClinical, 'evaluateCausalitySafe').mockResolvedValue(null);

    // 1. AI 정답 보존 (pre: 0/0, post: +3/+1)
    const preCase = makeCase(caseFor('09'), { day: '09', outcome: '회복중' });
    const [preAiPair] = await buildPairEvalsForCase(preCase, 'clinical', [{
      id: 'ai_pre', term: '두드러기', drug: '가상정 한솔', who: 'Possible (가능함)',
      kor: '3점 (Possible)', naranjo: '2점 (Possible)', ctcae: '미평가', sae: '', outcome: '회복중',
      korItems: checklist(KOR_CHECKLIST_LABELS, 1, 0, '중단 전 호전'),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, 2, 0, '중단 전 호전'),
    }]);
    expect([preAiPair.korItems?.[1].score, preAiPair.naranjoItems?.[2].score]).toEqual([0, 0]);

    const postCase = makeCase(caseFor('07'), { day: '07', outcome: '회복중' });
    const [postAiPair] = await buildPairEvalsForCase(postCase, 'clinical', [{
      id: 'ai_post', term: '두드러기', drug: '가상정 한솔', who: 'Probable (상당히 확실함)',
      kor: '6점 (Probable)', naranjo: '3점 (Possible)', ctcae: '미평가', sae: '', outcome: '회복중',
      korItems: checklist(KOR_CHECKLIST_LABELS, 1, 3, '중단 후 호전'),
      naranjoItems: checklist(NARANJO_CHECKLIST_LABELS, 2, 1, '중단 후 호전'),
    }]);
    expect([postAiPair.korItems?.[1].score, postAiPair.naranjoItems?.[2].score]).toEqual([3, 1]);

    // 2. 사용자 확인 답변 반영 (yes -> authoritativeFacts true & +3/+1)
    const answeredYes: EditQuestionItem = {
      id: 'q_yes', question: '중단 후 호전?', slot: 'dechallenge', status: 'answered',
      targetDrug: '가상정 한솔', targetAdr: '두드러기', selectedOption: '예',
      answerValue: { kind: 'dechallenge', value: 'yes' },
      options: [{ label: '예', value: '예', structuredValue: { kind: 'dechallenge', value: 'yes' } }],
    } as EditQuestionItem;
    const userCase = makeCase(caseFor('09'), { day: '09', outcome: '회복중', editQuestionItems: [answeredYes] });
    expect(deriveCaseFactsWithSources(userCase)?.authoritativeFacts.dechallengeImproved).toBe(true);
    const [userPair] = await buildPairEvalsForCase(userCase, 'clinical');
    expect([userPair.korItems?.[1].score, userPair.naranjoItems?.[2].score]).toEqual([3, 1]);

    // 3. 수동 잠금 보존
    const lockedCase: AdrCase = {
      ...userCase,
      evalSummary: {
        ...userCase.evalSummary,
        korItems: [{ label: '2. 감량 또는 중단', state: 'no', score: -2, note: '수동 잠금', locked: true }],
      },
    };
    const lockedOut = await applyCaseCausalityFromFacts(lockedCase, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(lockedOut.evalSummary.korItems?.[1]).toMatchObject({ score: -2, locked: true, note: '수동 잠금' });

    // 4. 미응답(unanswered: true)과 유효 0점(score: 0) 구분
    const [unansweredPair] = await buildPairEvalsForCase(preCase, 'clinical', [{
      id: 'ai_unans', term: '두드러기', drug: '가상정 한솔', who: 'Possible (가능함)',
      kor: '미평가', naranjo: '미평가', ctcae: '미평가', sae: '', outcome: '회복중',
      korItems: KOR_CHECKLIST_LABELS.map((label, idx) => idx === 1
        ? { label, state: 'na', score: 0, note: '미응답', unanswered: true }
        : { label, state: 'na', score: 0, note: '유효 0점' }),
    }]);
    expect(unansweredPair.korItems?.[1].unanswered).toBe(true);
    expect(unansweredPair.korItems?.[0].unanswered).toBeUndefined();
    expect(unansweredPair.korItems?.[0].score).toBe(0);

    // 5. 0.1.45 저장본 재열기 호환
    const saved0145 = JSON.stringify({
      ...preCase,
      evalSummary: {
        who: 'Possible (가능함)',
        kor: '6점 (Probable)',
        naranjo: '3점 (Possible)',
        ctcae: '미평가',
        emrBox: '',
        conditions: [],
      },
    });
    const [reopened] = parseSavedCases([saved0145], DEFAULT_REPORT_CONFIG);
    expect(reopened.id).toBe(preCase.id);
    const recomputed = await applyCaseCausalityFromFacts(reopened, 'clinical', DEFAULT_REPORT_CONFIG);
    expect(recomputed.evalSummary.korItems?.[1].score).toBe(0);
    expect(recomputed.evalSummary.naranjoItems?.[2].score).toBe(0);
  });
});
