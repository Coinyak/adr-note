import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import type { AdrCase, SuspectRow } from '../types/adr';
import {
  applyFixAtOffset,
  applyStructuredProposal,
  buildFixSuggestionsFromDiff,
  buildStructuredProposals,
  buildTimelineFromCase,
  groupTimelineEvents,
  parseTimelineTime,
  timelineForDisplay,
  collectCaseDateAndFieldWarnings,
  computeReviewHash,
  detectDrugVariantMismatchQuestions,
  detectLocalStyleAndTypoFixes,
  getDerivedSeverityRank,
  isConfirmOnlyProposal,
  isEndBeforeStart,
  isPlaceholderText,
  isValidIsoDate,
  isValidDrugDate,
  parseAdrUpdateResponse,
  rebaseFixesForDetailEdit,
  undoFixAtOffset,
  undoFixAtOffsetResult,
} from '../domain/adrUpdate';

test('서로 다른 체중은 확인을 요청하고 기존 값을 유지한다', () => {
  const c = { ...createBlankCase(), detail: '체중 68 kg', meta: [{ k: '체중', v: '70 kg' }] };
  expect(collectCaseDateAndFieldWarnings(c)).toContain('체중 값이 서로 달라 확인이 필요합니다.');
  const proposal = buildStructuredProposals({ patient: { weight: '68 kg' } }, c).find((item) => item.kind === 'patient')!;
  expect(proposal.warning).toContain('확인');
  const held = applyStructuredProposal(c, proposal);
  expect(held.meta.find((field) => field.k === '체중')?.v).toBe('70 kg');
  expect(held.pendingProposals?.find((item) => item.id === proposal.id)?.applied).toBe(false);
});

test('미상 체중은 숫자 체중으로 보완한다', () => {
  const c = { ...createBlankCase(), meta: [{ k: '체중', v: '미상' }] };
  const proposal = buildStructuredProposals({ patient: { weight: '60 kg' } }, c).find((item) => item.kind === 'patient')!;
  expect(applyStructuredProposal(c, proposal).meta.find((field) => field.k === '체중')?.v).toBe('60 kg');
});

test('AI의 미확인 환자 정보와 빈 투여 수치는 임의 값으로 채우지 않는다', () => {
  const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
    patient: { name: '확인되지 않음', regNo: '미상' },
    adrRows: [{ term: '합성 반응', sae: '' }],
    suspectRows: [{ drug: '가상약 A', dose: '', freq: '', interval: '' }],
    concomRows: [{ drug: '가상약 B', dose: '', freq: '', interval: '' }],
  }) + '\n```');
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('구조화 응답 파싱 실패');
  expect(parsed.data.patient).toBeUndefined();
  expect(parsed.data.adrRows?.[0].sae).toBe('');
  expect(parsed.data.suspectRows?.[0]).toMatchObject({ dose: '', freq: '', interval: '' });
  expect(parsed.data.suspectRows?.[0].rechallenge).toBe('모름');
  expect(parsed.data.concomRows?.[0]).toMatchObject({ dose: '', freq: '', interval: '' });
});

describe('보고서 전체 중대 등급 (사건마다 중대성, 하나라도 중대면 전체 중대)', () => {
  const row = (sae: string) => ({ term: `합성 이상반응 ${sae}`, meddra: '', startDate: '', endDate: '', timeNote: '', outcome: '회복됨', sae, action: '' });

  test('한 사건이라도 중대면 보고서 등급이 중대(3 이상)로 올라간다', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      adrRows: [row('비중대'), row('중대 (의학적으로 중요)')],
    };
    expect(getDerivedSeverityRank(c)).toBeGreaterThanOrEqual(3);

    const hosp: AdrCase = {
      ...createBlankCase(),
      adrRows: [row('비중대'), row('중대 (입원/연장)')],
    };
    expect(getDerivedSeverityRank(hosp)).toBeGreaterThanOrEqual(3);

    const death: AdrCase = {
      ...createBlankCase(),
      adrRows: [row('중대 (사망)')],
    };
    expect(getDerivedSeverityRank(death)).toBe(4);
  });

  test('모든 사건이 비중대면 보고서를 중대로 표시하지 않는다', () => {
    const c: AdrCase = {
      ...createBlankCase(),
      adrRows: [row('비중대'), row('비중대')],
    };
    expect(getDerivedSeverityRank(c)).toBe(1);
  });
});

describe('adrUpdate structured parser, diff generator, date validation & backward compat', () => {
  test('validates ISO dates and chronological ranges strictly', () => {
    expect(isValidIsoDate('2026-11-15')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-02-30')).toBe(false);
    expect(isValidIsoDate('2026-13-45')).toBe(false);
    expect(isEndBeforeStart('2026-11-15', '2026-11-10')).toBe(true);
    expect(isEndBeforeStart('2026-11-15', '2026-11-22')).toBe(false);
  });

  test('accepts year-month drug dates without inventing a day', () => {
    expect(isValidDrugDate('2022-04')).toBe(true);
    expect(isValidDrugDate('2022-13')).toBe(false);
    expect(isValidIsoDate('2022-04')).toBe(false);
    expect(isEndBeforeStart('2022-04', '2022-03-31')).toBe(true);
    expect(isEndBeforeStart('2022-04-20', '2022-04')).toBe(false);
    expect(isEndBeforeStart('2022-04', '2022-04-01')).toBe(false);
  });

  test('suggests each occurrence of a repeated spelling correction', () => {
    const source = 'linezolide 투여 후 linezolide 중단';
    const fixes = buildFixSuggestionsFromDiff(source, undefined, [
      { orig: 'linezolide', sugg: 'linezolid', type: 'spell', desc: '' },
    ]);
    expect(fixes.map((fix) => fix.offset)).toEqual([0, 16]);
    let updated = source;
    for (const fix of [...fixes].reverse()) updated = applyFixAtOffset(updated, fix).nextDetail;
    expect(updated).toBe('linezolid 투여 후 linezolid 중단');
  });

  test('anchors month/day rows to the report year and leaves an unknown start empty', () => {
    const report = { ...createBlankCase(), dateSort: '2026-11-29', detail: '11/23 출혈, 11/24 호전' };
    const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
      adrRows: [{ term: '출혈', startDate: '2024-11-23', endDate: '11/24' }],
      suspectRows: [{ drug: '약 A', startDate: '알 수 없음(내원 전부터 복용)' }]
    }) + '\n```');
    if (!parsed.ok) throw Error('parse failed');
    const result = buildStructuredProposals(parsed.data, report).reduce(applyStructuredProposal, report as AdrCase);
    expect(result.adrRows[0]).toMatchObject({ startDate: '2026-11-23', endDate: '2026-11-24' });
    expect(result.suspectRows[0].startDate).toBe('');
  });

  test('does not turn an unchanged dose into drug discontinuation', () => {
    const result = parseAdrUpdateResponse('\x60\x60\x60adr-update\n' + JSON.stringify({
      suspectRows: [{ drug: '약 A', action: '용량 변경 없음' }],
    }) + '\n\x60\x60\x60');
    if (!result.ok) throw Error('parse failed');
    expect(result.data.suspectRows?.[0].action).toBe('용량변경없음');
  });

  test('parses adr-update JSON with unescaped newlines and normalizes KAERS enums', () => {
    const raw = `검토를 마쳤습니다.
\`\`\`adr-update
{
  "title": "Vancomycin 유발 발진",
  "detail": "첫째 줄
둘째 줄",
  "patient": { "name": "김OO", "sexAge": "여/68세", "dept": "감염내과" },
  "adrRows": [{ "term": "전신 발진", "startDate": "2026-11-10", "endDate": "2026-11-14", "outcome": "호전됨", "sae": "경미" }],
  "suspectRows": [{ "drug": "Vancomycin 1g IV", "startDate": "2026-11-05", "endDate": "2026-11-10", "action": "약물 중단", "rechallenge": "미시행" }],
  "causality": { "who": "Probable (상당히 확실함)" }
}
\`\`\``;
    const parsed = parseAdrUpdateResponse(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.title).toBe('Vancomycin 유발 발진');
    expect(parsed.data.detail).toContain('첫째 줄\n둘째 줄');
    expect(parsed.data.adrRows?.[0]?.outcome).toBe('회복중');
    expect(parsed.data.adrRows?.[0]?.sae).toBe('비중대');
    expect(parsed.data.suspectRows?.[0]?.action).toBe('투여중지');
    expect(parsed.data.suspectRows?.[0]?.rechallenge).toBe('재투여하지 않음');

    const missing = parseAdrUpdateResponse('일반 텍스트 응답입니다.');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toBe('missing_block');

    const broken = parseAdrUpdateResponse('```adr-update\n{not-json\n```');
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.reason).toBe('parse_error');

    const unknownEnum = parseAdrUpdateResponse('```adr-update\n{"adrRows":[{"term":"발진","outcome":"이상한값"}]}\n```');
    expect(unknownEnum.ok).toBe(true);
    if (unknownEnum.ok) expect(unknownEnum.warnings.some((w) => w.includes('확인 필요'))).toBe(true);
  });

  test('blanks AI drug actions without source evidence and keeps actions recorded in the source', () => {
    const parsed = parseAdrUpdateResponse(
      '```adr-update\n' + JSON.stringify({ suspectRows: [{ drug: '합성약 A', action: '투여중지' }] }) + '\n```',
    );
    if (!parsed.ok) throw Error('parse failed');
    const unrecordedSource = { ...createBlankCase(), detail: '합성약 A 복용 후 발진 발생.' };
    const unrecorded = buildStructuredProposals(parsed.data, unrecordedSource, parsed.warnings)
      .find((proposal) => proposal.kind === 'suspect');
    expect(unrecorded).toBeDefined();
    expect((unrecorded!.payload.suspectRows as SuspectRow[])[0].action).toBe('');
    expect(unrecorded!.warning).toContain('근거를 확인하지 못해');

    const recordedSource = { ...createBlankCase(), detail: '합성약 A 복용 후 발진 발생. 합성약 A 투여 중단.' };
    const recorded = buildStructuredProposals(parsed.data, recordedSource, parsed.warnings)
      .find((proposal) => proposal.kind === 'suspect');
    expect((recorded!.payload.suspectRows as SuspectRow[])[0].action).toBe('투여중지');
  });

  test('generates Korean typo & diff suggestions with offset-safe apply and undo', () => {
    const rawDetail = '반코마이신 중단햇고 숨 안참, BP 괜찮음, 입술혀 붓기 x, 두번째 중단햇고 확인.';
    const fixes = detectLocalStyleAndTypoFixes(rawDetail);
    expect(fixes.map((f) => f.orig)).toEqual(
      expect.arrayContaining(['중단햇고', '숨 안참', 'BP 괜찮음', '입술혀 붓기 x'])
    );

    const dupFixes = fixes.filter((f) => f.orig === '중단햇고');
    expect(dupFixes.length).toBe(2);
    const second = dupFixes[1];
    const applied = applyFixAtOffset(rawDetail, second);
    expect(applied.applied).toBe(true);
    expect(applied.nextDetail).toBe('반코마이신 중단햇고 숨 안참, BP 괜찮음, 입술혀 붓기 x, 두번째 중단하였고 확인.');
    const undone = undoFixAtOffset(applied.nextDetail, { ...second, applied: true, appliedTo: second.sugg });
    expect(undone).toBe(rawDetail);

    const diffFixes = buildFixSuggestionsFromDiff(
      '환자 투여 후 발진이 발생함.',
      '환자 약물 투여 후 전신 발진이 발생하였음.',
      [],
      []
    );
    expect(diffFixes.length).toBeGreaterThan(0);
  });

  test('builds structured proposals, generates chronological timeline, and handles legacy AdrCase safely', () => {
    const legacy = createBlankCase();
    const rawParsed = parseAdrUpdateResponse(`\`\`\`adr-update
{
  "title": "Vancomycin 발진",
  "patient": { "name": "김OO", "sexAge": "여/68세", "dept": "신장내과" },
  "adrRows": [{ "term": "전신 발진", "startDate": "2026-11-10", "endDate": "2026-11-14", "outcome": "회복됨", "sae": "비중대" }],
  "suspectRows": [{ "drug": "Vancomycin 1g IV", "startDate": "2026-11-05", "endDate": "2026-11-10", "action": "투여중지", "rechallenge": "재투여하지 않음" }]
}
\`\`\``);
    expect(rawParsed.ok).toBe(true);
    if (!rawParsed.ok) return;

    const proposals = buildStructuredProposals(rawParsed.data, legacy, rawParsed.warnings);
    let updated: AdrCase = { ...legacy, pendingProposals: proposals };
    for (const p of proposals) {
      updated = applyStructuredProposal(updated, p);
    }

    expect(updated.isBlank).toBe(false);
    expect(updated.suspectedDrug).toBe('Vancomycin 1g IV');
    expect(updated.dept).toBe('신장내과');
    const tl = buildTimelineFromCase(updated);
    expect(tl.map((t) => t.time)).toEqual(['2026-11-05', '2026-11-10', '2026-11-10', '2026-11-14']);
    expect(computeReviewHash(updated).length).toBeGreaterThan(10);
    expect(isPlaceholderText('이상반응 입력')).toBe(true);
    expect(isPlaceholderText('전신 발진')).toBe(false);
  });

  test('parses per-ADR causality pairs, height/reporter, and strips literal date placeholders', () => {
    const raw = '```adr-update\n' + JSON.stringify({
      patient: { height: '154cm', reporter: '박소연·김태훈' },
      adrRows: [
        { term: 'ceftriaxone 즉시형 과민반응', startDate: '2026-11-01', endDate: 'YYYY-MM-DD', outcome: '회복됨', sae: '중대 (의학적으로 중요)' },
        { term: 'C. difficile 감염', startDate: '11-15', endDate: '', outcome: '호전 중', sae: '중대 (입원·입원기간 연장)' },
      ],
      causality: {
        pairs: [
          {
            term: 'ceftriaxone 즉시형 과민반응',
            drug: 'ceftriaxone',
            who: 'Possible (가능함)',
            kor: '5점 (Possible)',
            naranjo: '4점 (Possible)',
            ctcae: 'CTCAE G3',
            sae: '중대 (의학적으로 중요)',
            outcome: '회복됨',
            naranjoItems: [{ label: '1. 기존 보고 여부', state: 'ok', score: 1, note: '라벨에 보고됨' }],
          },
          {
            term: 'C. difficile 감염',
            drug: 'piperacillin/tazobactam',
            who: 'Certain (확실함)',
            naranjo: '10점 (Definite)',
            sae: '중대 (입원·입원기간 연장)',
            outcome: '호전 중',
          },
        ],
      },
    }) + '\n```';
    const parsed = parseAdrUpdateResponse(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.patient?.height).toBe('154cm');
    expect(parsed.data.patient?.reporter).toBe('박소연·김태훈');
    expect(parsed.data.causality?.pairs?.length).toBe(2);
    expect(parsed.data.causality?.pairs?.[0].naranjoItems?.[0]).toMatchObject({
      label: '1. 기존 보고 여부',
      state: 'ok',
      score: 1,
    });
    // AI가 쓴 긴 중대성 문구도 표 선택값과 같은 값으로 정규화된다.
    expect(parsed.data.causality?.pairs?.[1].sae).toBe('중대 (입원/연장)');
    expect(parsed.data.causality?.pairs?.[1].outcome).toBe('회복중');

    // "YYYY-MM-DD" 자리표시는 빈 값으로, 월/일만 있으면 보고 연도를 채운다.
    const report = { ...createBlankCase(), dateSort: '2026-11-29', detail: '11-15 검사 시행' };
    const proposals = buildStructuredProposals(parsed.data, report);
    const adrProposal = proposals.find((p) => p.kind === 'adr');
    const rows = adrProposal?.payload.adrRows as Array<{ startDate: string; endDate: string; sae: string }>;
    expect(rows[0].endDate).toBe('');
    expect(rows[1].startDate).toBe('2026-11-15');
    expect(rows[1].sae).toBe('중대 (입원/연장)');

    // 환자 제안에 키·보고자가 요약에 포함되고, 적용하면 메타에 들어간다.
    const patientSummary = proposals.find((p) => p.kind === 'patient')?.summary ?? '';
    expect(patientSummary).toContain('154cm');
    expect(patientSummary).toContain('박소연·김태훈');
    const applied = proposals
      .filter((p) => p.kind === 'patient' || p.kind === 'adr')
      .reduce(applyStructuredProposal, report as AdrCase);
    expect(applied.meta.some((m) => m.k === '키' && m.v === '154cm')).toBe(true);
    expect(applied.meta.some((m) => m.k === '보고자' && m.v === '박소연·김태훈')).toBe(true);
  });

  test('parses choice-object questions alongside legacy strings and builds confirm-only detail proposals when requested', () => {
    const raw = '```adr-update\n' + JSON.stringify({
      revisedDetail: '정돈된 합성 경과 본문: 합성진통서방정 세미 투약 후 어지럼 및 발한이 발생함.',
      questions: [
        {
          question: '의심약 정확한 제형을 선택해 주세요.',
          reason: '상단 약식 표기와 본문 처방이 다릅니다.',
          options: [
            { label: '합성진통서방정 세미', value: '합성진통서방정 세미', replaceOrig: '합성진통', target: 'suspect' },
            '합성진통정',
          ],
        },
        '발현 시각을 재확인해 주세요.',
      ],
    }) + '\n```';

    const parsed = parseAdrUpdateResponse(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.data.questions).toEqual([
      '의심약 정확한 제형을 선택해 주세요.',
      '발현 시각을 재확인해 주세요.',
    ]);
    expect(parsed.data.questionItems).toHaveLength(2);
    expect(parsed.data.questionItems?.[0].reason).toBe('상단 약식 표기와 본문 처방이 다릅니다.');
    expect(parsed.data.questionItems?.[0].options).toEqual([
      { label: '합성진통서방정 세미', value: '합성진통서방정 세미', replaceOrig: '합성진통', target: 'suspect' },
      { label: '합성진통정', value: '합성진통정' },
    ]);

    const baseReport: AdrCase = {
      ...createBlankCase(),
      detail: '원본 합성 EMR 기록: 합성진통약오타 투약 후 어지럼 발생',
      fixes: [
        {
          id: 'fx_orphaned',
          type: 'spell',
          typeLabel: '맞춤법 교정',
          orig: '합성진통약오타',
          sugg: '합성진통서방정 세미',
          desc: '제품명 확인',
          applied: false,
          dictAdded: false,
          appliedTo: null,
        },
      ],
    };

    // Review default must NOT emit detail proposal
    expect(buildStructuredProposals(parsed.data, baseReport).some((p) => p.kind === 'detail')).toBe(false);

    // Edit step explicitly includes detail proposal as confirm-only
    const editProposals = buildStructuredProposals(parsed.data, baseReport, [], { includeDetailProposal: true });
    const detailProp = editProposals.find((p) => p.kind === 'detail');
    expect(detailProp).toBeDefined();
    expect(isConfirmOnlyProposal('detail')).toBe(true);

    const updated = applyStructuredProposal(baseReport, detailProp!);
    expect(updated.originalDetail).toBe('원본 합성 EMR 기록: 합성진통약오타 투약 후 어지럼 발생');
    expect(updated.detail).toBe('정돈된 합성 경과 본문: 합성진통서방정 세미 투약 후 어지럼 및 발한이 발생함.');
    expect(updated.fixes.some((fx) => fx.id === 'fx_orphaned')).toBe(false);
  });

  test('strips unknown placeholder indications and builds time-aligned timeline with suspect role and variant disambiguation', () => {
    const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
      concomRows: [
        { drug: '합성혈압약 5mg tab (amlodipine)', startDate: '2026-11-26', indication: '확인되지 않음', action: '용량변경없음' },
        { drug: '합성진통주 1g IV (acetaminophen)', startDate: '2026-11-26', indication: '미상', action: '용량변경없음', note: '오심 발현(10:16) 이후 투여(10:33)' },
      ],
    }) + '\n```');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.data.concomRows?.[0].indication).toBe('');
    expect(parsed.data.concomRows?.[1].indication).toBe('');

    const caseWithTimes: AdrCase = {
      ...createBlankCase(),
      detail: [
        '이상반응: 오심',
        '의심의약품: 울트라셋',
        '# 2026-11-26',
        '07:10',
        ' - 합성혈압약 5mg tab (amlodipine)',
        ' - ULTRACET ER SEMI tab (acetaminophen/tramadol)',
        '10:16 nausea 호소함',
        '10:33',
        ' - 합성진통주 1g IV (acetaminophen)',
        '23:00 nausea 없음',
      ].join('\n'),
      suspectRows: [
        {
          drug: 'ULTRACET ER SEMI tab (acetaminophen/tramadol)',
          kpicQuery: 'ULTRACET ER SEMI',
          dose: '1',
          doseNote: '',
          freq: '1',
          interval: '1',
          startDate: '2026-11-26',
          endDate: '',
          indication: '진통',
          meddraCode: '',
          action: '용량변경없음',
          rechallenge: '재투여하지 않음',
          lot: '',
        },
      ],
      concomRows: parsed.data.concomRows || [],
      adrRows: [
        {
          term: '오심',
          meddra: '',
          startDate: '2026-11-26',
          endDate: '2026-11-26',
          timeNote: '',
          outcome: '회복됨',
          sae: '비중대',
          action: '용량변경없음',
        },
      ],
    };

    const tl = buildTimelineFromCase(caseWithTimes);
    const ultracet = tl.find((e) => e.label.includes('ULTRACET'));
    const amlodipine = tl.find((e) => e.label.includes('합성혈압약'));
    const acetphen = tl.find((e) => e.label.includes('합성진통주'));
    const nauseaOnset = tl.find((e) => e.label === '오심' && e.tag === '이상반응 발현');
    const nauseaEnd = tl.find((e) => e.label === '오심' && e.tag === '회복됨');

    expect(ultracet?.time).toBe('2026-11-26 07:10');
    expect(ultracet?.role).toBe('suspect');
    expect(amlodipine?.time).toBe('2026-11-26 07:10');
    expect(amlodipine?.role).toBe('concom');
    expect(ultracet?.pct).toBe(amlodipine?.pct); // 동시 투여 시각은 같은 x위치
    expect(nauseaOnset?.time).toBe('2026-11-26 10:16');
    expect(acetphen?.time).toBe('2026-11-26 10:33');
    expect(nauseaEnd?.time).toBe('2026-11-26 23:00');
    expect(tl.map((e) => e.time)).toEqual([
      '2026-11-26 07:10',
      '2026-11-26 07:10',
      '2026-11-26 10:16',
      '2026-11-26 10:33',
      '2026-11-26 23:00',
    ]);

    const variantQs = detectDrugVariantMismatchQuestions(caseWithTimes.detail, '', []);
    expect(variantQs).toHaveLength(1);
    expect(variantQs[0].question).toContain('울트라셋');
    expect(variantQs[0].question).toContain('ULTRACET ER SEMI tab');
    expect(variantQs[0].options[0].replaceOrig).toBe('울트라셋');
  });

  test('recovers adr-update JSON when closing fence is malformed or missing at EOF', () => {
    const withTypoFence = [
      '의견을 정리했습니다.',
      '```adr-update',
      '{"opinion":"합성약A {용량 유지} 기준 WHO-UMC Possible로 평가합니다.","adrRows":[{"term":"발진","outcome":"회복됨","sae":"비중대"}]}',
      "``'",
    ].join('\n');
    const parsedTypo = parseAdrUpdateResponse(withTypoFence);
    expect(parsedTypo.ok).toBe(true);
    if (!parsedTypo.ok) return;
    expect(parsedTypo.cleanReply).toBe('의견을 정리했습니다.');
    expect(parsedTypo.data.opinion).toContain('WHO-UMC Possible');
    expect(parsedTypo.data.adrRows?.[0].term).toBe('발진');

    const withoutClosingFence = [
      '검토 결과입니다.',
      '```json',
      '{"opinion":"닫는 펜스가 누락되어도 복구합니다."}',
    ].join('\n');
    const parsedMissing = parseAdrUpdateResponse(withoutClosingFence);
    expect(parsedMissing.ok).toBe(true);
    if (!parsedMissing.ok) return;
    expect(parsedMissing.cleanReply).toBe('검토 결과입니다.');
    expect(parsedMissing.data.opinion).toBe('닫는 펜스가 누락되어도 복구합니다.');
  });
});

test('dated clock headers supply explicit times without guessing from doses', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const c = { ...base, suspectRows: [row], detail: '# 2026-11-26 07:10\n - 가상약 A' };
  expect(buildTimelineFromCase(c)[0].time).toBe('2026-11-26 07:10');
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26\n - 가상약 A 1mg' })[0].time).toBe('2026-11-26');
});


test('display fills only missing clocks and preserves manual events and saved data', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const saved = [
    { time: '2026-11-26', label: '가상약 A', tag: '의심약 · 투약 개시', adr: false, pct: 50, single: true, detail: '' },
    { time: '2026-11-26', label: '수동 기록', tag: '메모', adr: false, pct: 50, single: true, detail: '' },
  ];
  const c = { ...base, suspectRows: [row], detail: '# 2026-11-26 07:10\n - 가상약 A', timeline: saved };
  expect(timelineForDisplay(c).map((event) => event.time)).toEqual(['2026-11-26 07:10', '2026-11-26']);
  expect(c.timeline).toEqual(saved);
  expect(timelineForDisplay({ ...c, suspectRows: [] })).toEqual(saved);
});

test('explicit contextual clocks are read and saved events sort within a date without changing the source', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const timeline = [
    { time: '2026-11-26 16:00', label: '늦은 기록', tag: '메모', adr: false, pct: 50, single: true, detail: '' },
    { time: '2026-11-26', label: '가상약 A', tag: '의심약 · 투약 개시', adr: false, pct: 50, single: true, detail: '' },
    { time: '2026-11-26', label: '시각 없음', tag: '메모', adr: false, pct: 50, single: true, detail: '' },
  ];
  const c = { ...base, suspectRows: [row], detail: '# 2026-11-26\n가상약 A를 08:30에 투여함', timeline };
  expect(timelineForDisplay(c).map((event) => event.time)).toEqual(['2026-11-26 08:30', '2026-11-26 16:00', '2026-11-26']);
  expect(c.timeline[0].time).toBe('2026-11-26 16:00');
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26\n가상약 A NRS 08:30' })[0].time).toBe('2026-11-26');
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26 08:30\n - 가상약 A\n# 2026-11-26 16:00\n - 가상약 A' })[0].time).toBe('2026-11-26');
});

test('cessation-only source does not create a simultaneous start clock', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '2026-11-26', doseNote: '', action: '투여중지' };
  const c = { ...base, suspectRows: [row], detail: '# 2026-11-26 07:10\n - 가상약 A 중단' };
  const events = buildTimelineFromCase(c);
  expect(events.find((event) => event.tag === '의심약 · 투약 개시')?.time).toBe('2026-11-26');
  expect(events.find((event) => event.tag === '의심약 · 투여중지')?.time).toBe('2026-11-26 07:10');
});

test('timed allergy history and recovery-only records do not imply administration or symptom onset', () => {
  const base = createBlankCase();
  const suspect = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const concom = { ...base.concomRows[0], drug: '가상약 B', startDate: '2026-11-26', endDate: '', note: '' };
  const symptom = { ...base.adrRows[0], term: '합성 증상', startDate: '2026-11-26', endDate: '2026-11-26', timeNote: '', outcome: '회복됨' };
  const c = { ...base, suspectRows: [suspect], concomRows: [concom], adrRows: [symptom],
    detail: '# 2026-11-26 07:10\n - 가상약 A 알레르기 병력\n - 가상약 B 알레르기 병력\n08:00 합성 증상 회복됨' };
  const events = buildTimelineFromCase(c);
  expect(events.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-26');
  expect(events.find((event) => event.label === '가상약 B')?.time).toBe('2026-11-26');
  expect(events.find((event) => event.tag === '이상반응 발현')?.time).toBe('2026-11-26');
  expect(events.find((event) => event.tag === '회복됨')?.time).toBe('2026-11-26 08:00');
  expect(buildTimelineFromCase({ ...c, adrRows: [{ ...symptom, timeNote: '08:00 회복됨' }] }).find((event) => event.tag === '이상반응 발현')?.time).toBe('2026-11-26');
  const differentDrug = buildTimelineFromCase({ ...c, detail: '# 2026-11-26 07:10\n - 가상약 B 투여' });
  expect(differentDrug.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-26');
  expect(differentDrug.find((event) => event.label === '가상약 B')?.time).toBe('2026-11-26 07:10');
});

test('negated and uncertain administration does not supply a start time', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const c = { ...base, suspectRows: [row] };
  for (const phrase of ['투여 안함', '투여 안 함', '투약 안함', '복용 안함', '투여하지 않음', '미투여', '미복용', '투여 예정', '투여 여부 확인']) {
    expect(buildTimelineFromCase({ ...c, detail: `# 2026-11-26 07:10\n - 가상약 A ${phrase}` })[0].time, phrase).toBe('2026-11-26');
  }
  expect(buildTimelineFromCase({ ...c, suspectRows: [{ ...row, doseNote: '투여(07:10) 안함' }] })[0].time).toBe('2026-11-26');
  const second = { ...base.concomRows[0], drug: '가상약 B', startDate: '2026-11-26', endDate: '', note: '' };
  const events = buildTimelineFromCase({ ...c, concomRows: [second], detail: '# 2026-11-26 07:10\n - 가상약 A 투여 안함\n - 가상약 B 투여 안 함' });
  expect(groupTimelineEvents(events).every((group) => group.items.length === 1)).toBe(true);
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26 07:10\n - 가상약 A 투여 여부 확인 후 투여함' })[0].time).toBe('2026-11-26 07:10');
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26 07:10\n - 가상약 A 투여함' })[0].time).toBe('2026-11-26 07:10');
});

test('refused or undocumented administration never becomes a timeline start clock', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const c = { ...base, suspectRows: [row] };
  for (const phrase of ['투여 거부', '복용 거부', '투여 누락', '투여 보류', '투여 미기록', '투여 기록 없음', '투여 확인 필요']) {
    expect(buildTimelineFromCase({ ...c, detail: `# 2026-11-26 07:10\n - 가상약 A ${phrase}` })[0].time, phrase).toBe('2026-11-26');
  }
  for (const doseNote of ['투여(07:10) 거부', '투여(07:10) 미확인', '투여: 07:10 확인 필요']) {
    expect(buildTimelineFromCase({ ...c, suspectRows: [{ ...row, doseNote }] })[0].time, doseNote).toBe('2026-11-26');
  }
  expect(buildTimelineFromCase({ ...c, suspectRows: [{ ...row, doseNote: '투여(10:33)' }] })[0].time).toBe('2026-11-26 10:33');
  for (const phrase of ['투여함', '투여 완료', '복용함', '투여', '투여(07:10)', '투여: 07:10']) {
    expect(buildTimelineFromCase({ ...c, detail: `# 2026-11-26 07:10\n - 가상약 A ${phrase}` })[0].time, phrase).toBe('2026-11-26 07:10');
  }
});

test('monitoring start is not administration but explicit medication start is', () => {
  const base = createBlankCase();
  const row = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-26', endDate: '', doseNote: '' };
  const c = { ...base, suspectRows: [row] };
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26 07:10\n - 가상약 A 부작용 모니터링 시작' })[0].time).toBe('2026-11-26');
  expect(buildTimelineFromCase({ ...c, detail: '# 2026-11-26 07:10\n - 가상약 A 투약 시작' })[0].time).toBe('2026-11-26 07:10');
  expect(buildTimelineFromCase({ ...c, suspectRows: [{ ...row, doseNote: '모니터링 시작(07:10)' }] })[0].time).toBe('2026-11-26');
});

test('합성 타임라인 그룹은 시각과 역할을 보존하고 누락이나 중복 없이 사건을 분할한다', () => {
  // Fixed seed and case number make any counterexample reproducible without a dependency.
  let seed = 0x5eed1234;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 8; };
  const times = ['2026-11-26 07:10', '2026-11-26 7:10', '2026-11-26 08:30', '2026-11-26', '2026-11-27 07:10', 'invalid'];
  const tags = ['의심약 · 투약 개시', '병용', '메모', '이상반응 발현'];
  for (let sample = 0; sample < 200; sample++) {
    const events = Array.from({ length: 1 + next() % 15 }, (_, index) => ({
      time: times[next() % times.length], label: `합성약 ${next() % 5}`,
      tag: tags[next() % tags.length], adr: next() % 3 === 0,
      pct: index, single: true, detail: '',
    }));
    const before = structuredClone(events);
    const groups = groupTimelineEvents(events);
    const context = `seed=0x5eed1234 sample=${sample} input=${JSON.stringify(events)}`;
    expect(groups.flatMap((group) => group.items).map((event) => event.pct).sort((a, b) => a - b), context)
      .toEqual(events.map((event) => event.pct));
    expect(events, context).toEqual(before);
    for (const group of groups.filter((item) => item.items.length > 1)) {
      const parsed = group.items.map((event) => parseTimelineTime(event.time));
      expect(parsed.every((time) => time?.clock && time.date === parsed[0]?.date && time.clock === parsed[0]?.clock), context).toBe(true);
      expect(group.items.every((event) => !event.adr && /^(?:의심약 · )?투약 개시$|^병용$/.test(event.tag)), context).toBe(true);
      expect(new Set(group.items.map((event) => event.label.trim().toLowerCase())).size, context).toBe(group.items.length);
    }
  }
});

test('동일 시각의 서로 다른 약물만 묶고 시각 미기록과 중복 약물은 따로 둔다', () => {
  const event = (time: string, label: string, tag = '병용') => ({ time, label, tag, adr: false, pct: 50, single: true, detail: '' });
  const events = [event('2026-11-26 7:10', '합성약 A'), event('2026-11-26 07:10', '합성약 B', '의심약 · 투약 개시'),
    event('2026-11-26 07:10', ' 합성약 a '), event('2026-11-26', '합성약 C'),
    event('2026-11-26', '합성약 D'), event('2026-11-27 07:10', '합성약 E'),
    event('2026-11-26 07:10', '메모', '메모')];
  expect(groupTimelineEvents(events).map((group) => group.items.map((item) => item.label))).toEqual([
    ['합성약 A', '합성약 B'], [' 합성약 a '], ['합성약 C'], ['합성약 D'], ['합성약 E'], ['메모'],
  ]);
});

test('합성 기록의 날짜 구간과 증상 부정·과거력을 발현으로 혼동하지 않는다', () => {
  const base = createBlankCase();
  const adr = { ...base.adrRows[0], term: '발진', startDate: '2026-11-27', endDate: '', timeNote: '' };
  const c = { ...base, suspectRows: [], concomRows: [], adrRows: [adr] };
  const onset = (detail: string, rawEmr = '') => buildTimelineFromCase({ ...c, detail, rawEmr }).find((event) => event.tag === '이상반응 발현')?.time;
  expect(onset('2026.11.26\n08:10 발진 발생\n2026.11.27\n09:20 발진 발생')).toBe('2026-11-27 09:20');
  expect(onset('# 2026-11-27 08:10\n- 발진 과거력')).toBe('2026-11-27');
  expect(onset('# 2026-11-27 08:10\n- 발진 관찰되지 않음')).toBe('2026-11-27');
  expect(onset('# 2026-11-27 08:10\n- 발진 부인')).toBe('2026-11-27');
  expect(onset('# 2026-11-27 08:10\n- 발진 발생 여부 확인')).toBe('2026-11-27');
  expect(onset('# 2026-11-27 08:10\n- 발진 발생')).toBe('2026-11-27 08:10');
  expect(onset('# 2026-11-27 08:10\n다른 기록', '- 발진 발생')).toBe('2026-11-27');
});

test('합성 처치 기록의 시각별 투여 목록과 증상 경과를 분리한다', () => {
  const base = createBlankCase();
  const drug = { ...base.suspectRows[0], drug: '가상약 A', startDate: '2026-11-27', endDate: '', doseNote: '' };
  const concom = { ...base.concomRows[0], drug: '가상약 B', startDate: '2026-11-27', endDate: '', note: '' };
  const symptom = { ...base.adrRows[0], term: '오심', startDate: '2026-11-27', endDate: '2026-11-27', timeNote: '', outcome: '회복됨' };
  const c = { ...base, suspectRows: [drug], concomRows: [concom], adrRows: [symptom], detail: [
    '# 2026-11-27', '07:10', '- *가상약 A 1정 [P.O]', '- 가상약 B 1병 [MIV]',
    '10:16 nausea 호소', '11:00 nausea 좋아졌어', '12:15 nausea 없음',
  ].join('\n') };
  const events = buildTimelineFromCase(c);
  expect(events.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-27 07:10');
  expect(events.find((event) => event.label === '가상약 B')?.time).toBe('2026-11-27 07:10');
  expect(events.find((event) => event.tag === '이상반응 발현')?.time).toBe('2026-11-27 10:16');
  expect(events.find((event) => event.tag === '회복됨')?.time).toBe('2026-11-27 12:15');
  const repeated = buildTimelineFromCase({ ...c, detail: `${c.detail}\n13:30\n- 가상약 A 1정 [P.O]` });
  expect(repeated.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-27');
  for (const suffix of ['투여 거부', '투여 예정', '처방']) {
    const refused = buildTimelineFromCase({ ...c, detail: `# 2026-11-27\n07:10\n- 가상약 A 1정 [P.O] ${suffix}` });
    expect(refused.find((event) => event.label === '가상약 A')?.time, suffix).toBe('2026-11-27');
  }
  const different = buildTimelineFromCase({ ...c, detail: '# 2026-11-27\n07:10\n- 가상약 AB 1정 [P.O]' });
  expect(different.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-27');
  const strength = buildTimelineFromCase({ ...c, suspectRows: [{ ...drug, drug: '가상약 A 500mg' }], detail: '# 2026-11-27\n07:10\n- 가상약 A 200mg 1정 [P.O]' });
  expect(strength.find((event) => event.label === '가상약 A 500mg')?.time).toBe('2026-11-27');
  for (const dose of ['1 amp [IV bolus]', '1000 mg [IV over 15min]', '1 via [MIV]']) {
    const recorded = buildTimelineFromCase({ ...c, detail: `# 2026-11-27\n07:10\n- 가상약 A ${dose}` });
    expect(recorded.find((event) => event.label === '가상약 A')?.time, dose).toBe('2026-11-27 07:10');
  }
  for (const dose of ['1 amp [IV planned]', '1000 mg [IV over unknown]', '1 via [other]']) {
    const unclear = buildTimelineFromCase({ ...c, detail: `# 2026-11-27\n07:10\n- 가상약 A ${dose}` });
    expect(unclear.find((event) => event.label === '가상약 A')?.time, dose).toBe('2026-11-27');
  }
  const variant = buildTimelineFromCase({ ...c, suspectRows: [{ ...drug, drug: '가상약 A (서방정)' }], detail: '# 2026-11-27\n07:10\n- 가상약 A 1정 [P.O]' });
  expect(variant.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-27');
  const variantVerb = buildTimelineFromCase({ ...c, suspectRows: [{ ...drug, drug: '가상약 A (서방정)' }], detail: '# 2026-11-27\n07:10 가상약 A 투여함' });
  expect(variantVerb.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-27');
  const inline = buildTimelineFromCase({ ...c, detail: '# 2026-11-27\n07:10 가상약 A 1정 [P.O]' });
  expect(inline.find((event) => event.label === '가상약 A')?.time).toBe('2026-11-27 07:10');
});

test('KAERS 공식 결과·중대성 문자열 정규화 및 원문 명시 2자리 연도·이상반응 부분 날짜 허용', () => {
  const parsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
    adrRows: [
      { term: '이상반응 1', startDate: '2025-05-10', endDate: '', outcome: '후유증 남음', sae: '중대 (선천성 기형)' },
      { term: '이상반응 2', startDate: '2025-05', endDate: '', outcome: '사망', sae: '중대 (사망)' },
      { term: '이상반응 3', startDate: '2025', endDate: '', outcome: '모름', sae: '비중대' },
      { term: '이상반응 4', startDate: '', endDate: '', outcome: '비치명적', sae: '비중대' },
    ],
  }) + '\n```');
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.data.adrRows?.map((r) => r.outcome)).toEqual([
    '회복되었으나 후유증 남음',
    '치명적(사망)',
    '알 수 없음',
    '',
  ]);
  expect(parsed.warnings.some((w) => w.includes('이상반응 4'))).toBe(true);
  expect(parsed.data.adrRows?.[0]?.sae).toBe('중대 (선천적 기형)');

  const report = {
    ...createBlankCase(),
    dateSort: '2026-12-01',
    detail: '25년 5/10 투여 후 발진 발생',
  };
  const proposals = buildStructuredProposals(parsed.data, report);
  const adrProposal = proposals.find((p) => p.kind === 'adr');
  const rows = adrProposal?.payload.adrRows as Array<{ startDate: string }>;
  expect(rows.slice(0, 3).map((r) => r.startDate)).toEqual(['2025-05-10', '2025-05', '2025']);

  const durationParsed = parseAdrUpdateResponse('```adr-update\n' + JSON.stringify({
    adrRows: [{ term: '발진', startDate: '2025-05-10', endDate: '', outcome: '회복됨', sae: '비중대' }],
  }) + '\n```');
  if (!durationParsed.ok) throw Error('parse failed');
  const durationReport = {
    ...createBlankCase(),
    dateSort: '2026-12-01',
    detail: '합성약A를 25년간 복용 중. 5/10 발진 발생.',
  };
  const durationRows = buildStructuredProposals(durationParsed.data, durationReport)
    .find((p) => p.kind === 'adr')?.payload.adrRows as Array<{ startDate: string }>;
  expect(durationRows[0].startDate).toBe('2026-05-10');

  const partialAdrWarnings = collectCaseDateAndFieldWarnings({
    ...report,
    adrRows: [
      { term: '발진', meddra: '', startDate: '2025-05', endDate: '2025', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' },
    ],
  });
  expect(partialAdrWarnings).toEqual([]);

  const badMonthWarnings = collectCaseDateAndFieldWarnings({
    ...report,
    adrRows: [
      { term: '발진', meddra: '', startDate: '2025-13', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' },
    ],
  });
  expect(badMonthWarnings.some((w) => w.includes('유효하지 않습니다'))).toBe(true);
});

test('본문 앞부분 편집 후 fix 오프셋을 재계산하고 되돌리기 실패 시 undone:false를 반환한다', () => {
  const original = '중단햇고 이후 회복되었고 다시 중단햇고 종료함.';
  const fixes = buildFixSuggestionsFromDiff(original, undefined, [
    { orig: '중단햇고', sugg: '중단하였고', type: 'spell', desc: '맞춤법' },
  ]);
  expect(fixes.map((f) => f.offset)).toEqual([0, 17]);

  const edited = `[추가] ${original}`;
  const rebased = rebaseFixesForDetailEdit(original, edited, fixes);
  expect(rebased.map((f) => f.offset)).toEqual([5, 22]);

  const secondApplied = applyFixAtOffset(edited, rebased[1]);
  expect(secondApplied.applied).toBe(true);
  expect(secondApplied.nextDetail).toBe('[추가] 중단햇고 이후 회복되었고 다시 중단하였고 종료함.');

  const missingUndo = undoFixAtOffsetResult('[추가] 전혀 다른 본문', { ...rebased[1], applied: true, appliedTo: rebased[1].sugg });
  expect(missingUndo).toEqual({ nextDetail: '[추가] 전혀 다른 본문', undone: false });
});

test('연도 없는 부분 날짜("6월")는 임의 추정·형식 오류 대신 원문 보존과 연도 확인 안내·질문으로 처리한다', async () => {
  const dateValMod = await import('../utils/dateValidation');
  const isYearlessPartialDate = (dateValMod as Record<string, unknown>).isYearlessPartialDate as
    | ((val: string) => boolean)
    | undefined;
  expect(typeof isYearlessPartialDate).toBe('function');
  expect(isYearlessPartialDate!('6월')).toBe(true);
  expect(isYearlessPartialDate!('6월 15일')).toBe(true);
  expect(isYearlessPartialDate!('06-15')).toBe(true);
  expect(isYearlessPartialDate!('2026-06')).toBe(false);
  expect(isYearlessPartialDate!('20261345')).toBe(false);
  expect(isYearlessPartialDate!('13월')).toBe(false);

  const partialCase: AdrCase = {
    ...createBlankCase(),
    id: 'partial_month_case',
    dateSort: '2026-11-29',
    suspectRows: [
      {
        drug: '합성약 M', kpicQuery: '합성약 M', dose: '', doseNote: '', freq: '', interval: '',
        startDate: '6월', endDate: '', indication: '', meddraCode: '', action: '투여중지', rechallenge: '', lot: '',
      },
    ],
    adrRows: [
      { term: '발진', meddra: '', startDate: '2026-06-15', endDate: '', timeNote: '', outcome: '회복됨', sae: '비중대', action: '' },
    ],
  };

  const warnings = collectCaseDateAndFieldWarnings(partialCase);
  expect(warnings.some((w) => w.includes('연도') && w.includes('6월'))).toBe(true);
  expect(warnings.some((w) => w.includes('형식이 유효하지 않습니다'))).toBe(false);

  const { deriveDateGapQuestions } = await import('../utils/dateGaps');
  const questions = deriveDateGapQuestions(partialCase, '2026-11-29');
  expect(questions.some((q) => q.key?.startsWith('date-partial:') && q.question.includes('6월'))).toBe(true);
});
