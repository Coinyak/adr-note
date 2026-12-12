import { describe, expect, test } from 'vitest';
import {
  buildEmrExtract,
  detectSwitchPairs,
  parseOutpatientVisits,
  removeSwitchDrugsFromConcom,
} from '../utils/emrExtract';
import {
  applyOutpatientEndDateGuardrail,
  applySwitchDrugConcomGuardrail,
  hasExplicitLastDoseDate,
} from '../utils/clinicalRowGuardrails';
import { buildStructuredProposals } from '../domain/adrUpdate';
import { createBlankCase } from '../data/seedCases';
import { buildA4WritingSystemPrompt, DEFAULT_WRITING_SETTINGS } from '../utils/a4Writing';
import { generateWritingDraft } from '../workspace/writingDraft';

const SYNTHETIC_VISIT_1 = `외래경과     작성과: 심장내과  (2026-11-27)

소견
Left arm Blood pressure
  1) 132/80 bpm
  2) 128/77 bpm
  3) bpm

Right arm Blood pressure
  1) 128/84 bpm
  2) 129/79 102 bpm
  3) bpm

Chest pain and Dyspnea:

Chest PA: stable
ECG: stable

음주 ()
흡연 ()

 검사명    LDL Cholesterol
참고치    0~99 mg/dL
2025-01-09    193
2025-04-11    150
2025-10-24    174
2026-05-08    164
2026-05-26    150
2026-11-27    178



Assessment & Plan
A]
1. Dyslipidemia
2. Glaucoma

P]
- 2024-09-26 Recheck 3 month later + exercise + low fat diet
- 2025-01-09 statin 투약 시작, 주의: 근육통, 몸살 난것 같은 증상 --> 발생하면 약 중단, 당뇨 발생 부작용 설명 부작용: 피로감, 근육통 발생하면 약 10 mg으로 감량
- 2025-01-14 3개월간 휴지기후 다른 약으로 시도
- 2025-04-11 further TLC + carotid US
- 2025-10-24 keep 다음에 statin 투여 검토
- 2026-05-08 try pitava 주의: 근육통, 몸살 난것 같은 증상 --> 발생하면 약 중단, 당뇨 발생 부작용 설명
- 2026-05-11 try lipitor 주의: 근육통, 몸살 난것 같은 증상 --> 발생하면 약 중단, 당뇨 발생 부작용 설명
- 2026-05-26 수개월 휴지기 이후에 simva 시도
- 2026-11-27 try simva



작성자  이삼식

작성일자 : 2026-11-27
정규 오더 >

   Liver+Lipid panel(응급) [SST]    [ 검사희망일 : 2027-01-25 ]
   CK(Creatine kinase, 응급) [SST]    [ 검사희망일 : 2027-01-25 ]
  (1) Zocor 20mg tab* (simvastatin) 1 tab [P.O] 1일 1회 아침 식사직후에 복용하세요  X42 Days    08:00/,
   6 주 2027-01-08
 작성자 : 이삼식
`;

const SYNTHETIC_VISIT_2 = `외래경과     작성과: 심장내과  (2026-12-01)

소견
Left arm Blood pressure
  1) 119/71 bpm
  2) 147/70 bpm
  3) 123/72 bpm

Right arm Blood pressure
  1) 122/75 bpm
  2) 119/77 bpm
  3) 119/76 83 bpm

Chest pain and Dyspnea: simva 등과 종아리에 근육통

Chest PA: stable
ECG: stable

음주 ()
흡연 ()

Assessment & Plan
A]
1. Dyslipidemia
2. Glaucoma

P]
- 2024-09-26 Recheck 3 month later + exercise + low fat diet
- 2025-01-09 statin 투약 시작, 주의: 근육통, 몸살 난것 같은 증상 --> 발생하면 약 중단, 당뇨 발생 부작용 설명 부작용: 피로감, 근육통 발생하면 약 10 mg으로 감량
- 2025-01-14 3개월간 휴지기후 다른 약으로 시도
- 2025-04-11 further TLC + carotid US
- 2025-10-24 keep 다음에 statin 투여 검토
- 2026-05-08 try pitava 주의: 근육통, 몸살 난것 같은 증상 --> 발생하면 약 중단, 당뇨 발생 부작용 설명
- 2026-05-11 try lipitor 주의: 근육통, 몸살 난것 같은 증상 --> 발생하면 약 중단, 당뇨 발생 부작용 설명
- 2026-05-26 수개월 휴지기 이후에 simva 시도
- 2026-11-27 try simva
- 2026-12-01 try ezetrol


작성자  이삼식

작성일자 : 2026-12-01
정규 오더 >

  (1) Ezetrol 10mg tab (ezetimibe) 1 tab [P.O] 1일 1회 아침 식사직후에 복용하세요  X56 Days    08:00/,
   8 주 2027-01-26
 작성자 : 이삼식
`;

const SYNTHETIC_EMR = `${SYNTHETIC_VISIT_1}\n${SYNTHETIC_VISIT_2}`;

// 1차 방문의 의심약(Zocor)을 유지한 채 2차 방문에서 새 병용약(Aspirin)만 추가하고
// 오더 순서도 바꾼 합성 원문. 약제 교체가 아니므로 교체 쌍이 생기면 안 된다.
const SYNTHETIC_MAINTAINED_DRUG = `외래경과     작성과: 심장내과  (2026-11-27)

Assessment & Plan
P]
- 2026-11-27 try zocor
정규 오더 >
  (1) Zocor 20mg tab* (simvastatin) 1 tab [P.O]

외래경과     작성과: 심장내과  (2026-12-01)

Assessment & Plan
P]
- 2026-12-01 add aspirin
정규 오더 >
  (1) Aspirin 100mg tab 1 tab [P.O]
  (2) Zocor 20mg tab* (simvastatin) 1 tab [P.O]
`;

const SYNTHETIC_TWO_VISITS = `외래경과     작성과: 내과  (2026-01-01)

Assessment & Plan
P]
- 2026-01-01 start first
정규 오더 >
  (1) FirstDrug 10mg tab

외래경과     작성과: 내과  (2026-02-01)

Assessment & Plan
P]
- 2026-02-01 start second
정규 오더 >
  (1) SecondDrug 20mg tab
`;

describe('deterministic EMR extract (synthetic cardiology case)', () => {
  test('merges visits, keeps the LDL table, attaches orders, and marks the switch drug', () => {
    const result = buildEmrExtract(SYNTHETIC_EMR);
    expect(result.visitCount).toBe(2);
    expect(result.visitDate).toBe('2026-12-01');
    expect(result.dept).toBe('심장내과');
    expect(result.labTableCount).toBe(1);
    expect(result.orderCount).toBe(2);
    expect(result.switchPairs).toEqual([{ from: 'Zocor 20mg tab*', to: 'Ezetrol 10mg tab', date: '2026-12-01' }]);

    expect(result.text.startsWith('# 2026-12-01 외래경과     작성과: 심장내과')).toBe(true);
    expect(result.text).toContain('Chest pain and Dyspnea: simva 등과 종아리에 근육통');
    expect(result.text).toContain('Chest PA: stable\nECG: stable');
    expect(result.text).toContain('검사명    LDL Cholesterol\n참고치    0~99 mg/dL\n2025-01-09    193');
    expect(result.text).toContain('- 2026-11-27 try simva\n(1) Zocor 20mg tab* (simvastatin)');
    expect(result.text).toContain('- 2026-12-01 try ezetrol\n Zocor 20mg tab* -> (1) Ezetrol 10mg tab (ezetimibe)');
    // 반복 혈압, 빈 음주/흡연, 작성자, 미래 검사희망일 예정 오더는 들어가지 않는다.
    expect(result.text).not.toContain('Blood pressure');
    expect(result.text).not.toContain('132/80');
    expect(result.text).not.toMatch(/음주\s*\(\)/);
    expect(result.text).not.toContain('작성자');
    expect(result.text).not.toContain('검사희망일');
    expect(result.text).not.toContain('6 주 2027-01-08');
    // P] 목록의 `-->`는 약제 교체로 오인하지 않는다.
    expect(result.switchPairs).toHaveLength(1);
  });

  test('honours extraction toggles', () => {
    const noNoise = buildEmrExtract(SYNTHETIC_EMR, { removeNoise: false });
    expect(noNoise.text).toContain('Blood pressure');
    expect(noNoise.text).toContain('132/80');

    const latestOnly = buildEmrExtract(SYNTHETIC_EMR, { mergeVisits: false });
    expect(latestOnly.text).not.toContain('LDL Cholesterol');

    const noTables = buildEmrExtract(SYNTHETIC_EMR, { preserveLabTables: false });
    expect(noTables.text).not.toContain('LDL Cholesterol');

    const noOrders = buildEmrExtract(SYNTHETIC_EMR, { attachOrders: false });
    expect(noOrders.text).not.toContain('Zocor');
    expect(noOrders.text).not.toContain('Ezetrol');
  });

  test('does not treat a maintained suspect drug plus a newly added concomitant as a switch', () => {
    expect(detectSwitchPairs(SYNTHETIC_MAINTAINED_DRUG)).toEqual([]);

    const rows = [
      { drug: 'Aspirin 100mg tab', startDate: '2026-12-01' },
      { drug: 'Zocor 20mg tab* (simvastatin)', startDate: '2026-11-27' },
    ];
    const guarded = applySwitchDrugConcomGuardrail(
      rows,
      SYNTHETIC_MAINTAINED_DRUG,
      ['Zocor 20mg tab* (simvastatin)'],
    );
    expect(guarded).toBe(rows);
    expect(guarded.map((row) => row.drug)).toContain('Aspirin 100mg tab');
  });

  test('still treats a genuinely stopped suspect drug as the switch source', () => {
    expect(detectSwitchPairs(SYNTHETIC_EMR)).toContainEqual({
      from: 'Zocor 20mg tab*',
      to: 'Ezetrol 10mg tab',
      date: '2026-12-01',
    });
    const rows = [
      { drug: 'Ezetrol 10mg tab (ezetimibe)', startDate: '2026-12-01' },
      { drug: 'Amlodipine 5mg', startDate: '2026-01-01' },
    ];
    const guarded = applySwitchDrugConcomGuardrail(rows, SYNTHETIC_EMR, [
      'Zocor 20mg tab* (simvastatin)',
    ]);
    expect(guarded.map((row) => row.drug)).toEqual(['Amlodipine 5mg']);
  });

  test('uses only the latest visit when mergeVisits is false', () => {
    const result = buildEmrExtract(SYNTHETIC_TWO_VISITS, { mergeVisits: false });
    expect(result.visitCount).toBe(2);
    expect(result.orderCount).toBe(1);
    expect(result.switchPairs).toEqual([]);
    expect(result.text).toContain('(1) SecondDrug 20mg tab');
    expect(result.text).toContain('- 2026-02-01 start second');
    expect(result.text).not.toContain('FirstDrug');
    expect(result.text).not.toContain('start first');
  });

  test('returns an empty result for non-outpatient text', () => {
    const result = buildEmrExtract('입원 경과: 발진 발생, 투여 중단');
    expect(result.text).toBe('');
    expect(parseOutpatientVisits('입원 경과: 발진 발생')).toEqual([]);
  });

  test('preserves dated note lines, normalizes plan dates, repeats identical orders across visits, and sorts reverse visits', () => {
    const reversedVisits = `외래경과     작성과: 심장내과  (2026-12-01)

소견
2026-12-01 등과 종아리에 근육통 발생

Assessment & Plan
P]
- 2026.12.1 keep aspirin and switch
정규 오더 >
  (1) Aspirin 100mg tab 1 tab [P.O]
  (2) Ezetrol 10mg tab 1 tab [P.O]

외래경과     작성과: 심장내과  (2026-11-27)

Assessment & Plan
P]
- 2026/11/27 start zocor and aspirin
정규 오더 >
  (1) Aspirin 100mg tab 1 tab [P.O]
  (2) Zocor 20mg tab* (simvastatin) 1 tab [P.O]
`;
    const result = buildEmrExtract(reversedVisits);
    expect(result.visitDate).toBe('2026-12-01');
    expect(result.text).toContain('2026-12-01 등과 종아리에 근육통 발생');
    expect(result.text).toContain('- 2026/11/27 start zocor and aspirin\n(1) Aspirin 100mg tab 1 tab [P.O]\n(2) Zocor 20mg tab* (simvastatin) 1 tab [P.O]');
    expect(result.text).toContain('- 2026.12.1 keep aspirin and switch\n(1) Aspirin 100mg tab 1 tab [P.O]\n Zocor 20mg tab* -> (2) Ezetrol 10mg tab 1 tab [P.O]');
  });

  test('does not emit Cartesian switch pairs when multiple drugs are added alongside one stopped drug', () => {
    const multiAdded = `외래경과     작성과: 심장내과  (2026-11-27)
정규 오더 >
  (1) Zocor 20mg tab*
외래경과     작성과: 심장내과  (2026-12-01)
정규 오더 >
  (1) Ezetrol 10mg tab
  (2) Aspirin 100mg tab
`;
    expect(detectSwitchPairs(multiAdded)).toEqual([]);
  });
});

describe('clinical row guardrails for outpatient records', () => {
  const suspect = { drug: 'Zocor 20mg tab* (simvastatin)', startDate: '2026-11-27', endDate: '2026-12-01' };

  test('clears a suspect endDate derived from the outpatient prescription-change date', () => {
    const rows = applyOutpatientEndDateGuardrail([suspect], SYNTHETIC_EMR);
    expect(rows[0].endDate).toBe('');
    expect(hasExplicitLastDoseDate(SYNTHETIC_EMR, suspect.drug, '2026-12-01')).toBe(false);
  });

  test('keeps an explicitly documented last-dose date', () => {
    const source = `${SYNTHETIC_EMR}\n2026-11-30 Zocor 20mg 마지막 복용 후 중단.`;
    const rows = applyOutpatientEndDateGuardrail([{ ...suspect, endDate: '2026-11-30' }], source);
    expect(rows[0].endDate).toBe('2026-11-30');
    expect(hasExplicitLastDoseDate(source, suspect.drug, '2026-11-30')).toBe(true);

    const monthSource = '외래경과 작성과: 내과 (2026-12-01)\n2026-11 Zocor 마지막 복용';
    expect(hasExplicitLastDoseDate(monthSource, suspect.drug, '2026-11')).toBe(true);
    expect(applyOutpatientEndDateGuardrail([{ ...suspect, endDate: '2026-11' }], monthSource)[0].endDate).toBe('2026-11');

    const untilSource = '외래경과 작성과: 내과 (2026-12-01)\n2026-11-30까지 Zocor 복용';
    expect(hasExplicitLastDoseDate(untilSource, suspect.drug, '2026-11-30')).toBe(true);

    const conditionalSource = '외래경과 작성과: 내과 (2026-12-01)\n2026-11-27 Zocor 주의: 근육통 발생하면 중단';
    expect(hasExplicitLastDoseDate(conditionalSource, suspect.drug, '2026-11-27')).toBe(false);
  });

  test('does not touch inpatient records', () => {
    const rows = applyOutpatientEndDateGuardrail([suspect], '입원 투약기록: Vancomycin 2026-11-05 ~ 2026-11-10');
    expect(rows[0].endDate).toBe('2026-12-01');
  });

  test('removes the switch drug from concomitant rows when the prior drug is suspected', () => {
    const rows = [
      { drug: 'Ezetrol 10mg tab (ezetimibe)', startDate: '2026-12-01' },
      { drug: 'Amlodipine 5mg', startDate: '2026-01-01' },
    ];
    const guarded = applySwitchDrugConcomGuardrail(rows, SYNTHETIC_EMR, [suspect.drug]);
    expect(guarded).toEqual([{ drug: 'Amlodipine 5mg', startDate: '2026-01-01' }]);
    expect(removeSwitchDrugsFromConcom(rows, detectSwitchPairs(SYNTHETIC_EMR))).toHaveLength(1);
  });

  test('does not remove an unrelated concomitant drug', () => {
    const rows = [{ drug: 'Amlodipine 5mg', startDate: '2026-01-01' }];
    expect(applySwitchDrugConcomGuardrail(rows, SYNTHETIC_EMR, [suspect.drug])).toBe(rows);
  });

  test('keeps rows when suspects are empty or when switch occurred prior to restarted suspect/onset', () => {
    const rows = [{ drug: 'Ezetrol 10mg tab (ezetimibe)', startDate: '2026-02-01' }];
    expect(applySwitchDrugConcomGuardrail(rows, SYNTHETIC_EMR, [])).toBe(rows);

    const restartedHistory = `외래경과     작성과: 심장내과  (2026-01-10)
정규 오더 >
  (1) Zocor 20mg tab*
외래경과     작성과: 심장내과  (2026-02-01)
정규 오더 >
  (1) Ezetrol 10mg tab
외래경과     작성과: 심장내과  (2026-03-01)
정규 오더 >
  (1) Ezetrol 10mg tab
  (2) Zocor 20mg tab*
`;
    const kept = applySwitchDrugConcomGuardrail(
      rows,
      restartedHistory,
      [{ drug: 'Zocor 20mg tab* (simvastatin)', startDate: '2026-03-01' }],
      ['2026-04-01'],
    );
    expect(kept).toEqual(rows);
  });

  test('applies the guardrails inside structured proposals including empty concom clearing proposal', () => {
    const curCase = {
      ...createBlankCase(),
      rawEmr: SYNTHETIC_EMR,
      concomRows: [{ drug: 'Ezetrol 10mg tab (ezetimibe)', kpicQuery: '', dose: '1', freq: '1', interval: '1', doseNote: '', startDate: '2026-12-01', endDate: '', indication: '', action: '용량변경없음', note: '', meddraCode: '' }],
    };
    const proposals = buildStructuredProposals({
      suspectRows: [suspect],
      concomRows: [
        { drug: 'Ezetrol 10mg tab (ezetimibe)', startDate: '2026-12-01', endDate: '' },
      ],
    } as never, curCase);
    const suspectRows = proposals.find((proposal) => proposal.kind === 'suspect')?.payload.suspectRows as typeof suspect[];
    const concomProposal = proposals.find((proposal) => proposal.kind === 'concom');
    expect(suspectRows[0].endDate).toBe('');
    expect(concomProposal?.label).toBe('6. 병용의약품 표 (0건)');
    expect(concomProposal?.payload.concomRows).toEqual([]);
  });

  test('preserves edited body alongside rawEmr extract and respects removeNoise in system prompt', async () => {
    const promptWithNoiseKept = buildA4WritingSystemPrompt({
      ...DEFAULT_WRITING_SETTINGS,
      format: 'emr_extract',
      emrExtract: {
        mergeVisits: true,
        removeNoise: false,
        preserveLabTables: true,
        attachOrders: true,
      },
    });
    expect(promptWithNoiseKept).toContain('유지합니다');
    expect(promptWithNoiseKept).not.toContain('넣지 않습니다');

    let capturedUserPrompt = '';
    const snapshot = { ...createBlankCase(), rawEmr: SYNTHETIC_EMR };
    const result = await generateWritingDraft(
      '중단 후 3일째 근육통 호전 확인됨.',
      '',
      { ...DEFAULT_WRITING_SETTINGS, format: 'emr_extract' },
      snapshot,
      new AbortController().signal,
      async (req) => {
        capturedUserPrompt = req.userPrompt;
        return {
          live: { ok: true, data: { reply: '```adr-update\n{"detail":"정리본"}\n```', providerUsed: 'test', phiMasked: false } },
          parsed: { ok: true, data: { detail: '정리본' } } as never,
        };
      },
    );
    expect(result).toEqual({ ok: true, text: '정리본' });
    expect(capturedUserPrompt).toContain('[EMR 발췌·정리 원본]');
    expect(capturedUserPrompt).toContain('[현재 A4 본문]\n중단 후 3일째 근육통 호전 확인됨.');
  });
});
