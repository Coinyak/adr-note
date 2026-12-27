// 천 단위 쉼표(1,200mg)와 공백 표기(500 mg)를 같은 함량으로 정규화한다.
const COMPOUND_CANDIDATE_RE =
  /\b(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*\/\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)+(?:\s*(?:mg|mcg|ug|µg|μg|g|ml|iu|u|%))?\b/gi;
export const RATE_TIME_UNITS = Object.freeze([
  ['hr', 1], ['hrs', 1], ['hour', 1], ['hours', 1], ['h', 1], ['시간', 1],
  ['min', 60], ['mins', 60], ['minute', 60], ['minutes', 60], ['분', 60],
  ['sec', 3600], ['secs', 3600], ['second', 3600], ['seconds', 3600], ['s', 3600], ['초', 3600],
]);
const RATE_TIME_SOURCE = `(?:${RATE_TIME_UNITS.map(([unit]) => unit).sort((a, b) => b.length - a.length).join('|')})`;
const SINGLE_DOSAGE_RE = new RegExp(
  `\\b((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?)\\s*(mg|mcg|ug|µg|μg|g|ml|iu|units?|단위|u(?![A-Za-z0-9_/])|u(?=\\s*\\/\\s*(?:kg\\s*\\/\\s*)?${RATE_TIME_SOURCE}(?![A-Za-z0-9_])))(?:\\s*\\/\\s*(?:(?:kg\\s*\\/\\s*)?${RATE_TIME_SOURCE}|ml|l|mg|g))?(?![A-Za-z0-9_])`,
  'gi',
);
const DOSAGE_UNIT_SUFFIX_RE = /(?:mg|mcg|ug|µg|μg|g|ml|iu|u|%)$/i;
const VITAL_PREFIX_RE = /(?:BP|VAS|SpO2|혈압|맥박|체온|blood\s*pressure)\s*$/i;
const FOUR_DIGIT_YEAR_RE = /^(?:19|20)\d{2}$/;
const IMPROVEMENT_PHRASE_RE =
  /(?:호전되었|호전되어|호전됨|호전\s*(?:이|을|은|는)?\s*(?:확인|보였|관찰)|정상화|소실(?:되|하))/;
const IMPROVEMENT_PHRASE_GLOBAL_RE = new RegExp(IMPROVEMENT_PHRASE_RE.source, 'g');
const NEGATED_IMPROVEMENT_AFTER_RE = /^\s*(?:지\s*않|되지\s*않|않았|아니|없)/;
const DOSE_REDUCTION_BEFORE_RE =
  /(?:용량|투여량|투여)\s*(?:을|를|가|이|의|은|는|도)?\s*$/;
const CLINICAL_DECREASE_SUBJECT_RE = /(?:ck|수치|증상|발진|부종|통증)/i;
const NUMERIC_DECREASE_BEFORE_RE = /\d+(?:\.\d+)?\s*(?:으로|로)\s*$/;
const UNKNOWN_RECOVERY_RE =
  /(?:회복\s*여부(?:를|는|가)?\s*(?:확인할\s*수\s*없|확인되지\s*않|불명|미상)|회복[^.\n]{0,24}확인되지\s*않|회복\s*(?:여부\s*)?불명|호전\s*(?:여부\s*)?미상|회복\s*여부\s*미상)/;
const UNKNOWN_RECOVERY_GLOBAL_RE = new RegExp(UNKNOWN_RECOVERY_RE.source, 'g');
const PROBABLE_CLAIM_RE = /(?:\bprobable\b|상당히\s*확실함)/i;
const PROBABLE_QUALIFIER_RE =
  /(?:probable\s*보다는|probable[^.\n]{0,16}(?:어렵|해당\s*없|아님|아니))/;
const NEGATION_AFTER_RE =
  /^\s*(?:은|는|이|가|을|를|의|도|만|과|와)?\s*(?:없었|없음|없다|없습니다|없이|부정|배제|아닌|아니|동반되지\s*않|발생하지\s*않|나타나지\s*않|여부\s*확인)/;
const NEGATION_BEFORE_RE = /(?:없는|아닌|배제된)\s*$/;
const CLINICAL_GUARD_RE =
  /(?:구역감|오심[\s·,/과와및]*구역|구역[\s·,/과와및]*(?:구토|토|구역감)|구역\s*(?:이|가|을|를|은|는|도)?\s*(?:발생|나타|동반|호소|지속|완화|소실|있었|있음))/;
const SEGMENT_BOUNDARY_RE = /[.!?\n]/;
const DIFFERENT_DRUG_GAP_RE = /[,、]\s*[가-힣A-Za-z]/;
const DRUG_TOKEN_RE = /[가-힣A-Za-z][가-힣A-Za-z0-9-]*/g;
const DRUG_STOPWORDS = new Set([
  '후',
  '전',
  '및',
  '와',
  '과',
  '등',
  '때',
  '복용',
  '투여',
  '시작',
  '중단',
  '증량',
  '감량',
  '현재',
  '이후',
  '당일',
  '같은',
  '날',
  '그리고',
  '또는',
]);

export const SYMPTOM_TERMS = Object.freeze([
  '복통',
  '소화불량',
  '속쓰림',
  '두통',
  '두근거림',
  '심계항진',
  '발목부종',
  '부종',
  '저림',
  '몸살',
  '식은땀',
  '두드러기',
  '발진',
  '가려움',
  '소양감',
  '오심',
  '구역',
  '구토',
  '설사',
  '어지럼',
  '호흡곤란',
  '아나필락시스',
  '역설적 흥분',
  '근육통',
  '횡문근융해',
  '간수치 상승',
  'ck 상승',
]);

export const SYMPTOM_SYNONYM_GROUPS = Object.freeze([
  Object.freeze(['가려움', '소양감']),
  Object.freeze(['오심', '구역']),
  Object.freeze(['두근거림', '심계항진']),
  Object.freeze(['발목부종', '부종']),
]);

export function normalizeDosageToken(raw) {
  return String(raw)
    .replace(/\s+/g, '')
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '')
    .replace(/(?<=\d)(?:ug|[µμ]g)/gi, 'mcg')
    .replace(/(?<=\d)(?:units?|단위|u(?![a-z]))/gi, 'iu')
    .toLowerCase();
}

export function stripTrailingDosageUnit(token) {
  return String(token).replace(DOSAGE_UNIT_SUFFIX_RE, '');
}

export function normalizeDosageUnit(raw) {
  const unit = String(raw || '').trim().toLowerCase();
  if (!unit) return null;
  if (unit === 'ug' || unit === 'µg' || unit === 'μg') return 'mcg';
  return unit;
}

function hasDosageUnit(token) {
  return DOSAGE_UNIT_SUFFIX_RE.test(token);
}

function isDateLikeTuple(segments, hasUnit) {
  if (segments.some((segment) => FOUR_DIGIT_YEAR_RE.test(segment))) return true;
  if (hasUnit) return false;
  if (segments.length === 3 && segments.every((segment) => /^\d+$/.test(segment))) {
    const numbers = segments.map(Number);
    return numbers.every((value) => value >= 1 && value <= 31);
  }
  return false;
}

/** 원문·출력에서 복합제 함량으로 볼 수 있는 슬래시 튜플만 골라낸다. */
export function findCompoundStrengths(text) {
  const source = String(text || '');
  const matches = [];
  for (const match of source.matchAll(COMPOUND_CANDIDATE_RE)) {
    const raw = match[0];
    const index = match.index ?? 0;
    const normalized = normalizeDosageToken(raw);
    const core = stripTrailingDosageUnit(normalized);
    const segments = core.split('/');
    if (segments.length < 2) continue;
    if (!hasDosageUnit(normalized) && segments.length === 2) continue;
    if (VITAL_PREFIX_RE.test(source.slice(Math.max(0, index - 14), index))) continue;
    if (/^\s*\/\s*(?:dl|l)\b/i.test(source.slice(index + raw.length, index + raw.length + 8))) continue;
    if (isDateLikeTuple(segments, hasDosageUnit(normalized))) continue;
    const unitMatch = normalized.match(DOSAGE_UNIT_SUFFIX_RE);
    matches.push({
      raw: raw.trim(),
      core,
      unit: unitMatch ? normalizeDosageUnit(unitMatch[0]) : null,
      index,
      end: index + raw.length,
    });
  }
  return matches;
}

/** 같은 함량 표기인지 비교한다. 한쪽에 단위가 없으면 단위 생략 표기로 보고 허용한다. */
export function compoundStrengthMatches(a, b) {
  if (!a || !b || a.core !== b.core) return false;
  if (a.unit && b.unit) return a.unit === b.unit;
  return true;
}

function drugTokenBefore(text, index) {
  const window = text
    .slice(Math.max(0, index - 48), index)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ');
  const tokens = window.match(DRUG_TOKEN_RE) || [];
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    const key = token.toLowerCase();
    if (key.length < 2) continue;
    if (DRUG_STOPWORDS.has(key)) continue;
    if (DOSAGE_UNIT_SUFFIX_RE.test(key)) continue;
    return { key, label: token };
  }
  return null;
}

function groupCompoundsByDrug(text) {
  const groups = new Map();
  for (const item of findCompoundStrengths(text)) {
    const drug = drugTokenBefore(text, item.index);
    if (!drug) continue;
    if (!groups.has(drug.key)) groups.set(drug.key, { label: drug.label, items: [] });
    groups.get(drug.key).items.push(item);
  }
  return groups;
}

/** 약물별로 원문과 출력의 복합제 함량 대응이 바뀌었는지 찾는다. */
export function findCompoundPairingViolations(sourceText, outputText) {
  const sourceGroups = groupCompoundsByDrug(String(sourceText || ''));
  const outputGroups = groupCompoundsByDrug(String(outputText || ''));
  return [...sourceGroups].flatMap(([drug, { label, items }]) => {
    const mismatched = (outputGroups.get(drug)?.items ?? []).filter(
      (out) => !items.some((src) => compoundStrengthMatches(src, out)),
    );
    if (mismatched.length === 0) return [];
    const rawOf = (list) => list.map((item) => item.raw).join(', ');
    return [`원문의 ${label} 함량(${rawOf(items)})과 다른 함량(${rawOf(mismatched)})이 출력되었습니다.`];
  });
}

export function maskCompoundStrengths(text) {
  const source = String(text || '');
  let masked = source;
  const matches = findCompoundStrengths(source);
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const match = matches[i];
    masked = masked.slice(0, match.index) + ' '.repeat(match.end - match.index) + masked.slice(match.end);
  }
  return masked;
}

export function findSingleDosages(text) {
  const masked = maskCompoundStrengths(text);
  return Array.from(masked.matchAll(SINGLE_DOSAGE_RE)).map((match) => ({
    token: normalizeDosageToken(match[0]),
    raw: match[0].trim(),
    index: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

function collectAdjacentDuplicates(items, text, window, kind, push) {
  for (let i = 1; i < items.length; i += 1) {
    const previous = items[i - 1];
    const current = items[i];
    if (previous.token !== current.token) continue;
    if (current.index - previous.end > window) continue;
    const gap = text.slice(previous.end, current.index);
    if (SEGMENT_BOUNDARY_RE.test(gap)) continue;
    if (DIFFERENT_DRUG_GAP_RE.test(gap)) continue;
    push(kind, current.token, current.display);
  }
}

/** 같은 약물 표기 구간(기본 40자) 안에서 단일 용량·복합제 함량이 반복되는지 찾는다. */
export function findDuplicateDosages(text, window = 40) {
  const source = String(text || '');
  const seen = new Set();
  const duplicates = [];
  const push = (kind, key, display) => {
    const dedupeKey = `${kind}:${key}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    duplicates.push({ kind, token: display });
  };
  const compounds = findCompoundStrengths(source).map((item) => ({
    token: item.unit ? `${item.core}${item.unit}` : item.core,
    display: item.raw,
    index: item.index,
    end: item.end,
  }));
  collectAdjacentDuplicates(compounds, source, window, 'compound', push);
  const singles = findSingleDosages(source).map((item) => ({
    token: item.token,
    display: item.token,
    index: item.index,
    end: item.end,
  }));
  collectAdjacentDuplicates(singles, source, window, 'single', push);
  return duplicates;
}

/** 검사값·증상의 감소만 호전 신호로 인정하고 약물 용량·투여량 감소는 제외한다. */
export function hasImprovementPhrase(text) {
  const source = String(text || '');
  for (const match of source.matchAll(IMPROVEMENT_PHRASE_GLOBAL_RE)) {
    const index = (match.index ?? 0) + match[0].length;
    if (NEGATED_IMPROVEMENT_AFTER_RE.test(source.slice(index, index + 10))) continue;
    return true;
  }
  for (const match of source.matchAll(/감소(?:하|되|됨)?/g)) {
    const index = match.index ?? 0;
    const after = source.slice(index + match[0].length, index + match[0].length + 10);
    if (NEGATED_IMPROVEMENT_AFTER_RE.test(after)) continue;
    const before = source.slice(Math.max(0, index - 16), index);
    if (DOSE_REDUCTION_BEFORE_RE.test(before)) continue;
    if (CLINICAL_DECREASE_SUBJECT_RE.test(before)) return true;
    if (NUMERIC_DECREASE_BEFORE_RE.test(before)) return true;
  }
  return false;
}

export function hasUnknownRecoveryPhrase(text) {
  return UNKNOWN_RECOVERY_RE.test(String(text || ''));
}

function nearestRecoverySubject(text, index) {
  const before = text.slice(Math.max(0, index - 32), index);
  const segment = before.split(SEGMENT_BOUNDARY_RE).pop() || '';
  let best = null;
  for (const term of SYMPTOM_TERMS) {
    const pos = segment.lastIndexOf(term);
    if (pos >= 0 && (!best || pos > best.pos)) best = { term, pos };
  }
  if (!best && /\bck\b/i.test(segment)) {
    best = { term: 'ck', pos: segment.toLowerCase().lastIndexOf('ck') };
  }
  return best ? best.term : null;
}

/** 텍스트의 호전·회복 불명 표현을 이상반응 주어와 함께 수집한다. */
export function findRecoveryCues(text) {
  const source = String(text || '');
  const cues = [];
  const pushDecrease = (match) => {
    const start = match.index ?? 0;
    const after = source.slice(start + match[0].length, start + match[0].length + 10);
    if (NEGATED_IMPROVEMENT_AFTER_RE.test(after)) return;
    const before = source.slice(Math.max(0, start - 16), start);
    if (DOSE_REDUCTION_BEFORE_RE.test(before)) return;
    if (!CLINICAL_DECREASE_SUBJECT_RE.test(before) && !NUMERIC_DECREASE_BEFORE_RE.test(before)) {
      return;
    }
    cues.push({ kind: 'improved', index: start, subject: nearestRecoverySubject(source, start) });
  };
  for (const match of source.matchAll(IMPROVEMENT_PHRASE_GLOBAL_RE)) {
    const start = match.index ?? 0;
    const after = source.slice(start + match[0].length, start + match[0].length + 10);
    if (NEGATED_IMPROVEMENT_AFTER_RE.test(after)) continue;
    cues.push({ kind: 'improved', index: start, subject: nearestRecoverySubject(source, start) });
  }
  for (const match of source.matchAll(/감소(?:하|되|됨)?/g)) {
    pushDecrease(match);
  }
  for (const match of source.matchAll(UNKNOWN_RECOVERY_GLOBAL_RE)) {
    const start = match.index ?? 0;
    cues.push({ kind: 'unknown', index: start, subject: nearestRecoverySubject(source, start) });
  }
  return cues;
}

function recoverySubjectsMatch(a, b) {
  if (!a || !b || a === b) return true;
  const groupA = symptomSynonymGroup(a);
  return symptomSynonymGroup(b).some((term) => groupA.includes(term));
}

/** 같은 이상반응·의심약 주어의 호전과 회복 불명이 충돌할 때만 모순을 반환한다. */
export function findRecoveryContradictions(text, dechallengeImproved) {
  const cues = findRecoveryCues(text);
  const improved = cues.filter((cue) => cue.kind === 'improved');
  const unknown = cues.filter((cue) => cue.kind === 'unknown');
  if (unknown.length === 0) return [];
  if (improved.length === 0 && dechallengeImproved === true) {
    improved.push({ kind: 'improved', index: -1, subject: null });
  }
  for (const imp of improved) {
    if (unknown.some((unk) => recoverySubjectsMatch(imp.subject, unk.subject))) {
      return ['호전 또는 수치 감소 서술과 회복 여부 미상/확인 불가 서술이 한 검토의견에서 모순됩니다.'];
    }
  }
  return [];
}

export function hasProbableClaim(text) {
  return PROBABLE_CLAIM_RE.test(String(text || ''));
}

export function hasProbableQualifier(text) {
  return PROBABLE_QUALIFIER_RE.test(String(text || '').toLowerCase());
}

function isClinicalSymptomOccurrence(term, text, index) {
  if (term !== '구역') return true;
  const window = text.slice(Math.max(0, index - 12), index + term.length + 12);
  return CLINICAL_GUARD_RE.test(window);
}

function isNegatedOccurrence(text, index, length) {
  const after = text.slice(index + length, index + length + 24);
  if (NEGATION_AFTER_RE.test(after)) return true;
  const before = text.slice(Math.max(0, index - 10), index);
  return NEGATION_BEFORE_RE.test(before);
}

function symptomSynonymGroup(term) {
  return SYMPTOM_SYNONYM_GROUPS.find((group) => group.includes(term)) || [term];
}

function positiveSourceAnchors(source) {
  const lower = source.replace(/\s+/g, ' ').toLowerCase();
  const candidates = new Set(SYMPTOM_TERMS);
  for (const group of SYMPTOM_SYNONYM_GROUPS) {
    for (const alias of group) candidates.add(alias);
  }
  const anchors = new Set();
  for (const alias of candidates) {
    let index = lower.indexOf(alias);
    while (index !== -1) {
      if (
        isClinicalSymptomOccurrence(alias, lower, index) &&
        !isNegatedOccurrence(lower, index, alias.length)
      ) {
        anchors.add(alias);
        break;
      }
      index = lower.indexOf(alias, index + alias.length);
    }
  }
  return anchors;
}

function isAnchoredSymptom(term, sourceAnchors, allowedPool) {
  return symptomSynonymGroup(term).some(
    (alias) => sourceAnchors.has(alias) || allowedPool.includes(alias),
  );
}

/** 원문·허용 목록에 긍정 근거가 없고 부정·감별 문맥도 아닌 증상만 반환한다. */
export function findUnanchoredSymptoms(sourceText, outputText, allowedSymptoms = []) {
  const source = String(sourceText || '').trim();
  const output = String(outputText || '').trim();
  if (!source || !output) return [];
  const sourceAnchors = positiveSourceAnchors(source);
  const allowedPool = allowedSymptoms.join(' ').replace(/\s+/g, ' ').toLowerCase();
  const normalizedOutput = output.replace(/\s+/g, ' ').toLowerCase();
  const unanchored = [];
  for (const term of SYMPTOM_TERMS) {
    let index = normalizedOutput.indexOf(term);
    let flagged = false;
    while (index !== -1) {
      const relevant =
        isClinicalSymptomOccurrence(term, normalizedOutput, index) &&
        !isNegatedOccurrence(normalizedOutput, index, term.length);
      if (relevant) {
        const ckAnchored =
          term === 'ck 상승' &&
          /\bck\b/i.test(source) &&
          /(?:상승|증가|\d{3,})/.test(source) &&
          !/\bck\b[^.\n]{0,20}(?:없었|없음|없다|정상(?:화|범위))/.test(source);
        if (!isAnchoredSymptom(term, sourceAnchors, allowedPool) && !ckAnchored) {
          flagged = true;
          break;
        }
      }
      index = normalizedOutput.indexOf(term, index + term.length);
    }
    if (flagged) unanchored.push(term);
  }
  return unanchored;
}
