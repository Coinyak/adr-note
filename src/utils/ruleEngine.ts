import type { AdrCase, KopsWarning, MetaField, ReportConfig } from '../types/adr';
import { classifyChatIntent } from './chatPrompt';

export function formatDateDigits(raw: string): string {
  const digits = (raw || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length > 6) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
  if (digits.length > 4) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return digits;
}

export function formatMeddraKoCode(term: string, code?: string): string {
  const t = (term || '').trim();
  const c = (code || '').trim();
  if (!c || t.includes(c)) return t;
  return `${t}(${c})`;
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
  [/Daratumumab/gi, '다라투무맙'],
  [/Bortezomib/gi, '보르테조밉'],
  [/Pyrazinamide/gi, '피라진아미드'],
  [/Isoniazid/gi, '이소니아지드'],
  [/Rifampin/gi, '리팜핀'],
  [/Ropivacaine/gi, '로피바카인'],
  [/Pethidine/gi, '페치딘'],
  [/Meperidine/gi, '메페리딘'],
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

export function rebuildCaseTexts(
  c: AdrCase,
  reportConfig: ReportConfig,
  forceEvenIfEdited = false
): AdrCase {
  const next = { ...c };
  if (next.isBlank && !next.detailTimeline) return next;

  const activeRules = (reportConfig.customRules || []).filter((r) => r.enabled).map((r) => r.text);
  const rulesText = activeRules.join(' ');
  const hideWhoWord = /who-umc/i.test(rulesText) && /(언급|빼|제외|쓰지|숨겨|생략|말라|마라|마)/.test(rulesText);
  const forcePolite = /(존댓말|정중|높임|습니다|됩니다)/.test(rulesText);
  const forceConcise = !forcePolite && /(간결체|보고체|반말|개조식)/.test(rulesText);
  const shortSummary = /(2문장|짧게|간결하게\s*요약|핵심만)/.test(rulesText);
  const hideEnglish = /영문/.test(rulesText) && /(제외|빼|말고|한글만)/.test(rulesText);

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
      const parts: string[] = [];
      if (reportConfig.evalTools.who) {
        parts.push(hideWhoWord ? `인과관계 기준상 '${ev.who}'` : `WHO-UMC '${ev.who.split(' ')[0]}'`);
      }
      if (reportConfig.evalTools.kor) parts.push(`한국형 v2.0 ${ev.kor}`);
      if (reportConfig.evalTools.naranjo) parts.push(`Naranjo ${ev.naranjo}`);
      if (parts.length) {
        segs.push(hideWhoWord ? `${parts.join(', ')}으로 평가함` : `인과성은 ${parts.join(', ')}으로 평가함`);
      }
    }
    if (reportConfig.opinionParts.severity && p.severity) segs.push(p.severity);
    if (reportConfig.opinionParts.rechallenge && p.rechallenge) segs.push(p.rechallenge);

    const usedSegs = shortSummary ? segs.slice(0, 2) : segs;
    const usePolite = forcePolite || (!forceConcise && reportConfig.ending === 'polite');
    let result = usedSegs
      .map((s) => {
        const clean = s.trim();
        const formatted = usePolite ? toPoliteSentence(clean) : clean.endsWith('.') ? clean : `${clean}.`;
        return formatted.endsWith('.') ? formatted : `${formatted}.`;
      })
      .join(' ');

    if (hideWhoWord) result = result.replace(/WHO-UMC\s*/gi, '');
    if (hideEnglish) {
      EN_TO_KO_MAP.forEach(([re, ko]) => {
        result = result.replace(re, ko);
      });
      const preservedUnits: string[] = [];
      result = result.replace(
        /\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|kg|mL|ml|dL|dl|IU|mmHg|bpm|g|L)(?:\/(?:kg|m2|dL|L|hr|day|min))?(?![A-Za-z])/g,
        (m) => {
          const token = `\uE000${preservedUnits.length}\uE001`;
          preservedUnits.push(m);
          return token;
        }
      );
      result = result
        .replace(/\((?=[^)]*[A-Za-z])[A-Za-z\s\-.,/']+\)/g, '')
        .replace(/[A-Za-z]+/g, '')
        .replace(/\uE000(\d+)\uE001/g, (_, idx) => preservedUnits[Number(idx)] ?? '')
        .replace(/\(\s*\)/g, '')
        .replace(/\s*-\s*'/g, " '");
    }
    next.opinion = result.replace(/\s{2,}/g, ' ').replace(/\s+\./g, '.').trim();
  }
  return next;
}

export function applySafeAbbrText(text: string, orig: string, safe: string): string {
  if (!text || !orig) return text;
  const escaped = orig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (orig.startsWith('.')) {
    const re = new RegExp(`(^|[^\\d.])${escaped}(?![/A-Za-z0-9])`, 'g');
    return text.replace(re, `$1${safe}`);
  }
  const startsWord = /^[A-Za-z0-9]/.test(orig);
  const endsWord = /[A-Za-z0-9]$/.test(orig);
  const prefix = startsWord ? '(?<![A-Za-z0-9.])' : '';
  const suffix = endsWord ? '(?![/A-Za-z0-9])' : '';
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
      re: /(^|[^A-Za-z0-9.])((?:\d+(?:\.\d+)?|\.\d+))\s+U(?![/A-Za-z0-9])/g,
      fn: (m) => {
        const qty = m[2];
        const normalizedQty = qty.startsWith('.') ? `0${qty}` : qty;
        addWarn(`${qty} U`, `${normalizedQty} Unit`, 'KOPS·ISMP 금지약어 "U" → "0"이나 "4"로 오인 위험');
      },
    },
    { re: /\bIU\b/g, fn: () => addWarn('IU', 'International Unit', 'KOPS·ISMP 주의약어 "IU" → "IV" 또는 "10"으로 오인 위험') },
    { re: /\bQD\b/g, fn: () => addWarn('QD', '1일 1회(매일)', 'KOPS·ISMP 금지약어 "QD" → QOD(격일)와 혼동 위험') },
    { re: /\bQOD\b/g, fn: () => addWarn('QOD', '격일(2일 1회)', 'KOPS·ISMP 금지약어 "QOD" → QD(매일)와 혼동 위험') },
    { re: /\bMSO4\b/g, fn: () => addWarn('MSO4', 'Morphine sulfate', 'KOPS·ISMP 혼동약어 "MSO4" → MgSO4와 오인 위험') },
    { re: /\bMgSO4\b/g, fn: () => addWarn('MgSO4', 'Magnesium sulfate', 'KOPS·ISMP 혼동약어 "MgSO4" → MSO4와 오인 위험') },
    {
      re: /\b(\d+)\.0\s*(mg|g|mL|mcg|µg)\b/gi,
      fn: (m) => addWarn(m[0], `${m[1]}${m[2]}`, '소수점 뒤 불필요한 영(.0) → 소수점 미인지 시 10배 과량 오인'),
    },
    {
      re: /(^|[^\d.])\.(\d+\s*(?:mg|g|mL|mcg|µg))\b/gi,
      fn: (m) => addWarn(`.${m[2]}`, `0.${m[2]}`, '선행 영 누락(.5 등) → 소수점 미인지 시 10배 과량 오인'),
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
  const labelNameM = text.match(/(?:성명|환자(?:명)?)\s*[:：]\s*([가-힣][가-힣OO○*]{1,5})/);
  const maskNameM = text.match(/([가-힣][OO○*]{2})/);
  const regM = text.match(/(\d{4}-\d{4})/);
  const ageM = text.match(/(\d{2,3})\s*세/);
  const sexM = text.match(/(남성|여성|남자|여자|성별\s*[:：]\s*(남|여)|(?<![가-힣])[남여](?![가-힣]))/);
  const deptM =
    text.match(/진료과\s*[:：]\s*([가-힣A-Za-z·]{2,20})/) ||
    text.match(
      /[-–—]\s*([가-힣]{2,8}(?:내과|외과|소아청소년과|신경과|정신건강의학과|피부과|비뇨의학과|안과|이비인후과|산부인과|재활의학과|응급의학과|가정의학과|종양내과|혈액내과|신장내과|호흡기내과|소화기내과|순환기내과|감염내과|류마티스내과))/
    );
  const dxM = text.match(/(?:주진단|진단명?)\s*[:：]\s*([^\n\r]{2,80})/);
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
