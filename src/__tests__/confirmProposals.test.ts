import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { preserveProposedSymptoms } from '../workspace/chatProposals';
import type { AdrCase, AdrRow, StructuredProposal } from '../types/adr';
import {
  applyAllStructuredProposals,
  applyStructuredProposal,
  buildStructuredProposals,
  isConfirmOnlyProposal,
  parseAdrUpdateResponse,
} from '../domain/adrUpdate';

function adrRow(over: Partial<AdrRow>): AdrRow {
  return {
    term: '',
    meddra: '',
    startDate: '',
    endDate: '',
    timeNote: '',
    outcome: '',
    sae: '',
    action: '',
    ...over,
  };
}

function multiEventCase(): AdrCase {
  return {
    ...createBlankCase(),
    id: 'multi_synth',
    title: '합성 사례 — 서로 다른 진단 3건',
    detail: '여러 약물 투여 후 저혈당, 횡문근융해, 세로토닌 증후군이 각각 발생하였다.',
    adrRows: [
      adrRow({ term: '저혈당', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)' }),
      adrRow({ term: '횡문근융해', startDate: '2026-11-05', outcome: '회복중', sae: '중대 (입원/연장)' }),
      adrRow({ term: '세로토닌 증후군', startDate: '2026-11-08', outcome: '회복됨', sae: '중대 (생명위협)' }),
    ],
    evalSummary: {
      ...(createBlankCase().evalSummary),
      who: 'Probable (상당히 확실함)',
      pairEvals: [
        {
          id: 'pair_0',
          term: '저혈당',
          drug: '합성의심약',
          who: 'Probable (상당히 확실함)',
          kor: '9점 (Probable)',
          naranjo: '6점 (Probable)',
          ctcae: 'CTCAE G3',
          sae: '중대 (의학적으로 중요)',
          outcome: '회복됨',
        },
        {
          id: 'pair_1',
          term: '횡문근융해',
          drug: '합성의심약2',
          who: 'Possible (가능함)',
          kor: '5점 (Possible)',
          naranjo: '4점 (Possible)',
          ctcae: 'CTCAE G2',
          sae: '중대 (입원/연장)',
          outcome: '회복중',
        },
      ],
    },
  };
}

function symptomCase(): AdrCase {
  return {
    ...createBlankCase(),
    id: 'symptom_synth',
    title: '합성 사례 — 주입관련반응 증상 행',
    detail: '주입 시작 1시간 뒤 발열·오한·저혈압이 함께 나타나 수액 부하 후 회복되었다.',
    adrRows: [
      adrRow({ term: '발열', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대', timeNote: '37.9도', action: '해열제' }),
      adrRow({ term: '오한', startDate: '2026-11-02', outcome: '회복됨', sae: '비중대' }),
      adrRow({ term: '저혈압', startDate: '2026-11-02', outcome: '회복됨', sae: '중대 (의학적으로 중요)', timeNote: 'BP 80/35' }),
      adrRow({ term: '무관한 다른 사건', startDate: '2026-11-20', outcome: '회복됨', sae: '비중대' }),
    ],
    evalSummary: {
      ...createBlankCase().evalSummary,
      pairEvals: [
        { id: 'p1', term: '발열', drug: '합성의심약', who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'CTCAE G2', sae: '비중대', outcome: '회복됨' },
        { id: 'p2', term: '저혈압', drug: '합성의심약', who: 'Probable (상당히 확실함)', kor: '9점 (Probable)', naranjo: '6점 (Probable)', ctcae: 'CTCAE G2', sae: '중대 (의학적으로 중요)', outcome: '회복됨' },
      ],
    },
  };
}

describe('보고서 분리 · 증상 묶기 제안 파싱', () => {
  test('reportSplit과 symptomGroups를 adr-update JSON에서 파싱한다', () => {
    const raw =
      '```adr-update\n' +
      JSON.stringify({
        reportSplit: {
          reason: '서로 다른 진단의 이상반응이라 사건별 보고서가 필요함',
          events: [
            { term: '저혈당', drug: '합성의심약' },
            { term: '횡문근융해', drug: '합성의심약2' },
            { term: '세로토닌 증후군' },
          ],
        },
        symptomGroups: [
          { symptoms: ['발열', '오한', '저혈압'], diagnosis: '주입관련반응', reason: '하나의 진단이 증상들을 설명함' },
        ],
      }) +
      '\n```';
    const parsed = parseAdrUpdateResponse(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.reportSplit?.events).toEqual([
      { term: '저혈당', drug: '합성의심약' },
      { term: '횡문근융해', drug: '합성의심약2' },
      { term: '세로토닌 증후군' },
    ]);
    expect(parsed.data.reportSplit?.reason).toContain('사건별 보고서');
    expect(parsed.data.symptomGroups?.[0]).toMatchObject({
      symptoms: ['발열', '오한', '저혈압'],
      diagnosis: '주입관련반응',
    });
  });

  test('사건이 1건이거나 증상이 2개 미만이면 제안을 만들지 않는다', () => {
    const parsed = parseAdrUpdateResponse(
      '```adr-update\n' +
        JSON.stringify({
          reportSplit: { reason: '사건 1건', events: [{ term: '저혈당' }] },
          symptomGroups: [{ symptoms: ['발열'], diagnosis: '주입관련반응' }],
        }) +
        '\n```'
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.reportSplit).toBeUndefined();
    expect(parsed.data.symptomGroups).toBeUndefined();
  });
});

describe('확인 카드 제안 생성과 적용', () => {
  test('증상 묶음을 보류하면서 별도 사건의 수정은 보존한다', () => {
    const current = symptomCase();
    const group: StructuredProposal = { id: 'group', kind: 'symptomGroup', label: '', summary: '', payload: { symptoms: ['발열', '오한'], diagnosis: '주입관련반응' }, applied: false };
    const independent = { ...current.adrRows[3], action: '별도 조치' };
    const adr: StructuredProposal = { id: 'adr', kind: 'adr', label: '', summary: '', payload: { adrRows: [adrRow({ term: '주입관련반응' }), independent] }, applied: false };
    const safe = preserveProposedSymptoms(adr, [adr, group], current);
    const rows = safe.payload.adrRows as AdrRow[];
    expect(rows.map((row) => row.term)).toEqual(current.adrRows.map((row) => row.term));
    expect(rows[3].action).toBe('별도 조치');
  });

  test('빈 표에서도 AI가 별도로 제안한 증상 행은 진단에 자동으로 묶지 않는다', () => {
    const group: StructuredProposal = { id: 'group', kind: 'symptomGroup', label: '', summary: '', payload: { symptoms: ['발열', '오한'], diagnosis: '주입관련반응' }, applied: false };
    const adr: StructuredProposal = { id: 'adr', kind: 'adr', label: '', summary: '', payload: { adrRows: [adrRow({ term: '주입관련반응' }), adrRow({ term: '발열' }), adrRow({ term: '오한' })] }, applied: false };
    const safe = preserveProposedSymptoms(adr, [adr, group], createBlankCase());
    expect((safe.payload.adrRows as AdrRow[]).map((row) => row.term)).toEqual(['발열', '오한']);
  });

  test('서로 다른 행에서 가져온 시작일과 종료일이 역전되면 묶지 않는다', () => {
    const proposal: StructuredProposal = { id: 'dates', kind: 'symptomGroup', label: '', summary: '', payload: { symptoms: ['발열', '오한'], diagnosis: '주입관련반응' }, applied: false };
    const c = symptomCase();
    c.adrRows[0] = { ...c.adrRows[0], startDate: '2026-11-10' };
    c.adrRows[1] = { ...c.adrRows[1], startDate: '', endDate: '2026-11-01' };
    const result = applyStructuredProposal({ ...c, pendingProposals: [proposal] }, proposal);
    expect(result.adrRows).toEqual(c.adrRows);
    expect(result.pendingProposals?.[0].warning).toContain('종료일');
  });
  test('증상 날짜나 회복 결과가 다르면 원래 행을 보존하고 확인을 요청한다', () => {
    const proposal: StructuredProposal = { id: 'conflict', kind: 'symptomGroup', label: '증상 묶기', summary: '', payload: { symptoms: ['발열', '오한'], diagnosis: '주입관련반응' }, applied: false };
    const c = symptomCase();
    c.adrRows[1] = { ...c.adrRows[1], endDate: '2026-11-05', outcome: '사망' };
    const result = applyStructuredProposal({ ...c, pendingProposals: [proposal] }, proposal);
    expect(result.adrRows).toEqual(c.adrRows);
    expect(result.pendingProposals?.[0].applied).toBe(false);
    expect(result.pendingProposals?.[0].warning).toContain('확인');
  });

  test('제안된 증상이 일부 누락되면 묶지 않는다', () => {
    const proposal: StructuredProposal = { id: 'partial', kind: 'symptomGroup', label: '증상 묶기', summary: '', payload: { symptoms: ['발열', '오한', '호흡곤란'], diagnosis: '주입관련반응' }, applied: false };
    const c = symptomCase();
    const result = applyStructuredProposal({ ...c, pendingProposals: [proposal] }, proposal);
    expect(result.adrRows).toEqual(c.adrRows);
    expect(result.pendingProposals?.[0].warning).toContain('찾지 못했습니다');
  });
  test('분리·증상 묶기 제안은 확인 전용 카드로 만들어진다', () => {
    const parsed = parseAdrUpdateResponse(
      '```adr-update\n' +
        JSON.stringify({
          reportSplit: {
            reason: '진단이 다른 이상반응 3건',
            events: [{ term: '저혈당' }, { term: '횡문근융해' }, { term: '세로토닌 증후군' }],
          },
          symptomGroups: [{ symptoms: ['발열', '오한', '저혈압'], diagnosis: '주입관련반응' }],
        }) +
        '\n```'
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const proposals = buildStructuredProposals(parsed.data, multiEventCase(), parsed.warnings);
    const split = proposals.find((p) => p.kind === 'split');
    const group = proposals.find((p) => p.kind === 'symptomGroup');
    expect(split?.summary).toContain('저혈당');
    expect(split?.summary).toContain('세로토닌 증후군');
    expect(group?.summary).toContain('주입관련반응');
    expect(proposals.filter((p) => isConfirmOnlyProposal(p.kind))).toHaveLength(2);
    expect(isConfirmOnlyProposal('adr')).toBe(false);
  });

  test('증상 묶기는 적용을 눌렀을 때만 행을 묶고, 묶인 증상의 쌍별 평가는 정리된다', () => {
    const c = symptomCase();
    const proposal: StructuredProposal = {
      id: 'sp_symgroup_test',
      kind: 'symptomGroup',
      label: '증상 묶기 제안 (진단명으로 보고)',
      summary: '발열 · 오한 · 저혈압 → 주입관련반응',
      payload: { symptoms: ['발열', '오한', '저혈압'], diagnosis: '주입관련반응', reason: '' },
      applied: false,
    };
    const withPending: AdrCase = { ...c, pendingProposals: [proposal] };

    // 적용 전에는 표가 그대로다
    const untouched = applyAllStructuredProposals(withPending);
    expect(untouched.adrRows).toHaveLength(4);
    expect(untouched.adrRows.map((r) => r.term)).toEqual(['발열', '오한', '저혈압', '무관한 다른 사건']);
    expect(untouched.pendingProposals?.[0].applied).toBe(false);

    const applied = applyStructuredProposal(withPending, proposal);
    expect(applied.adrRows.map((r) => r.term)).toEqual(['주입관련반응', '무관한 다른 사건']);
    const merged = applied.adrRows[0];
    expect(merged.timeNote).toContain('37.9도');
    expect(merged.timeNote).toContain('BP 80/35');
    expect(merged.sae).toBe('중대 (의학적으로 중요)');
    expect(merged.outcome).toBe('회복됨');
    expect(merged.action).toContain('해열제');
    expect(applied.evalSummary.who).toBe('미평가');
    expect(applied.pendingProposals?.[0].applied).toBe(true);
    // 묶여 사라진 증상 행의 쌍별 평가만 정리되고 남은 행은 유지된다
    expect(applied.evalSummary.pairEvals?.map((p) => p.term)).toEqual([]);
  });

  test('표에 증상 행이 없으면 묶지 않고 이유를 카드에 표시한다', () => {
    const c = symptomCase();
    const proposal: StructuredProposal = {
      id: 'sp_symgroup_missing',
      kind: 'symptomGroup',
      label: '증상 묶기 제안 (진단명으로 보고)',
      summary: '두드러기 · 호흡곤란 → 아나필락시스',
      payload: { symptoms: ['두드러기', '호흡곤란'], diagnosis: '아나필락시스', reason: '' },
      applied: false,
    };
    const applied = applyStructuredProposal({ ...c, pendingProposals: [proposal] }, proposal);
    expect(applied.adrRows).toHaveLength(4);
    expect(applied.pendingProposals?.[0].applied).toBe(false);
    expect(applied.pendingProposals?.[0].warning).toContain('찾지 못했습니다');
  });

  test('모두 적용은 분리·증상 묶기 제안을 건드리지 않고, 분리는 applyStructuredProposal로 실행되지 않는다', () => {
    const c = multiEventCase();
    const splitProposal: StructuredProposal = {
      id: 'sp_split_test',
      kind: 'split',
      label: '보고서 분리 제안',
      summary: '저혈당 · 횡문근융해 · 세로토닌 증후군',
      payload: { events: [{ term: '저혈당' }, { term: '횡문근융해' }], reason: '진단이 다름' },
      applied: false,
    };
    const bulk = applyAllStructuredProposals({ ...c, pendingProposals: [splitProposal] });
    expect(bulk.pendingProposals?.[0].applied).toBe(false);

    // 만약 일괄 경로로 분리 제안이 들어와도 문서 상태를 바꾸지 않는다
    const hostCase: AdrCase = { ...c, pendingProposals: [splitProposal] };
    const guarded = applyStructuredProposal(hostCase, splitProposal);
    expect(guarded).toBe(hostCase);
    expect(guarded.adrRows).toHaveLength(3);
    expect(guarded.pendingProposals?.[0].applied).toBe(false);
  });
});
