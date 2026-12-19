import type { AdrCase, AdrRow, EditQuestionItem, EditQuestionOption, SuspectRow } from '../types/adr';
import { KAERS_OUTCOMES } from '../constants/kaers';
import { isPlaceholderText } from './casePlaceholder';
import { continuedActionState } from './continuedAction';
import {
  getTodayIsoLocal,
  isAfterToday,
  isDatePlaceholderValue,
  isEndBeforeStart,
  isValidDrugDate,
  isYearlessPartialDate,
} from './dateValidation';

export { isAfterToday } from './dateValidation';

export type DateRowKind = 'suspect' | 'adr';
export type DateField = 'startDate' | 'endDate';
export type DateFieldResolution =
  | 'filled'
  | 'confirmed_unknown'
  | 'confirmed_not_applicable'
  | 'recorded_outcome'
  | 'continued'
  | 'open';

const OUTCOME_PASS = new Set(['회복중', '회복되지 않음', '알 수 없음']);

const officialOutcome = (value: string) => (KAERS_OUTCOMES as readonly string[]).includes(value);

export function isDateValueEmpty(value?: string | null): boolean {
  const trimmed = (value ?? '').trim();
  return !trimmed || isPlaceholderText(trimmed) || isDatePlaceholderValue(trimmed);
}

function normalized(value: string): string {
  return value.trim().normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

function rowName(row: SuspectRow | AdrRow): string {
  return (('drug' in row ? row.drug : row.term) ?? '').trim();
}

function rowKey(kind: DateRowKind | 'concom', index: number, name: string): string {
  return `${kind}:${index}:${normalized(name)}`;
}

function dateGapKey(key: string, field: DateField): string {
  return `date-gap:${key}:${field}`;
}

function slotFor(kind: DateRowKind, field: DateField): 'exposure' | 'onset' | 'record_gap' {
  if (field === 'endDate') return 'record_gap';
  return kind === 'suspect' ? 'exposure' : 'onset';
}

function fieldLabel(kind: DateRowKind, field: DateField): string {
  if (kind === 'suspect') return field === 'startDate' ? '투여 시작일' : '투여 종료일';
  return field === 'startDate' ? '발현일' : '종료일';
}

function ariaLabel(kind: DateRowKind, field: DateField, index: number): string {
  if (kind === 'suspect') return `의심약 ${field === 'startDate' ? '시작일' : '종료일'} ${index + 1}`;
  return `이상반응 ${field === 'startDate' ? '발현일' : '종료일'} ${index + 1}`;
}

function sameTarget(q: EditQuestionItem, kind: DateRowKind, name: string): boolean {
  const target = kind === 'suspect' ? q.targetDrug : q.targetAdr;
  return !!target && normalized(target) === normalized(name);
}

function findDateQuestion(c: AdrCase, kind: DateRowKind, index: number, field: DateField): EditQuestionItem | undefined {
  const row = kind === 'suspect' ? c.suspectRows[index] : c.adrRows[index];
  if (!row) return undefined;
  const name = rowName(row);
  const key = dateGapKey(rowKey(kind, index, name), field);
  const items = c.editQuestionItems || [];
  const scoped = (q: EditQuestionItem) =>
    q.dateField === field && (!q.key || q.key.startsWith('date-gap:')) && (q.targetRowKey === rowKey(kind, index, name) || sameTarget(q, kind, name));
  return (
    items.find((q) => q.key === key) ||
    items.find(scoped) ||
    items.find((q) => !q.dateField && q.slot === slotFor(kind, field) && sameTarget(q, kind, name))
  );
}

function isOngoingOutcome(outcome?: string): boolean {
  const value = (outcome ?? '').trim();
  return officialOutcome(value) && OUTCOME_PASS.has(value);
}

function isContinuedConfirmed(c: AdrCase, row: SuspectRow): boolean {
  const adrs = c.adrRows
    .map((adr, index) => ({ adr, index }))
    .filter(({ adr }) => !isPlaceholderText(adr.term) && adr.term.trim());
  if (adrs.length === 0) return false;
  const states = adrs.map(({ adr }) => continuedActionState(c, row.drug.trim(), adr.term.trim()));
  return states.some((state) => state.continued && !state.conflict) && !states.some((state) => state.conflict);
}

export function resolveDateField(c: AdrCase, kind: DateRowKind, index: number, field: DateField): DateFieldResolution {
  const row = kind === 'suspect' ? c.suspectRows[index] : c.adrRows[index];
  if (!row) return 'filled';
  const value = field === 'startDate' ? row.startDate : row.endDate;
  if (!isDateValueEmpty(value)) return 'filled';

  const question = findDateQuestion(c, kind, index, field);
  if (question?.status === 'unknown') return 'confirmed_unknown';
  if (question?.status === 'not_applicable') return 'confirmed_not_applicable';

  if (kind === 'adr' && field === 'endDate' && isOngoingOutcome((row as AdrRow).outcome)) return 'recorded_outcome';
  if (kind === 'suspect' && field === 'endDate' && isContinuedConfirmed(c, row as SuspectRow)) return 'continued';
  return 'open';
}

type DateIssue =
  | { kind: 'gap'; rowKind: DateRowKind; index: number; field: DateField; rowKey: string; value: string }
  | { kind: 'partial_year'; rowKind: DateRowKind; index: number; field: DateField; rowKey: string; value: string }
  | { kind: 'future'; rowKind: DateRowKind; index: number; field: DateField; rowKey: string; value: string }
  | { kind: 'order'; drugKind: 'suspect' | 'concom'; suspectIndex: number; adrIndex: number; suspectStart: string; adrStart: string }
  | { kind: 'death_sae'; adrIndex: number; term: string; sae: string };

function validSuspectRows(c: AdrCase): Array<{ row: SuspectRow; index: number }> {
  return c.suspectRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !isPlaceholderText(row.drug) && !!row.drug.trim());
}

function validAdrRows(c: AdrCase): Array<{ row: AdrRow; index: number }> {
  return c.adrRows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !isPlaceholderText(row.term) && !!row.term.trim());
}

function collectDateIssues(c: AdrCase, todayIso: string): DateIssue[] {
  const issues: DateIssue[] = [];
  const inspect = (rowKind: DateRowKind, row: SuspectRow | AdrRow, index: number) => {
    for (const field of ['startDate', 'endDate'] as const) {
      const value = field === 'startDate' ? row.startDate : row.endDate;
      const key = rowKey(rowKind, index, rowName(row));
      if (isDateValueEmpty(value)) {
        if (resolveDateField(c, rowKind, index, field) === 'open') {
          issues.push({ kind: 'gap', rowKind, index, field, rowKey: key, value });
        }
        continue;
      }
      if (isYearlessPartialDate(value)) {
        const keyPattern = `date-partial:${key}:${field}:`;
        const resolved = (c.editQuestionItems || []).some(
          (q) =>
            (q.key?.startsWith(keyPattern) ||
              (q.dateField === field && (q.targetRowKey ? q.targetRowKey === key : sameTarget(q, rowKind, rowName(row))))) &&
            (q.status === 'unknown' || q.status === 'not_applicable' || q.status === 'answered'),
        );
        if (!resolved) {
          issues.push({ kind: 'partial_year', rowKind, index, field, rowKey: key, value: value.trim() });
        }
        continue;
      }
      const valid = isValidDrugDate(value);
      if (valid && isAfterToday(value, todayIso)) {
        issues.push({ kind: 'future', rowKind, index, field, rowKey: key, value: value.trim() });
      }
    }
  };

  const suspects = validSuspectRows(c);
  const adrs = validAdrRows(c);
  for (const { row, index } of suspects) inspect('suspect', row, index);
  for (const { row, index } of adrs) inspect('adr', row, index);

  // 단일 쌍뿐 아니라 모든 의심약·병용약 × 이상반응 조합의 시간 역전을 검사한다.
  const concoms = (c.concomRows ?? [])
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !isPlaceholderText(row.drug) && !!row.drug.trim());
  for (const adr of adrs) {
    const adrStart = String(adr.row.startDate ?? '').trim();
    if (isDateValueEmpty(adrStart) || !isValidDrugDate(adrStart)) continue;
    for (const drug of [...suspects.map((item) => ({ ...item, drugKind: 'suspect' as const })), ...concoms.map((item) => ({ ...item, drugKind: 'concom' as const }))]) {
      const suspectStart = String(drug.row.startDate ?? '').trim();
      if (isDateValueEmpty(suspectStart) || !isValidDrugDate(suspectStart)) continue;
      if (!isEndBeforeStart(suspectStart, adrStart)) continue;
      issues.push({
        kind: 'order',
        drugKind: drug.drugKind,
        suspectIndex: drug.index,
        adrIndex: adr.index,
        suspectStart,
        adrStart,
      });
    }
  }

  for (const { row, index } of adrs) {
    if ((row.outcome ?? '').trim() === '치명적(사망)' && !(row.sae ?? '').includes('사망')) {
      issues.push({ kind: 'death_sae', adrIndex: index, term: row.term.trim(), sae: row.sae.trim() });
    }
  }

  return issues;
}

function questionOptionsForGap(kind: DateRowKind, field: DateField, index: number, row: SuspectRow | AdrRow): EditQuestionOption[] {
  const options: EditQuestionOption[] = [
    { label: '날짜 입력', value: '날짜 입력', focusTargetAriaLabel: ariaLabel(kind, field, index) },
  ];
  if (kind === 'suspect' && field === 'endDate') {
    if (!/(?:중단|중지)/.test(((row as SuspectRow).action ?? '').trim())) {
      options.push({ label: '현재까지 복용 중', value: '현재까지 복용 중', resolution: 'not_applicable' });
    }
  } else if (kind === 'adr' && field === 'endDate') {
    options.push({ label: '지속·회복 중', value: '지속·회복 중', resolution: 'not_applicable' });
  }
  options.push({ label: '미상', value: '미상', resolution: 'unknown' });
  return options;
}

function questionTextForGap(kind: DateRowKind, field: DateField, name: string): string {
  if (kind === 'suspect') return `${name}의 ${field === 'startDate' ? '투여 시작일' : '투여 종료일'}을 확인해 주세요.`;
  return `${name}의 ${field === 'startDate' ? '발현일' : '종료일(회복일)'}을 확인해 주세요.`;
}

function evidenceClauses(c: AdrCase): string[] {
  const text = `${c.rawEmr || ''}\n${c.detail || ''}`.replace(/\r\n?/g, '\n').normalize('NFKC');
  return text
    .split(/[.!?。\n]+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

const UNKNOWN_DATE_EXPRESSION_RE =
  /기억(?:하지\s*못|나지\s*않|못\s*함|못한다|하지\s*못한다|불가)|모르(?:겠|며|고|는)?|미상|불명|확인(?:되지\s*않|할\s*수\s*없|불가|되지\s*않|이\s*필요)|알\s*수\s*없|파악(?:되지\s*않|할\s*수\s*없)|특정\s*불가|(?:기록|자료)\s*(?:이|가)?\s*(?:없|없음|없다)|(?:does\s*not|doesn't|can't|cannot)\s+remember|unknown|unclear|not\s+(?:known|documented|recorded)/i;

function fieldUnknownTopicRe(kind: DateRowKind, field: DateField): RegExp {
  if (kind === 'suspect') {
    return field === 'endDate'
      ? /(?:마지막|최종)\s*(?:복용|투여|투약)|(?:복용|투여|투약|중단|중지)\s*(?:일|날짜|시기|시점)|중단일|종료일|마지막\s*복용일/
      : /(?:투여|복용|투약|처방)\s*(?:시작|개시)|시작일|처방일/;
  }
  return field === 'endDate'
    ? /(?:회복|호전|소실|종료|지속)\s*(?:일|날짜|시기|시점)|종료일|회복일/
    : /(?:발현|발생)\s*(?:일|날짜|시기|시점)|발현일/;
}

/**
 * 원문이 해당 날짜를 알 수 없거나 기억하지 못한다고 명시하면 사용자 질문을 만들지 않는다.
 * 공란 감사(warnings/KAERS)와 사용자 확인 상태는 그대로 둔다.
 */
function recordDateUnavailable(c: AdrCase, kind: DateRowKind, field: DateField, name: string): boolean {
  const target = name.normalize('NFKC').trim().toLowerCase();
  if (!target) return false;
  const otherNames = [...c.suspectRows.map((row) => row.drug), ...c.adrRows.map((row) => row.term)]
    .map((value) => value.normalize('NFKC').trim().toLowerCase())
    .filter((value) => value && value !== target);
  const topicRe = fieldUnknownTopicRe(kind, field);
  return evidenceClauses(c).some((clause) => {
    const lower = clause.toLowerCase();
    if (!UNKNOWN_DATE_EXPRESSION_RE.test(clause)) return false;
    const mentionsTarget = lower.includes(target);
    const mentionsOther = otherNames.some((other) => lower.includes(other));
    if (mentionsOther && !mentionsTarget) return false;
    if (!topicRe.test(clause)) return false;
    if (mentionsTarget) return true;
    // 대상 약물명이 없는 일반 서술("마지막 복용일은 기억하지 못한다")은 모든 미상 행에 적용한다.
    return !mentionsOther;
  });
}

export function deriveDateGapQuestions(c: AdrCase, todayIso: string = getTodayIsoLocal()): EditQuestionItem[] {
  return collectDateIssues(c, todayIso).filter((issue) => {
    if (issue.kind !== 'gap') return true;
    const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
    return !recordDateUnavailable(c, issue.rowKind, issue.field, rowName(row));
  }).map((issue): EditQuestionItem => {
    if (issue.kind === 'gap') {
      const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
      const name = rowName(row);
      return {
        id: '',
        question: questionTextForGap(issue.rowKind, issue.field, name),
        reason: '표의 날짜가 비어 있습니다.',
        whyItMatters: '인과성·중대성 판단과 보고 완성도에 영향을 줍니다.',
        options: questionOptionsForGap(issue.rowKind, issue.field, issue.index, row),
        status: 'open',
        resolved: false,
        slot: slotFor(issue.rowKind, issue.field),
        purpose: issue.field === 'startDate' ? '시작일 확인' : '종료일 확인',
        impact: 'safety',
        targetDrug: issue.rowKind === 'suspect' ? name : undefined,
        targetAdr: issue.rowKind === 'adr' ? name : undefined,
        targetRowKind: issue.rowKind,
        targetRowKey: issue.rowKey,
        dateField: issue.field,
        key: dateGapKey(issue.rowKey, issue.field),
        derived: true,
      };
    }

    if (issue.kind === 'partial_year') {
      const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
      const name = rowName(row);
      return {
        id: '',
        question: `${name}의 ${fieldLabel(issue.rowKind, issue.field)}("${issue.value}")에 연도가 없습니다. 원문 연도를 확인해 주세요.`,
        reason: '연도 없는 부분 날짜가 기록되어 있어 임의로 연도를 추정하지 않았습니다.',
        whyItMatters: '투약 시작일·발현일의 연도 확인이 시간관계 및 타임라인 정확도에 영향을 줍니다.',
        options: [
          { label: '날짜 입력', value: '날짜 입력', focusTargetAriaLabel: ariaLabel(issue.rowKind, issue.field, issue.index) },
          { label: '원문 표기 유지(연도 미상)', value: '원문 표기 유지(연도 미상)', resolution: 'unknown' },
        ],
        status: 'open',
        resolved: false,
        slot: slotFor(issue.rowKind, issue.field),
        purpose: '부분 날짜 연도 확인',
        impact: 'safety',
        targetDrug: issue.rowKind === 'suspect' ? name : undefined,
        targetAdr: issue.rowKind === 'adr' ? name : undefined,
        targetRowKind: issue.rowKind,
        targetRowKey: issue.rowKey,
        dateField: issue.field,
        key: `date-partial:${issue.rowKey}:${issue.field}:${issue.value}`,
        derived: true,
      };
    }

    if (issue.kind === 'future') {
      const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
      const name = rowName(row);
      return {
        id: '',
        question: `${name}의 ${fieldLabel(issue.rowKind, issue.field)}(${issue.value})가 기준일 ${todayIso}보다 뒤입니다. 원문 기록을 확인해 주세요.`,
        reason: '기준일보다 뒤인 날짜가 기록되어 있습니다.',
        whyItMatters: '날짜 오기나 미래 날짜가 보고서에 반영되지 않도록 확인이 필요합니다.',
        options: [
          { label: '날짜 입력', value: '날짜 입력', focusTargetAriaLabel: ariaLabel(issue.rowKind, issue.field, issue.index) },
          { label: '원문 기록 그대로', value: '원문 기록 그대로' },
        ],
        status: 'open',
        resolved: false,
        slot: 'record_gap',
        purpose: '날짜 확인',
        impact: 'safety',
        targetDrug: issue.rowKind === 'suspect' ? name : undefined,
        targetAdr: issue.rowKind === 'adr' ? name : undefined,
        targetRowKind: issue.rowKind,
        targetRowKey: issue.rowKey,
        dateField: issue.field,
        key: `date-future:${issue.rowKey}:${issue.field}:${issue.value}`,
        derived: true,
      };
    }

    if (issue.kind === 'order') {
      const isConcom = issue.drugKind === 'concom';
      const drugRow = isConcom ? c.concomRows[issue.suspectIndex] : c.suspectRows[issue.suspectIndex];
      const adr = c.adrRows[issue.adrIndex];
      const suspectName = drugRow.drug.trim();
      const adrName = adr.term.trim();
      const drugLabel = isConcom ? '병용약' : '의심약';
      const drugKey = rowKey(isConcom ? 'concom' : 'suspect', issue.suspectIndex, suspectName);
      return {
        id: '',
        question: `${drugLabel} ${suspectName}의 ${isConcom ? '투여' : '투여'} 시작일(${issue.suspectStart})이 이상반응 ${adrName}의 발현일(${issue.adrStart})보다 늦습니다. 원문 기록을 확인해 주세요.`,
        reason: `${drugLabel} 투여 시작일이 이상반응 발현일보다 뒤로 기록되어 있습니다.`,
        whyItMatters: '인과성 판단의 시간적 선후관계에 영향을 줍니다.',
        options: [
          { label: `${drugLabel} 시작일 수정`, value: `${drugLabel} 시작일 수정`, focusTargetAriaLabel: `${drugLabel} 시작일 ${issue.suspectIndex + 1}` },
          { label: '이상반응 발현일 수정', value: '이상반응 발현일 수정', focusTargetAriaLabel: `이상반응 발현일 ${issue.adrIndex + 1}` },
          { label: '원문 기록 그대로', value: '원문 기록 그대로' },
        ],
        status: 'open',
        resolved: false,
        slot: 'record_gap',
        purpose: '날짜 선후관계 확인',
        impact: 'safety',
        targetDrug: suspectName,
        targetAdr: adrName,
        targetRowKind: isConcom ? 'concom' : 'suspect',
        targetRowKey: drugKey,
        key: `date-order:${drugKey}:${rowKey('adr', issue.adrIndex, adrName)}:${issue.suspectStart}:${issue.adrStart}`,
        derived: true,
      };
    }

    const adr = c.adrRows[issue.adrIndex];
    const key = rowKey('adr', issue.adrIndex, issue.term);
    const options: EditQuestionOption[] = [];
    if (issue.sae) {
      options.push({
        label: '중대 (사망)으로 표시',
        value: '중대 (사망)',
        preview: { target: 'adr', field: 'sae', rowKey: issue.term, before: issue.sae, after: '중대 (사망)' },
      });
    }
    options.push(
      { label: '중대성 직접 수정', value: '중대성 직접 수정', focusTargetAriaLabel: `이상반응 중대성 ${issue.adrIndex + 1}` },
      { label: '원문 기록 그대로', value: '원문 기록 그대로' }
    );
    return {
      id: '',
      question: `${issue.term}의 결과가 치명적(사망)으로 기록되어 있습니다. 중대성도 사망으로 표시해야 하는지 확인해 주세요.`,
      reason: '사망 결과와 중대성 표시가 서로 맞지 않습니다.',
      whyItMatters: '중대성 보고 기준과 규제 보고 여부에 영향을 줍니다.',
      options,
      status: 'open',
      resolved: false,
      slot: 'sae',
      purpose: '중대성 확인',
      impact: 'safety',
      targetAdr: adr.term.trim(),
      targetRowKind: 'adr',
      targetRowKey: key,
      key: `death-sae:${key}:${issue.sae}`,
      derived: true,
    };
  });
}

export function collectDateGapWarnings(c: AdrCase, todayIso: string = getTodayIsoLocal()): string[] {
  return collectDateIssues(c, todayIso).map((issue) => {
    if (issue.kind === 'gap') {
      const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
      const label = rowName(row) || (issue.rowKind === 'suspect' ? `의심약 ${issue.index + 1}행` : `이상반응 ${issue.index + 1}행`);
      return `${label} ${fieldLabel(issue.rowKind, issue.field)}이 비어 있고 확인이 필요합니다.`;
    }
    if (issue.kind === 'partial_year') {
      const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
      const label = rowName(row) || (issue.rowKind === 'suspect' ? `의심약 ${issue.index + 1}행` : `이상반응 ${issue.index + 1}행`);
      return `${label} ${fieldLabel(issue.rowKind, issue.field)}("${issue.value}")의 연도 확인이 필요합니다.`;
    }
    if (issue.kind === 'future') {
      const row = issue.rowKind === 'suspect' ? c.suspectRows[issue.index] : c.adrRows[issue.index];
      const label = rowName(row) || (issue.rowKind === 'suspect' ? `의심약 ${issue.index + 1}행` : `이상반응 ${issue.index + 1}행`);
      return `${label} ${fieldLabel(issue.rowKind, issue.field)}(${issue.value})가 기준일(${todayIso})보다 뒤입니다.`;
    }
    if (issue.kind === 'order') {
      const drugRow = issue.drugKind === 'concom' ? c.concomRows[issue.suspectIndex] : c.suspectRows[issue.suspectIndex];
      const adr = c.adrRows[issue.adrIndex];
      return `${issue.drugKind === 'concom' ? '병용약' : '의심약'} ${drugRow.drug.trim()}의 투여 시작일이 이상반응 ${adr.term.trim()}의 발현일보다 늦습니다.`;
    }
    return `${issue.term}의 결과가 치명적(사망)이지만 중대성이 사망으로 표시되지 않았습니다.`;
  });
}
