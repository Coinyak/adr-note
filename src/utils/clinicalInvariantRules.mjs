const COMPOUND_CANDIDATE_RE =
  /\b\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)+(?:\s*(?:mg|mcg|ug|µg|g|ml|iu|u|%))?\b/gi;
const SINGLE_DOSAGE_RE = /\b(\d+(?:\.\d+)?)\s*(mg|mcg|ug|µg|g|ml|iu)(?:\s*\/\s*(?:ml|l|mg|g))?\b/gi;
const DOSAGE_UNIT_SUFFIX_RE = /(?:mg|mcg|ug|µg|g|ml|iu|u|%)$/i;
const VITAL_PREFIX_RE = /(?:BP|VAS|SpO2|혈압|맥박|체온|blood\s*pressure)\s*$/i;
const FOUR_DIGIT_YEAR_RE = /^(?:19|20)\d{2}$/;
const IMPROVEMENT_PHRASE_RE = /(?:호전되었|호전되어|호전됨|정상화|소실(?:되|하))/;
const DOSE_REDUCTION_BEFORE_RE =
  /(?:용량|투여량|투여)\s*(?:을|를|가|이|의|은|는|도)?\s*$/;
const CLINICAL_DECREASE_SUBJECT_RE = /(?:ck|수치|증상|발진|부종|통증)/i;
const NUMERIC_DECREASE_BEFORE_RE = /\d+(?:\.\d+)?\s*(?:으로|로)\s*$/;
const UNKNOWN_RECOVERY_RE =
  /(?:회복\s*여부(?:를|는)?\s*확인할\s*수\s*없|회복\s*(?:여부\s*)?불명|호전\s*(?:여부\s*)?미상|회복\s*여부\s*미상)/;
const PROBABLE_CLAIM_RE = /(?:\bprobable\b|상당히\s*확실함)/i;
const PROBABLE_QUALIFIER_RE =
  /(?:probable\s*보다는|probable[^.\n]{0,16}(?:어렵|해당\s*없|아님|아니))/;
const NEGATION_AFTER_RE =
  /^\s*(?:은|는|이|가|을|를|의|도|만|과|와)?\s*(?:없었|없음|없다|없습니다|부정|배제|아닌|아니|동반되지\s*않|여부\s*확인)/;
const NEGATION_BEFORE_RE = /(?:없는|아닌|배제된)\s*$/;
const CLINICAL_GUARD_RE =
  /(?:구역감|오심[\s·,/과와및]*구역|구역[\s·,/과와및]*(?:구토|토|구역감)|구역\s*(?:이|가|을|를|은|는|도)?\s*(?:발생|나타|동반|호소|지속|완화|소실|있었|있음))/;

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
  return String(raw).replace(/\s+/g, '').toLowerCase();
}

export function stripTrailingDosageUnit(token) {
  return String(token).replace(DOSAGE_UNIT_SUFFIX_RE, '');
}

function hasDosageUnit(token) {
  return DOSAGE_UNIT_SUFFIX_RE.test(token);
}

function isDateLikeTuple(segments) {
  if (segments.some((segment) => FOUR_DIGIT_YEAR_RE.test(segment))) return true;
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
    if (!hasDosageUnit(normalized) && isDateLikeTuple(segments)) continue;
    matches.push({ raw: raw.trim(), core, index, end: index + raw.length });
  }
  return matches;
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
    if (/[.!?\n]/.test(text.slice(previous.end, current.index))) continue;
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
    token: item.core,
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
  if (IMPROVEMENT_PHRASE_RE.test(source)) return true;
  for (const match of source.matchAll(/감소(?:하|되|됨)?/g)) {
    const index = match.index ?? 0;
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

function isAnchoredSymptom(term, anchorPool) {
  return symptomSynonymGroup(term).some((alias) => anchorPool.includes(alias));
}

/** 원문·허용 목록에 근거가 없고 부정·감별 문맥도 아닌 증상만 반환한다. */
export function findUnanchoredSymptoms(sourceText, outputText, allowedSymptoms = []) {
  const source = String(sourceText || '').trim();
  const output = String(outputText || '').trim();
  if (!source || !output) return [];
  const anchorPool = [source, ...allowedSymptoms].join(' ').replace(/\s+/g, ' ').toLowerCase();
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
          anchorPool.includes('ck') &&
          /(?:상승|증가|\d{3,})/.test(anchorPool);
        if (!isAnchoredSymptom(term, anchorPool) && !ckAnchored) {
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
