import { isKeptValue } from './kaersValues';
import type { AdrCase, KopsWarning, MetaField, PolicyMode, ReportConfig, WritingSettings } from '../types/adr';
import { classifyChatIntent } from './chatPrompt';
import { isYearlessPartialDate, parseKoreanDateValue } from './dateValidation';
import { extractWhoKey, hasExplicitRecoveryEvidence } from '../domain/evalChecklist';
import { isCompoundLabUnitAt } from '../domain/verification/numericUnits';
import { compileRules, type CompiledRuleSet } from '../domain/governance/ruleCompiler';
import { resolveToolMentionPolicy } from '../domain/governance/toolMentionPolicy';
import { maskProtectedText } from './protectedText';

export function formatDateDigits(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length > 6) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
  if (digits.length > 4) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return digits;
}

/**
 * A4 날짜 입력용 포맷터. `6월`, `2025년 6월` 같은 한글 부분 날짜는 그대로 보존하고,
 * `2월 31일`처럼 달력에 없는 완성 날짜는 직전 값을 유지해 입력을 거부한다.
 * 아직 조합 중인 `2025년 6`, `2월 3` 같은 중간 문자열은 버리지 않는다.
 */
export function formatDateInputValue(raw: string, previous = ''): string {
  const original = raw ?? '';
  const trimmed = original.trim();
  if (!trimmed) return '';
  const fullKorean = /^\d{4}\s*년\s*\d{1,2}\s*월(?:\s*(?:초|중순|말|\d{1,2}\s*일))?$/.test(trimmed);
  const yearlessKorean = /^\d{1,2}\s*월(?:\s*(?:초|중순|말|\d{1,2}\s*일))?$/.test(trimmed);
  if (fullKorean || yearlessKorean) {
    return parseKoreanDateValue(trimmed) || isYearlessPartialDate(trimmed) ? trimmed : previous;
  }
  if (/[년월일가-힣]/.test(trimmed)) {
    // IME 조합 중 글자(`6월 3이` 등)를 버리지 않도록 숫자 시작 날짜 조합 문자열은 유지한다.
    return /^\d[\d\s가-힣]*$/.test(trimmed) ? trimmed : previous;
  }
  const mdPartial = trimmed.match(/^(\d{1,2})[./-](\d{0,2})$/);
  if (mdPartial) {
    const month = Number(mdPartial[1]);
    if (month < 1 || month > 12) return previous;
    if (!mdPartial[2] || mdPartial[2] === '0') return trimmed;
    return isYearlessPartialDate(trimmed) ? trimmed : previous;
  }
  return formatDateDigits(original);
}

export function formatMeddraKoCode(term: string, code?: string): string {
  const t = (term || '').trim();
  const c = (code || '').trim();
  if (!c) return t;
  const codeMatch = c.match(/^(.+?)\s*\((\d{8})\)$/);
  if (codeMatch) {
    const [, innerTerm, digits] = codeMatch;
    if (t.includes(digits)) return t;
    if (!t || t === innerTerm.trim()) return `${innerTerm.trim()}(${digits})`;
    return `${t} · ${innerTerm.trim()}(${digits})`;
  }
  if (t.includes(c)) return t;
  return t ? `${t}(${c})` : c;
}

export function toPoliteSentence(s: string): string {
  const t = String(s || '').trim().replace(/\.$/, '');
  return t
    .replace(/임$/, '입니다.')
    .replace(/함$/, '합니다.')
    .replace(/됨$/, '됩니다.')
    .replace(/음$/, '습니다.');
}

const EN_TO_KO_MAP: Array<[RegExp, string]> = [
  [/약학정보원\s*\(KPIC\)/gi, '약학정보원'],
  [/FDA\s*DailyMed/gi, '미국 식약처 허가사항'],
  [/NIH\s*LiverTox/gi, '미국 간독성 데이터베이스'],
  [/\bIRR\b/g, '주입관련반응'],
  [/\bKPIC\b/g, '약학정보원'],
  [/\bEMR\b/g, '전자의무기록'],
  [/\bCTCAE\b/g, '표준 중증도'],
  [/Probable\s*\(상당히 확실함\)/gi, '상당히 확실함'],
  [/\bProbable\b/gi, '상당히 확실함'],
  [/\bCertain\b/gi, '확실함'],
  [/\bPossible\b/gi, '가능함'],
  [/\bNaranjo\b/gi, '나란조'],
  [/\bALT\b/g, '간수치'],
  [/\bULN\b/g, '정상상한'],
];

export interface LocalOpinionRuleOptions {
  caseRules?: readonly string[];
  writingSettings?: WritingSettings;
  policy?: PolicyMode;
  compiled?: CompiledRuleSet;
}

interface RuleFlags {
  hideWhoWord: boolean;
  hideEnglish: boolean;
  usePolite: boolean;
}

function collectProtectedDrugTerms(c: AdrCase): string[] {
  const terms = [
    c.suspectedDrug,
    ...c.suspectRows.map((row) => row.drug),
    ...c.concomRows.map((row) => row.drug),
    ...c.adrRows.map((row) => row.term),
  ].filter(Boolean);
  return terms;
}

function getRuleFlags(reportConfig: ReportConfig, opts?: LocalOpinionRuleOptions): RuleFlags {
  const compiled = opts?.compiled ?? compileRules({
    reportConfig,
    caseRules: opts?.caseRules ?? [],
    policy: opts?.policy ?? 'clinical',
    writingSettings: opts?.writingSettings,
    requestScope: 'review',
  });
  const activeRules = compiled.applied
    .filter((rule) => rule.scope !== 'tier1_safety' && rule.scope !== 'tier1_guideline')
    .map((rule) => rule.text);
  const rulesText = activeRules.join(' ');
  const toneSlot = compiled.slots.find((slot) => slot.slot === 'toneEnding');
  const usesUserTone = Boolean(toneSlot && toneSlot.source !== 'fallback');
  const hideWhoWord = resolveToolMentionPolicy(compiled).who === 'suppress';
  const hideEnglish = /영문/.test(rulesText) && /(제외|빼|말고|한글만)/.test(rulesText);
  const usePolite = usesUserTone
    ? toneSlot!.value.includes('존댓말')
    : reportConfig.ending === 'polite';
  return { hideWhoWord, hideEnglish, usePolite };
}

function formatOpinionParagraph(segs: string[], flags: RuleFlags, protectedTerms: readonly string[] = []): string {
  let result = segs
    .map((s) => {
      const clean = s.trim();
      const formatted = flags.usePolite ? toPoliteSentence(clean) : clean.endsWith('.') ? clean : `${clean}.`;
      return formatted.endsWith('.') ? formatted : `${formatted}.`;
    })
    .join(' ');

  if (flags.hideWhoWord) result = result.replace(/WHO-UMC\s*/gi, '');
  if (flags.hideEnglish) {
    const { masked, store, restore } = maskProtectedText(result, protectedTerms);
    let converted = masked;
    EN_TO_KO_MAP.forEach(([re, ko]) => {
      converted = converted.replace(re, ko);
    });
    // 일반 영문 약어는 한글로 바꾸되 대문자로 시작하는 고유명사(의약품명·제품명·출처명)는 보존한다.
    converted = converted.replace(
      /\b[A-Z][a-z][a-zA-Z-]{2,}(?:\s+[A-Z][a-z][a-zA-Z-]{2,})?/g,
      (match) => store(match),
    );
    converted = converted
      .replace(/\((?=[^)]*[A-Za-z])[A-Za-z\s\-.,/']+\)/g, '')
      .replace(/[A-Za-z]+/g, '')
      .replace(/\(\s*\)/g, '')
      .replace(/\s*-\s*'/g, " '");
    result = restore(converted);
  }
  return result.replace(/\s{2,}/g, ' ').replace(/\s+\./g, '.').trim();
}

function buildCausalitySentence(
  evalSummary: AdrCase['evalSummary'],
  reportConfig: ReportConfig,
  hideWhoWord: boolean,
  hasLeadingContext: boolean
): string {
  const whoKey = extractWhoKey(evalSummary.who);
  const anyCausalityTool =
    reportConfig.evalTools.who || reportConfig.evalTools.kor || reportConfig.evalTools.naranjo;
  if (
    anyCausalityTool &&
    whoKey === 'Unassessable' &&
    (!evalSummary.kor || evalSummary.kor.includes('평가불가')) &&
    (!evalSummary.naranjo || evalSummary.naranjo.includes('평가불가'))
  ) {
    return hideWhoWord
      ? `${hasLeadingContext ? '이를 종합하면 ' : ''}핵심 투약·경과 정보 부족으로 평가불가(Unassessable)로 판단함`
      : `${hasLeadingContext ? '이를 종합해 ' : ''}핵심 투약·경과 정보 부족으로 인과성은 평가불가(Unassessable)로 판단함`;
  }
  const parts: string[] = [];
  if (reportConfig.evalTools.who && evalSummary.who && evalSummary.who !== '미평가') {
    parts.push(hideWhoWord ? `인과관계 기준상 '${evalSummary.who}'` : `WHO-UMC '${evalSummary.who.split(' ')[0]}'`);
  }
  if (reportConfig.evalTools.kor && evalSummary.kor && evalSummary.kor !== '미평가') {
    parts.push(`한국형 v2.0 ${evalSummary.kor}`);
  }
  if (reportConfig.evalTools.naranjo && evalSummary.naranjo && evalSummary.naranjo !== '미평가') {
    parts.push(`Naranjo ${evalSummary.naranjo}`);
  }
  if (!parts.length) return '';
  const prefix = hasLeadingContext ? '이를 종합해 인과성은 ' : '인과성은 ';
  return hideWhoWord
    ? `${hasLeadingContext ? '이를 종합하면 ' : ''}${parts.join(', ')}으로 평가함`
    : `${prefix}${parts.join(', ')}으로 평가함`;
}

/** Builds a cohesive natural Korean clinical narrative paragraph (줄글) for rule-only reviews. */
export function buildLocalProseOpinion(c: AdrCase, reportConfig: ReportConfig, ruleOptions?: LocalOpinionRuleOptions): string {
  const flags = getRuleFlags(reportConfig, ruleOptions);
  const suspectNames = c.suspectRows.map((r) => r.drug.trim()).filter(Boolean);
  if (suspectNames.length === 0 && c.suspectedDrug.trim()) {
    suspectNames.push(c.suspectedDrug.trim());
  }
  const reactionNames = c.adrRows.map((r) => r.term.trim()).filter(Boolean);
  const concomNames = c.concomRows.map((r) => r.drug.trim()).filter(Boolean);
  const ev = c.evalSummary;
  const segs: string[] = [];

  if (reportConfig.opinionParts.clinical && (suspectNames.length > 0 || reactionNames.length > 0)) {
    const suspectText = suspectNames.length > 0 ? suspectNames.join(', ') : '의심의약품';
    const reactionText = reactionNames.length > 0 ? reactionNames.join('·') : '이상반응';
    const outcomes = c.adrRows.map((r) => r.outcome.trim()).filter((o) => o && !isKeptValue('outcome', o));
    const hasStopped = c.suspectRows.some((r) => !isKeptValue('action', r.action) && r.action.includes('투여중지'));
    // 표의 결과 칸이 비어 있어도 본문에 해소·회복 경과가 있으면 "정보 부족"으로 서술하지 않는다.
    const detailShowsRecovery = hasExplicitRecoveryEvidence(c.detail);
    const allRecovered = outcomes.length > 0 && outcomes.every((o) => o === '회복됨');
    const anyImproving =
      outcomes.some((o) => o === '회복됨' || o === '회복중') || (outcomes.length === 0 && detailShowsRecovery);
    if (allRecovered) {
      segs.push(
        `${suspectText} 투여 후 ${reactionText} 증상이 발현한 사례로, ${hasStopped ? '투여 중지 및 처치 후 ' : ''}회복된 경과를 보여 시간적 선후관계가 타당함`
      );
    } else if (anyImproving) {
      segs.push(
        `${suspectText} 투여 후 ${reactionText} 증상이 발현하였고 이후 호전 경과가 확인되어 시간적 선후관계가 타당함`
      );
    } else if (extractWhoKey(ev.who) === 'Unassessable') {
      segs.push(
        `${suspectText} 투여 후 ${reactionText}이 보고되었으나 투약 시점·중단 후 경과 등 핵심 정보가 부족하여 시간적 선후관계를 확인하기 어려움`
      );
    } else {
      segs.push(
        `${suspectText} 투여 후 ${reactionText} 증상이 발현한 사례로 투약 경과상 시간적 선후관계가 확인됨`
      );
    }
  }

  if (reportConfig.opinionParts.concomDiff) {
    if (concomNames.length > 0) {
      segs.push(`함께 투여된 ${concomNames.join(', ')} 및 기저 질환 등 대체 원인에 대한 감별 고려가 필요함`);
    } else if (reactionNames.length > 0) {
      segs.push('기저 질환이나 병발 요인 등 비약물성 대체 원인의 기여 여부도 함께 감별할 필요가 있음');
    }
  }

  if (reportConfig.opinionParts.causality) {
    const causalitySentence = buildCausalitySentence(ev, reportConfig, flags.hideWhoWord, segs.length > 0);
    if (causalitySentence) segs.push(causalitySentence);
  }

  if (reportConfig.opinionParts.severity && reportConfig.evalTools?.ctcae !== false && ev.ctcae && ev.ctcae !== '미평가') {
    segs.push(`중증도 및 중대성은 ${ev.ctcae} 기준으로 판단함`);
  }

  if (reportConfig.opinionParts.rechallenge && ev.emrBox && ev.emrBox.trim() && ev.emrBox.trim() !== '-') {
    segs.push(`추후 안전 관리를 위해 ${ev.emrBox.trim()} 권고됨`);
  }

  return formatOpinionParagraph(segs, flags, collectProtectedDrugTerms(c));
}

export function rebuildCaseTexts(
  c: AdrCase,
  reportConfig: ReportConfig,
  forceEvenIfEdited = false
): AdrCase {
  const next = { ...c };
  if (next.isBlank && !next.detailTimeline) return next;

  const flags = getRuleFlags(reportConfig);

  if (!next.customDetailEdited || forceEvenIfEdited) {
    if (next.detailTimeline && next.detailProse) {
      next.detail =
        reportConfig.detailStyle === 'timeline'
          ? next.detailTimeline(reportConfig.showRegNo)
          : next.detailProse(reportConfig.showRegNo);
    }
  }

  if ((!next.customOpinionEdited || forceEvenIfEdited) && next.opinionPartsText) {
    const p = next.opinionPartsText;
    const ev = next.evalSummary;
    const segs: string[] = [];
    if (reportConfig.opinionParts.clinical && p.clinical) segs.push(p.clinical);
    if (reportConfig.opinionParts.concomDiff && p.concomDiff) segs.push(p.concomDiff);
    if (reportConfig.opinionParts.literature && p.literature) segs.push(p.literature);
    if (reportConfig.opinionParts.causality) {
      const causalitySentence = buildCausalitySentence(ev, reportConfig, flags.hideWhoWord, segs.length > 0);
      if (causalitySentence) segs.push(causalitySentence);
    }
    if (reportConfig.opinionParts.severity && reportConfig.evalTools?.ctcae !== false && p.severity) segs.push(p.severity);
    if (reportConfig.opinionParts.rechallenge && p.rechallenge) segs.push(p.rechallenge);

    next.opinion = formatOpinionParagraph(segs, flags, collectProtectedDrugTerms(c));
  }
  return next;
}

export function applySafeAbbrText(text: string, orig: string, safe: string): string {
  if (!text || !orig) return text;
  const escaped = orig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (orig.startsWith('.')) {
    if (/[Uu]$/.test(orig)) {
      const re = new RegExp(`(?<![A-Za-z0-9.])${escaped}(?![/A-Za-z0-9])`, 'g');
      return text.replace(re, safe);
    }
    const leadingUnitMatch = orig.match(/^\.\d+\s*(mg|g|mL|mcg|µg)$/i);
    const re = new RegExp(`(^|[^\\d.])${escaped}(?![/A-Za-z0-9])`, 'g');
    if (!leadingUnitMatch) return text.replace(re, `$1${safe}`);
    const unitLen = leadingUnitMatch[1].length;
    return text.replace(re, (match, prefix: string, offset: number) =>
      isCompoundLabUnitAt(text, offset + match.length - unitLen) ? match : `${prefix}${safe}`,
    );
  }
  if (/^q\.?(?:o\.?)?d\.?$/i.test(orig)) {
    const suffix = orig.endsWith('.') ? '(?![A-Za-z0-9])' : '(?![A-Za-z0-9.])';
    const re = new RegExp(`(?<![A-Za-z0-9.])${escaped}${suffix}`, 'g');
    return text.replace(re, safe);
  }
  const trailingZeroMatch = orig.match(/^\d+\.0\s*(mg|g|mL|mcg|µg)$/i);
  if (trailingZeroMatch) {
    const unitLen = trailingZeroMatch[1].length;
    const re = new RegExp(`(?<![A-Za-z0-9.])${escaped}(?![/A-Za-z0-9])`, 'g');
    return text.replace(re, (match, offset: number) =>
      isCompoundLabUnitAt(text, offset + match.length - unitLen) ? match : safe,
    );
  }
  const startsWord = /^[A-Za-z0-9]/.test(orig);
  const endsWord = /[A-Za-z0-9]$/.test(orig);
  const prefix = startsWord ? '(?<![A-Za-z0-9.])' : '';
  const suffix = endsWord ? '(?![/A-Za-z0-9])' : orig.endsWith('.') ? '(?![A-Za-z0-9])' : '';
  const re = new RegExp(`${prefix}${escaped}${suffix}`, 'g');
  return text.replace(re, safe);
}

export function detectForbiddenAbbrsLocal(text: string): KopsWarning[] {
  if (!text.trim()) return [];
  const warns: KopsWarning[] = [];
  const addWarn = (orig: string, safe: string, reason: string) => {
    if (!warns.some((w) => w.orig === orig)) warns.push({ orig, safe, reason });
  };
  const rules: Array<{ re: RegExp; fn: (m: RegExpExecArray) => void }> = [
    {
      re: /(?<![A-Za-z0-9.])((?:\d+(?:\.\d+)?|\.\d+))\s*[Uu](?![/A-Za-z0-9])/g,
      fn: (m) => {
        const qty = m[1];
        const normalizedQty = qty.startsWith('.') ? `0${qty}` : qty;
        addWarn(m[0], `${normalizedQty} Unit`, 'KOPS·ISMP 금지약어 "U" → "0"이나 "4"로 오인 위험');
      },
    },
    { re: /\bIU\b/g, fn: () => addWarn('IU', 'International Unit', 'KOPS·ISMP 주의약어 "IU" → "IV" 또는 "10"으로 오인 위험') },
    {
      re: /(?<![A-Za-z0-9.])q\.?d(?:\.(?![A-Za-z0-9])|(?![A-Za-z0-9.]))/gi,
      fn: (m) => addWarn(m[0], '1일 1회(매일)', 'KOPS·ISMP 금지약어 "QD" → QOD(격일)와 혼동 위험'),
    },
    {
      re: /(?<![A-Za-z0-9.])q\.?o\.?d(?:\.(?![A-Za-z0-9])|(?![A-Za-z0-9.]))/gi,
      fn: (m) => addWarn(m[0], '격일(2일 1회)', 'KOPS·ISMP 금지약어 "QOD" → QD(매일)와 혼동 위험'),
    },
    { re: /\bMSO4\b/g, fn: () => addWarn('MSO4', 'Morphine sulfate', 'KOPS·ISMP 혼동약어 "MSO4" → MgSO4와 오인 위험') },
    { re: /\bMgSO4\b/g, fn: () => addWarn('MgSO4', 'Magnesium sulfate', 'KOPS·ISMP 혼동약어 "MgSO4" → MSO4와 오인 위험') },
    {
      re: /\b(\d+)\.0\s*(mg|g|mL|mcg|µg)\b/gi,
      fn: (m) => {
        const unitStart = m.index + m[0].length - m[2].length;
        if (isCompoundLabUnitAt(text, unitStart)) return;
        addWarn(m[0], `${m[1]}${m[2]}`, '소수점 뒤 불필요한 영(.0) → 소수점 미인지 시 10배 과량 오인');
      },
    },
    {
      re: /(^|[^\d.])\.(\d+\s*(mg|g|mL|mcg|µg))\b/gi,
      fn: (m) => {
        const unitStart = m.index + m[0].length - m[3].length;
        if (isCompoundLabUnitAt(text, unitStart)) return;
        addWarn(`.${m[2]}`, `0.${m[2]}`, '선행 영 누락(.5 등) → 소수점 미인지 시 10배 과량 오인');
      },
    },
  ];
  rules.forEach((r) => {
    let m: RegExpExecArray | null;
    while ((m = r.re.exec(text)) !== null) r.fn(m);
  });
  return warns;
}

export function parsePatientMetaFromText(text: string, existing: MetaField[]): MetaField[] {
  const next = existing.map((m) => ({ ...m }));
  const upsert = (k: string, v: string) => {
    const clean = v.trim();
    if (!clean) return;
    const f = next.find((x) => x.k === k);
    if (f) f.v = clean;
    else next.push({ k, v: clean });
  };
  const labelNameM = text.match(/(?:성명|환자(?:명)?)\s*[:：]\s*([가-힣][가-힣O○*]{1,5})/);
  const maskNameM = text.match(/([가-힣][O○*]{2})/);
  const regM = text.match(/(\d{4}-\d{4})/);
  const ageM =
    text.match(/(\d{2,3})\s*세/) ||
    text.match(/(?:남성|여성|남자|여자)\s*[/\s]\s*(\d{1,3})(?=\s|$|[,.)])/) ||
    text.match(/(?:^|[\s,(])(?:M|F|남|여)\s*\/\s*(\d{1,3})(?=\s|$|[,.)])/) ||
    text.match(/(?:^|[\s,(])(\d{1,3})\s*\/\s*(?:M|F|남|여)(?=\s|$|[,.)])/);
  const sexM = text.match(/(남성|여성|남자|여자|성별\s*[:：]\s*(남|여)|(?<![가-힣])[남여](?![가-힣]))/);
  const deptM =
    text.match(/(?:진료과|작성과|담당과)\s*[:：]\s*([가-힣A-Za-z·]{2,20})/) ||
    text.match(
      /[-–—]\s*([가-힣]{2,8}(?:내과|외과|소아청소년과|신경과|정신건강의학과|피부과|비뇨의학과|안과|이비인후과|산부인과|재활의학과|응급의학과|가정의학과|종양내과|혈액내과|신장내과|호흡기내과|소화기내과|순환기내과|감염내과|류마티스내과))/
    );
  const dxM =
    text.match(/(?:주진단|진단명?)\s*[:：]\s*([^\n\r]{2,80})/) ||
    text.match(/\bA\]\s*\r?\n\s*#\.?\s*([^\n\r]{2,80})/);
  const weights = Array.from(text.matchAll(/(?:체중|몸무게|weight)\s*[:：]?\s*(\d{1,3}(?:\.\d+)?)\s*kg/gi), (match) => `${Number(match[1])} kg`);
  const distinctWeights = Array.from(new Set(weights));
  const dateM =
    text.match(/(\d{4}년\s*\d{1,2}월\s*\d{1,2}일)/) ||
    text.match(/(\d{4}-\d{2}-\d{2})[^\n\r]{0,20}(?:발생|발현)/) ||
    text.match(/(?:발생|발현|내원)[^\n\r]{0,12}(\d{4}-\d{2}-\d{2})/);

  const patientName = labelNameM?.[1] || maskNameM?.[1];
  if (patientName) upsert('성명', patientName);
  if (regM) upsert('등록번호', regM[1]);
  if (ageM || sexM) {
    const rawSex = sexM ? sexM[2] || sexM[1] : '';
    const s = rawSex ? (rawSex.startsWith('여') ? '여' : '남') : '';
    const a = ageM ? `${ageM[1]}세` : '';
    const val = [s, a].filter(Boolean).join('/');
    if (val) upsert('성별/연령', val);
  }
  if (deptM?.[1]) upsert('진료과', deptM[1]);
  if (dxM?.[1]) upsert('주진단', dxM[1]);
  if (distinctWeights.length === 1 && !next.some((field) => field.k === '체중' && field.v.trim())) upsert('체중', distinctWeights[0]);
  if (dateM?.[1]) upsert('증상발현일', dateM[1]);
  return next;
}

export function isClinicalWorkRequest(text: string, attachments: string[]): boolean {
  return classifyChatIntent(text, attachments) !== 'casual';
}
