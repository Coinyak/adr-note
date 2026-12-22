import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { reconcileOpinionCausality } from '../domain/evalChecklistOpinion';
import { extractClauseAncReading, hasNarrativeSeriousOutcome, hasObjectiveSevereEvidence } from '../domain/severityInference';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';
import type { AdrCase } from '../types/adr';

const guardAction = (source: string, drugs = ['합성약 A']) => applyRecordedDrugActionGuardrail(
  drugs.map((drug) => ({ drug, action: '투여중지' })), source,
);
const summary = (patch: Partial<AdrCase['evalSummary']> = {}): AdrCase['evalSummary'] => ({
  ...createBlankCase().evalSummary, who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ...patch,
});

describe('약물 조치 — 확실히 다른 약의 조치만 비우고 애매하면 남긴다', () => {
  test('조사로 표시된 다른 목적어나 표에 있는 다른 약의 조치는 비운다', () => {
    expect(guardAction('합성약 A 복용 중 비교약을 중단함.').rows[0].action).toBe('');
    const two = guardAction('합성약 A 유지, 합성약 B 중단.', ['합성약 A', '합성약 B']);
    expect(two.rows.map((row) => row.action)).toEqual(['', '투여중지']);
  });

  test('목적어인지 확실하지 않으면 값을 남기고 확인 안내를 단다', () => {
    for (const source of ['합성약 A 투여 후 발진 발생 중단.', '합성약 A 복용 후 발진. 비교약 중단.', '합성약 A 투여 중단을 보류함.', '합성약 A 과거 중단력 있음, 현재 복용 중.']) {
      const result = guardAction(source);
      expect(result.rows[0].action, source).toBe('투여중지');
      expect(result.warnings.join(), source).toContain('확인하세요');
    }
    expect(guardAction('합성약 A 복용 후 발진. 외래에서는 중단함.').warnings).toEqual([]);
  });
});

describe('약물 조치 — 멀리 떨어진 기록과 앞에 온 부정·조건', () => {
  const course = '2026-03-04 전신에 홍반성 구진 및 소양감이 동반된 약진이 발생하여 외래 내원하였고 활력징후는 안정적이었다.';

  test('약 이름과 조치 사이에 긴 경과가 있어도 실제 중단을 지우지 않는다', () => {
    const result = guardAction(`2026-03-01 합성약 A 50mg 1일 2회 경구 투여 시작하였다. ${course} 당일 투여 중단하였다.`);
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings.join()).toContain('확인하세요');
    const other = guardAction(`합성약 A 투여 시작. ${course} 당일 합성약 B를 중단하였다.`, ['합성약 A', '합성약 B']);
    expect(other.rows.map((row) => row.action)).toEqual(['', '투여중지']);
  });

  test('앞에 온 부정은 비우고, 앞에 온 조건과 과거 이력은 안내와 함께 남긴다', () => {
    for (const source of ['합성약 A는 안 끊었다.', '합성약 A를 못 끊었다.', '합성약 A was not yet discontinued.']) {
      expect(guardAction(source).rows[0].action, source).toBe('');
    }
    for (const source of ['발진 발생 시 합성약 A 중단.', '발진이 심해지면 합성약 A 투여 중단함.', '합성약 A 과거 중단한 이력 있음.', '합성약 A 중단 이력이 있음.']) {
      expect(guardAction(source).rows[0].action, source).toBe('투여중지');
      expect(guardAction(source).warnings.join(), source).toContain('확인하세요');
    }
    for (const source of ['발진이 나타났을 때 합성약 A를 중단함.', '발진 발생 즉시 합성약 A 중단함.', '합성약 A 복용하면서 발진 발생하여 중단함.', '발진 발생 시 내원하도록 안내함. 다음 날 합성약 A 중단함.']) {
      expect(guardAction(source), source).toMatchObject({ rows: [{ action: '투여중지' }], warnings: [] });
    }
  });
});

describe('중대성 — 사건에 직접 붙은 부정·이력·가족만 적용한다', () => {
  test('사망·생명 위협은 같은 문장의 다른 부정으로 지우지 않는다', () => {
    for (const detail of ['호전되지 않아 사망함.', '심폐소생술 거부하여 사망함.', '항암 불가한 상태로 생명 위협 상황이었음.']) {
      expect(hasNarrativeSeriousOutcome(detail), detail).toBe(true);
    }
    for (const detail of ['사망하지 않음.', '사망 없음.', '생명 위협은 아님.', 'no death']) {
      expect(hasNarrativeSeriousOutcome(detail), detail).toBe(false);
    }
  });

  test('측정된 ANC는 뒤에 다른 치료의 부정이 와도 읽는다', () => {
    expect(extractClauseAncReading('ANC 320으로 항암 불가')?.value).toBe(320);
    expect(extractClauseAncReading('ANC 320으로 투여하지 않음')?.value).toBe(320);
    expect(extractClauseAncReading('ANC 정상')).toBeNull();
  });

  test('보호자의 관찰·다른 질환의 병력·영문 투여 기록이 있어도 환자의 사건을 유지한다', () => {
    for (const detail of ['어머니가 걱정하여 재입원함.', '보호자가 보기에 호흡곤란이 심해 재입원함.', '재입원한 고혈압 병력 환자.', '재입원함 (합병증 없음)', '무과립구증 (감염 소견 없음)', '역격리 시행 (발열 없음)', 'G-CSF administered for neutropenia', 'G-CSF was started when ANC dropped', 'G-CSF administered for possible drug-induced neutropenia', '호중구 감소로 G-CSF 투여함.']) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(true);
    }
    for (const detail of ['남편이 폐렴으로 재입원함.', '어머니가 무과립구증 진단받음', '참고 기준: 무과립구증', '무과립구증 (없음)', '무과립구증(-)', '재입원 병력 있음.', '재입원한 병력이 있음.', 'G-CSF was not administered for neutropenia', 'G-CSF to be given if ANC drops', '호중구 감소 시 G-CSF 투여 예정.', '호중구 감소로 G-CSF 투여하지 않음.']) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(false);
    }
  });
});

describe('인과성 등급 — 등급에 직접 붙은 참고·부정 표현만 제외한다', () => {
  test.each([
    '합성약 A의 발진은 대안 원인이 없어 Probable로 평가한다.',
    '합성약 A의 발진은 Probable로 평가되나 재투여 정보는 없어 판단이 어렵다.',
    '합성약 A의 발진은 Probable로 평가하는 것이 불가피하다.',
  ])('불일치를 충돌로 남긴다: %s', (opinion) => {
    expect(reconcileOpinionCausality(opinion, summary()).conflicts).toHaveLength(1);
  });

  test.each([
    '최종 Possible로 평가한다. 대안으로 Probable을 검토했다.',
    '합성약 A의 발진은 Possible로 평가하며 Probable로 보기 어렵다.',
  ])('참고이거나 부정된 등급은 결론으로 보지 않는다: %s', (opinion) => {
    expect(reconcileOpinionCausality(opinion, summary()).conflicts).toEqual([]);
  });

  test('점수 동기화는 근거 설명을 남기고 점수만 실제로 바꾼다', () => {
    for (const label of ['Naranjo', 'Naranjo 척도', 'Naranjo 알고리즘']) {
      const result = reconcileOpinionCausality(`${label} 6점 (재투여 기록 없음)`, summary({ naranjo: '4점 (Possible)' }), { apply: true });
      expect(result.opinion, label).toBe(`${label} 4점 (재투여 기록 없음)`);
      expect(result.conflicts[0].applied, label).toBe(true);
    }
  });
});

describe('V1 인용 — 같은 등급·제형의 다른 표기를 인정한다', () => {
  const check = (kind: 'adrRows' | 'suspectRows', label: string, quotes: Array<[string, string?]>) => verifySpanConTextGuard({
    [kind]: [{ [kind === 'adrRows' ? 'term' : 'drug']: label, evidenceSpans: quotes.map(([quote], index) => ({ spanId: `S${index}`, quote })) }],
    spans: quotes.map(([rawExcerpt], index) => ({ spanId: `S${index}`, rawExcerpt })),
    annotations: quotes.map(([, temporality = 'current'], index) => ({ spanId: `S${index}`, polarity: 'affirmed', temporality })),
  } as never).ok;

  test('한글 등급과 영문 등급을 같은 값으로 본다', () => {
    expect(check('adrRows', '호중구감소증 Grade 3', [['3등급 호중구감소증 발생']])).toBe(true);
    expect(check('adrRows', '호중구감소증 3등급', [['호중구감소증 G3 발생']])).toBe(true);
    expect(check('adrRows', '호중구감소증 Grade 3', [['2등급 호중구감소증 발생']])).toBe(false);
    expect(check('adrRows', '호중구감소증 Grade 3', [['호중구감소증 발생하여 항생제 2g 3회 투여']])).toBe(false);
  });

  test('G6PD는 등급이 아니다', () => {
    expect(check('adrRows', 'G6PD 결핍증', [['포도당-6-인산 탈수소효소 결핍 확인']])).toBe(true);
  });

  test('함량이 붙은 정제와 서방정·ER 표기를 같은 약으로 본다', () => {
    const planned: [string, string] = ['다음 방문 투약 예정', 'scheduled_future'];
    expect(check('suspectRows', '합성약정 50mg', [['합성약정50mg 투약'], planned])).toBe(true);
    expect(check('suspectRows', '합성약 서방정 50mg', [['합성약 ER 50mg 투약'], planned])).toBe(true);
    expect(check('suspectRows', '합성약정 50mg', [['합성약정80mg 투약'], planned])).toBe(false);
  });
});
