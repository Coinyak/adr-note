import type { EmrAdminStatus, EmrEntity, EmrPolarity, EmrRiskSignal, EmrSpan, EmrSpanAnnotation, EmrSpanPool, EmrTemporality } from '../../types/emrIndex';
import { RE_DATE_ALL, RE_TIME, normalizeDate } from './segmenter';

function hasAny(text: string, needles: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return needles.some((needle) => lower.includes(needle.toLowerCase()));
}

function classifyPolarity(text: string): EmrPolarity {
  if (/\br\/o\b|rule out/i.test(text) || text.includes('의심')) return 'conditional';
  if (hasAny(text, ['가능성', '미상', '불명', '확인 필요', 'unknown']) || text.includes('?')) return 'uncertain';
  // 일반 불릿 줄("- 전신 발진 발생")은 부정이 아니다. 실제 음성 소견 표현만 negated로 본다.
  if (hasAny(text, ['(-)', '부인', '배제', '없음', '없다', '없었', 'denies', 'denied', 'negative', 'no '])) {
    return 'negated';
  }
  if (
    /(?:발생|발현|나타나|관찰|확인|보이|지속|동반|호소|있)[^.\n]{0,10}(?:하지|되지|지)\s*않/.test(text)
    || /없이\s*(?:발생|발현|나타|지속|관찰|동반)/.test(text)
  ) {
    return 'negated';
  }
  return 'affirmed';
}

function classifyTemporality(text: string, span: EmrSpan, referenceDate?: string): EmrTemporality {
  if (hasAny(text, ['검사희망일', '예약일', '시행 예정', '예정 오더', 'scheduled', 'planned', 'future order'])) {
    return 'scheduled_future';
  }
  if (referenceDate) {
    const normalizedRef = normalizeDate(referenceDate);
    for (const match of text.matchAll(RE_DATE_ALL)) {
      const candidate = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
      if (candidate > normalizedRef && hasAny(text, ['예정', '희망', 'plan', 'order', '처방'])) {
        return 'scheduled_future';
      }
    }
  }
  // "이전 방문 대비 악화" 같은 현재 경과는 과거력이 아니다. 과거력 맥락일 때만 historical로 본다.
  if (hasAny(text, ['과거력', '기왕력', '이전 복용력', '과거에', 'phx', 's/p', 'past history', 'history of', 'prior history'])
    || span.sectionKind === 'past_history') return 'historical';
  return text.trim() ? 'current' : 'unknown';
}

function classifyAdminStatus(text: string, span: EmrSpan): EmrAdminStatus {
  if (hasAny(text, ['hold', '보류', 'held'])) return 'held';
  if (text.includes('->') && hasAny(text, ['전환', '교체', 'switch', '변경'])) return 'switched';
  if (hasAny(text, ['dc', '중단', 'discontinued']) && !hasAny(text, ['중단 후', 'after stop'])) return 'discontinued';
  const trailingX = text.split(/\r?\n/).some((line) =>
    /(?:^|\s)(?:[A-Za-z가-힣0-9() .-]{2,})?\s+[xX]\s*(?:$|[,;/])/.test(line.trim()));
  if (hasAny(text, ['미투약', '복용 거부', '투약 거부', '누락', 'not administered', 'missed dose', 'refused']) || trailingX) {
    return 'not_administered';
  }
  const trimmed = text.trim();
  if (span.sectionKind === 'order' || span.docType === 'order'
    || trimmed.startsWith('정규 오더') || trimmed.startsWith('추가 오더')) return 'ordered_only';
  const hasClock = RE_TIME.test(trimmed);
  if (hasClock && (hasAny(text, ['투여', '복용', 'admin', 'given', 'po', 'iv', 'sc'])
    || span.docType === 'nursing_mar' || span.sectionKind === 'mar')) return 'administered';
  if (text.toLowerCase().includes('mar') && hasAny(text, ['투여', '복용', 'admin'])) return 'administered';
  return 'unknown';
}

function extractEntities(text: string): EmrEntity[] {
  const entities: EmrEntity[] = [];
  const seen = new Set<string>();
  const push = (kind: EmrEntity['kind'], value: string, extra?: string) => {
    const key = `${kind}:${value}`;
    if (!value.trim() || seen.has(key)) return;
    seen.add(key);
    entities.push({ kind, text: value, ...(extra ? { value: extra, normalized: extra.toLowerCase() } : {}) });
  };
  for (const m of text.matchAll(/([가-힣A-Za-z][가-힣A-Za-z0-9-]{1,}(?:정|주사?|캡슐|시럽|연고|패치|tab|cap|inj))\b/gi)) {
    push('drug', m[1]);
  }
  for (const m of text.matchAll(/\b(AST|ALT|ALP|GGT|CK|CPK|ANC|WBC|PLT|Hgb?|SCr|Cr|LDL|CRP|INR|T\.?Bil)\b\s*[:=]?\s*[<≤>≥]?\s*(\d+(?:\.\d+)?)/gi)) {
    push('lab', `${m[1]} ${m[2]}`, m[2]);
  }
  for (const m of text.matchAll(/(?:BP|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi)) {
    push('vital', `BP ${m[1]}/${m[2]}`, `${m[1]}/${m[2]}`);
  }
  for (const m of text.matchAll(/(?:HR|PR|맥박|심박수)\s*[:=]?\s*(\d{2,3})/gi)) push('vital', `HR ${m[1]}`, m[1]);
  for (const m of text.matchAll(/(?:BT|체온)\s*[:=]?\s*(3\d(?:\.\d)?|4[0-2](?:\.\d)?)/gi)) push('vital', `BT ${m[1]}`, m[1]);
  for (const m of text.matchAll(/(?:SpO2|산소포화도)\s*[:=]?\s*(\d{2,3})/gi)) push('vital', `SpO2 ${m[1]}`, m[1]);
  for (const m of text.matchAll(RE_DATE_ALL)) {
    push('date', `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  }
  return entities;
}

function abnormalLab(text: string): boolean {
  const thresholds: Record<string, (value: number)=>boolean> = {
    AST: (v) => v > 40, ALT: (v) => v > 40, ALP: (v) => v > 120, GGT: (v) => v > 60,
    CK: (v) => v > 300, CPK: (v) => v > 300, ANC: (v) => v < 1500,
    WBC: (v) => v < 3000 || v > 12000, PLT: (v) => v < 150000 || v > 450000,
    HB: (v) => v < 12, HGB: (v) => v < 12, CR: (v) => v > 1.3, SCR: (v) => v > 1.3,
    LDL: (v) => v > 130, CRP: (v) => v > 3, INR: (v) => v > 1.1, 'T.BIL': (v) => v > 1.2, TBIL: (v) => v > 1.2,
  };
  for (const m of text.matchAll(/\b(AST|ALT|ALP|GGT|CK|CPK|ANC|WBC|PLT|Hgb?|SCr|Cr|LDL|CRP|INR|T\.?Bil)\b\s*[:=]?\s*[<≤>≥]?\s*(\d+(?:\.\d+)?)/gi)) {
    const check = thresholds[m[1].toUpperCase()];
    if (check && check(Number(m[2]))) return true;
  }
  return false;
}

function abnormalVital(text: string): boolean {
  for (const m of text.matchAll(/(?:BP|혈압)\s*[:=]?\s*(\d{2,3})\s*\/\s*(\d{2,3})/gi)) {
    const sys = Number(m[1]);
    const dia = Number(m[2]);
    if (sys < 90 || sys > 180 || dia < 60 || dia > 120) return true;
  }
  for (const m of text.matchAll(/(?:HR|PR|맥박|심박수)\s*[:=]?\s*(\d{2,3})/gi)) {
    const hr = Number(m[1]);
    if (hr < 50 || hr > 120) return true;
  }
  for (const m of text.matchAll(/(?:BT|체온)\s*[:=]?\s*(3\d(?:\.\d)?|4[0-2](?:\.\d)?)/gi)) {
    const bt = Number(m[1]);
    if (bt >= 38 || bt < 35) return true;
  }
  for (const m of text.matchAll(/(?:SpO2|산소포화도)\s*[:=]?\s*(\d{2,3})/gi)) {
    if (Number(m[1]) < 94) return true;
  }
  return false;
}

function riskSignalsForSpan(
  text: string,
  span: EmrSpan,
  primaryDept: string | undefined,
  entities: EmrEntity[],
): EmrRiskSignal[] {
  const lower = text.toLowerCase();
  const signals: EmrRiskSignal[] = [];
  const push = (signal: EmrRiskSignal) => { if (!signals.includes(signal)) signals.push(signal); };
  const hasDrug = entities.some((entity) => entity.kind === 'drug') || hasAny(lower, ['mg', '정', '주사', '캡슐', 'tab']);
  const otherDept = hasDrug && (
    hasAny(lower, ['타과', '협진 처방', '협진처방']) ||
    Boolean(primaryDept && span.dept && primaryDept.trim() && span.dept.trim()
      && !span.dept.includes(primaryDept.trim()) && !primaryDept.includes(span.dept.trim()))
  );
  if (otherDept) push('other_dept_rx');
  if (hasAny(lower, ['알레르기', '아나필락시스', 'allergy', 'anaphyla'])) push('allergy_hx');
  if (abnormalLab(text)) push('abnormal_lab');
  if (abnormalVital(text)) push('abnormal_vital');
  const saeText = lower.replace(/비중대/g, ' ');
  if (hasAny(saeText, ['사망', '생명 위협', '생명위협', '입원', '재입원', '중환자실', 'icu', '영구적 장애', '선천성 기형', '중대한 이상사례', 'fatal', 'death', 'life-threatening'])
    && !/(?:사망|입원|중대|장애|기형|icu|중환자실)[^.\n]{0,8}(?:없음|없다|부인|아님)/.test(saeText)) {
    push('sae_cue');
  }
  const admin = classifyAdminStatus(text, span);
  if ((admin === 'held' || admin === 'not_administered') && (hasDrug || lower.includes('mar'))) {
    push('mar_conflict');
  }
  return signals;
}

export function tagEmrSpan(
  span: EmrSpan,
  primaryDept?: string,
  referenceDate?: string,
): EmrSpanAnnotation {
  const text = span.rawExcerpt.trim();
  const entities = extractEntities(text);
  return {
    sourceId: span.sourceId,
    spanId: span.spanId,
    polarity: classifyPolarity(text),
    temporality: classifyTemporality(text, span, referenceDate),
    adminStatus: classifyAdminStatus(text, span),
    experiencer: hasAny(text, ['가족', '보호자', '부인', '남편', '아들', '딸', 'mother', 'father', 'family']) ? 'family' : 'patient',
    entities,
    riskSignals: riskSignalsForSpan(text, span, primaryDept, entities),
  };
}

export interface ClauseContextInput {
  rawExcerpt: string;
  sectionKind?: string;
  docType?: string;
}

interface TextRange {
  start: number;
  end: number;
  text: string;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findQuoteMatch(text: string, quote: string): { index: number; length: number } | null {
  const clean = (quote || '').trim();
  if (!clean) return null;
  const direct = text.indexOf(clean);
  if (direct >= 0) return { index: direct, length: clean.length };
  const tokens = clean.split(/\s+/).filter(Boolean).map(escapeRegex);
  if (tokens.length === 0) return null;
  const match = new RegExp(tokens.join('\\s+'), 'i').exec(text);
  return match ? { index: match.index ?? 0, length: match[0].length } : null;
}

/** 줄바꿈과 문장 종결 부호(소수점 제외)를 경계로 삼는다. */
function textSentences(text: string): TextRange[] {
  const out: TextRange[] = [];
  let start = 0;
  for (const match of text.matchAll(/[\r\n]+|[.!?。](?!\d)/g)) {
    const end = match.index ?? 0;
    if (end > start) out.push({ start, end, text: text.slice(start, end) });
    start = (match.index ?? 0) + match[0].length;
  }
  if (start < text.length) out.push({ start, end: text.length, text: text.slice(start) });
  return out;
}

function clauseRanges(sentence: string, base: number): TextRange[] {
  const out: TextRange[] = [];
  let start = 0;
  for (const match of sentence.matchAll(/[，,;；]+/g)) {
    const end = match.index ?? 0;
    if (end > start) out.push({ start: base + start, end: base + end, text: sentence.slice(start, end) });
    start = (match.index ?? 0) + match[0].length;
  }
  if (start < sentence.length) out.push({ start: base + start, end: base + sentence.length, text: sentence.slice(start) });
  return out;
}

const POSITIVE_ASSERTION_RE =
  /(?:발생|발현|있었|있음|호소|지속|악화|시작|확인|동반|나타|관찰|보고|양성|증가|상승|투여|복용|투약|시행|뚜렷|경미|심함|약함|호전|회복|소실|완화|정상화|없음|없다|없었|부인|배제|보류|보류됨|중단|중지|감량|예정|계획|오더|discontinu\w*|stop(?:ped)?|held|administered|given|improved|resolved|negative|denied)/i;
const PREDICATE_ENDING_RE =
  /(?:[가-힣](?:다|함|음|됨|임|였다|었다|한다|된다|있다|없다|아니다|니다)|(?:ing|ed))(?=\s*(?:[.,;!?。]|$))/i;
const EXCLUDED_ADMIN = new Set(['not_administered', 'held', 'ordered_only', 'scheduled_future']);

function isBareListClause(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  return !POSITIVE_ASSERTION_RE.test(trimmed) && !PREDICATE_ENDING_RE.test(trimmed);
}

/**
 * 인용 구절이 속한 문장 안의 절(clause) 범위로 문맥을 판정한다.
 * 같은 문장의 쉼표 나열 끝에 공유된 부정·보류 서술은 나열 항목에 적용하지만,
 * 다른 문장·줄의 부정어는 인용 구절을 오염시키지 않는다.
 */
export function tagClauseContext(
  span: ClauseContextInput,
  excerpt: string,
): Pick<EmrSpanAnnotation, 'polarity' | 'temporality' | 'adminStatus'> & { scopeText?: string } {
  const fullText = span.rawExcerpt || '';
  const lightSpan = {
    rawExcerpt: fullText,
    sectionKind: span.sectionKind ?? '',
    docType: span.docType ?? '',
  } as EmrSpan;
  const quote = (excerpt || '').trim();
  let scopedText = quote || fullText;
  const match = quote ? findQuoteMatch(fullText, quote) : null;
  if (match) {
    const qStart = match.index;
    const qEnd = match.index + match.length;
    const sentences = textSentences(fullText);
    const overlappingSentences = sentences.filter((item) => item.start < qEnd && item.end > qStart);
    // 인용 자체가 여러 문장에 걸치면 인용 전체를 문맥으로 삼는다(부분 인용과 구분).
    if (overlappingSentences.length > 1) {
      scopedText = fullText.slice(qStart, qEnd).trim() || quote;
    } else if (overlappingSentences.length === 1) {
      const sentence = overlappingSentences[0];
      const clauses = clauseRanges(sentence.text, sentence.start);
      const overlapping = clauses.filter((clause) => clause.start < qEnd && clause.end > qStart);
      const overlappingText = overlapping.length > 0
        ? overlapping.map((clause) => clause.text.trim()).join(', ')
        : quote;
      const laterClauses = clauses.filter((clause) => clause.start >= qEnd);
      const trailingPredicate = laterClauses.some((clause) => !isBareListClause(clause.text));
      const bareList = overlapping.length > 0 && overlapping.every((clause) => isBareListClause(clause.text));
      scopedText = bareList && trailingPredicate ? sentence.text.trim() : overlappingText;
    }
  }
  const scopedPolarity = classifyPolarity(scopedText);
  const scopedTemporality = classifyTemporality(scopedText, lightSpan);
  const scopedAdmin = classifyAdminStatus(scopedText, lightSpan);
  const fullAdmin = classifyAdminStatus(fullText, lightSpan);
  // 오더 섹션·오더 헤더는 인용한 줄에 실제 시행 표현이 없으면 오더 전용으로 유지한다.
  const spanLevelOrder = EXCLUDED_ADMIN.has(fullAdmin)
    && (lightSpan.sectionKind === 'order' || lightSpan.docType === 'order'
      || /^(?:정규|추가)\s*오더/.test(fullText.trim())
      || (/(?:정규|추가)\s*오더/.test(fullText.slice(0, 80)) && !scopedTemporality.includes('scheduled')));
  const adminStatus = spanLevelOrder && !EXCLUDED_ADMIN.has(scopedAdmin) && scopedAdmin !== 'administered'
    ? fullAdmin
    : scopedAdmin;
  return { polarity: scopedPolarity, temporality: scopedTemporality, adminStatus, scopeText: scopedText };
}

export const RISK_SIGNAL_LABELS: Record<EmrRiskSignal, string> = {
  other_dept_rx: '타과 신규·변경 처방약',
  allergy_hx: '과거 알레르기·아나필락시스력',
  abnormal_lab: '이상 검사치',
  abnormal_vital: '이상 활력징후',
  sae_cue: 'SAE 단서',
  mar_conflict: '처방-MAR 불일치',
};

export const POOL_LABELS: Record<EmrSpanPool, string> = {
  active: '활성',
  flagged: '검토 후보',
  folded: '접힘',
};

/** 서명·작성자 메타 전용의 짧은 줄인지 판정한다. 임상 본문이 섞인 경과기록은 접지 않는다. */
function isSignatureMetaOnly(text: string): boolean {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > 3) return false;
  const hasSignature = lines.some((line) => hasAny(line, ['작성자', '서명', 'signature']));
  return hasSignature && lines.every((line) => line.length <= 60);
}

export function initialSpanPool(
  span: EmrSpan,
  annotation: EmrSpanAnnotation,
): { pool: EmrSpanPool; reasonCode: string; reasonLabel: string } {
  const firstSignal = annotation.riskSignals[0];
  if (firstSignal) {
    return {
      pool: 'flagged',
      reasonCode: firstSignal.toUpperCase(),
      reasonLabel: RISK_SIGNAL_LABELS[firstSignal],
    };
  }
  const lower = span.rawExcerpt.toLowerCase();
  const lines = span.rawExcerpt.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const vitalLineRe = /(?:^|\b)(?:BP|혈압|HR|PR|맥박|심박수|RR|호흡수|BT|체온|SpO2|산소포화도|vital)\s*[:=]?\s*\d/i;
  if (annotation.temporality === 'scheduled_future') {
    return { pool: 'folded', reasonCode: 'SCHEDULED_ORDER', reasonLabel: '미래 예정 오더' };
  }
  if (annotation.polarity === 'negated'
    && (span.sectionKind === 'ros' || hasAny(lower, ['ros', '부인', 'denies', 'negative']))
    && lines.length > 0
    && lines.every((line) => classifyPolarity(line) === 'negated' || hasAny(line.toLowerCase(), ['ros', '부인', 'denies', 'negative']))) {
    return { pool: 'folded', reasonCode: 'NEGATIVE_ROS', reasonLabel: '음성 ROS·부정 소견' };
  }
  if (isSignatureMetaOnly(span.rawExcerpt)) {
    return { pool: 'folded', reasonCode: 'SIGNATURE', reasonLabel: '서명·작성자 줄' };
  }
  if (annotation.entities.some((entity) => entity.kind === 'vital')
    && !annotation.riskSignals.includes('abnormal_vital')
    && (hasAny(lower, ['bp', '혈압', 'vital', '맥박', '체온', 'spo2']) || span.sectionKind === 'vital')
    && lines.length > 0
    && lines.every((line) => vitalLineRe.test(line))) {
    return { pool: 'folded', reasonCode: 'NORMAL_VITAL', reasonLabel: '정상 반복 활력징후' };
  }
  return { pool: 'active', reasonCode: 'ACTIVE', reasonLabel: '핵심 임상 기록' };
}


export function drugTokens(span: EmrSpan, annotation: EmrSpanAnnotation): string[] {
  const tokens = new Set(
    annotation.entities.filter((entity) => entity.kind === 'drug').map((entity) => entity.text.toLowerCase()),
  );
  for (const token of span.rawExcerpt.toLowerCase().split(/[\s()[\]/,]+/)) {
    const clean = token.replace(/^[^a-z0-9가-힣-]+|[^a-z0-9가-힣-]+$/gi, '');
    if (clean.length >= 3 && (clean.endsWith('정') || clean.endsWith('주') || clean.endsWith('주사')
      || clean.endsWith('캡슐') || clean.endsWith('tab') || clean.endsWith('mg'))) {
      tokens.add(clean);
    }
  }
  return [...tokens].sort();
}
