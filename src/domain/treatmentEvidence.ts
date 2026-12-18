/**
 * 진술·처방·실제 투약(시행)·기록 부재 진술을 구분한다.
 * 한 문장에 다른 약의 기록 부재가 섞여도 대상 약의 근거를 무효화하지 않는다.
 */

export interface TreatmentEvidenceSource {
  localRecord: boolean;
  statementOnly: boolean;
  negatedLocal: boolean;
  unknownTiming: boolean;
}

const DRUG_FORM_SUFFIX_RE = /(?:서방정|연질캡슐|경질캡슐|정|주|캡슐|시럽|연고|패치|산|액|주사|tab|inj|cap)$/i;

function compact(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|l|iu|units?|%)\b/gi, ' ')
    .replace(/\b(?:tab|tabs|cap|caps|inj|syr|iv|po|sc|im|er|sr|xr|cr|dr|la|forte|semi|jr)\b/gi, ' ')
    .replace(/[^0-9a-z가-힣]+/g, '');
}

/** 약물명 비교용 핵심 토큰(함량·제형·괄호 제거). */
export function evidenceDrugToken(drug: string): string {
  const withoutSalt = (drug || '').replace(/\([^)]*\)/g, ' ').trim();
  const head = withoutSalt.split(/[,\s]+/).filter(Boolean).slice(0, 2).join('');
  const base = compact(head || withoutSalt);
  if (!base) return '';
  const stripped = base.replace(DRUG_FORM_SUFFIX_RE, '');
  return stripped.length >= 2 ? stripped : base;
}

function containsDrug(clause: string, drug?: string): boolean {
  const key = evidenceDrugToken(drug || '');
  if (!key) return false;
  return compact(clause).includes(key);
}

const OTHER_DRUG_TOKEN_RE = /(?:[가-힣]{2,}(?:정|주|캡슐|시럽|연고|패치|산|액)|[A-Za-z][A-Za-z0-9-]{2,}\s*(?:tab|inj|cap|정|주))/gi;

function mentionsAnotherNamedDrug(clause: string, suspectDrug?: string): boolean {
  if (!suspectDrug) return false;
  const matches = clause.match(OTHER_DRUG_TOKEN_RE) ?? [];
  return matches.some((token) => {
    const key = evidenceDrugToken(token);
    const target = evidenceDrugToken(suspectDrug);
    return Boolean(key && target && key !== target && !key.includes(target) && !target.includes(key));
  });
}

function splitClauses(detail: string): string[] {
  const text = (detail || '').replace(/\r\n?/g, '\n').normalize('NFKC').trim();
  if (!text) return [];
  return text
    .split(/\n\s*\n|\n(?=\s*(?:[-•*]|\d+[.)]|\d{4}[-./]\d{1,2}|\[|작성과|정규\s*오더|P\]|A\]|#))/)
    .flatMap((block) => block.replace(/\n+/g, ' ').split(/(?<=[.!?。])\s+/))
    .map((clause) => clause.trim())
    .filter(Boolean);
}

const POSITIVE_LOCAL_RECORD_RES = [
  /(?:본원|병원|원내|우리\s*병원)[^.\n]{0,30}(?:투약|투여|처방|시행)?\s*(?:기록|이력|내역|로그)[^.\n]{0,24}(?:확인|있음|시행|투약됨|투여됨|처방됨)/,
  /(?:간호일지|간호기록|투약기록|MAR|시행\s*기록|병동\s*기록|EMR|전자\s*의무기록)[^.\n]{0,30}(?:투약|투여|주입|복용|시행)[^.\n]{0,12}(?:확인|기록|됨|시행)/,
  /(?:투약|투여|주입)\s*(?:시행\s*)?(?:확인|기록)[^.\n]{0,8}(?:됨|되었다|되었음)?/,
];

function isPositiveLocalRecord(clause: string): boolean {
  if (isNegativeLocalRecord(clause)) return false;
  return POSITIVE_LOCAL_RECORD_RES.some((re) => re.test(clause));
}

function isNegativeLocalRecord(clause: string): boolean {
  return /(?:본원|병원|원내|우리\s*병원)[^.\n]{0,24}(?:처방|투약|투여|기록|이력)[^.\n]{0,14}(?:없|미확인|확인되지|확인할\s*수\s*없|없음|없다)|(?:처방|투약|투여)\s*(?:기록|이력|내역)\s*(?:은|는|이|가)?\s*(?:없|없음|없다)|(?:기록|이력)\s*(?:은|는|이|가)?\s*(?:없|없다|없음)/.test(clause);
}

function isPatientStatement(clause: string): boolean {
  return /(?:환자|보호자|가족)[^.\n]{0,14}(?:진술|말씀|구두|호소)|과거\s*타병원[^.\n]{0,30}진술|(?:복용|투여|투약)[^.\n]{0,16}(?:했다고|하였다고|했다는)\s*(?:진술|말)/.test(
    clause,
  );
}

function hasUnknownTiming(clause: string): boolean {
  return /(?:발생|투여|복용|중단|종료|호전|회복|증상|발현)?\s*시(?:기|점|일)[^.\n]{0,16}(?:확인되지\s*않|확인할\s*수\s*없|불명|미상|알\s*수\s*없|모르|모름|기억)/.test(
    clause,
  );
}

function clauseTargetsSuspect(clause: string, suspectDrug?: string): boolean {
  if (!suspectDrug) return true;
  if (containsDrug(clause, suspectDrug)) return true;
  return !mentionsAnotherNamedDrug(clause, suspectDrug);
}

/** 대상 약물(또는 약물명 없는 일반 서술)에 해당하는 진술·기록 출처를 분류한다. */
export function classifyTreatmentEvidence(detail: string, suspectDrug?: string): TreatmentEvidenceSource {
  const clauses = splitClauses(detail);
  const relevant = clauses.filter((clause) => clauseTargetsSuspect(clause, suspectDrug));
  const positiveLocal = relevant.some(isPositiveLocalRecord);
  const negatedLocal = relevant.some(isNegativeLocalRecord);
  const localRecord = positiveLocal && !negatedLocal;
  const statementOnly = !localRecord && clauses.some(isPatientStatement);
  return {
    localRecord,
    statementOnly,
    negatedLocal,
    unknownTiming: clauses.some(hasUnknownTiming),
  };
}

/** 본원 투약 기록 없이 환자·보호자 진술만 있거나 대상 약의 기록 부재가 명시된 경우. */
export function hasNoLocalTreatmentRecord(detail: string, suspectDrug?: string): boolean {
  const source = classifyTreatmentEvidence(detail, suspectDrug);
  if (source.localRecord) return false;
  return source.negatedLocal || source.statementOnly;
}
