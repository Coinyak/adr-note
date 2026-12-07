import { describe, expect, test } from 'vitest';
import { applyRecordedDrugActionGuardrail } from '../utils/clinicalRowGuardrails';

const row = (drug: string, action: string) => ({ drug, action });

describe('기록에 없는 의심약 조치 가드레일', () => {
  test('원문에 중단 근거가 없으면 AI가 만든 투여중지를 비우고 경고를 남긴다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 A 10mg IV', '투여중지')],
      '합성약 A 10mg IV 투여 후 전신 발진이 발생하였다.',
    );
    expect(result.rows[0].action).toBe('');
    expect(result.warnings[0]).toContain('합성약 A 10mg IV');
    expect(result.warnings[0]).toContain('근거를 확인하지 못해');
  });

  test('원문에 같은 약물의 중단 표현이 있으면 조치를 보존한다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 A 10mg IV', '투여중지')],
      '합성약 A 10mg IV 투여 후 발진. 이후 합성약 A 투여 중단.',
    );
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings).toEqual([]);
  });

  test('약물명과 중단 표현이 인접한 문장에 있어도 근거로 인정한다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 A 10mg IV', '투여중지')],
      '합성약 A 10mg IV 투여 후 발진이 발생하였다. 중단 후 경과는 확인 중이다.',
    );
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings).toEqual([]);
  });

  test('검사 수치 증가를 용량증가로 오인하지 않는다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 B', '용량증가')],
      '합성약 B 투여 후 AST 수치가 증가하였다.',
    );
    expect(result.rows[0].action).toBe('');
  });

  test('원문의 감량 표현이 같은 약물과 연결되면 용량감소를 유지한다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 B', '용량감소')],
      '합성약 B를 20mg에서 10mg으로 감량하였다.',
    );
    expect(result.rows[0].action).toBe('용량감소');
  });

  test('사용자가 기존 표에 같은 조치를 입력했으면 보존한다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 C', '투여중지')],
      '합성약 C 복용 후 발진 발생.',
      [row('합성약 C', '투여중지')],
    );
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings).toEqual([]);
  });

  test('판단 대상이 아닌 조치 값은 그대로 둔다', () => {
    const rows = [row('합성약 D', '용량변경없음'), row('합성약 D', '알 수 없음'), row('합성약 D', '해당사항 없음')];
    const result = applyRecordedDrugActionGuardrail(rows, '합성약 D 투여.');
    expect(result.rows).toBe(rows);
    expect(result.warnings).toEqual([]);
  });

  test('외래 방문 간 약제 교체 처방이면 기존 약물의 투여중지를 유지한다', () => {
    const outpatientSwitchSource = [
      '외래경과     작성과: 심장내과  (2026-11-27)',
      '정규 오더 >',
      '  (1) 합성약 Alpha 20mg tab 1 tab [P.O] 1일 1회',
      '',
      '외래경과     작성과: 심장내과  (2026-12-01)',
      '정규 오더 >',
      '  (1) 합성약 Beta 10mg tab 1 tab [P.O] 1일 1회',
    ].join('\n');
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 Alpha 20mg tab', '투여중지')],
      outpatientSwitchSource,
    );
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings).toEqual([]);
  });

  test('원문의 d/c 또는 stop 약어가 같은 약물과 연결되면 투여중지를 유지한다', () => {
    const dcResult = applyRecordedDrugActionGuardrail(
      [row('합성약 A', '투여중지')],
      '합성약 A d/c 후 경과 관찰 중입니다.',
    );
    expect(dcResult.rows[0].action).toBe('투여중지');
    expect(dcResult.warnings).toEqual([]);

    const stopResult = applyRecordedDrugActionGuardrail(
      [row('합성약 A', '투여중지')],
      'Plan: 합성약 A stop.',
    );
    expect(stopResult.rows[0].action).toBe('투여중지');
    expect(stopResult.warnings).toEqual([]);
  });

  test('교체 오더에 성분명이 함께 적혀 있으면 성분명 표기의 투여중지를 유지한다', () => {
    const outpatientSwitchSource = [
      '외래경과     작성과: 심장내과  (2026-11-27)',
      '정규 오더 >',
      '  (1) Zocor 20mg tab* (simvastatin) 1 tab [P.O] 1일 1회',
      '',
      '외래경과     작성과: 심장내과  (2026-12-01)',
      '정규 오더 >',
      '  (1) Ezetrol 10mg tab (ezetimibe) 1 tab [P.O] 1일 1회',
    ].join('\n');
    const result = applyRecordedDrugActionGuardrail(
      [row('simvastatin', '투여중지')],
      outpatientSwitchSource,
    );
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings).toEqual([]);
  });

  test('원문의 약제 변경 표현이 같은 약물과 연결되면 투여중지를 유지한다', () => {
    const result = applyRecordedDrugActionGuardrail(
      [row('합성약 A 50mg', '투여중지')],
      '합성약 A 50mg 투여 후 두통이 발생해 약제 변경 후에도 두통이 지속되었다.',
    );
    expect(result.rows[0].action).toBe('투여중지');
    expect(result.warnings).toEqual([]);
  });

  test('약제 변경 없음이나 용량 변경은 투여중지 근거로 쓰지 않는다', () => {
    const noChange = applyRecordedDrugActionGuardrail(
      [row('합성약 A 50mg', '투여중지')],
      '합성약 A 50mg 투여 후 두통이 발생했으나 약제 변경 없이 유지하였다.',
    );
    expect(noChange.rows[0].action).toBe('');

    const doseChange = applyRecordedDrugActionGuardrail(
      [row('합성약 A 50mg', '투여중지')],
      '합성약 A 50mg 용량 변경 후에도 두통이 지속되었다.',
    );
    expect(doseChange.rows[0].action).toBe('');
  });
});
