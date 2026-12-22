const FAMILY_SOURCE = '가족|보호자|부인|남편|아내|아들|딸|어머니|아버지|형제|자매|배우자|친지|지인';
const FAMILY_SUBJECT_RE = new RegExp(`(?<![가-힣])(${FAMILY_SOURCE})(?:께서|이|가|은|는|도|의)(?=\\s)`, 'g');
const FAMILY_BARE_RE = new RegExp(`(?<![가-힣])(${FAMILY_SOURCE})\\s+(?:[가-힣A-Za-z]+(?:으로|로)\\s+)?$`);
/** 가족이 사건을 겪은 것이 아니라 알리거나 데려온 문맥. */
const INFORMANT_RE =
  /진술|보고|의하면|따르면|에\s*의해|신고|호소|말하|전하|알려|발견|모시|데려|데리|동반|함께|동의|요청|상담|면담|판단|권유|연락|설명|내원/;
/** 가족 주어의 서술어가 사건 전에 이미 끝난 자리('어머니가 걱정하여', '보호자가 보기에'). 뒤의 사건 주어는 알 수 없다. */
const FINISHED_PREDICATE_RE = /[가-힣](?:하여|하고|해서|해|아서|어서|여서|며|자|니|기에|후|뒤)\s/;
const ENGLISH_FAMILY_RE = /\b(?:mother|father|spouse|husband|wife|family|caregiver|guardian)\b/gi;
const ENGLISH_INFORMANT_RE = /\b(?:report\w*|stat(?:ed|es)|said|says|according|accompan\w*|brought|per|with|by)\b/i;

function lastIndexOf(text: string, pattern: RegExp): number {
  let last = -1;
  for (const match of text.matchAll(pattern)) last = match.index ?? last;
  return last;
}

/**
 * 사건 표현 앞의 주어를 보고 환자가 아닌 가족·보호자가 겪은 사건인지 판정한다.
 * 가족 단어가 절에 있다는 이유만으로 환자의 사건을 버리지 않는다.
 */
export function isFamilyExperiencer(beforeEvent: string): boolean {
  const clause = beforeEvent.split(/[,，]/).pop() ?? beforeEvent;
  const familySubject = lastIndexOf(clause, FAMILY_SUBJECT_RE);
  if (familySubject >= 0) {
    const between = clause.slice(familySubject);
    const patientAfter = between.search(/(?:환자|본인|대상자)(?:께서|이|가|은|는|도)?\s/) >= 0;
    if (!patientAfter && !INFORMANT_RE.test(between) && !FINISHED_PREDICATE_RE.test(between)) return true;
  }
  if (FAMILY_BARE_RE.test(clause)) {
    const bare = clause.search(FAMILY_BARE_RE);
    if (!INFORMANT_RE.test(clause.slice(bare)) && !/(?:을|를|은|는|도)\s+$/.test(clause.slice(0, bare))) return true;
  }
  const englishFamily = lastIndexOf(clause, ENGLISH_FAMILY_RE);
  if (englishFamily < 0) return false;
  const patientAfter = lastIndexOf(clause, /\bpatient\b/gi) > englishFamily;
  const nearby = clause.slice(Math.max(0, englishFamily - 16));
  return !patientAfter && !ENGLISH_INFORMANT_RE.test(nearby);
}
