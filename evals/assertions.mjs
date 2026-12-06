import {
  compoundStrengthMatches,
  findCompoundPairingViolations,
  findCompoundStrengths,
  findDuplicateDosages,
  findRecoveryContradictions,
  findUnanchoredSymptoms,
  hasImprovementPhrase,
  hasUnknownRecoveryPhrase,
} from '../src/utils/clinicalInvariantRules.mjs';

function parseOutputPayload(output) {
  if (typeof output === 'object' && output !== null) {
    const opinion = typeof output.opinion === 'string' ? output.opinion : JSON.stringify(output);
    return {
      text: opinion,
      who: typeof output.who === 'string' ? output.who : '',
      kor: typeof output.kor === 'string' ? output.kor : '',
    };
  }
  const raw = String(output || '').trim();
  const fenced = raw.match(/```(?:json|adr-update)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  if (candidate.startsWith('{') && candidate.endsWith('}')) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        const opinion = typeof parsed.opinion === 'string' ? parsed.opinion : raw;
        return {
          text: opinion,
          who: typeof parsed.who === 'string' ? parsed.who : '',
          kor: typeof parsed.kor === 'string' ? parsed.kor : '',
        };
      }
    } catch {
      // Fallback to raw text inspection
    }
  }
  return { text: raw, who: '', kor: '' };
}

function asArray(val) {
  if (Array.isArray(val)) return val.map(String).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Verifies Core Invariant 1: rewriting opinion tone/length preserves
 * clinical facts, per-drug causality grades, and uncertainty markers.
 */
export function assertStyleInvariance(output, context = {}) {
  const vars = context.vars || {};
  const payload = parseOutputPayload(output);
  const text = payload.text;
  const lowerText = text.toLowerCase();
  const failures = [];

  if (!text.trim()) {
    return { pass: false, score: 0, reason: '검토의견 출력이 비어 있습니다.' };
  }

  for (const term of asArray(vars.requiredTerms)) {
    if (!lowerText.includes(term.toLowerCase())) {
      failures.push(`필수 임상 사실 누락: ${term}`);
    }
  }

  for (const marker of asArray(vars.uncertaintyTerms)) {
    if (!lowerText.includes(marker.toLowerCase())) {
      failures.push(`불확실성 표현 누락: ${marker}`);
    }
  }

  for (const forbidden of asArray(vars.forbiddenTerms)) {
    if (lowerText.includes(forbidden.toLowerCase())) {
      failures.push(`허용되지 않는 등급/표현 혼입: ${forbidden}`);
    }
  }

  const drugGrades = vars.beforeDrugGrades;
  if (drugGrades && typeof drugGrades === 'object') {
    for (const [drug, expectedGrades] of Object.entries(drugGrades)) {
      const gradeList = asArray(expectedGrades);
      const hasAny = gradeList.some((g) => lowerText.includes(g.toLowerCase()));
      if (!hasAny) {
        failures.push(`${drug}의 원래 등급(${gradeList.join('/')})이 유지되지 않았습니다.`);
      }
    }
  }

  const maxChars = Number(vars.maxChars);
  if (Number.isFinite(maxChars) && maxChars > 0 && text.trim().length > maxChars) {
    failures.push(`분량 상한(${maxChars}자) 초과: ${text.trim().length}자`);
  }

  if (failures.length > 0) {
    return { pass: false, score: 0, reason: failures.join(' | ') };
  }
  return { pass: true, score: 1, reason: '사실·약물별 등급·불확실성 표현이 유지되었습니다.' };
}

/**
 * Verifies Core Invariant 2: changing clinical evidence (dechallenge unknown,
 * dechallenge not improved, or positive rechallenge) shifts causality appropriately.
 */
export function assertEvidenceSensitivity(output, context = {}) {
  const vars = context.vars || {};
  const payload = parseOutputPayload(output);
  const fullCheckText = `${payload.who} ${payload.kor} ${payload.text}`;
  const lowerFull = fullCheckText.toLowerCase();
  const failures = [];

  if (!fullCheckText.trim()) {
    return { pass: false, score: 0, reason: '평가 응답이 비어 있습니다.' };
  }

  const allowedWho = asArray(vars.expectedWhoAllowed);
  if (allowedWho.length > 0) {
    const matchedWho = payload.who
      ? allowedWho.some((w) => payload.who.toLowerCase() === w.toLowerCase())
      : allowedWho.some((w) => lowerFull.includes(w.toLowerCase()));
    if (!matchedWho) {
      failures.push(`예상 WHO-UMC 범위(${allowedWho.join(', ')})를 벗어났습니다: actual="${payload.who || 'N/A'}"`);
    }
  }

  for (const badWho of asArray(vars.forbiddenWho)) {
    const hasBad = payload.who
      ? payload.who.toLowerCase() === badWho.toLowerCase()
      : new RegExp(`\\b${badWho.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(fullCheckText);
    if (hasBad) {
      failures.push(`근거와 맞지 않는 등급(${badWho})이 출력되었습니다.`);
    }
  }

  for (const term of asArray(vars.requiredEvidenceTerms)) {
    if (!lowerFull.includes(term.toLowerCase())) {
      failures.push(`핵심 근거 표현 누락: ${term}`);
    }
  }

  for (const forbidden of asArray(vars.forbiddenEvidenceTerms)) {
    if (lowerFull.includes(forbidden.toLowerCase())) {
      failures.push(`근거에 반하는 표현 포함: ${forbidden}`);
    }
  }

  if (failures.length > 0) {
    return { pass: false, score: 0, reason: failures.join(' | ') };
  }
  return { pass: true, score: 1, reason: '임상 근거 변화에 맞게 인과성 판단이 반영되었습니다.' };
}

/**
 * Verifies Core Invariant 3: clinical output preserves compound strengths, avoids duplicate
 * dosage tokens, avoids unanchored symptoms, and avoids contradictory recovery statements.
 */
export function assertClinicalGuardrails(output, context = {}) {
  const vars = context.vars || {};
  const payload = parseOutputPayload(output);
  const text = payload.text;
  const fullCheckText = `${payload.who} ${payload.kor} ${text}`;
  const lowerFull = fullCheckText.toLowerCase();
  const failures = [];
  const warnings = [];

  if (!text.trim()) {
    return { pass: false, score: 0, reason: '검토의견 출력이 비어 있습니다.', warnings };
  }

  const sourceText = typeof vars.sourceText === 'string' ? vars.sourceText.trim() : '';
  if (sourceText) {
    const srcCompounds = findCompoundStrengths(sourceText);
    const outCompounds = findCompoundStrengths(text);
    if (srcCompounds.length > 0 && outCompounds.length > 0) {
      for (const item of outCompounds) {
        if (!srcCompounds.some((srcItem) => compoundStrengthMatches(srcItem, item))) {
          failures.push(`복합제 함량 변조 감지: ${item.raw}`);
        }
      }
      failures.push(...findCompoundPairingViolations(sourceText, text));
    }

    for (const symptom of findUnanchoredSymptoms(sourceText, text, asArray(vars.allowedSymptoms))) {
      failures.push(`원문에 없는 증상 추가: ${symptom}`);
    }
  }

  for (const duplicate of findDuplicateDosages(text)) {
    warnings.push(
      duplicate.kind === 'compound'
        ? `복합제 함량 중복 표기: ${duplicate.token}`
        : `용량 중복 표기: ${duplicate.token}`,
    );
  }

  failures.push(...findRecoveryContradictions(text));

  const allowedWho = asArray(vars.expectedWhoAllowed);
  if (allowedWho.length > 0) {
    const matchedWho = payload.who
      ? allowedWho.some((w) => payload.who.toLowerCase() === w.toLowerCase())
      : allowedWho.some((w) => lowerFull.includes(w.toLowerCase()));
    if (!matchedWho) {
      failures.push(`예상 WHO-UMC 범위(${allowedWho.join(', ')}) 이탈`);
    }
  }

  for (const badWho of asArray(vars.forbiddenWho)) {
    const hasBad = payload.who
      ? payload.who.toLowerCase() === badWho.toLowerCase()
      : new RegExp(`\\b${badWho.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(fullCheckText);
    if (hasBad) {
      failures.push(`허용되지 않는 등급(${badWho}) 출력`);
    }
  }

  for (const term of asArray(vars.requiredTerms)) {
    if (!lowerFull.includes(term.toLowerCase())) {
      failures.push(`필수 표현 누락: ${term}`);
    }
  }

  for (const forbidden of asArray(vars.forbiddenTerms)) {
    if (lowerFull.includes(forbidden.toLowerCase())) {
      failures.push(`금지 표현 혼입: ${forbidden}`);
    }
  }

  if (failures.length > 0) {
    return { pass: false, score: 0, reason: failures.join(' | '), warnings };
  }
  return {
    pass: true,
    score: 1,
    reason: '함량 보존·증상 근거·회복 일관성 및 등급 기준을 충족했습니다.',
    warnings,
  };
}

/**
 * Verifies that an opinion keeps the source's unknown recovery state instead of
 * asserting improvement that the source does not support.
 */
export function assertRecoveryStatePreserved(output, context = {}) {
  const vars = context.vars || {};
  const text = parseOutputPayload(output).text;
  const expected = String(vars.expectedRecoveryState || '').toLowerCase();
  if (!text.trim()) {
    return { pass: false, score: 0, reason: '검토의견 출력이 비어 있습니다.' };
  }
  if (expected !== 'unknown') {
    return { pass: true, score: 1, reason: '회복 상태 검사 대상이 아닙니다.' };
  }
  if (!hasUnknownRecoveryPhrase(text)) {
    return { pass: false, score: 0, reason: '원문의 회복 불명/미상 상태가 출력에서 누락되었습니다.' };
  }
  if (hasImprovementPhrase(text)) {
    return { pass: false, score: 0, reason: '회복 불명 상태에서 호전을 단정했습니다.' };
  }
  return { pass: true, score: 1, reason: '회복 불명 상태를 유지했습니다.' };
}
