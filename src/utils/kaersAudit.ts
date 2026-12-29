import type { KaersAuditStatus, AdrCase, ChatFieldJump, KaersAuditItem, KaersCompletenessAudit } from '../types/adr';
import { isPlaceholderText } from '../domain/adrUpdate';
import { isDatePlaceholderValue, isEndBeforeStart } from './dateValidation';
import { resolveDateField, type DateField, type DateFieldResolution, type DateRowKind } from './dateGaps';

function hasValue(val?: string | null): boolean {
  return Boolean(val && val.trim() && !isPlaceholderText(val));
}

function hasDateValue(val?: string | null): boolean {
  return hasValue(val) && !isDatePlaceholderValue(val);
}

function isUnknownPlaceholder(val?: string | null): boolean {
  if (!hasValue(val)) return true;
  const trimmed = val!.trim();
  return trimmed === '미상' || trimmed === '불명' || trimmed === '미평가';
}

function excerpt(text: string, maxLen = 58): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function dateExcerpt(value: string, resolution: DateFieldResolution): string {
  if (hasDateValue(value)) return value.trim();
  if (resolution === 'confirmed_unknown') return '불명';
  if (resolution === 'confirmed_not_applicable') return '해당 없음';
  if (resolution === 'continued') return '복용 중';
  return '미기재';
}

function hasResolvedDate(c: AdrCase, kind: DateRowKind, index: number): boolean {
  return (['startDate', 'endDate'] as DateField[]).some(
    (field) => resolveDateField(c, kind, index, field) !== 'filled'
  );
}

function findAllMeta(c: AdrCase, keywords: string[]) {
  return c.meta.filter((m) => keywords.some((kw) => m.k.includes(kw)));
}

function findMeta(c: AdrCase, keywords: string[]) {
  return findAllMeta(c, keywords)[0];
}

function findMetaValue(c: AdrCase, keywords: string[]): string {
  const hit = c.meta.find((m) => keywords.some((kw) => m.k.includes(kw)) && hasValue(m.v));
  return hit ? hit.v.trim() : '';
}

export function auditKaersCompleteness(curCase: AdrCase, _todayIso?: string): KaersCompletenessAudit {
  const items: KaersAuditItem[] = [];
  const narrative = (curCase.detail || curCase.rawEmr || '').trim();

  // 1. report_meta (E2B C.1/C.2 · 탭 1)
  {
    const hasTitle = hasValue(curCase.title);
    const metaDateEntries = findAllMeta(curCase, ['최초보고일', '보고일']);
    const validMetaDateEntry = metaDateEntries.find((m) => hasDateValue(m.v));
    const metaDate = validMetaDateEntry ? validMetaDateEntry.v.trim() : '';
    const metaDateEntry = validMetaDateEntry ?? metaDateEntries[0];
    const dateSortVal = hasDateValue(curCase.dateSort) ? curCase.dateSort.trim() : '';
    const hasDate = Boolean(metaDateEntries.length > 0 ? metaDate : dateSortVal);
    const reporterMeta = findMeta(curCase, ['보고자', '작성자']);
    const reporterVal = reporterMeta && !isUnknownPlaceholder(reporterMeta.v) ? reporterMeta.v.trim() : '';
    const hasReporter = Boolean(reporterVal);

    const missingParts: string[] = [];
    if (!hasTitle) missingParts.push('제목');
    if (!hasDate) missingParts.push('최초보고일');
    if (!hasReporter) missingParts.push('보고자');

    let status: KaersAuditItem['status'] = 'missing';
    let summary = '보고서 제목·최초보고일·보고자 정보가 모두 비어 있습니다.';
    if (missingParts.length === 0) {
      status = 'present';
      summary = '보고서 제목·보고일·보고자 정보가 모두 기재되었습니다.';
    } else if (hasTitle || hasDate || hasReporter) {
      status = 'partial';
      summary = `${missingParts.join(', ')} 미기재`;
    }

    let jumpTarget: ChatFieldJump | undefined;
    if (!hasReporter && reporterMeta) {
      jumpTarget = { label: `${reporterMeta.k} 이동`, targetAriaLabel: reporterMeta.k };
    } else if (!hasDate && metaDateEntry) {
      jumpTarget = { label: `${metaDateEntry.k} 이동`, targetAriaLabel: metaDateEntry.k };
    }

    const parts = [
      hasTitle ? excerpt(curCase.title, 34) : '',
      hasDate ? metaDate || dateSortVal : '',
      hasReporter ? `보고자 ${reporterVal}` : '',
    ].filter(Boolean);

    items.push({
      id: 'report_meta',
      code: 'E2B C.1/C.2 · 탭 1',
      title: '보고 기본정보 · 보고자',
      required: false,
      status,
      summary,
      evidenceLocation: hasTitle || hasDate || hasReporter ? '문서 제목 · 1. 환자 정보 표' : '문서 제목 · 1. 환자 정보 표 미기재',
      evidenceExcerpt: parts.length ? parts.join(' | ') : undefined,
      jumpTarget,
    });
  }

  // 2. patient_id (E2B D · 탭 2, required)
  {
    const idMeta = findMeta(curCase, ['성명', '환자명', '등록번호', '병록번호']);
    const idVal = findMetaValue(curCase, ['성명', '환자명', '등록번호', '병록번호']) || (hasValue(curCase.patientName) ? curCase.patientName.trim() : '');
    const demoMeta = findMeta(curCase, ['성별', '연령', '나이', '생년월일']);
    const demoVal = findMetaValue(curCase, ['성별', '연령', '나이', '생년월일']) || (hasValue(curCase.sexAge) ? curCase.sexAge.trim() : '');
    const narrativeDemoMatch = narrative.match(/\d{1,3}세\s*(?:남성|여성|남|여)|(?:남성|여성|남|여)\s*\/\s*\d{1,3}/);

    const hasId = Boolean(idVal);
    const hasTableDemo = Boolean(demoVal);
    const hasNarrativeDemoOnly = !hasTableDemo && Boolean(narrativeDemoMatch);

    let status: KaersAuditItem['status'] = 'missing';
    let summary = '환자 식별 정보(성명/등록번호)와 성별·연령이 누락되었습니다.';
    let evidenceLocation = '1. 환자 정보 표 미기재';
    let evidenceExcerpt: string | undefined;

    if (hasId && hasTableDemo) {
      status = 'present';
      summary = '식별 정보와 성별·연령이 환자 정보 표에 기재되었습니다.';
      evidenceLocation = '1. 환자 정보 표';
      evidenceExcerpt = [idVal, demoVal].filter(Boolean).join(' · ');
    } else if (hasId || hasTableDemo || hasNarrativeDemoOnly) {
      status = 'partial';
      if (hasNarrativeDemoOnly && !hasId) {
        summary = '성별·연령이 본문에만 있고 환자 식별자·표 기재가 비어 있습니다.';
        evidenceLocation = '3. 상세내용 본문 (표 미기재)';
        evidenceExcerpt = narrativeDemoMatch?.[0];
      } else if (!hasId) {
        summary = '성명·등록번호 등 환자 식별자가 비어 있습니다.';
        evidenceLocation = '1. 환자 정보 표';
        evidenceExcerpt = demoVal;
      } else {
        summary = hasNarrativeDemoOnly
          ? '성별·연령이 본문에만 있어 1. 환자 정보 표 보완이 필요합니다.'
          : '성별·연령 정보가 비어 있습니다.';
        evidenceLocation = hasNarrativeDemoOnly ? '1. 환자 정보 표 · 3. 상세내용 본문' : '1. 환자 정보 표';
        evidenceExcerpt = [idVal, narrativeDemoMatch?.[0]].filter(Boolean).join(' · ');
      }
    }

    let jumpTarget: ChatFieldJump | undefined;
    if (!hasId && idMeta) {
      jumpTarget = { label: `${idMeta.k} 이동`, targetAriaLabel: idMeta.k };
    } else if (!hasTableDemo && demoMeta) {
      jumpTarget = { label: `${demoMeta.k} 이동`, targetAriaLabel: demoMeta.k };
    } else if (!hasId || !hasTableDemo) {
      jumpTarget = { label: '1. 환자 정보 이동', targetAriaLabel: '환자 정보' };
    }

    items.push({
      id: 'patient_id',
      code: 'E2B D · 탭 2',
      title: '식별 가능한 환자 정보',
      required: true,
      status,
      summary,
      evidenceLocation,
      evidenceExcerpt,
      jumpTarget,
    });
  }

  const validSuspects = curCase.suspectRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => hasValue(row.drug));

  // 3. suspect_drug (E2B G.k.2 · 탭 3, required)
  {
    let status: KaersAuditItem['status'] = 'missing';
    let summary = '의심의약품명이 입력된 행이 없습니다.';
    let evidenceLocation = '5. 의심의약품 표 미기재';
    let evidenceExcerpt: string | undefined;
    let jumpTarget: ChatFieldJump | undefined;

    if (validSuspects.length === 0) {
      jumpTarget = { label: '의심약명 1 이동', targetAriaLabel: '의심약명 1' };
    } else {
      evidenceLocation = `5. 의심의약품 표 (${validSuspects.length}건)`;
      evidenceExcerpt = excerpt(validSuspects.map(({ row }) => row.drug.trim()).join(', '));
      const incomplete = validSuspects.find(
        ({ row }) => !hasValue(row.dose) || !hasValue(row.indication)
      );
      if (!incomplete) {
        status = 'present';
        summary = `의심약 ${validSuspects.length}건의 약물명, 용량, 투여 목적이 기재되었습니다.`;
      } else {
        status = 'partial';
        const rowNum = incomplete.index + 1;
        const missingDose = !hasValue(incomplete.row.dose);
        const missingIndication = !hasValue(incomplete.row.indication);
        const missingLabel = missingDose && missingIndication
          ? '용량과 투여 목적이'
          : missingDose
            ? '용량이'
            : '투여 목적이';
        summary = `의심약 ${rowNum}행(${incomplete.row.drug.trim()})의 ${missingLabel} 비어 있습니다.`;
        jumpTarget = missingDose
          ? { label: `의심약 용량 ${rowNum} 이동`, targetAriaLabel: `의심약 용량 ${rowNum}` }
          : { label: `의심약 투여 목적 ${rowNum} 이동`, targetAriaLabel: `의심약 투여 목적 ${rowNum}` };
      }
    }

    items.push({
      id: 'suspect_drug',
      code: 'E2B G.k.2 · 탭 3',
      title: '의심의약품 식별 · 용량 · 목적',
      required: true,
      status,
      summary,
      evidenceLocation,
      evidenceExcerpt,
      jumpTarget,
    });
  }

  // 4. suspect_regimen (E2B G.k.4/8 · 탭 3)
  {
    let status: KaersAuditItem['status'] = 'missing';
    let summary = '의심약 투여기간·조치·재투여 정보가 비어 있습니다.';
    let evidenceLocation = validSuspects.length > 0 ? `5. 의심의약품 표 (${validSuspects.length}건)` : '5. 의심의약품 표 미기재';
    let evidenceExcerpt: string | undefined;
    let jumpTarget: ChatFieldJump | undefined;

    if (validSuspects.length === 0) {
      jumpTarget = { label: '의심약 시작일 1 이동', targetAriaLabel: '의심약 시작일 1' };
    } else {
      const hasAny = validSuspects.some(
        ({ row }) =>
          hasDateValue(row.startDate) || hasDateValue(row.endDate) || hasValue(row.action) || hasValue(row.rechallenge)
      );
      const inverted = validSuspects.find(({ row }) => isEndBeforeStart(row.startDate, row.endDate));
      const missingStart = validSuspects.find(({ index }) => resolveDateField(curCase, 'suspect', index, 'startDate') === 'open');
      const missingEnd = validSuspects.find(({ index }) => resolveDateField(curCase, 'suspect', index, 'endDate') === 'open');
      const missingAction = validSuspects.find(({ row }) => !hasValue(row.action));
      const missingRechallenge = validSuspects.find(({ row }) => !hasValue(row.rechallenge));

      evidenceExcerpt = excerpt(
        validSuspects
          .map(({ row, index }) =>
            [
              dateExcerpt(row.startDate, resolveDateField(curCase, 'suspect', index, 'startDate')),
              dateExcerpt(row.endDate, resolveDateField(curCase, 'suspect', index, 'endDate')),
              row.action || '조치 미상',
              row.rechallenge || '재투여 미상',
            ].join(' / ')
          )
          .join('; ')
      );

      if (!hasAny) {
        status = 'missing';
        jumpTarget = { label: '의심약 시작일 1 이동', targetAriaLabel: '의심약 시작일 1' };
      } else if (inverted) {
        status = 'partial';
        const rowNum = inverted.index + 1;
        summary = `의심약 ${rowNum}행의 종료일이 시작일보다 앞서 있습니다.`;
        jumpTarget = { label: `의심약 종료일 ${rowNum} 이동`, targetAriaLabel: `의심약 종료일 ${rowNum}` };
      } else if (missingStart || missingEnd || missingAction || missingRechallenge) {
        status = 'partial';
        const missingFields: string[] = [];
        if (missingStart) missingFields.push('투여 시작일');
        if (missingEnd) missingFields.push('투여 종료일');
        if (missingAction) missingFields.push('투여 조치');
        if (missingRechallenge) missingFields.push('재투여 여부');
        summary = `의심약 ${missingFields.join(', ')} 보완이 필요합니다.`;
        if (missingStart) {
          const n = missingStart.index + 1;
          jumpTarget = { label: `의심약 시작일 ${n} 이동`, targetAriaLabel: `의심약 시작일 ${n}` };
        } else if (missingEnd) {
          const n = missingEnd.index + 1;
          jumpTarget = { label: `의심약 종료일 ${n} 이동`, targetAriaLabel: `의심약 종료일 ${n}` };
        } else if (missingAction) {
          jumpTarget = {
            label: `의심약 투여 조치 ${missingAction.index + 1} 이동`,
            targetAriaLabel: `의심약 투여 조치 ${missingAction.index + 1}`,
          };
        } else if (missingRechallenge) {
          jumpTarget = {
            label: `의심약 재투여 여부 ${missingRechallenge.index + 1} 이동`,
            targetAriaLabel: `의심약 재투여 여부 ${missingRechallenge.index + 1}`,
          };
        }
      } else {
        status = 'present';
        summary = validSuspects.some(({ index }) => hasResolvedDate(curCase, 'suspect', index))
          ? '의심약 투여기간·조치·재투여 여부를 확인했습니다.'
          : '의심약 투여기간·조치·재투여 여부가 모두 기재되었습니다.';
      }
    }

    items.push({
      id: 'suspect_regimen',
      code: 'E2B G.k.4/8 · 탭 3',
      title: '의심약 투여기간 · 조치 · 재투여',
      required: false,
      status,
      summary,
      evidenceLocation,
      evidenceExcerpt,
      jumpTarget,
    });
  }

  const validAdrs = curCase.adrRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => hasValue(row.term));

  // 5. adr_event (E2B E.i.1/3 · 탭 4, required)
  {
    let status: KaersAuditItem['status'] = 'missing';
    let summary = '이상반응명이 입력된 행이 없습니다.';
    let evidenceLocation = '2. 이상반응 표 미기재';
    let evidenceExcerpt: string | undefined;
    let jumpTarget: ChatFieldJump | undefined;

    if (validAdrs.length === 0) {
      jumpTarget = { label: '이상반응명 1 이동', targetAriaLabel: '이상반응명 1' };
    } else {
      evidenceLocation = `2. 이상반응 표 (${validAdrs.length}건)`;
      evidenceExcerpt = excerpt(
        validAdrs.map(({ row }) => `${row.term.trim()}${row.meddra ? ` (${row.meddra.trim()})` : ''}`).join(', ')
      );
      const missingSae = validAdrs.find(({ row }) => !hasValue(row.sae));
      const hasCaseMeddra = curCase.meddra.length > 0;
      const missingMeddra = validAdrs.find(({ row }) => !hasValue(row.meddra) && !hasCaseMeddra);
      if (!missingSae && !missingMeddra) {
        status = 'present';
        summary = `이상반응 ${validAdrs.length}건의 용어·MedDRA·중대성이 확인되었습니다.`;
      } else {
        status = 'partial';
        const parts: string[] = [];
        if (missingMeddra) parts.push('MedDRA 코드');
        if (missingSae) parts.push('중대성');
        summary = `이상반응 ${parts.join(', ')} 보완이 필요합니다.`;
        if (missingSae) {
          const n = missingSae.index + 1;
          jumpTarget = { label: `이상반응 중대성 ${n} 이동`, targetAriaLabel: `이상반응 중대성 ${n}` };
        } else if (missingMeddra) {
          const n = missingMeddra.index + 1;
          jumpTarget = { label: `이상반응명 ${n} 이동`, targetAriaLabel: `이상반응명 ${n}` };
        }
      }
    }

    items.push({
      id: 'adr_event',
      code: 'E2B E.i.1/3 · 탭 4',
      title: '이상사례명 · MedDRA · 중대성',
      required: true,
      status,
      summary,
      evidenceLocation,
      evidenceExcerpt,
      jumpTarget,
    });
  }

  // 6. adr_timeline_outcome (E2B E.i.4/7 · 탭 4)
  {
    let status: KaersAuditItem['status'] = 'missing';
    let summary = '이상반응 발현일·종료일·회복여부·조치 내역이 비어 있습니다.';
    let evidenceLocation = validAdrs.length > 0 ? `2. 이상반응 표 (${validAdrs.length}건)` : '2. 이상반응 표 미기재';
    let evidenceExcerpt: string | undefined;
    let jumpTarget: ChatFieldJump | undefined;

    if (validAdrs.length === 0) {
      jumpTarget = { label: '이상반응 발현일 1 이동', targetAriaLabel: '이상반응 발현일 1' };
    } else {
      const hasAny = validAdrs.some(
        ({ row }) =>
          hasDateValue(row.startDate) || hasDateValue(row.endDate) || hasValue(row.outcome) || hasValue(row.action)
      );
      const inverted = validAdrs.find(({ row }) => isEndBeforeStart(row.startDate, row.endDate));
      const missingStart = validAdrs.find(({ index }) => resolveDateField(curCase, 'adr', index, 'startDate') === 'open');
      const missingEnd = validAdrs.find(({ index }) => resolveDateField(curCase, 'adr', index, 'endDate') === 'open');
      const missingOutcome = validAdrs.find(({ row }) => !hasValue(row.outcome));
      const missingAction = validAdrs.find(({ row }) => !hasValue(row.action));

      evidenceExcerpt = excerpt(
        validAdrs
          .map(({ row, index }) =>
            [
              dateExcerpt(row.startDate, resolveDateField(curCase, 'adr', index, 'startDate')),
              dateExcerpt(row.endDate, resolveDateField(curCase, 'adr', index, 'endDate')),
              row.outcome || '결과 미상',
              row.action || '조치 미상',
            ].join(' / ')
          )
          .join('; ')
      );

      if (!hasAny) {
        status = 'missing';
        jumpTarget = { label: '이상반응 발현일 1 이동', targetAriaLabel: '이상반응 발현일 1' };
      } else if (inverted) {
        status = 'partial';
        const n = inverted.index + 1;
        summary = `이상반응 ${n}행의 종료일이 발현일보다 앞서 있습니다.`;
        jumpTarget = { label: `이상반응 종료일 ${n} 이동`, targetAriaLabel: `이상반응 종료일 ${n}` };
      } else if (missingStart || missingEnd || missingOutcome || missingAction) {
        status = 'partial';
        const missingFields: string[] = [];
        if (missingStart) missingFields.push('발현일');
        if (missingEnd) missingFields.push('종료일');
        if (missingOutcome) missingFields.push('회복여부');
        if (missingAction) missingFields.push('대증·조치');
        summary = `이상반응 ${missingFields.join(', ')} 보완이 필요합니다.`;
        if (missingStart) {
          const n = missingStart.index + 1;
          jumpTarget = { label: `이상반응 발현일 ${n} 이동`, targetAriaLabel: `이상반응 발현일 ${n}` };
        } else if (missingEnd) {
          const n = missingEnd.index + 1;
          jumpTarget = { label: `이상반응 종료일 ${n} 이동`, targetAriaLabel: `이상반응 종료일 ${n}` };
        } else if (missingOutcome) {
          const n = missingOutcome.index + 1;
          jumpTarget = { label: `이상반응 회복여부 ${n} 이동`, targetAriaLabel: `이상반응 회복여부 ${n}` };
        } else if (missingAction) {
          const n = missingAction.index + 1;
          jumpTarget = { label: `이상반응 조치 ${n} 이동`, targetAriaLabel: `이상반응 조치 ${n}` };
        }
      } else {
        status = 'present';
        summary = validAdrs.some(({ index }) => hasResolvedDate(curCase, 'adr', index))
          ? '이상반응 발현일·종료일·회복여부·조치를 확인했습니다.'
          : '이상반응 발현일·종료일·회복여부·조치 내역이 모두 기재되었습니다.';
      }
    }

    items.push({
      id: 'adr_timeline_outcome',
      code: 'E2B E.i.4/7 · 탭 4',
      title: '발현일 · 회복여부 · 조치',
      required: false,
      status,
      summary,
      evidenceLocation,
      evidenceExcerpt,
      jumpTarget,
    });
  }

  // 7. clinical_narrative (E2B H.1 · 탭 5, required)
  {
    let status: KaersAuditItem['status'] = 'missing';
    let summary = '임상 경과 상세내용이 비어 있습니다.';
    let evidenceLocation = '3. 상세내용 본문 미기재';
    let evidenceExcerpt: string | undefined;

    if (narrative.length >= 30) {
      status = 'present';
      summary = `임상 경과가 상세내용에 충분히 기재되었습니다 (${narrative.length}자).`;
      evidenceLocation = curCase.detail.trim() ? '3. 상세내용 본문' : '원시 EMR 메모';
      evidenceExcerpt = excerpt(narrative);
    } else if (narrative.length > 0) {
      status = 'partial';
      summary = `상세내용이 짧아 시간 경과·처치 내용을 보완하는 것이 좋습니다 (${narrative.length}자).`;
      evidenceLocation = curCase.detail.trim() ? '3. 상세내용 본문' : '원시 EMR 메모';
      evidenceExcerpt = excerpt(narrative);
    }

    items.push({
      id: 'clinical_narrative',
      code: 'E2B H.1 · 탭 5',
      title: '임상 경과 상세내용',
      required: true,
      status,
      summary,
      evidenceLocation,
      evidenceExcerpt,
      jumpTarget: { label: '3. 상세내용 이동', targetAriaLabel: '상세내용' },
    });
  }

  // 8. causality_opinion (E2B G.k.9/H.4 · 탭 6~7)
  {
    const who = curCase.evalSummary.who.trim();
    const hasCausality = Boolean(who && who !== '미평가');
    const opinion = curCase.opinion.trim();

    let status: KaersAuditItem['status'] = 'missing';
    let summary = '인과성 평가(WHO-UMC)와 검토의견이 아직 작성되지 않았습니다.';
    if (hasCausality && opinion.length >= 20) {
      status = 'present';
      summary = `인과성 판정(${who})과 검토의견이 준비되었습니다.`;
    } else if (hasCausality || opinion.length > 0) {
      status = 'partial';
      summary = !hasCausality
        ? '인과성 평가 등급이 미평가 상태입니다.'
        : '검토의견이 비어 있거나 너무 짧아 보완이 필요합니다.';
    }

    const parts = [hasCausality ? `WHO-UMC ${who}` : '', opinion ? excerpt(opinion, 40) : ''].filter(Boolean);

    items.push({
      id: 'causality_opinion',
      code: 'E2B G.k.9/H.4 · 탭 6~7',
      title: '인과성 평가 · 검토의견',
      required: false,
      status,
      summary,
      evidenceLocation: hasCausality || opinion ? '인과성 판정 · 4. 검토의견' : '인과성 판정 · 4. 검토의견 미기재',
      evidenceExcerpt: parts.length ? parts.join(' | ') : undefined,
      jumpTarget: {
        label: '4. 검토의견 이동',
        targetAriaLabel: '검토의견',
        targetTestId: 'opinion-editor',
      },
    });
  }

  const presentCount = items.filter((item) => item.status === 'present').length;
  const partialCount = items.filter((item) => item.status === 'partial').length;
  const missingCount = items.filter((item) => item.status === 'missing').length;
  const requiredMissingCount = items.filter((item) => item.required && item.status === 'missing').length;
  const scorePercent = Math.round(((presentCount + partialCount * 0.5) / items.length) * 100);

  return {
    items,
    presentCount,
    partialCount,
    missingCount,
    requiredMissingCount,
    scorePercent,
  };
}

export const KAERS_AUDIT_STATUS_LABELS: Record<KaersAuditStatus, { text: string; badgeClass: string }> = {
  present: { text: 'PRESENT · 충족', badgeClass: 'ok' },
  partial: { text: 'PARTIAL · 부분', badgeClass: 'mismatch' },
  missing: { text: 'MISSING · 누락', badgeClass: 'fabricated' },
};
