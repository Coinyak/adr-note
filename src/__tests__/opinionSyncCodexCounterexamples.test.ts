import { describe, expect, test } from 'vitest';
import { createBlankCase } from '../data/seedCases';
import { conflictTargetSignature, reconcileOpinionCausality, WHO_KO_LABEL } from '../domain/evalChecklistOpinion';
import { extractExplicitOpinionWhoKey, findAutoReplaceableWhoMention } from '../domain/opinionGradeContext';
import { verifyOpinionSyncResult } from '../domain/opinionSyncVerify';
import {
  classifyParenContent,
  normalizeScaleGradeKey,
  normalizeWhoGradeToken,
  parseOpinionScaleMentions,
} from '../domain/opinionGradeParser';
import { applyOpinionSentencesWithReport } from '../workspace/ai/gradeRecheckOpinion';
import type { AdrCase } from '../types/adr';

const mkEval = (patch: Partial<AdrCase['evalSummary']> = {}): AdrCase['evalSummary'] => ({
  ...createBlankCase().evalSummary,
  who: 'Possible (가능함)',
  kor: '3점 (Possible)',
  naranjo: '4점 (Possible)',
  pairEvals: [],
  ...patch,
});

describe('0.1.46 최종 단순화 — Codex A~D 결함 및 불변 조건 회귀', () => {
  test('A: 등급 토큰 완전 일치 및 혼합 괄호 임상 근거 보존', () => {
    expect(normalizeWhoGradeToken('Probable, 중단 후 호전')).toBeNull();
    expect(normalizeScaleGradeKey('Probable 근거 부족')).toBeNull();
    expect(normalizeWhoGradeToken('Probable, WHO-UMC Unlikely')).toBeNull();
    expect(normalizeWhoGradeToken('Probable')).toBe('Probable');
    expect(normalizeWhoGradeToken('Conditional/Unclassified')).toBe('Conditional');
    expect(normalizeScaleGradeKey('Definite')).toBe('Certain');
    expect(normalizeScaleGradeKey('Doubtful')).toBe('Unlikely');

    expect(classifyParenContent('Probable, 중단 후 호전', 'scale')).toBe('mixed');
    expect(classifyParenContent('Probable — 재투여 후 재발 확인', 'scale')).toBe('mixed');
    expect(classifyParenContent('Probable 근거 부족', 'scale')).toBe('mixed');
    expect(classifyParenContent('Probable, WHO-UMC Unlikely', 'scale')).toBe('mixed');
    expect(classifyParenContent('중단 후 호전', 'scale')).toBe('clinical_note');
    expect(classifyParenContent('Probable', 'scale')).toBe('pure_grade');

    const mixedCases: Array<[string, Partial<AdrCase['evalSummary']>]> = [
      ['Naranjo 5점 (Probable, 중단 후 호전)으로 평가한다.', { naranjo: '4점 (Possible)' }],
      ['한국형 6점 (Probable — 재투여 후 재발 확인)으로 평가한다.', { kor: '3점 (Possible)' }],
      ['Naranjo 5점 (Probable 근거 부족)으로 평가한다.', { naranjo: '4점 (Possible)' }],
      ['Naranjo 5점 (Probable, WHO-UMC Unlikely)으로 평가한다.', { naranjo: '4점 (Possible)' }],
    ];
    for (const [opinion, patch] of mixedCases) {
      const res = reconcileOpinionCausality(opinion, mkEval(patch), { apply: true });
      expect(res.opinion, opinion).toBe(opinion);
      expect(res.conflicts.length, opinion).toBeGreaterThanOrEqual(1);
      expect(res.conflicts[0]).toMatchObject({ applied: false, autoFixable: false });
    }

    // 대조군 1: 비등급 임상 메모 괄호는 원문을 보존하고 확인 전용으로 남긴다(0.1.46 최종 범위 축소)
    const noteRes = reconcileOpinionCausality('Naranjo 5점 (중단 후 호전)으로 평가한다.', mkEval({ naranjo: '4점 (Possible)' }), { apply: true });
    expect(noteRes.opinion).toBe('Naranjo 5점 (중단 후 호전)으로 평가한다.');
    expect(noteRes.conflicts[0]).toMatchObject({ applied: false, autoFixable: false });

    // 대조군 2: 순수 등급 괄호는 정상 동기화
    const gradeRes = reconcileOpinionCausality('Naranjo 5점 (Probable)으로 평가한다.', mkEval({ naranjo: '4점 (Possible)' }), { apply: true });
    expect(gradeRes.opinion).toBe('Naranjo 4점 (Possible)으로 평가한다.');
    expect(gradeRes.conflicts[0]).toMatchObject({ applied: true, autoFixable: true });
  });

  test('B: WHO와 Naranjo/한국형 판독 독립성(타 척도 문장 추가/제거 불변성)', () => {
    const ev = mkEval({ who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' });
    const base = 'WHO-UMC Probable로 평가한다.';
    const withNar = 'WHO-UMC Probable로 평가한다.\nNaranjo 척도로는 Possible(가능)으로 분류된다.';
    const withKor = 'WHO-UMC Probable로 평가한다.\n한국형 기준으로는 Possible(가능)으로 분류된다.';

    const rBase = reconcileOpinionCausality(base, ev, { apply: false });
    const rNar = reconcileOpinionCausality(withNar, ev, { apply: false });
    const rKor = reconcileOpinionCausality(withKor, ev, { apply: false });

    expect(parseOpinionScaleMentions(withNar).who.map((m) => m.canonicalKey)).toEqual(['Probable']);
    expect(parseOpinionScaleMentions(withKor).who.map((m) => m.canonicalKey)).toEqual(['Probable']);
    expect(rBase.conflicts).toHaveLength(1);
    expect(rNar.conflicts).toHaveLength(1);
    expect(rKor.conflicts).toHaveLength(1);
    expect(rNar.conflicts[0]).toMatchObject({ field: 'who', found: 'Probable', expected: 'Possible (가능함)' });
    expect(rKor.conflicts[0]).toMatchObject({ field: 'who', found: 'Probable', expected: 'Possible (가능함)' });
    expect(rNar.warnings).toEqual(rBase.warnings);

    // 척도별 결론이 다르면 WHO 근거가 포함된 자유서술을 보존한다.
    const separateScales = '종합 의견은 WHO-UMC Probable(추적 관찰 필요)로 기록한다. Naranjo 기준은 Possible이다.';
    const separateResult = reconcileOpinionCausality(separateScales, ev, { apply: true });
    expect(separateResult.opinion).toBe(separateScales);
    expect(separateResult.conflicts).toHaveLength(1);
    expect(separateResult.conflicts[0]).toMatchObject({ field: 'who', autoFixable: false, applied: false });
  });

  test('C: 과거·가정 자유서술은 예외 목록 확대 없이 구조적 허용목록으로 보호된다', () => {
    const cases: Array<[string, Partial<AdrCase['evalSummary']>]> = [
      ['지난 입원에서 Naranjo 5점으로 평가했다.', { naranjo: '4점 (Possible)' }],
      ['재투여하면 Naranjo 5점으로 평가한다.', { naranjo: '4점 (Possible)' }],
      ['지난 입원에서 WHO-UMC Probable로 평가했다.', { who: 'Possible (가능함)' }],
      ['재투여하면 WHO-UMC Probable로 평가한다.', { who: 'Possible (가능함)' }],
      ['재투여하면 WHO-UMC Probable이며 Naranjo 5점이다.', { who: 'Possible (가능함)', naranjo: '4점 (Possible)' }],
    ];
    for (const [opinion, patch] of cases) {
      const res = reconcileOpinionCausality(opinion, mkEval(patch), { apply: true });
      expect(res.opinion, opinion).toBe(opinion);
      expect(res.conflicts.length, opinion).toBeGreaterThanOrEqual(1);
      for (const conflict of res.conflicts) {
        expect(conflict, opinion).toMatchObject({ autoFixable: false, applied: false });
      }
    }
  });

  test('D: verifyOpinionSyncResult 비순환 긍정 검증(Possible 통과, 판독불가·빈문자열·타척도변경 차단)', () => {
    const before = 'WHO-UMC Probable로 평가한다.';
    const ev = mkEval({ who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' });
    const detected = reconcileOpinionCausality(before, ev, { apply: false }).conflicts;
    const checkWith = (value: string) => {
      const after = before.slice(0, detected[0].edits![0].start) + value + before.slice(detected[0].edits![0].end);
      const applied = detected.map((c) => ({ ...c, applied: true, edits: c.edits?.map((e) => ({ ...e, value })) }));
      return verifyOpinionSyncResult({ beforeOpinion: before, afterOpinion: after, evalSummary: ev, approvedConflicts: detected, appliedConflicts: applied });
    };
    expect(checkWith('Possible').ok).toBe(true);
    expect(checkWith('판독불가').ok).toBe(false);
    expect(checkWith('').ok).toBe(false);
    expect(checkWith('Unlikely').ok).toBe(false);

    // 비점수 목표(평가불가 (정보 부족))도 독립 재파싱으로 긍정 검증하고 판독불가·빈문자열을 차단한다.
    const beforeUn = 'WHO-UMC Possible (가능함)로 판단되며 Naranjo 4점(Possible)이다.';
    const evUn = mkEval({ who: 'Unassessable (평가불가)', kor: '평가불가 (정보 부족)', naranjo: '평가불가 (정보 부족)' });
    const detUn = reconcileOpinionCausality(beforeUn, evUn, { apply: false }).conflicts;
    const narConflict = detUn.find((c) => c.field === 'naranjo')!;
    const checkNarUn = (value: string) => {
      const e = narConflict.edits![0];
      const after = beforeUn.slice(0, e.start) + value + beforeUn.slice(e.end);
      const applied = [{ ...narConflict, applied: true, edits: [{ ...e, value }] }];
      return verifyOpinionSyncResult({ beforeOpinion: beforeUn, afterOpinion: after, evalSummary: evUn, approvedConflicts: [narConflict], appliedConflicts: applied });
    };
    expect(checkNarUn('평가불가 (정보 부족)').ok).toBe(true);
    expect(checkNarUn('판독불가').ok).toBe(false);
    expect(checkNarUn('').ok).toBe(false);
  });

  test('E: 과거·타원·최초 보고서 명사구 7건은 수동 동기화·AI opinionFix·extractExplicitOpinionWhoKey 모두에서 원문을 보존한다', () => {
    const pastCases = [
      '이전 평가는 Naranjo 5점으로 평가했다.',
      '과거 기록: WHO-UMC Probable로 평가했다.',
      '이전 평가 결과는 WHO-UMC Probable로 평가했다.',
      '타원 기록은 WHO-UMC Probable로 평가했다.',
      '타원 기록: WHO-UMC Probable로 평가했다.',
      '지난 입원 당시 WHO-UMC Probable로 평가했다.',
      '최초 보고서는 Naranjo 5점이다.',
    ];
    const ev = mkEval({ who: 'Possible (가능함)', naranjo: '4점 (Possible)', kor: '미평가' });
    for (const opinion of pastCases) {
      const det = reconcileOpinionCausality(opinion, ev, { apply: false });
      const app = reconcileOpinionCausality(opinion, ev, { apply: true });
      expect(app.opinion, opinion).toBe(opinion);
      expect(det.conflicts.every((c) => c.autoFixable === false), opinion).toBe(true);
      expect(findAutoReplaceableWhoMention(opinion), opinion).toBeNull();
      expect(extractExplicitOpinionWhoKey(opinion), opinion).toBeNull();
      const opFix = applyOpinionSentencesWithReport(
        opinion,
        [{ before: opinion, after: opinion.replace('Probable', 'Possible') }],
        { changed: [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }], pairs: [{ drug: '합성약 A', term: '발진' }] },
      );
      expect(opFix.appliedCount, opinion).toBe(0);
      expect(opFix.opinion, opinion).toBe(opinion);
    }
  });

  test('F: WHO 6등급 × 5목표 × 4형식(120조합)이 사후 검증 및 멱등성까지 120/120 통과한다', () => {
    const grades = ['Certain', 'Probable', 'Possible', 'Unlikely', 'Conditional', 'Unassessable'] as const;
    const formats = [
      (g: string) => `WHO-UMC ${g}로 평가한다.`,
      (g: string) => `WHO-UMC 기준상 ${WHO_KO_LABEL[g]}으로 판단한다.`,
      (g: string) => `WHO-UMC ${g} (${WHO_KO_LABEL[g]})으로 평가한다.`,
      (g: string) => `WHO-UMC ${WHO_KO_LABEL[g]} (${g})으로 평가한다.`,
    ];
    let passed = 0;
    for (const fmt of formats) {
      for (const from of grades) {
        for (const to of grades) {
          if (from === to) continue;
          const before = fmt(from);
          const ev = mkEval({ who: `${to} (${WHO_KO_LABEL[to]})`, kor: '미평가', naranjo: '미평가' });
          const det = reconcileOpinionCausality(before, ev, { apply: false });
          const fixable = det.conflicts.filter((c) => c.autoFixable !== false);
          expect(fixable, `${before} -> ${to}`).toHaveLength(1);
          const allowed = new Set(fixable.map(conflictTargetSignature));
          const rec = reconcileOpinionCausality(before, ev, { apply: true, allowedTargetSignatures: allowed });
          const applied = rec.conflicts.filter((c) => c.applied);
          expect(applied, `${before} -> ${to}`).toHaveLength(1);
          const check = verifyOpinionSyncResult({
            beforeOpinion: before,
            afterOpinion: rec.opinion,
            evalSummary: ev,
            approvedConflicts: fixable,
            appliedConflicts: applied,
          });
          expect(check.ok, `${before} -> ${to}: ${check.reason ?? ''}`).toBe(true);
          expect(reconcileOpinionCausality(rec.opinion, ev, { apply: true }).conflicts).toEqual([]);
          passed += 1;
        }
      }
    }
    expect(passed).toBe(120);
  });

  test('G: 복수 척도 동시 편집·비정렬 edits 배열·유니코드·길이 증감에서도 사후 검증이 정확히 동작하고 비등급 괄호는 보존한다', () => {
    const multi = 'WHO-UMC Probable (상당히 확실함), 한국형 12점 (Certain), Naranjo 5점 (Probable)으로 평가한다. ANC 1.2×10⁹/L, CO₂, 50 ㎎, 38.5℃.';
    const ev = mkEval({ who: 'Possible (가능함)', kor: '3점 (Possible)', naranjo: '1점 (Possible)' });
    const det = reconcileOpinionCausality(multi, ev, { apply: false });
    expect(det.conflicts).toHaveLength(3);
    const allowed = new Set(det.conflicts.map(conflictTargetSignature));
    const rec = reconcileOpinionCausality(multi, ev, { apply: true, allowedTargetSignatures: allowed });
    const applied = rec.conflicts.filter((c) => c.applied);
    expect(applied).toHaveLength(3);
    // 역순 edits 배열로 전달해도 mapEditRange가 정확히 매핑해 통과해야 한다.
    const reversedApplied = [...applied].reverse().map((c) => ({ ...c, edits: [...(c.edits ?? [])].reverse() }));
    const check = verifyOpinionSyncResult({
      beforeOpinion: multi,
      afterOpinion: rec.opinion,
      evalSummary: ev,
      approvedConflicts: det.conflicts,
      appliedConflicts: reversedApplied,
    });
    expect(check.ok, check.reason).toBe(true);
    expect(rec.opinion).toBe('WHO-UMC Possible (가능함), 한국형 3점 (Possible), Naranjo 1점 (Possible)으로 평가한다. ANC 1.2×10⁹/L, CO₂, 50 ㎎, 38.5℃.');

    const withNoteParen = 'WHO-UMC Probable (상당히 확실함), 한국형 12점 (재투여 미상), Naranjo 5점 (Probable)으로 평가한다. ANC 1.2×10⁹/L, CO₂, 50 ㎎, 38.5℃.';
    const noteRec = reconcileOpinionCausality(withNoteParen, ev, { apply: true });
    expect(noteRec.opinion).toBe(withNoteParen);
    expect(noteRec.conflicts).toHaveLength(3);
    expect(noteRec.conflicts.every((c) => !c.applied && c.autoFixable === false)).toBe(true);
  });

  test('I: 쉼표 뒤 자유서술·출처 결합·비등급 괄호·세미콜론·다중 줄 종속 반례는 수동 동기화와 AI opinionFix 모두 원문을 보존한다', () => {
    const cases: Array<[string, Partial<AdrCase['evalSummary']>]> = [
      ['WHO-UMC Probable, 이는 과거 평가이다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['WHO-UMC Probable, 현재는 판단 보류.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['WHO-UMC Probable (타원 평가)', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['Naranjo 5점, 타원에서 내린 평가다.', { who: '미평가', kor: '미평가', naranjo: '4점 (Possible)' }],
      ['타원 기록:\n  WHO-UMC Probable로 평가했다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['타원 기록:\r\n  WHO-UMC Probable로 평가했다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['타원 기록:\nWHO-UMC Probable로 평가했다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['타원 기록:\n\nWHO-UMC Probable로 평가했다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['WHO-UMC Probable, Naranjo 5점, 이는 과거 평가이다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '4점 (Possible)' }],
      ['WHO-UMC Probable은 과거 평가이며 Naranjo 5점으로 평가한다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '4점 (Possible)' }],
      ['Naranjo 5점 (타원 평가)', { who: '미평가', kor: '미평가', naranjo: '4점 (Possible)' }],
      ['WHO-UMC Probable; 이는 과거 평가이다.', { who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가' }],
      ['WHO-UMC Conditional (조건부), 이는 과거 평가이다.', { who: 'Conditional (평가곤란)', kor: '미평가', naranjo: '미평가' }],
      ['타원 기록:\n  WHO-UMC Conditional (조건부)로 평가했다.', { who: 'Conditional (평가곤란)', kor: '미평가', naranjo: '미평가' }],
    ];
    for (const [opinion, patch] of cases) {
      const ev = mkEval(patch);
      const det = reconcileOpinionCausality(opinion, ev, { apply: false });
      const app = reconcileOpinionCausality(opinion, ev, { apply: true });
      expect(app.opinion, `manual: ${opinion}`).toBe(opinion);
      expect(det.conflicts.every((c) => c.autoFixable === false && c.applied === false), `flags: ${opinion}`).toBe(true);

      const lineTarget = opinion.includes('\n') ? opinion.split(/\r?\n/).pop()!.trim() : opinion;
      const opFix = applyOpinionSentencesWithReport(
        opinion,
        [{ before: lineTarget, after: lineTarget.replace('Probable', 'Possible') }],
        { changed: [{ drug: '합성약 A', term: '발진', from: 'Probable', to: 'Possible' }], pairs: [{ drug: '합성약 A', term: '발진' }] },
      );
      expect(opFix.appliedCount, `opinionFix: ${opinion}`).toBe(0);
      expect(opFix.opinion, `opinionFix text: ${opinion}`).toBe(opinion);
    }
  });

  test('H: 괄호 쌍 헤더(`약물(증상):`)는 허용하고 과거 기록 접두가 붙은 괄호 쌍 헤더는 보존한다', () => {
    const ev = mkEval({
      who: 'Possible (가능함)',
      kor: '미평가',
      naranjo: '미평가',
      pairEvals: [
        { id: 'p1', drug: '가상약 알파', term: '발진', who: 'Possible (가능함)', kor: '미평가', naranjo: '미평가', ctcae: '', sae: '비중대', outcome: '' },
      ],
    });
    const okHeader = '가상약 알파(발진): WHO-UMC Probable로 평가한다.';
    const okRes = reconcileOpinionCausality(okHeader, ev, { apply: true });
    expect(okRes.opinion).toBe('가상약 알파(발진): WHO-UMC Possible로 평가한다.');
    expect(okRes.conflicts[0]).toMatchObject({ field: 'who', applied: true, autoFixable: true });

    const pastHeader = '과거 기록: 가상약 알파(발진): WHO-UMC Probable로 평가했다.';
    const pastRes = reconcileOpinionCausality(pastHeader, ev, { apply: true });
    expect(pastRes.opinion).toBe(pastHeader);
    expect(pastRes.conflicts[0]).toMatchObject({ field: 'who', applied: false, autoFixable: false });
  });
});
