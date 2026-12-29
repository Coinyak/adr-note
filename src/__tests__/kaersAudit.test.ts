import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG, SAMPLE_CASES } from '../data/seedCases';
import { auditKaersCompleteness } from '../utils/kaersAudit';
import { rebuildCaseTexts } from '../utils/ruleEngine';

describe('auditKaersCompleteness (KAERS / ICH E2B(R3))', () => {
  test('flags required missing fields cleanly on blank case with jump targets', () => {
    const blank = createBlankCase();
    const audit = auditKaersCompleteness(blank);

    expect(audit.items).toHaveLength(8);
    expect(audit.requiredMissingCount).toBe(4);
    expect(audit.items.find((i) => i.id === 'patient_id')?.status).toBe('missing');
    expect(audit.items.find((i) => i.id === 'suspect_drug')?.status).toBe('missing');
    expect(audit.items.find((i) => i.id === 'adr_event')?.status).toBe('missing');
    expect(audit.items.find((i) => i.id === 'clinical_narrative')?.status).toBe('missing');
    expect(audit.items.find((i) => i.id === 'adr_event')?.jumpTarget?.targetAriaLabel).toBe('이상반응명 1');
    expect(audit.scorePercent).toBeLessThan(20);
  });

  test('scores complete synthetic case as 100% present with zero required missing items', () => {
    const base = rebuildCaseTexts(SAMPLE_CASES[0], DEFAULT_REPORT_CONFIG, true);
    const completeCase = {
      ...base,
      meta: [...base.meta, { k: '보고자', v: '김약사(합성)' }],
    };
    const snapshotBefore = JSON.stringify(completeCase);
    const audit = auditKaersCompleteness(completeCase);

    expect(JSON.stringify(completeCase)).toBe(snapshotBefore);
    expect(audit.presentCount).toBe(8);
    expect(audit.partialCount).toBe(0);
    expect(audit.missingCount).toBe(0);
    expect(audit.requiredMissingCount).toBe(0);
    expect(audit.scorePercent).toBe(100);
    expect(audit.items.find((i) => i.id === 'patient_id')?.evidenceLocation).toBe('1. 환자 정보 표');
    expect(audit.items.find((i) => i.id === 'causality_opinion')?.evidenceExcerpt).toContain('WHO-UMC');
  });

  test('marks narrative-only demographics, missing dose/MedDRA, and date inversions as partial without mutating input', () => {
    const c = createBlankCase();
    c.detail = '59세 여성 환자가 합성약제 투여 후 피부 발진을 경험함.';
    c.suspectRows = [
      {
        drug: '합성약제',
        kpicQuery: '',
        dose: '',
        doseNote: '',
        freq: '',
        interval: '',
        startDate: '2026-05-12',
        endDate: '2026-05-10',
        indication: '',
        meddraCode: '',
        action: '',
        rechallenge: '',
        lot: '',
      },
    ];
    c.adrRows = [
      {
        term: '피부 발진',
        meddra: '',
        startDate: '2026-05-12',
        endDate: '',
        timeNote: '',
        outcome: '회복됨',
        sae: '비중대',
        action: '',
      },
    ];

    const audit = auditKaersCompleteness(c);
    const patient = audit.items.find((i) => i.id === 'patient_id')!;
    const suspectDrug = audit.items.find((i) => i.id === 'suspect_drug')!;
    const suspectRegimen = audit.items.find((i) => i.id === 'suspect_regimen')!;
    const adrEvent = audit.items.find((i) => i.id === 'adr_event')!;
    const adrOutcome = audit.items.find((i) => i.id === 'adr_timeline_outcome')!;

    expect(patient.status).toBe('partial');
    expect(patient.evidenceLocation).toBe('3. 상세내용 본문 (표 미기재)');
    expect(suspectDrug.status).toBe('partial');
    expect(suspectDrug.jumpTarget?.targetAriaLabel).toBe('의심약 용량 1');
    expect(suspectRegimen.status).toBe('partial');
    expect(suspectRegimen.summary).toContain('종료일이 시작일보다 앞서 있습니다');
    expect(adrEvent.status).toBe('partial');
    expect(adrEvent.summary).toContain('MedDRA 코드');
    expect(adrOutcome.status).toBe('partial');
    expect(adrOutcome.jumpTarget?.targetAriaLabel).toBe('이상반응 종료일 1');
  });

  test('uses exact A4Workspace aria-label indexing (0-based for suspect action/rechallenge)', () => {
    const c = createBlankCase();
    c.suspectRows = [
      {
        drug: '합성약A',
        kpicQuery: '',
        dose: '10mg',
        doseNote: '',
        freq: '',
        interval: '',
        startDate: '2026-05-01',
        endDate: '2026-05-02',
        indication: '고혈압',
        meddraCode: '',
        action: '',
        rechallenge: '',
        lot: '',
      },
    ];
    const firstAudit = auditKaersCompleteness(c);
    expect(firstAudit.items.find((i) => i.id === 'suspect_regimen')?.jumpTarget?.targetAriaLabel).toBe(
      '의심약 투여 조치 1'
    );

    c.suspectRows[0].action = '투여중지';
    const secondAudit = auditKaersCompleteness(c);
    expect(secondAudit.items.find((i) => i.id === 'suspect_regimen')?.jumpTarget?.targetAriaLabel).toBe(
      '의심약 재투여 여부 1'
    );
  });

  test('treats YYYY-MM-DD literal placeholder in 보고일 meta as missing rather than present', () => {
    const c = createBlankCase();
    c.title = '합성 보고서';
    c.meta = [
      { k: '보고일', v: 'YYYY-MM-DD' },
      { k: '보고자', v: '김약사(합성)' },
    ];
    const audit = auditKaersCompleteness(c);
    const metaItem = audit.items.find((i) => i.id === 'report_meta')!;
    expect(metaItem.status).toBe('partial');
    expect(metaItem.summary).toContain('최초보고일');
    expect(metaItem.jumpTarget?.targetAriaLabel).toBe('보고일');

    c.meta = [
      { k: '보고일', v: '' },
      { k: '최초보고일', v: '2026-05-22' },
      { k: '보고자', v: '김약사(합성)' },
    ];
    const resolvedMetaItem = auditKaersCompleteness(c).items.find((i) => i.id === 'report_meta')!;
    expect(resolvedMetaItem.status).toBe('present');
    expect(resolvedMetaItem.evidenceExcerpt).toContain('2026-05-22');
  });

  test('marks suspect_drug as partial when only dose or only indication is filled (#240-3)', () => {
    const baseRow = {
      drug: '합성약 A',
      kpicQuery: '',
      dose: '10mg',
      doseNote: '',
      freq: '',
      interval: '',
      startDate: '2026-05-01',
      endDate: '',
      indication: '',
      meddraCode: '',
      action: '',
      rechallenge: '',
      lot: '',
    };
    const onlyDose = createBlankCase();
    onlyDose.suspectRows = [baseRow];
    const doseOnlyItem = auditKaersCompleteness(onlyDose).items.find((i) => i.id === 'suspect_drug')!;
    expect(doseOnlyItem.status).toBe('partial');
    expect(doseOnlyItem.summary).toContain('투여 목적');
    expect(doseOnlyItem.jumpTarget?.targetAriaLabel).toBe('의심약 투여 목적 1');

    const onlyIndication = createBlankCase();
    onlyIndication.suspectRows = [{ ...baseRow, dose: '', indication: '고혈압' }];
    const indOnlyItem = auditKaersCompleteness(onlyIndication).items.find((i) => i.id === 'suspect_drug')!;
    expect(indOnlyItem.status).toBe('partial');
    expect(indOnlyItem.summary).toContain('용량');
    expect(indOnlyItem.jumpTarget?.targetAriaLabel).toBe('의심약 용량 1');

    const both = createBlankCase();
    both.suspectRows = [{ ...baseRow, indication: '고혈압' }];
    const bothItem = auditKaersCompleteness(both).items.find((i) => i.id === 'suspect_drug')!;
    expect(bothItem.status).toBe('present');
    expect(bothItem.summary).toContain('용량');
    expect(bothItem.summary).toContain('투여 목적');
  });
});
