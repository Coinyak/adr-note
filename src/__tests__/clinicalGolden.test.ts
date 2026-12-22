import { describe, expect, test } from 'vitest';
import { parseChatRuleCommand } from '../domain/chatActions';
import { hasNarrativeSeriousOutcome, hasObjectiveSevereEvidence } from '../domain/severityInference';
import { verifyNumericFormulationGuard } from '../domain/verification/numericGuard';
import { verifyParity } from '../domain/verification/parityGuard';
import { verifySpanConTextGuard } from '../domain/verification/spanGuard';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';

/**
 * 가드를 바꿀 때 계속 통과해야 하는 합성 문장 묶음이다. 한 줄은 같은 뜻의 변형이다.
 * 새 오탐을 고칠 때는 보고된 문장만 넣지 말고 어순·조사·표기를 바꾼 변형을 함께 추가한다.
 */
const actionKept = (source: string, action = '투여중지') =>
  applyRecordedDrugActionGuardrail([{ drug: '합성약 A', action }], source).rows[0].action === action;

describe('실제로 시행한 약물 조치는 지우지 않는다', () => {
  test.each([
    ['발진 뒤 중단', ['합성약 A 복용 중 발진 발생하여 중단함.', '합성약 A 복용 후 발진이 심해 바로 중단.', '합성약 A 투여 후 발진. 즉시 약물 중단.']],
    ['행위자·장소', ['합성약 A 복용 후 발진. 환자 스스로 중단함.', '합성약 A 투여 후 발진. 외래에서 중단함.', '합성약 A 투여 후 발진. 주치의 판단하에 중단.']],
    ['일반 명사로 가리킨 약', ['합성약 A 투여 후 발진. 의심약 중단.', '합성약 A 투여 후 발진. 원인약제 중단함.', '합성약 A 투여 후 발진. 해당 약물을 중단함.']],
    ['여러 약을 함께 중단', ['합성약 A, 합성약 B 모두 중단.', '합성약 A와 합성약 B를 중단함.']],
    ['약 이름이 조치 뒤', ['투여 중단: 합성약 A', 'D/C 합성약 A 50mg', 'Discontinued 합성약 A on 2026-03-05']],
    ['중단 뒤 증상 지속', ['합성약 A 중단 후에도 호전되지 않음.', '합성약 A 중단에도 증상 호전 없음.', '합성약 A 중단 3일째 호전되지 않음.']],
    ['중단 뒤 증상 소실·재투여 계획', ['합성약 A를 중단하여 발진 없어짐.', '합성약 A 중단함 재투여 예정.', '합성약 A 중단 (향후 재투여 여부 검토 예정)']],
  ])('%s', (_label, sources) => {
    for (const source of sources) expect(actionKept(source), source).toBe(true);
  });

  test('표의 두 약이 한 문장에 있으면 어느 쪽 조치도 지우지 않고 한 번만 확인을 부탁한다', () => {
    const rows = ['합성약 A', '합성약 B'].map((drug) => ({ drug, action: '투여중지' }));
    for (const source of [
      '합성약 A, 합성약 B 모두 중단.', '발진으로 합성약 A, 합성약 B를 중단함.', '합성약 A 10mg, 합성약 B 0.5mg 중단.',
      '합성약 A, 합성약 B 투여 후 발진 발생하여 모두 중단함.', '합성약 A와 합성약 B 중단함.', '합성약 A를 합성약 B로 교체하였다.',
    ]) {
      const result = applyRecordedDrugActionGuardrail(rows, source);
      expect(result.rows, source).toEqual(rows);
      expect(result.warnings, source).toHaveLength(1);
      expect(result.warnings[0], source).toContain('"합성약 A"');
    }
  });

  test('감량은 약 이름의 위치와 관계없이 유지한다', () => {
    for (const source of ['합성약 A 50mg에서 25mg으로 감량함.', '감량: 합성약 A 50mg → 25mg']) {
      expect(actionKept(source, '용량감소'), source).toBe(true);
    }
  });

  test('조치에 직접 붙은 부정은 비운다', () => {
    for (const source of ['합성약 A 중단하지 않고 유지.', '합성약 A를 중단하지는 않음.', '합성약 A 중단 없이 투여함.', '합성약 A 중단 불필요.', '합성약 A was not discontinued.']) {
      expect(actionKept(source), source).toBe(false);
    }
  });

  test('시행 여부가 애매하면 값을 유지하고 확인 안내를 남긴다', () => {
    for (const source of ['합성약 A 중단 예정.', '합성약 A 중단을 권하였으나 환자가 계속 복용.', '합성약 A 중단 시 반동 위험이 있어 유지함.', '합성약 A를 중단하지 않을 수 없어 조치함.']) {
      const result = applyRecordedDrugActionGuardrail([{ drug: '합성약 A', action: '투여중지' }], source);
      expect(result.rows[0].action, source).toBe('투여중지');
      expect(result.warnings, source).toHaveLength(1);
      expect(result.warnings[0], source).toContain('확인하세요');
    }
  });

  test('계획 뒤에 실제 시행이 있으면 안내 없이 유지한다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [{ drug: '합성약 A', action: '투여중지' }], '합성약 A 중단 예정이었고 다음 날 실제로 중단함.',
    );
    expect(result).toEqual({ rows: [{ drug: '합성약 A', action: '투여중지' }], warnings: [] });
  });

  test('원문에 조치 기록이 전혀 없으면 비운다', () => {
    for (const source of ['합성약 A 복용 후 발진 발생.', '합성약 A 투여 중 두통 호소.']) {
      expect(actionKept(source), source).toBe(false);
    }
  });
});

describe('환자의 실제 중대 사건을 버리지 않는다', () => {
  test.each([
    ['재입원·입원 연장', ['발진으로 재입원함.', '이상반응으로 입원기간이 5일 연장됨.']],
    ['보호자가 알린 환자 사건', ['보호자 진술에 따르면 환자가 폐렴으로 재입원함.', '보호자가 보기에 호흡곤란이 심해 재입원함.', '어머니가 걱정하여 재입원함.']],
    ['다른 증상·병력이 함께 적힘', ['환자는 흉통은 부인하였으나 호흡곤란으로 재입원함.', '재입원한 고혈압 병력 환자.']],
    ['같은 문장에 다른 증상의 부정', ['특별한 이상 없었으나 발진 악화로 재입원함.', '발진 악화로 재입원하였고 발열은 없었음.', '호중구 감소, 발열은 없었고 G-CSF 투여함.']],
    ['다른 치료의 불가', ['무과립구증으로 항암 치료 불가하여 중단함.', 'ANC 320으로 항암 불가.']],
    ['영문 G-CSF', ['G-CSF administered for neutropenia', 'G-CSF was started for neutropenia']],
  ])('%s', (_label, details) => {
    for (const detail of details) expect(hasObjectiveSevereEvidence(detail), detail).toBe(true);
  });

  test('사망·생명 위협은 같은 문장의 다른 부정과 무관하게 유지한다', () => {
    for (const detail of ['호전되지 않아 사망함.', '회복되지 않고 사망하였다.', '심폐소생술 거부하여 사망함.', '의식 회복되지 않은 상태로 생명을 위협함.', '의식 저하는 없었으나 영구적 장애가 남음.']) {
      expect(hasNarrativeSeriousOutcome(detail), detail).toBe(true);
    }
  });

  test('환자에게 없는 사건은 중대 근거가 아니다', () => {
    for (const detail of ['재입원 없음.', '무과립구증 배제.', '역격리 불필요.', '과거 병력: 무과립구증.', 'ANC 정상.', 'No agranulocytosis.', '호중구 감소로 G-CSF 투여 안 함.', 'ANC 정상으로 G-CSF 미투여.']) {
      expect(hasObjectiveSevereEvidence(detail), detail).toBe(false);
    }
  });
});

describe('검토의견 등급과 평가표의 불일치를 숨기지 않는다', () => {
  const conflictsOf = (opinion: string) => verifyParity({
    opinion,
    pairEvals: [{
      id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)', kor: '', naranjo: '',
      ctcae: 'G1', sae: '비중대', outcome: '회복됨',
    }],
  }).conflicts;

  test.each([
    ['시점 표현이 증상을 꾸밈', ['투여 당시 발생한 발진으로', '투여 초기 발생한 발진은', '발진은 기존에 알려진 이상반응으로']],
    ['대안 원인·비교', ['발진은 대안 원인이 없어', '발진은 대안적 원인이 없어', '발진은 병용약과 비교 시 시간관계가 명확해']],
  ])('%s', (_label, leads) => {
    for (const lead of leads) {
      const opinion = `합성약 A ${lead} WHO-UMC 기준 Probable로 평가한다.`;
      expect(conflictsOf(opinion), opinion).toHaveLength(1);
      const matching = opinion.replace('Probable', 'Possible');
      expect(conflictsOf(matching), matching).toEqual([]);
    }
  });

  test('등급 뒤의 다른 서술은 등급을 부정하지 않는다', () => {
    for (const opinion of [
      '합성약 A의 발진은 Probable로 평가되나 재투여 정보는 없어 판단이 어렵다.',
      '합성약 A의 발진은 Probable로 평가하는 것이 불가피하다.',
      '합성약 A의 발진은 WHO-UMC Probable (상당히 확실함)로 판단되고 다른 원인은 배제된다.',
    ]) expect(conflictsOf(opinion), opinion).toHaveLength(1);
  });
});

describe('인용 근거가 있는 행을 표기 차이만으로 거절하지 않는다', () => {
  const adrOk = (term: string, rawExcerpt: string) => verifySpanConTextGuard({
    adrRows: [{ term, evidenceSpans: [{ spanId: 'S1' }] }],
    spans: [{ spanId: 'S1', rawExcerpt }],
    annotations: [],
  }).ok;

  test.each([
    ['호중구감소증 Grade 3', ['Grade 3 호중구감소증 발생', '3등급 호중구감소증 발생', 'G3 호중구감소증']],
    ['G6PD 결핍증', ['G6PD 결핍증 진단', '포도당-6-인산 탈수소효소 결핍증 확인']],
  ])('%s', (term, excerpts) => {
    for (const excerpt of excerpts) expect(adrOk(term, excerpt), excerpt).toBe(true);
  });
});

describe('수치 가드는 없는 값만 막고 같은 사실의 다른 표기는 통과시킨다', () => {
  const passes = (rawText: string, opinion: string) => verifyNumericFormulationGuard({ rawText, opinion }).ok;
  const dated = '2026-03-01 합성약 A 투약 시작. 2026-03-04 발진 발생.';

  test.each([
    ['약 이름 대신 쓴 말', '합성약 A 50mg 투여 후 발진.', ['합성약 A 50mg 투여 후 발진이 발생하였다.', '의심약 50mg 투여 후 발진이 발생하였다.', '초회 투여 50mg 후 발진.']],
    ['단위 없는 검사값', 'ANC 420, ALT 180 확인.', ['ANC 420이었다.', 'ANC 420/µL이었다.', 'ALT 180 U/L이었다.']],
    ['상대 날짜', dated, ['합성약 A 투약 3일 후 발진 발생.', '환자에서 합성약 A 투약 3일 후 발진 발생.', '이전 경과 특이없음. 합성약 A 투약 3일 후 발진.']],
  ])('%s', (_label, rawText, opinions) => {
    for (const opinion of opinions) expect(passes(rawText, opinion), opinion).toBe(true);
  });

  test('표의 약 이름에 제형·성분명이 붙어도 같은 용량을 인정한다', () => {
    for (const drug of ['합성약 A', '합성약 A정', '합성약 A (성분명)']) {
      expect(verifyNumericFormulationGuard({
        rawText: '합성약 A 50mg 투여 후 발진.', suspectRows: [{ drug, doseNote: '50mg' }] as never,
      }).ok, drug).toBe(true);
    }
  });

  test('원문에 없는 수치는 보류한다', () => {
    expect(passes('ANC 420/µL 확인.', 'ANC 240/µL이었다.')).toBe(false);
    expect(passes('합성약 A 50mg 투여 후 발진.', '합성약 A 80mg 투여 후 발진.')).toBe(false);
  });
});

describe('보고서 항목 이름이 든 규칙 지시를 인식한다', () => {
  test.each([
    ['global', ['앞으로 모든 보고서의 검토의견은 존댓말로 작성해.', '앞으로 모든 보고서의 검토의견은 3문장 이내로 작성할 것.', '앞으로 모든 보고서에서 약물 효과는 간결하게 작성.']],
    ['report', ['이번 보고서만 검토의견을 짧게 작성해.', '이번 보고서만 검토의견을 짧게.']],
  ])('%s', (scope, commands) => {
    for (const command of commands) expect(parseChatRuleCommand(command)?.scope, command).toBe(scope);
  });
});
