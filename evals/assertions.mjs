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

const EVAL_COMPOUND_STRENGTH_RE =
  /\b\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+(?:\s*(?:mg|mcg|ug|µg|g|ml|iu|u|%))?\b/gi;
const EVAL_SINGLE_DOSAGE_RE =
  /\b(\d+(?:\.\d+)?)\s*(mg|mcg|ug|µg|g|ml|iu)(?:\s*\/\s*(?:ml|l|mg|g))?\b/gi;
const EVAL_SYMPTOM_ANCHOR_TERMS = [
  '복통', '소화불량', '속쓰림', '두통', '두근거림', '발목부종', '부종',
  '저림', '몸살', '식은땀', '두드러기', '발진', '가려움', '소양감',
  '오심', '구토', '설사', '어지럼', '호흡곤란', '역설적 흥분', '근육통', 'ck 상승',
];

function stripUnit(tok) {
  return tok.replace(/\s+/g, '').toLowerCase().replace(/(?:mg|mcg|ug|µg|g|ml|iu|u|%)$/i, '');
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

  if (!text.trim()) {
    return { pass: false, score: 0, reason: '검토의견 출력이 비어 있습니다.' };
  }

  const sourceText = typeof vars.sourceText === 'string' ? vars.sourceText.trim() : '';
  if (sourceText) {
    const srcCompounds = new Set(
      Array.from(sourceText.matchAll(EVAL_COMPOUND_STRENGTH_RE)).map((m) => stripUnit(m[0])),
    );
    const outCompounds = Array.from(text.matchAll(EVAL_COMPOUND_STRENGTH_RE)).map((m) => ({
      raw: m[0].trim(),
      core: stripUnit(m[0]),
    }));
    if (srcCompounds.size > 0 && outCompounds.length > 0) {
      for (const item of outCompounds) {
        if (!srcCompounds.has(item.core)) {
          failures.push(`복합제 함량 변조 감지: ${item.raw}`);
        }
      }
    }

    const allowedPool = [sourceText, ...asArray(vars.allowedSymptoms)]
      .join(' ')
      .replace(/\s+/g, ' ')
      .toLowerCase();
    const normText = text.replace(/\s+/g, ' ').toLowerCase();
    for (const sym of EVAL_SYMPTOM_ANCHOR_TERMS) {
      if (!normText.includes(sym)) continue;
      const ckAnchored = sym === 'ck 상승' && allowedPool.includes('ck') && /(?:상승|증가|\d{3,})/.test(allowedPool);
      if (!allowedPool.includes(sym) && !ckAnchored) {
        failures.push(`원문에 없는 증상 추가: ${sym}`);
      }
    }
  }

  const textWithoutCompound = text.replace(EVAL_COMPOUND_STRENGTH_RE, (m) => ' '.repeat(m.length));
  const singleHits = Array.from(textWithoutCompound.matchAll(EVAL_SINGLE_DOSAGE_RE)).map((m) => ({
    token: m[0].replace(/\s+/g, '').toLowerCase(),
    index: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
  for (let i = 1; i < singleHits.length; i++) {
    const prev = singleHits[i - 1];
    const curr = singleHits[i];
    if (prev.token === curr.token && curr.index - prev.end <= 40 && !/[.!?\n]/.test(text.slice(prev.end, curr.index))) {
      failures.push(`용량 중복 표기 감지: ${curr.token}`);
      break;
    }
  }

  const hasImprove = /(?:감소(?:하|되|됨)|호전되었|호전되어|호전됨|정상화|소실(?:되|하))/.test(text);
  const hasUnknownRec = /(?:회복\s*여부(?:를|는)?\s*확인할\s*수\s*없|회복\s*(?:여부\s*)?불명|호전\s*(?:여부\s*)?미상|회복\s*여부\s*미상)/.test(text);
  if (hasImprove && hasUnknownRec) {
    failures.push('회복·감소 서술과 회복 불명 서술이 모순됩니다.');
  }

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
    return { pass: false, score: 0, reason: failures.join(' | ') };
  }
  return { pass: true, score: 1, reason: '함량 보존·증상 근거·회복 일관성 및 등급 기준을 충족했습니다.' };
}
