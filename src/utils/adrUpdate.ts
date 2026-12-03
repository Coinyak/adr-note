import {
  KAERS_DRUG_ACTIONS,
  KAERS_OUTCOMES,
  KAERS_RECHALLENGE_OPTS,
  KAERS_SAE_OPTS,
} from '../constants/kaers';
import type {
  AdrCase,
  AdrRow,
  CausalityChecklistItem,
  ConcomRow,
  EditQuestionItem,
  EditQuestionOption,
  FixSuggestion,
  MetaField,
  StructuredProposal,
  SuspectRow,
  TimelineEvent,
} from '../types/adr';

const PLACEHOLDER_STRINGS = new Set([
  '',
  '이상반응 입력',
  '의심약명',
  '병용약명',
  '투여 목적 입력',
]);

export function isPlaceholderText(val?: string | null): boolean {
  return PLACEHOLDER_STRINGS.has((val ?? '').trim());
}

export function getTodayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidIsoDate(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return true;
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function isValidDrugDate(val: string): boolean {
  const trimmed = val.trim();
  const month = trimmed.match(/^(\d{4})-(\d{2})$/);
  if (month) return Number(month[2]) >= 1 && Number(month[2]) <= 12;
  return isValidIsoDate(trimmed);
}

export function isEndBeforeStart(start: string, end: string): boolean {
  const s = start.trim();
  const e = end.trim();
  if (!s || !e) return false;
  if (!isValidDrugDate(s) || !isValidDrugDate(e)) return false;
  return e.slice(0, 7) < s.slice(0, 7) || (s.length === 10 && e.length === 10 && e < s);
}

export function collectCaseDateAndFieldWarnings(c: AdrCase): string[] {
  const warns: string[] = [];
  const weights = Array.from((c.detail || '').matchAll(/(?:체중|몸무게|weight)\s*[:：]?\s*(\d{1,3}(?:\.\d+)?)\s*kg/gi), (match) => Number(match[1]));
  const savedWeight = c.meta.find((field) => field.k === '체중')?.v.match(/\d{1,3}(?:\.\d+)?/);
  if (savedWeight) weights.push(Number(savedWeight[0]));
  if (new Set(weights).size > 1) warns.push('체중 값이 서로 달라 확인이 필요합니다.');
  c.adrRows.forEach((r, idx) => {
    const label = !isPlaceholderText(r.term) ? r.term : `이상반응 ${idx + 1}행`;
    if (r.startDate.trim() && !isValidIsoDate(r.startDate)) {
      warns.push(`${label} 발현일("${r.startDate}") 형식이 유효하지 않습니다.`);
    }
    if (r.endDate.trim() && !isValidIsoDate(r.endDate)) {
      warns.push(`${label} 종료일("${r.endDate}") 형식이 유효하지 않습니다.`);
    }
    if (isEndBeforeStart(r.startDate, r.endDate)) {
      warns.push(`${label} 종료일(${r.endDate})이 발현일(${r.startDate})보다 빠릅니다.`);
    }
    if (!isPlaceholderText(r.term) && !r.outcome.trim()) {
      warns.push(`${label}의 회복여부(결과)가 선택되지 않았습니다.`);
    }
  });
  c.suspectRows.forEach((r, idx) => {
    const label = !isPlaceholderText(r.drug) ? r.drug : `의심약 ${idx + 1}행`;
    if (r.startDate.trim() && !isValidDrugDate(r.startDate)) {
      warns.push(`${label} 시작일("${r.startDate}") 형식이 유효하지 않습니다.`);
    }
    if (r.endDate.trim() && !isValidDrugDate(r.endDate)) {
      warns.push(`${label} 종료일("${r.endDate}") 형식이 유효하지 않습니다.`);
    }
    if (isEndBeforeStart(r.startDate, r.endDate)) {
      warns.push(`${label} 종료일(${r.endDate})이 시작일(${r.startDate})보다 빠릅니다.`);
    }
  });
  c.concomRows.forEach((r, idx) => {
    const label = !isPlaceholderText(r.drug) ? r.drug : `병용약 ${idx + 1}행`;
    if (r.startDate.trim() && !isValidDrugDate(r.startDate)) {
      warns.push(`${label} 시작일("${r.startDate}") 형식이 유효하지 않습니다.`);
    }
    if (r.endDate.trim() && !isValidDrugDate(r.endDate)) {
      warns.push(`${label} 종료일("${r.endDate}") 형식이 유효하지 않습니다.`);
    }
    if (isEndBeforeStart(r.startDate, r.endDate)) {
      warns.push(`${label} 종료일(${r.endDate})이 시작일(${r.startDate})보다 빠릅니다.`);
    }
  });
  return warns;
}

export function getDerivedDrug(c: AdrCase): string {
  if (!isPlaceholderText(c.suspectedDrug)) return c.suspectedDrug.trim();
  const rowDrug = c.suspectRows.find((r) => !isPlaceholderText(r.drug))?.drug.trim();
  return rowDrug || '';
}

export function getDerivedSeverityRank(c: AdrCase): number {
  // 중대성은 사건(행)마다 판단하고, 하나라도 중대하면 보고서 전체를 중대 보고로 표시한다.
  const rowRank = (sae: string): number => {
    const s = sae.trim();
    if (!s) return 0;
    if (/사망|생명/.test(s)) return 4;
    if (/중대/.test(s) && !/비중대/.test(s)) return 3;
    return 0;
  };
  const maxRowRank = c.adrRows.reduce((m, r) => Math.max(m, rowRank(r.sae)), 0);
  if (maxRowRank >= 3) return Math.max(maxRowRank, c.severityRank > 3 ? c.severityRank : 3);
  if (c.severityRank > 1) return c.severityRank;
  return 1;
}

export function getCaseStepLabel(c: AdrCase): string {
  if (c.evalSummary.who !== '미평가' || c.lastStep === 3) return '리뷰 완료';
  if (c.lastStep === 2) return '첨삭 중';
  return '쓰기 중';
}

export interface ParsedAdrEdit {
  orig: string;
  sugg: string;
  type?: 'spell' | 'clinical';
  desc?: string;
}

export interface ParsedPatientPatch {
  weight?: string;
  ward?: string;
  reportDate?: string;
  name?: string;
  regNo?: string;
  sexAge?: string;
  dept?: string;
  dx?: string;
  height?: string;
  reporter?: string;
}

export interface ParsedPairCausality {
  term: string;
  drug: string;
  who: string;
  kor: string;
  naranjo: string;
  ctcae: string;
  sae: string;
  outcome: string;
  naranjoItems?: CausalityChecklistItem[];
  korItems?: CausalityChecklistItem[];
}

/** 진단이 다른 이상반응이 한 보고서에 여러 건 있을 때의 분리 제안 (자동 실행하지 않는다). */
export interface ParsedReportSplit {
  reason: string;
  events: Array<{ term: string; drug?: string }>;
}

/** 하나의 진단이 여러 증상·징후를 설명할 때의 진단명 묶음 제안 (자동 반영하지 않는다). */
export interface ParsedSymptomGroup {
  symptoms: string[];
  diagnosis: string;
  reason?: string;
}

export interface ParsedAdrUpdate {
  questions?: string[];
  questionItems?: EditQuestionItem[];
  title?: string;
  detail?: string;
  revisedDetail?: string;
  edits?: ParsedAdrEdit[];
  opinion?: string;
  patient?: ParsedPatientPatch;
  adrRows?: AdrRow[];
  suspectRows?: SuspectRow[];
  concomRows?: ConcomRow[];
  reportSplit?: ParsedReportSplit;
  symptomGroups?: ParsedSymptomGroup[];
  causality?: {
    who?: string;
    kor?: string;
    naranjo?: string;
    ctcae?: string;
    kaersBox?: string;
    emrBox?: string;
    pairs?: ParsedPairCausality[];
  };
}

export type ParseAdrUpdateResult =
  | {
      ok: true;
      data: ParsedAdrUpdate;
      cleanReply: string;
      warnings: string[];
    }
  | {
      ok: false;
      reason: 'missing_block' | 'parse_error';
      rawReply: string;
      cleanReply: string;
    };

function escapeRawNewlinesInJsonStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      if (inString) escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function normalizeOutcome(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if ((KAERS_OUTCOMES as readonly string[]).includes(s)) return s;
  if (/회복되지|미회복/.test(s)) return '회복되지 않음';
  if (/회복\s*중|호전/.test(s)) return '회복중';
  if (/후유/.test(s)) return '후유증 남음';
  if (/사망/.test(s)) return '사망';
  if (/회복|소실|완치/.test(s)) return '회복됨';
  if (/모름|미상/.test(s)) return '모름';
  warnings.push(`이상반응 "${label}" 회복여부("${s}") 확인 필요`);
  return '';
}

function normalizeSae(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  if ((KAERS_SAE_OPTS as readonly string[]).includes(s)) return s;
  if (/비중대|경미/.test(s)) return '비중대';
  if (/사망/.test(s)) return '중대 (사망)';
  if (/생명/.test(s)) return '중대 (생명위협)';
  if (/입원/.test(s)) return '중대 (입원/연장)';
  if (/장애/.test(s)) return '중대 (장애/기능저하)';
  if (/기형/.test(s)) return '중대 (선천성 기형)';
  if (/중대|의학적/.test(s)) return '중대 (의학적으로 중요)';
  warnings.push(`이상반응 "${label}" 중대성("${s}") 확인 필요`);
  return '';
}

function normalizeDrugAction(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '알 수 없음';
  if ((KAERS_DRUG_ACTIONS as readonly string[]).includes(s)) return s;
  if (/유지|동일|변경\s*없/.test(s)) return '용량변경없음';
  if (/중단|중지/.test(s)) return '투여중지';
  if (/감량|감소/.test(s)) return '용량감소';
  if (/증량|증가/.test(s)) return '용량증가';
  if (/해당/.test(s)) return '해당사항 없음';
  if (/모름|미상|알 수 없음/.test(s)) return '알 수 없음';
  warnings.push(`약물 "${label}" 투여 조치("${s}") 확인 필요`);
  return '알 수 없음';
}

function normalizeRechallenge(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '모름';
  if ((KAERS_RECHALLENGE_OPTS as readonly string[]).includes(s)) return s;
  if (/재발\s*안|재발\s*없|음성/.test(s)) return '재투여함 - 재발 안됨';
  if (/재발|양성/.test(s)) return '재투여함 - 이상사례 재발';
  if (/결과\s*모름/.test(s)) return '재투여함 - 결과 모름';
  if (/하지\s*않|미시행|안\s*함|없음/.test(s)) return '재투여하지 않음';
  if (/모름|미상/.test(s)) return '모름';
  warnings.push(`약물 "${label}" 재투여 여부("${s}") 확인 필요`);
  return '모름';
}

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

/** AI가 반환한 한국형/Naranjo 문항 배열({label,state,score,note})을 느슨하게 파싱한다. */
function parseChecklistItems(raw: unknown): CausalityChecklistItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: CausalityChecklistItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const it = entry as Record<string, unknown>;
    const label = asTrimmedString(it.label);
    if (!label) continue;
    const stateRaw = asTrimmedString(it.state).toLowerCase();
    const scoreRaw = Number(it.score);
    items.push({
      label,
      state: stateRaw === 'ok' || stateRaw === 'no' || stateRaw === 'na' ? stateRaw : 'na',
      score: Number.isFinite(scoreRaw) ? scoreRaw : 0,
      note: asTrimmedString(it.note) || asTrimmedString(it.reason),
    });
  }
  return items.length > 0 ? items : undefined;
}

function extractBalancedFencedJson(
  rawReply: string,
): { rawJson: string; fullBlock: string } | null {
  const openMatch = rawReply.match(/```(?:adr-update|json)\s*/i);
  if (!openMatch || openMatch.index === undefined) return null;
  const openStart = openMatch.index;
  const afterOpen = openStart + openMatch[0].length;
  const jsonStart = rawReply.indexOf('{', afterOpen);
  if (jsonStart < 0 || rawReply.slice(afterOpen, jsonStart).trim().length > 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let jsonEnd = -1;
  for (let i = jsonStart; i < rawReply.length; i += 1) {
    const ch = rawReply[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        jsonEnd = i + 1;
        break;
      }
    }
  }
  if (jsonEnd < 0) return null;

  const rawJson = rawReply.slice(jsonStart, jsonEnd).trim();
  const tail = rawReply.slice(jsonEnd);
  const trailingFence = tail.match(/^\s*`+[^\r\n]*/) ?? tail.match(/^\s*$/);
  const blockEnd = trailingFence ? jsonEnd + trailingFence[0].length : jsonEnd;
  return {
    rawJson,
    fullBlock: rawReply.slice(openStart, blockEnd),
  };
}

export function parseAdrUpdateResponse(rawReply: string): ParseAdrUpdateResult {
  const adrMatch = rawReply.match(/```adr-update\s*([\s\S]*?)```/i);
  const jsonFallback =
    !adrMatch ? rawReply.match(/```json\s*([\s\S]*?)```/i) : null;
  const blockMatch = adrMatch || jsonFallback;
  const balancedFallback = !blockMatch ? extractBalancedFencedJson(rawReply) : null;

  if (!blockMatch && !balancedFallback) {
    return {
      ok: false,
      reason: 'missing_block',
      rawReply,
      cleanReply: rawReply.trim(),
    };
  }

  const rawJson = blockMatch ? blockMatch[1].trim() : balancedFallback!.rawJson;
  const fullBlock = blockMatch ? blockMatch[0] : balancedFallback!.fullBlock;
  const cleanReply = rawReply.replace(fullBlock, '').trim();
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    try {
      obj = JSON.parse(escapeRawNewlinesInJsonStrings(rawJson)) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        reason: 'parse_error',
        rawReply,
        cleanReply,
      };
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, reason: 'parse_error', rawReply, cleanReply };
  }

  const warnings: string[] = [];
  const data: ParsedAdrUpdate = {};
  if (Array.isArray(obj.questions)) {
    const questionItems: EditQuestionItem[] = [];
    const normalizedTargets = new Set<NonNullable<EditQuestionOption['target']>>([
      'suspect',
      'concom',
      'adr',
      'patient',
      'detail',
    ]);
    for (const [qi, rawItem] of obj.questions.entries()) {
      if (typeof rawItem === 'string') {
        const text = rawItem.trim();
        if (!text) continue;
        questionItems.push({
          id: `eq_${qi}`,
          question: text,
          options: [],
        });
        continue;
      }
      if (!rawItem || typeof rawItem !== 'object') continue;
      const itemObj = rawItem as Record<string, unknown>;
      const question = asTrimmedString(itemObj.question) || asTrimmedString(itemObj.title) || asTrimmedString(itemObj.text);
      if (!question) continue;
      const reason = asTrimmedString(itemObj.reason) || undefined;
      const rawOptions = Array.isArray(itemObj.options) ? itemObj.options : [];
      const options: EditQuestionOption[] = [];
      for (const opt of rawOptions) {
        if (typeof opt === 'string') {
          const val = opt.trim();
          if (val) options.push({ label: val, value: val });
          continue;
        }
        if (!opt || typeof opt !== 'object') continue;
        const optObj = opt as Record<string, unknown>;
        const label = asTrimmedString(optObj.label) || asTrimmedString(optObj.value);
        const value = asTrimmedString(optObj.value) || label;
        if (!label || !value) continue;
        const replaceOrig = asTrimmedString(optObj.replaceOrig) || undefined;
        const rawTarget = asTrimmedString(optObj.target) as EditQuestionOption['target'];
        const target = rawTarget && normalizedTargets.has(rawTarget) ? rawTarget : undefined;
        options.push({
          label,
          value,
          ...(replaceOrig ? { replaceOrig } : {}),
          ...(target ? { target } : {}),
        });
      }
      questionItems.push({
        id: `eq_${qi}`,
        question,
        ...(reason ? { reason } : {}),
        options,
      });
    }
    if (questionItems.length > 0) {
      data.questionItems = questionItems;
      data.questions = questionItems.map((q) => q.question);
    }
  }

  if (typeof obj.title === 'string' && obj.title.trim()) data.title = obj.title.trim();
  if (typeof obj.detail === 'string' && obj.detail.trim()) data.detail = obj.detail.trim();
  if (typeof obj.revisedDetail === 'string' && obj.revisedDetail.trim()) {
    data.revisedDetail = obj.revisedDetail.trim();
  }
  if (typeof obj.opinion === 'string' && obj.opinion.trim()) data.opinion = obj.opinion.trim();

  if (Array.isArray(obj.edits)) {
    const edits: ParsedAdrEdit[] = [];
    for (const item of obj.edits) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      const orig = asTrimmedString(e.orig);
      const sugg = asTrimmedString(e.sugg);
      if (!orig || !sugg || orig === sugg) continue;
      edits.push({
        orig,
        sugg,
        type: e.type === 'spell' ? 'spell' : 'clinical',
        desc: asTrimmedString(e.desc) || undefined,
      });
    }
    if (edits.length > 0) data.edits = edits;
  }

  if (obj.patient && typeof obj.patient === 'object' && !Array.isArray(obj.patient)) {
    const p = obj.patient as Record<string, unknown>;
    const knownPatientValue = (value: unknown) => {
      const text = asTrimmedString(value);
      return /^(확인되지\s*않음|확인\s*불가|미상|불명|모름|알\s*수\s*없음|unknown|not\s*(known|available))$/i.test(text) ? '' : text;
    };
    const patient: ParsedPatientPatch = {
      weight: knownPatientValue(p.weight),
      ward: knownPatientValue(p.ward),
      reportDate: knownPatientValue(p.reportDate),
      name: knownPatientValue(p.name) || undefined,
      regNo: knownPatientValue(p.regNo) || undefined,
      sexAge: knownPatientValue(p.sexAge) || undefined,
      dept: knownPatientValue(p.dept) || undefined,
      dx: knownPatientValue(p.dx) || undefined,
      height: knownPatientValue(p.height) || undefined,
      reporter: knownPatientValue(p.reporter) || undefined,
    };
    if (Object.values(patient).some(Boolean)) data.patient = patient;
  }

  if (Array.isArray(obj.adrRows)) {
    const rows: AdrRow[] = [];
    for (const item of obj.adrRows) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const term = asTrimmedString(r.term);
      if (!term || isPlaceholderText(term)) continue;
      rows.push({
        term,
        meddra: asTrimmedString(r.meddra),
        startDate: asTrimmedString(r.startDate),
        endDate: asTrimmedString(r.endDate),
        timeNote: asTrimmedString(r.timeNote),
        outcome: normalizeOutcome(r.outcome, warnings, term),
        sae: normalizeSae(r.sae, warnings, term),
        action: asTrimmedString(r.action),
      });
    }
    if (rows.length > 0) data.adrRows = rows;
  }

function cleanOptionalField(v: unknown): string {
  const s = asTrimmedString(v);
  if (!s) return '';
  if (/^(확인되지\s*않음|확인\s*불가|알\s*수\s*없음?|미상|모름|불명|없음|unknown|n\/a|-+)$/i.test(s)) {
    return '';
  }
  return s;
}

  if (Array.isArray(obj.suspectRows)) {
    const rows: SuspectRow[] = [];
    for (const item of obj.suspectRows) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const drug = asTrimmedString(r.drug);
      if (!drug || isPlaceholderText(drug)) continue;
      rows.push({
        drug,
        kpicQuery: asTrimmedString(r.kpicQuery) || drug.split(/[(\s]/)[0],
        dose: cleanOptionalField(r.dose),
        doseNote: cleanOptionalField(r.doseNote),
        freq: asTrimmedString(r.freq),
        interval: asTrimmedString(r.interval),
        startDate: asTrimmedString(r.startDate),
        endDate: asTrimmedString(r.endDate),
        indication: cleanOptionalField(r.indication),
        meddraCode: asTrimmedString(r.meddraCode),
        action: normalizeDrugAction(r.action, warnings, drug),
        rechallenge: normalizeRechallenge(r.rechallenge, warnings, drug),
        lot: asTrimmedString(r.lot),
      });
    }
    if (rows.length > 0) data.suspectRows = rows;
  }

  if (Array.isArray(obj.concomRows)) {
    const rows: ConcomRow[] = [];
    for (const item of obj.concomRows) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const drug = asTrimmedString(r.drug);
      if (!drug || isPlaceholderText(drug)) continue;
      rows.push({
        drug,
        kpicQuery: asTrimmedString(r.kpicQuery) || drug.split(/[(\s]/)[0],
        dose: cleanOptionalField(r.dose),
        doseNote: cleanOptionalField(r.doseNote),
        freq: asTrimmedString(r.freq),
        interval: asTrimmedString(r.interval),
        startDate: asTrimmedString(r.startDate),
        endDate: asTrimmedString(r.endDate),
        indication: cleanOptionalField(r.indication),
        meddraCode: asTrimmedString(r.meddraCode),
        action: normalizeDrugAction(r.action, warnings, drug),
        note: asTrimmedString(r.note),
      });
    }
    if (rows.length > 0) data.concomRows = rows;
  }

  if (obj.causality && typeof obj.causality === 'object' && !Array.isArray(obj.causality)) {
    const c = obj.causality as Record<string, unknown>;
    const causality: NonNullable<ParsedAdrUpdate['causality']> = {
      who: asTrimmedString(c.who) || undefined,
      kor: asTrimmedString(c.kor) || undefined,
      naranjo: asTrimmedString(c.naranjo) || undefined,
      ctcae: asTrimmedString(c.ctcae) || undefined,
      kaersBox: asTrimmedString(c.kaersBox) || undefined,
      emrBox: asTrimmedString(c.emrBox) || undefined,
    };
    if (Array.isArray(c.pairs)) {
      const pairs: ParsedPairCausality[] = [];
      for (const item of c.pairs) {
        if (!item || typeof item !== 'object') continue;
        const pr = item as Record<string, unknown>;
        const term = asTrimmedString(pr.term) || asTrimmedString(pr.reaction) || asTrimmedString(pr.adr);
        if (!term) continue;
        pairs.push({
          term,
          drug: asTrimmedString(pr.drug) || asTrimmedString(pr.suspect),
          who: asTrimmedString(pr.who) || '미평가',
          kor: asTrimmedString(pr.kor) || '미평가',
          naranjo: asTrimmedString(pr.naranjo) || '미평가',
          ctcae: asTrimmedString(pr.ctcae) || '미평가',
          sae: normalizeSae(pr.sae, warnings, term),
          outcome: normalizeOutcome(pr.outcome, warnings, term),
          naranjoItems: parseChecklistItems(pr.naranjoItems),
          korItems: parseChecklistItems(pr.korItems),
        });
      }
      if (pairs.length > 0) causality.pairs = pairs;
    }
    if (Object.values(causality).some(Boolean)) data.causality = causality;
  }

  // 진단이 다른 이상반응이 여러 건이면 분리를 "제안"만 한다. 자동 분리는 하지 않는다.
  if (obj.reportSplit && typeof obj.reportSplit === 'object' && !Array.isArray(obj.reportSplit)) {
    const rs = obj.reportSplit as Record<string, unknown>;
    const reason = asTrimmedString(rs.reason);
    const rawEvents = Array.isArray(rs.events) ? rs.events : [];
    const events: ParsedReportSplit['events'] = [];
    for (const item of rawEvents) {
      if (!item || typeof item !== 'object') continue;
      const ev = item as Record<string, unknown>;
      const term = asTrimmedString(ev.term) || asTrimmedString(ev.reaction);
      if (!term || isPlaceholderText(term)) continue;
      const drug = asTrimmedString(ev.drug) || asTrimmedString(ev.suspect);
      if (events.some((e) => e.term === term)) continue;
      events.push(drug ? { term, drug } : { term });
    }
    if (events.length >= 2) data.reportSplit = { reason: reason || '서로 다른 진단의 이상반응이 함께 보고되어 있습니다.', events };
  }

  // 하나의 진단이 여러 증상·징후를 설명하면 묶음을 "제안"만 한다. 자동 반영은 하지 않는다.
  if (Array.isArray(obj.symptomGroups)) {
    const groups: ParsedSymptomGroup[] = [];
    for (const item of obj.symptomGroups) {
      if (!item || typeof item !== 'object') continue;
      const g = item as Record<string, unknown>;
      const diagnosis = asTrimmedString(g.diagnosis) || asTrimmedString(g.term);
      const symptoms = (Array.isArray(g.symptoms) ? g.symptoms : [])
        .map((s) => asTrimmedString(s))
        .filter((s) => s && !isPlaceholderText(s));
      if (!diagnosis || isPlaceholderText(diagnosis) || symptoms.length < 2) continue;
      if (symptoms.includes(diagnosis)) continue;
      groups.push({ symptoms: Array.from(new Set(symptoms)), diagnosis, reason: asTrimmedString(g.reason) || undefined });
    }
    if (groups.length > 0) data.symptomGroups = groups;
  }

  return { ok: true, data, cleanReply, warnings };
}

const LOCAL_TYPO_RULES: Array<{
  re: RegExp;
  sugg: string | ((m: RegExpExecArray) => string);
  type: 'spell' | 'clinical';
  typeLabel: string;
  desc: string;
}> = [
  {
    re: /중단햇고/g,
    sugg: '중단하였고',
    type: 'spell',
    typeLabel: '맞춤법 교정',
    desc: '과거형 오타("햇고" → "하였고")를 공식 문체로 교정합니다.',
  },
  {
    re: /중단햇음/g,
    sugg: '중단하였음',
    type: 'spell',
    typeLabel: '맞춤법 교정',
    desc: '과거형 오타("햇음" → "하였음")를 교정합니다.',
  },
  {
    re: /([가-힣]+)햇(다|고|으며|음|는데)/g,
    sugg: (m) => `${m[1]}하였${m[2]}`,
    type: 'spell',
    typeLabel: '맞춤법 교정',
    desc: '"-햇-" 오타를 올바른 과거 시제 표기로 교정합니다.',
  },
  {
    re: /입술\s*,?\s*혀\s*붓기\s*[xX×]/g,
    sugg: '입술 및 혀의 혈관부종 소견 없음',
    type: 'clinical',
    typeLabel: '임상 표현',
    desc: '구어체·기호("붓기 x")를 의무기록 공식 표현으로 다듬습니다.',
  },
  {
    re: /입술혀\s*붓기\s*[xX×]/g,
    sugg: '입술 및 혀 혈관부종 소견 없음',
    type: 'clinical',
    typeLabel: '임상 표현',
    desc: '구어체·기호("입술혀 붓기 x")를 공식 임상 용어로 정리합니다.',
  },
  {
    re: /숨\s*안\s*참/g,
    sugg: '호흡곤란 없음',
    type: 'clinical',
    typeLabel: '임상 표현',
    desc: '구어체 증상("숨 안참")을 표준 이상반응 용어로 정리합니다.',
  },
  {
    re: /BP\s*괜찮(?:음|았음)?/gi,
    sugg: '혈압 안정적',
    type: 'clinical',
    typeLabel: '임상 표현',
    desc: '구어체 활력징후("BP 괜찮")를 보고서 표준 문구로 정리합니다.',
  },
];

export function detectLocalStyleAndTypoFixes(
  detail: string,
  customDict: string[] = []
): FixSuggestion[] {
  if (!detail.trim()) return [];
  const dictSet = new Set(customDict.map((w) => w.trim()).filter(Boolean));
  const list: FixSuggestion[] = [];
  const usedRanges: Array<[number, number]> = [];

  for (const rule of LOCAL_TYPO_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(detail)) !== null) {
      const orig = m[0];
      if (dictSet.has(orig)) continue;
      const start = m.index;
      const end = start + orig.length;
      if (usedRanges.some(([s, e]) => start < e && end > s)) continue;
      const sugg = typeof rule.sugg === 'function' ? rule.sugg(m) : rule.sugg;
      if (sugg === orig) continue;
      usedRanges.push([start, end]);
      list.push({
        id: `fx_loc_${start}_${list.length}`,
        type: rule.type,
        typeLabel: rule.typeLabel,
        orig,
        sugg,
        desc: rule.desc,
        applied: false,
        dictAdded: false,
        appliedTo: null,
        offset: start,
      });
    }
  }
  return list;
}

function lcsTokenDiff(
  srcTokens: string[],
  dstTokens: string[]
): Array<{ orig: string; sugg: string; offset: number }> {
  const n = srcTokens.length;
  const m = dstTokens.length;
  if (n * m > 120_000) return [];

  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (srcTokens[i] === dstTokens[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const chunks: Array<{ orig: string; sugg: string; offset: number }> = [];
  let i = 0;
  let j = 0;
  let cursor = 0;
  let curOrig: string[] = [];
  let curSugg: string[] = [];
  let chunkStart = -1;

  const flush = () => {
    const o = curOrig.join('').trim();
    const s = curSugg.join('').trim();
    if (o && s && o !== s && chunkStart >= 0) {
      chunks.push({ orig: o, sugg: s, offset: chunkStart });
    }
    curOrig = [];
    curSugg = [];
    chunkStart = -1;
  };

  while (i < n || j < m) {
    if (i < n && j < m && srcTokens[i] === dstTokens[j]) {
      flush();
      cursor += srcTokens[i].length;
      i += 1;
      j += 1;
    } else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) {
      if (chunkStart < 0) chunkStart = cursor;
      curSugg.push(dstTokens[j]);
      j += 1;
    } else if (i < n) {
      if (chunkStart < 0) chunkStart = cursor;
      curOrig.push(srcTokens[i]);
      cursor += srcTokens[i].length;
      i += 1;
    }
  }
  flush();
  return chunks;
}

const VARIANT_BRAND_GROUPS: Array<{ canonical: string; aliases: string[] }> = [
  { canonical: 'ultracet', aliases: ['ultracet', '울트라셋', '울트라샛', '울트라세트'] },
  { canonical: 'tylenol', aliases: ['tylenol', '타이레놀'] },
  { canonical: 'tridol', aliases: ['tridol', '트리돌'] },
  { canonical: 'norvasc', aliases: ['norvasc', '노바스크'] },
  { canonical: 'kanarb', aliases: ['kanarb', '카나브'] },
  { canonical: 'plavix', aliases: ['plavix', '플라빅스'] },
  { canonical: 'nexium', aliases: ['nexium', '넥시움'] },
  { canonical: 'stilnox', aliases: ['stilnox', '스틸녹스'] },
  { canonical: 'glimepiride', aliases: ['amaryl', '아마릴'] },
];

const VARIANT_MODIFIERS_RE = /(?:서방정?|이알|세미|주니어|포르테|\b(?:er|sr|xr|cr|dr|la|semi|jr|forte|ds)\b)/gi;

function extractVariantModifiers(text: string): string[] {
  const found = new Set<string>();
  const matches = text.match(VARIANT_MODIFIERS_RE) || [];
  for (const m of matches) {
    const low = m.toLowerCase();
    if (low === '서방' || low === '서방정' || low === '이알' || low === 'er' || low === 'sr' || low === 'xr' || low === 'cr') {
      found.add('er');
    } else if (low === '세미' || low === 'semi') {
      found.add('semi');
    } else if (low === '주니어' || low === 'jr') {
      found.add('jr');
    } else if (low === '포르테' || low === 'forte') {
      found.add('forte');
    } else {
      found.add(low);
    }
  }
  return Array.from(found).sort();
}

function resolveVariantBrandCanonical(text: string): string | undefined {
  const low = text.toLowerCase();
  for (const grp of VARIANT_BRAND_GROUPS) {
    if (grp.aliases.some((a) => low.includes(a))) {
      return grp.canonical;
    }
  }
  return undefined;
}

/**
 * 상단 의심약 요약 표기와 본문 처방의 제형·함량 변형(예: 울트라셋 vs ULTRACET ER SEMI tab)이 다를 때
 * 작성자의 약식 표기/실수인지 별도 일반 품목인지 확인하는 선택지 질문을 생성한다.
 */
export function detectDrugVariantMismatchQuestions(
  detail: string,
  rawEmr: string,
  existingQuestions: EditQuestionItem[] = []
): EditQuestionItem[] {
  const fullText = [detail, rawEmr].filter(Boolean).join('\n');
  if (!fullText.trim()) return [];
  const lines = fullText.split(/\r?\n/);

  let headerMention = '';
  let headerLineIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const m =
      line.match(/^\s*(?:보고된\s*(?:약품|의심의약품|약물)|의심\s*의약품|의심약)\s*(?:[:.\-]|은|는)\s*(.+)$/) ||
      line.match(/보고된\s*(?:약품|의심의약품|약물)(?:은|는)\s+(.+)$/);
    if (m?.[1]) {
      const cleaned = m[1]
        .trim()
        .replace(/(?:입니다|임|으로\s*보고됨)\.?$/, '')
        .replace(/[.。,]+$/, '')
        .trim();
      if (cleaned) {
        headerMention = cleaned.split(/[,/]/)[0].trim();
        headerLineIdx = i;
        break;
      }
    }
  }
  if (!headerMention) return [];

  const brand = resolveVariantBrandCanonical(headerMention);
  if (!brand) return [];
  const brandAliases = VARIANT_BRAND_GROUPS.find((g) => g.canonical === brand)?.aliases || [brand];
  const headerMods = extractVariantModifiers(headerMention);

  const chartMatches: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (i === headerLineIdx) continue;
    const line = lines[i].trim();
    if (!line) continue;
    const lowLine = line.toLowerCase();
    if (!brandAliases.some((a) => lowLine.includes(a))) continue;
    // 처방/투약 줄에서 제품명 구절 추출
    const cleanDrugLine = line
      .replace(/^\s*(?:[-*·]|\d{1,2}:\d{2})\s*/, '')
      .replace(/\([^)]*\)/g, ' ')
      .trim();
    const matchPhrase = cleanDrugLine.match(
      /([A-Za-z가-힣0-9-]+(?:\s+(?:er|sr|xr|cr|dr|la|semi|jr|forte|ds|이알|서방정?|세미|주니어|포르테|tab|tabs|cap|caps|inj|mg|mcg|정|서방|캡슐)){1,6})/i
    );
    const candidate = (matchPhrase?.[1] || cleanDrugLine).trim();
    const candMods = extractVariantModifiers(candidate);
    if (candMods.length === 0) continue;
    const differs =
      candMods.some((m) => !headerMods.includes(m)) || headerMods.some((m) => !candMods.includes(m));
    if (differs && !chartMatches.includes(candidate)) {
      chartMatches.push(candidate);
    }
  }

  if (chartMatches.length === 0) return [];
  const primaryChart = chartMatches[0];
  const primaryMods = extractVariantModifiers(primaryChart);
  const modRegex = /(er|sr|xr|cr|semi|이알|서방|세미|제형|함량)/i;
  const alreadyAsked = existingQuestions.some((q) => {
    const qAll = `${q.question} ${q.reason || ''} ${q.options.map((o) => `${o.label} ${o.value}`).join(' ')}`.toLowerCase();
    const mentionsBrand = brandAliases.some((a) => qAll.includes(a));
    const mentionsVariant = modRegex.test(qAll) && primaryMods.some((m) => qAll.includes(m) || (m === 'er' && /서방|이알/.test(qAll)) || (m === 'semi' && /세미/.test(qAll)));
    return mentionsBrand && mentionsVariant;
  });
  if (alreadyAsked) return [];

  const options: EditQuestionItem['options'] = chartMatches.map((chartProd) => ({
    label: `본문 처방(${chartProd})으로 정정 (작성 시 약식 표기/실수)`,
    value: chartProd,
    replaceOrig: detail.includes(headerMention) ? headerMention : undefined,
    target: 'suspect',
  }));
  options.push({
    label: `상단 '${headerMention}' 별도 투여가 맞음 (원 표기 유지)`,
    value: headerMention,
    target: 'suspect',
  });

  return [
    {
      id: 'eq_variant_0',
      question: `상단에 '${headerMention}'으로 적혀 있으나 본문 처방에는 '${primaryChart}'이(가) 기록되어 있습니다. 서로 다른 제형·함량 품목이므로 정확한 의심약을 확인해 주세요.`,
      reason: `일반 품목(${headerMention})과 ${primaryChart} 같은 서방정·세미 변형 품목은 방출 형태·함량이 다른 별도 허가 의약품입니다. 작성 실수/약식 표기인지 별도 투여된 품목인지 선택해 주세요.`,
      options,
    },
  ];
}

export function buildFixSuggestionsFromDiff(
  originalDetail: string,
  revisedDetail?: string,
  aiEdits: ParsedAdrEdit[] = [],
  customDict: string[] = []
): FixSuggestion[] {
  const dictSet = new Set(customDict.map((w) => w.trim()).filter(Boolean));
  const result: FixSuggestion[] = [];
  const usedRanges: Array<[number, number]> = [];

  const overlaps = (start: number, len: number) =>
    usedRanges.some(([s, e]) => start < e && start + len > s);

  const claim = (start: number, len: number) => {
    usedRanges.push([start, start + len]);
  };

  // 1. Explicit AI edits verified against originalDetail
  let searchFrom = 0;
  for (const e of aiEdits) {
    if (dictSet.has(e.orig)) continue;
    let idx = originalDetail.indexOf(e.orig, searchFrom);
    if (idx < 0) idx = originalDetail.indexOf(e.orig);
    if (idx < 0 || overlaps(idx, e.orig.length)) continue;
    claim(idx, e.orig.length);
    searchFrom = idx + e.orig.length;
    result.push({
      id: `fx_ai_${idx}_${result.length}`,
      type: e.type === 'spell' ? 'spell' : 'clinical',
      typeLabel: e.type === 'spell' ? '맞춤법 교정' : '임상 표현',
      orig: e.orig,
      sugg: e.sugg,
      desc: e.desc || 'AI 첨삭 제안',
      applied: false,
      dictAdded: false,
      appliedTo: null,
      offset: idx,
    });
  }

  // 2. Deterministic local Korean typo/colloquialism fixes
  for (const loc of detectLocalStyleAndTypoFixes(originalDetail, customDict)) {
    const start = loc.offset ?? originalDetail.indexOf(loc.orig);
    if (start >= 0 && !overlaps(start, loc.orig.length)) {
      claim(start, loc.orig.length);
      result.push(loc);
    }
  }

  // 3. Token-level diff if AI returned revisedDetail and no overlapping edit covered that span
  if (revisedDetail && revisedDetail.trim() && revisedDetail.trim() !== originalDetail.trim()) {
    const splitRe = /(\s+|[.,;()[\]{}])/g;
    const srcTokens = originalDetail.split(splitRe).filter((t) => t.length > 0);
    const dstTokens = revisedDetail.split(splitRe).filter((t) => t.length > 0);
    const diffChunks = lcsTokenDiff(srcTokens, dstTokens);
    for (const chunk of diffChunks) {
      if (dictSet.has(chunk.orig)) continue;
      if (chunk.orig.length > 140) continue;
      const exactIdx = originalDetail.indexOf(chunk.orig, Math.max(0, chunk.offset - 4));
      if (exactIdx < 0 || overlaps(exactIdx, chunk.orig.length)) continue;
      claim(exactIdx, chunk.orig.length);
      result.push({
        id: `fx_diff_${exactIdx}_${result.length}`,
        type: 'clinical',
        typeLabel: 'AI 문장 다듬기',
        orig: chunk.orig,
        sugg: chunk.sugg,
        desc: '원문 대비 AI 교정 diff에서 추출된 제안입니다.',
        applied: false,
        dictAdded: false,
        appliedTo: null,
        offset: exactIdx,
      });
    }
  }

  // 같은 오타가 여러 번 나오면 각 위치마다 제안해 개별 적용과 되돌리기를 유지한다.
  for (const fix of [...result]) {
    if (fix.type !== 'spell' || !fix.orig) continue;
    let index = originalDetail.indexOf(fix.orig);
    while (index >= 0) {
      if (!overlaps(index, fix.orig.length)) {
        claim(index, fix.orig.length);
        result.push({ ...fix, id: `fx_repeat_${index}_${result.length}`, offset: index });
      }
      index = originalDetail.indexOf(fix.orig, index + fix.orig.length);
    }
  }
  return result.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
}

export function applyFixAtOffset(
  detail: string,
  fx: FixSuggestion
): { nextDetail: string; applied: boolean } {
  if (
    typeof fx.offset === 'number' &&
    fx.offset >= 0 &&
    detail.slice(fx.offset, fx.offset + fx.orig.length) === fx.orig
  ) {
    return {
      nextDetail:
        detail.slice(0, fx.offset) + fx.sugg + detail.slice(fx.offset + fx.orig.length),
      applied: true,
    };
  }
  const idx = detail.indexOf(fx.orig);
  if (idx < 0) return { nextDetail: detail, applied: false };
  return {
    nextDetail: detail.slice(0, idx) + fx.sugg + detail.slice(idx + fx.orig.length),
    applied: true,
  };
}

export function undoFixAtOffset(detail: string, fx: FixSuggestion): string {
  const target = fx.appliedTo || fx.sugg;
  if (!target) return detail;
  if (
    typeof fx.offset === 'number' &&
    fx.offset >= 0 &&
    detail.slice(fx.offset, fx.offset + target.length) === target
  ) {
    return detail.slice(0, fx.offset) + fx.orig + detail.slice(fx.offset + target.length);
  }
  const searchStart = typeof fx.offset === 'number' ? Math.max(0, fx.offset - 40) : 0;
  let idx = detail.indexOf(target, searchStart);
  if (idx < 0) idx = detail.indexOf(target);
  if (idx < 0) return detail;
  return detail.slice(0, idx) + fx.orig + detail.slice(idx + target.length);
}

export function buildStructuredProposals(
  data: ParsedAdrUpdate,
  curCase: AdrCase,
  warnings: string[] = [],
  opts?: { includeDetailProposal?: boolean }
): StructuredProposal[] {
  const reportYear = curCase.meta.find(m => m.k === '보고일')?.v.match(/^\d{4}/)?.[0] || curCase.dateSort.slice(0, 4);
  const source = [curCase.rawEmr, curCase.detail].join('\n');
  const normalizeDate = (value: string) => {
    const raw = value.trim();
    // "YYYY-MM-DD" 등을 문자 그대로 채워 넣은 자리표시는 빈 값으로 둔다.
    if (/^[YMD]+[-/.][YMD]+[-/.][YMD]+$/i.test(raw)) return '';
    if (/^0{2,4}[-/.]0{1,2}[-/.]0{1,2}$/.test(raw)) return '';
    if (/^(알\s*수\s*없|미상|모름|불명|unknown)/i.test(raw)) return '';
    const match = raw.match(/^(?:(\d{4})[-/.])?(\d{1,2})[-/.](\d{1,2})$/);
    if (!match) return raw;
    const [, year, month, day] = match;
    const md = new RegExp(`(?<![\\d./-])0?${Number(month)}[-/.]0?${Number(day)}(?!\\d)`);
    const inferred = !year || (!source.includes(year) && md.test(source));
    return `${inferred ? reportYear : year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  };
  const normalizeRows = <T extends {startDate: string; endDate: string}>(rows?: T[]) =>
    rows?.map(r => ({ ...r, startDate: normalizeDate(r.startDate), endDate: normalizeDate(r.endDate) }));
  data = { ...data, adrRows: normalizeRows(data.adrRows), suspectRows: normalizeRows(data.suspectRows), concomRows: normalizeRows(data.concomRows) };
  const proposals: StructuredProposal[] = [];
  if (opts?.includeDetailProposal && data.revisedDetail && data.revisedDetail.trim() && data.revisedDetail.trim() !== curCase.detail.trim()) {
    const polished = data.revisedDetail.trim();
    proposals.push({
      id: `sp_detail_${Date.now()}`,
      kind: 'detail',
      label: '본문 정리 제안 (EMR → ADR 보고서)',
      summary: polished.slice(0, 140) + (polished.length > 140 ? '…' : ''),
      payload: { revisedDetail: polished },
      applied: false,
    });
  }
  if (data.title) {
    proposals.push({
      id: `sp_title_${Date.now()}`,
      kind: 'title',
      label: '보고서 제목 제안',
      summary: data.title,
      payload: { title: data.title },
      applied: false,
    });
  }
  if (data.patient) {
    const p = data.patient;
    const summary = [p.name, p.regNo, p.sexAge, p.dept, p.dx, p.weight, p.height, p.ward, p.reportDate, p.reporter].filter(Boolean).join(' · ');
    const existingWeight = curCase.meta.find((field) => field.k === '체중')?.v.match(/\d{1,3}(?:\.\d+)?/);
    const proposedWeight = p.weight?.match(/\d{1,3}(?:\.\d+)?/);
    const weightConflict = existingWeight && proposedWeight && Number(existingWeight[0]) !== Number(proposedWeight[0]);
    proposals.push({
      id: `sp_patient_${Date.now()}`,
      kind: 'patient',
      label: '1. 환자 정보 구조화',
      summary: summary || '환자 정보 반영',
      payload: { patient: p },
      applied: false,
      warning: weightConflict ? '체중 값이 기존 입력과 달라 확인이 필요합니다.' : undefined,
    });
  }
  if (data.adrRows && data.adrRows.length > 0) {
    const warnText = warnings.filter((w) => w.startsWith('이상반응')).join(' / ');
    proposals.push({
      id: `sp_adr_${Date.now()}`,
      kind: 'adr',
      label: `2. 이상반응 표 (${data.adrRows.length}건)`,
      summary: data.adrRows.map((r) => `${r.term}${r.startDate ? ` (${r.startDate})` : ''}`).join(', '),
      payload: { adrRows: data.adrRows },
      applied: false,
      warning: warnText || undefined,
    });
  }
  if (data.suspectRows && data.suspectRows.length > 0) {
    const warnText = warnings.filter((w) => w.startsWith('의심약') || w.includes('재투여')).join(' / ');
    proposals.push({
      id: `sp_suspect_${Date.now()}`,
      kind: 'suspect',
      label: `5. 의심의약품 표 (${data.suspectRows.length}건)`,
      summary: data.suspectRows.map((r) => `${r.drug} [${r.action}]`).join(', '),
      payload: { suspectRows: data.suspectRows },
      applied: false,
      warning: warnText || undefined,
    });
  }
  if (data.concomRows && data.concomRows.length > 0) {
    proposals.push({
      id: `sp_concom_${Date.now()}`,
      kind: 'concom',
      label: `6. 병용의약품 표 (${data.concomRows.length}건)`,
      summary: data.concomRows.map((r) => r.drug).join(', '),
      payload: { concomRows: data.concomRows },
      applied: false,
    });
  }
  if (data.opinion) {
    proposals.push({
      id: `sp_opinion_${Date.now()}`,
      kind: 'opinion',
      label: '4. 검토의견 제안',
      summary: data.opinion.slice(0, 110) + (data.opinion.length > 110 ? '…' : ''),
      payload: { opinion: data.opinion },
      applied: false,
    });
  }
  // 보고서 분리 제안: 진단이 다른 이상반응이 여러 건 감지되면 나누자고 "제안"만 한다.
  if (data.reportSplit && data.reportSplit.events.length >= 2) {
    proposals.push({
      id: `sp_split_${Date.now()}`,
      kind: 'split',
      label: '보고서 분리 제안',
      summary: `${data.reportSplit.events.map((e) => e.term).join(' · ')} — ${data.reportSplit.reason}`,
      payload: { events: data.reportSplit.events, reason: data.reportSplit.reason },
      applied: false,
    });
  }
  // 증상 묶기 제안: 하나의 진단이 여러 증상·징후를 설명하면 진단명 묶음을 "제안"만 한다.
  for (const [gi, group] of (data.symptomGroups || []).entries()) {
    proposals.push({
      id: `sp_symgroup_${Date.now()}_${gi}`,
      kind: 'symptomGroup',
      label: '증상 묶기 제안 (진단명으로 보고)',
      summary: `${group.symptoms.join(' · ')} → ${group.diagnosis}`,
      payload: { symptoms: group.symptoms, diagnosis: group.diagnosis, reason: group.reason || '' },
      applied: false,
    });
  }
  return proposals;
}

/**
 * 수락(적용) 클릭 없이는 절대 반영되지 않는 제안 종류.
 * 본문 정리는 작성 본문을 바꾸고, 보고서 분리는 문서를 새로 만들며,
 * 증상 묶기는 이상반응 표를 바꾸므로 "모두 적용" 같은 일괄 반영 경로도 타지 않게 한다.
 */
export function isConfirmOnlyProposal(kind: StructuredProposal['kind']): boolean {
  return kind === 'detail' || kind === 'split' || kind === 'symptomGroup';
}

function upsertMetaList(existing: MetaField[], patch: ParsedPatientPatch): MetaField[] {
  const next = existing.map((m) => ({ ...m }));
  const upsert = (k: string, v?: string) => {
    const clean = (v || '').trim();
    if (!clean) return;
    const hit = next.find((m) => m.k === k);
    const oldWeight = hit?.v.match(/\d+(?:\.\d+)?/)?.[0];
    const newWeight = clean.match(/\d+(?:\.\d+)?/)?.[0];
    if (hit && k === '체중' && oldWeight && newWeight && Number(oldWeight) !== Number(newWeight)) return;
    if (hit) hit.v = clean;
    else next.push({ k, v: clean });
  };
  upsert('체중', patch.weight);
  upsert('키', patch.height);
  upsert('병동', patch.ward);
  upsert('보고일', patch.reportDate);
  upsert('보고자', patch.reporter);
  upsert('성명', patch.name);
  upsert('등록번호', patch.regNo);
  upsert('성별/연령', patch.sexAge);
  upsert('진료과', patch.dept);
  upsert('주진단', patch.dx);
  return next;
}

function parseIsoTimestamp(raw: string): number | null {
  const m = (raw || '').trim().match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  const date = m[1];
  const hh = m[2] ? m[2].padStart(2, '0') : '00';
  const mm = m[3] || '00';
  const ts = Date.parse(`${date}T${hh}:${mm}:00Z`);
  return Number.isFinite(ts) ? ts : null;
}

const SYMPTOM_TIMELINE_ALIASES: Array<[string[], string[]]> = [
  [['오심', '구역'], ['오심', '구역', '울렁', 'nausea']],
  [['구토'], ['구토', 'vomit', 'emesis']],
  [['어지러움', '어지럼'], ['어지러움', '어지럼', '현기증', 'dizziness', 'dizzy']],
  [['발한', '식은땀'], ['발한', '식은땀', 'diaphoresis', 'sweat']],
  [['저혈압'], ['저혈압', 'hypotension', 'sbp']],
  [['발진'], ['발진', '홍반', 'rash', 'erythema']],
  [['두드러기'], ['두드러기', 'urticaria']],
  [['발열'], ['발열', '열감', 'fever']],
  [['오한'], ['오한', 'chills', 'rigor']],
  [['호흡곤란'], ['호흡곤란', 'dyspnea']],
];

function padClockTime(hhmm: string): string | undefined {
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

function buildDrugMatchGroups(drug: string, kpicQuery?: string): string[][] {
  const base = drug.split('(')[0].trim();
  const baseTokens = base
    .split(/[\s/+,]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3 && !/^(tab|tabs|inj|cap|sol|premix|semi|mg|ml|mcg)$/i.test(t));
  const primary = [
    base.toLowerCase(),
    (kpicQuery || '').trim().toLowerCase(),
    baseTokens[0] || '',
  ].filter((t) => t.length >= 2);
  const paren = drug.match(/\(([^)]+)\)/)?.[1] || '';
  const secondary = paren
    .split(/[/,;+·]/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 3);
  return [Array.from(new Set(primary)), Array.from(new Set(secondary))].filter((g) => g.length > 0);
}

function buildSymptomKeywords(term: string): string[] {
  const clean = term.trim().toLowerCase();
  const out = new Set<string>();
  if (clean.length >= 2) out.add(clean);
  for (const part of clean.split(/[()/,·\s]+/)) {
    if (part.length >= 2) out.add(part);
  }
  for (const [triggers, aliases] of SYMPTOM_TIMELINE_ALIASES) {
    if (triggers.some((t) => clean.includes(t))) {
      for (const a of aliases) out.add(a);
    }
  }
  return Array.from(out);
}

function isNonAdministeredOrUncertain(text: string): boolean {
  const denied = /미\s*(?:투여|투약|복용|주입)|(?:투여|투약|복용|주입)(?:\s*\([^)]*\))?\s*(?:안\s*(?:함|했|하|됨)|하지\s*않|못\s*(?:함|했|하))/;
  const uncertain = /(?:투여|투약|복용|주입)\s*(?:예정|여부)/;
  const completed = /(?:투여|투약|복용|주입)\s*(?:함|했|하였|하였습니다|완료|됨)/;
  return denied.test(text) || /거부|누락|보류|미기록|미확인|확인\s*필요|기록\s*없음/.test(text) || (uncertain.test(text) && !completed.test(text));
}

function hasPerformedAdministration(text: string): boolean {
  return /(?:투여|투약|복용|주입)(?:\s*(?:함|했|하였|완료|됨|개시|시작)|\s*\(\d{1,2}:\d{2}\)|\s*:\s*\d{1,2}:\d{2}|(?=\s*[.!]?\s*$))/.test(text);
}

function extractClockTimeFromCase(
  c: AdrCase,
  rawDate: string,
  keywordGroups: string[][],
  noteHint: string | undefined,
  mode: 'drugStart' | 'drugEnd' | 'adrOnset' | 'adrEnd',
  fullDrugName?: string
): { date: string; clockTime?: string } {
  const trimmedDate = rawDate.trim();
  const inlineMatch = trimmedDate.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?/);
  const date = inlineMatch ? inlineMatch[1] : trimmedDate;
  if (inlineMatch?.[2]) {
    const padded = padClockTime(inlineMatch[2]);
    if (padded) return { date, clockTime: padded };
  }

  if (noteHint) {
    const hint = noteHint.trim();
    const contextual =
      mode === 'drugEnd'
        ? hint.match(/(?:중단|중지|종료|보류)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) || hint.match(/(\d{1,2}:\d{2})\s*(?:중단|중지|종료|보류)/)
        : mode === 'drugStart'
        ? hint.match(/(?:투여|투약|복용|주입|개시|시작)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) ||
          hint.match(/(\d{1,2}:\d{2})\s*(?:투여|투약|복용|주입)/)
        : mode === 'adrOnset'
          ? hint.match(/(?:발현|발생|호소)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) ||
            hint.match(/(\d{1,2}:\d{2})\s*(?:발현|발생|호소)/)
          : hint.match(/(?:회복|소실|종료|없음)\s*(?:\(|:|\s)\s*(\d{1,2}:\d{2})/) ||
            hint.match(/(\d{1,2}:\d{2})\s*(?:회복|소실|종료|없음)/);
    if (contextual?.[1] && !(mode === 'drugStart' && (isNonAdministeredOrUncertain(hint) || !hasPerformedAdministration(hint)))) {
      const padded = padClockTime(contextual[1]);
      if (padded) return { date, clockTime: padded };
    }
    if (mode !== 'drugEnd' && !(mode === 'adrOnset' && /없음|소실|호전|회복|감소|완화|종료|괜찮/.test(hint)) && (mode !== 'drugStart' || (/^\d{1,2}:\d{2}$/.test(hint) && !isNonAdministeredOrUncertain(hint)))) {
      const anyTime = hint.match(/\b(\d{1,2}:\d{2})\b/);
      if (anyTime?.[1]) {
        const padded = padClockTime(anyTime[1]);
        if (padded) return { date, clockTime: padded };
      }
    }
  }

  const lines = [c.detail, c.rawEmr].filter(Boolean).join('\n').split(/\r?\n/);
  const hasAnyDateHeader = lines.some((l) => /(?:^#\s*|^\s*)(?:20)?\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/.test(l));
  const reportYear = date.slice(0, 4) || c.dateSort.slice(0, 4);
  const recoveryRe = /(?:없음|소실|호전|회복|감소|완화|종료|괜찮)/;

  const scanForGroup = (keywords: string[]): string | undefined => {
    if (keywords.length === 0) return undefined;
    let currentDate: string | undefined;
    let currentTime: string | undefined;
    const hits = new Set<string>();
    for (const line of lines) {
      const headerMatch = line.match(/^\s*#\s*(?:(20\d{2})|(\d{2}))[-/.](\d{1,2})[-/.](\d{1,2})\b/);
      if (headerMatch) {
        const y = headerMatch[1] || `${reportYear.slice(0, 2)}${headerMatch[2]}`;
        currentDate = `${y}-${headerMatch[3].padStart(2, '0')}-${headerMatch[4].padStart(2, '0')}`;
        const headerClock = line.slice(headerMatch[0].length).match(/^\s+(\d{1,2}:\d{2})\b/);
        currentTime = headerClock ? padClockTime(headerClock[1]) : undefined;
      }
      const standaloneDate = line.match(/^\s*(\d{4}-\d{2}-\d{2})\b/);
      if (standaloneDate) {
        currentDate = standaloneDate[1];
        const datedClock = line.slice(standaloneDate[0].length).match(/^\s+(\d{1,2}:\d{2})\b/);
        currentTime = datedClock ? padClockTime(datedClock[1]) : undefined;
      }
      const lineTimeMatch = line.match(/^\s*(?:[-*·]\s*)?(\d{1,2}:\d{2})(?:경)?\b/);
      if (lineTimeMatch) {
        currentTime = padClockTime(lineTimeMatch[1]);
      } else if (!/^\s*[-*]/.test(line) && !/^\s+\S/.test(line) && line.trim() !== '') {
        if (!headerMatch && !standaloneDate) {
          const inline = line.match(/\b(\d{1,2}:\d{2})(?:에|경)?\b/);
          const phase = mode === 'drugStart' ? /투여|투약|복용|주입/ : mode === 'drugEnd' ? /중단|중지|종료|보류/ : mode === 'adrEnd' ? recoveryRe : /발현|발생|호소/;
          const matchesSubject = keywords.some((kw) => line.toLowerCase().includes(kw));
          currentTime = inline && matchesSubject && phase.test(line) && !/(?:NRS|SBP|DBP|비율|체중)/i.test(line)
            ? padClockTime(inline[1]) : undefined;
        }
      }

      const dateMatches = !hasAnyDateHeader || !currentDate || currentDate === date;
      if (!dateMatches || !currentTime) continue;

      const lowLine = line.toLowerCase();
      if (!keywords.some((kw) => lowLine.includes(kw))) continue;
      const cessation = /중단|중지|종료|보류/.test(line);
      if (mode === 'drugStart') {
        const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
        const bareItem = line.match(/^\s*[-*·]\s*(.+?)\s*$/)?.[1];
        const exactItem = !!bareItem && !!fullDrugName && normalize(bareItem) === normalize(fullDrugName);
        const name = normalize(fullDrugName?.split('(')[0] || '');
        const positive = !!name && normalize(line).includes(name) && hasPerformedAdministration(line) && !/병력|알레르기|과거력/.test(line) && !isNonAdministeredOrUncertain(line);
        if (cessation || (!exactItem && !positive)) continue;
      }
      if (mode === 'drugEnd' && !cessation) continue;

      if (mode === 'adrEnd') {
        if (recoveryRe.test(line)) hits.add(currentTime);
        continue;
      }
      if (mode === 'adrOnset' && recoveryRe.test(line)) continue;
      hits.add(currentTime);
    }
    return hits.size === 1 ? [...hits][0] : undefined;
  };

  for (const group of keywordGroups) {
    const hit = scanForGroup(group);
    if (hit) return { date, clockTime: hit };
  }
  return { date };
}

export function buildTimelineFromCase(c: AdrCase): TimelineEvent[] {
  interface RawNode {
    sortKey: string;
    role: 'suspect' | 'concom' | 'adr';
    time: string;
    endTime?: string;
    label: string;
    tag: string;
    adr: boolean;
    detail: string;
  }
  const raw: RawNode[] = [];

  for (const s of c.suspectRows) {
    if (isPlaceholderText(s.drug)) continue;
    const drugLabel = s.drug.split('(')[0].trim() || s.drug;
    const rawStart = s.startDate.trim();
    const rawEnd = s.endDate.trim();
    if (rawStart) {
      const startInfo = extractClockTimeFromCase(
        c,
        rawStart,
        buildDrugMatchGroups(s.drug, s.kpicQuery),
        s.doseNote,
        'drugStart',
        s.drug
      );
      const endInfo = rawEnd
        ? extractClockTimeFromCase(c, rawEnd, buildDrugMatchGroups(s.drug, s.kpicQuery), s.action, 'drugEnd')
        : undefined;
      const timeDisplay = startInfo.clockTime ? `${startInfo.date} ${startInfo.clockTime}` : startInfo.date;
      const endDisplay = endInfo
        ? endInfo.clockTime
          ? `${endInfo.date} ${endInfo.clockTime}`
          : endInfo.date
        : '';
      const clockSort = startInfo.clockTime || '00:00';
      raw.push({
        sortKey: `${startInfo.date}_${clockSort}_0_${drugLabel}`,
        role: 'suspect',
        time: timeDisplay,
        endTime: endDisplay && endDisplay !== timeDisplay ? endDisplay : undefined,
        label: drugLabel,
        tag: '의심약 · 투약 개시',
        adr: false,
        detail: [rawEnd ? `${startInfo.date} ~ ${endInfo?.date || rawEnd}` : '', s.dose ? `용량 ${s.dose}` : '', s.indication]
          .filter(Boolean)
          .join(' · ') || '의심약 투여 시작',
      });
    }
    if (rawEnd) {
      const endInfo = extractClockTimeFromCase(
        c,
        rawEnd,
        buildDrugMatchGroups(s.drug, s.kpicQuery),
        s.action,
        'drugEnd'
      );
      const endDisplay = endInfo.clockTime ? `${endInfo.date} ${endInfo.clockTime}` : endInfo.date;
      const clockSort = endInfo.clockTime || '23:59';
      raw.push({
        sortKey: `${endInfo.date}_${clockSort}_3_${drugLabel}`,
        role: 'suspect',
        time: endDisplay,
        label: drugLabel,
        tag: s.action && s.action !== '알 수 없음' ? `의심약 · ${s.action}` : '의심약 · 투여 종료',
        adr: false,
        detail: s.rechallenge || '투약 종료/조치',
      });
    }
  }

  for (const cm of c.concomRows) {
    if (isPlaceholderText(cm.drug)) continue;
    const drugLabel = cm.drug.split('(')[0].trim() || cm.drug;
    const rawStart = cm.startDate.trim();
    const rawEnd = cm.endDate.trim();
    if (rawStart) {
      const startInfo = extractClockTimeFromCase(
        c,
        rawStart,
        buildDrugMatchGroups(cm.drug, cm.kpicQuery),
        cm.note,
        'drugStart',
        cm.drug
      );
      const timeDisplay = startInfo.clockTime ? `${startInfo.date} ${startInfo.clockTime}` : startInfo.date;
      const clockSort = startInfo.clockTime || '00:00';
      raw.push({
        sortKey: `${startInfo.date}_${clockSort}_1_${drugLabel}`,
        role: 'concom',
        time: timeDisplay,
        endTime: rawEnd && rawEnd !== rawStart ? rawEnd : undefined,
        label: drugLabel,
        tag: '병용',
        adr: false,
        detail: [rawEnd ? `${rawStart} ~ ${rawEnd}` : '', cm.doseNote || cm.dose, cm.note || cm.action]
          .filter(Boolean)
          .join(' · ') || '병용약 투여',
      });
    }
  }

  for (const a of c.adrRows) {
    if (isPlaceholderText(a.term)) continue;
    const rawStart = a.startDate.trim();
    const rawEnd = a.endDate.trim();
    const symptomKw = [buildSymptomKeywords(a.term)];
    if (rawStart) {
      const onsetInfo = extractClockTimeFromCase(c, rawStart, symptomKw, a.timeNote, 'adrOnset');
      const endInfo = rawEnd ? extractClockTimeFromCase(c, rawEnd, symptomKw, a.timeNote, 'adrEnd') : undefined;
      const timeDisplay = onsetInfo.clockTime ? `${onsetInfo.date} ${onsetInfo.clockTime}` : onsetInfo.date;
      const endDisplay = endInfo
        ? endInfo.clockTime
          ? `${endInfo.date} ${endInfo.clockTime}`
          : endInfo.date
        : '';
      const clockSort = onsetInfo.clockTime || '00:00';
      raw.push({
        sortKey: `${onsetInfo.date}_${clockSort}_2_${a.term}`,
        role: 'adr',
        time: timeDisplay,
        endTime: endDisplay && endDisplay !== timeDisplay ? endDisplay : undefined,
        label: a.term,
        tag: '이상반응 발현',
        adr: true,
        detail: [rawEnd ? `${onsetInfo.date} ~ ${endInfo?.date || rawEnd}` : '', a.sae, a.action].filter(Boolean).join(' · ') || '이상반응 발생',
      });
    }
    if (rawEnd) {
      const endInfo = extractClockTimeFromCase(c, rawEnd, symptomKw, a.timeNote, 'adrEnd');
      const endDisplay = endInfo.clockTime ? `${endInfo.date} ${endInfo.clockTime}` : endInfo.date;
      const clockSort = endInfo.clockTime || '23:59';
      raw.push({
        sortKey: `${endInfo.date}_${clockSort}_4_${a.term}`,
        role: 'adr',
        time: endDisplay,
        label: a.term,
        tag: a.outcome || '경과 추적',
        adr: true,
        detail: '증상 회복/종료 시점',
      });
    }
  }

  raw.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  if (raw.length === 0) return c.timeline;

  const timestamps = raw
    .flatMap((ev) => [parseIsoTimestamp(ev.time), ev.endTime ? parseIsoTimestamp(ev.endTime) : null])
    .filter((v): v is number => v !== null);
  const minTs = timestamps.length > 0 ? Math.min(...timestamps) : null;
  const maxTs = timestamps.length > 0 ? Math.max(...timestamps) : null;
  const spanTs = minTs !== null && maxTs !== null && maxTs > minTs ? maxTs - minTs : 0;

  return raw.map((ev) => {
    const startTs = parseIsoTimestamp(ev.time);
    const endTs = ev.endTime ? parseIsoTimestamp(ev.endTime) : null;
    // 동일 시각(또는 날짜만 있는 단일 일자) 사건은 인위적으로 엇갈리게 퍼뜨리지 않고 같은 위치에 정렬한다.
    const pct =
      spanTs > 0 && startTs !== null
        ? Math.round(6 + ((startTs - (minTs as number)) / spanTs) * 84)
        : 50;
    let endPct: number | undefined;
    if (ev.endTime) {
      if (spanTs > 0 && endTs !== null && endTs > (startTs ?? -1)) {
        endPct = Math.min(95, Math.max(pct + 8, Math.round(6 + ((endTs - (minTs as number)) / spanTs) * 84)));
      } else {
        endPct = Math.min(95, pct + 18);
      }
    }
    return {
      time: ev.time,
      role: ev.role,
      label: ev.label,
      tag: ev.tag,
      pct,
      endPct,
      single: !endPct,
      adr: ev.adr,
      detail: ev.detail,
    };
  });
}

export function parseTimelineTime(value: string): { date: string; clock?: string } | null {
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?$/);
  if (!match || !isValidIsoDate(match[1])) return null;
  const clock = match[2] ? padClockTime(match[2]) : undefined;
  return match[2] && !clock ? null : { date: match[1], clock };
}

export function groupTimelineEvents(events: TimelineEvent[]): Array<{ time: string; items: TimelineEvent[] }> {
  const groups: Array<{ time: string; items: TimelineEvent[] }> = [];
  const isAdministration = (event: TimelineEvent) => !event.adr && /^(?:의심약 · )?투약 개시$|^병용$/.test(event.tag);
  for (const item of events) {
    const parsed = parseTimelineTime(item.time);
    const group = parsed?.clock && isAdministration(item)
      ? groups.find((candidate) => parseTimelineTime(candidate.time)?.date === parsed.date &&
          parseTimelineTime(candidate.time)?.clock === parsed.clock && candidate.items.every((event) =>
            isAdministration(event) && event.label.trim().toLowerCase() !== item.label.trim().toLowerCase()))
      : undefined;
    if (group) group.items.push(item);
    else groups.push({ time: item.time, items: [item] });
  }
  return groups;
}

// Preserve saved and manually added events; only fill a missing clock from one matching structured event.
export function timelineForDisplay(c: AdrCase): TimelineEvent[] {
  const saved = c.timeline || [];
  if (!saved.length) return saved;
  const generated = buildTimelineFromCase(c);
  const resolved = saved.map((event) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(event.time)) return event;
    const candidates = generated.filter((item) => item.label === event.label && item.tag === event.tag &&
      item.time.startsWith(`${event.time} `) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(item.time));
    return candidates.length === 1 ? { ...event, time: candidates[0].time } : event;
  });
  const dates = new Set(resolved.map((event) => parseTimelineTime(event.time)?.date).filter(Boolean));
  for (const date of dates) {
    const positions = resolved.flatMap((event, index) => parseTimelineTime(event.time)?.date === date ? [index] : []);
    const ordered = positions.map((index) => resolved[index]).sort((a, b) => {
      const left = parseTimelineTime(a.time)?.clock;
      const right = parseTimelineTime(b.time)?.clock;
      return left && right ? left.localeCompare(right) : left ? -1 : right ? 1 : 0;
    });
    positions.forEach((position, index) => { resolved[position] = ordered[index]; });
  }
  return resolved;
}

export function applyStructuredProposal(prev: AdrCase, proposal: StructuredProposal): AdrCase {
  // 보고서 분리는 문서를 새로 만드는 동작이라 App(화면) 단계에서만 실행한다.
  if (proposal.kind === 'split') return prev;
  if (proposal.kind === 'patient' && proposal.payload.patient) {
    const incoming = String((proposal.payload.patient as ParsedPatientPatch).weight || '').match(/\d+(?:\.\d+)?/)?.[0];
    const existing = prev.meta.find((field) => field.k === '체중')?.v.match(/\d+(?:\.\d+)?/)?.[0];
    if (incoming && existing && Number(incoming) !== Number(existing)) {
      const pending = prev.pendingProposals || [];
      const held = { ...proposal, applied: false, warning: '기존 체중과 제안 체중이 다릅니다. 환자 정보를 확인한 뒤 다시 적용해 주세요.' };
      return { ...prev, pendingProposals: pending.some((item) => item.id === proposal.id) ? pending.map((item) => item.id === proposal.id ? held : item) : [...pending, held] };
    }
  }
  let next: AdrCase = { ...prev };
  if (proposal.kind === 'detail' && typeof proposal.payload.revisedDetail === 'string') {
    const nextDetail = proposal.payload.revisedDetail;
    next.originalDetail = prev.originalDetail ?? prev.detail;
    next.detail = nextDetail;
    next.customDetailEdited = true;
    next.isBlank = false;
    next.fixes = prev.fixes.filter((fx) => {
      if (fx.applied || fx.dictAdded) return true;
      return Boolean(fx.orig && nextDetail.includes(fx.orig));
    });
  } else if (proposal.kind === 'title' && typeof proposal.payload.title === 'string') {
    next.title = proposal.payload.title;
    next.isBlank = false;
  } else if (proposal.kind === 'patient' && proposal.payload.patient) {
    const p = proposal.payload.patient as ParsedPatientPatch;
    next.showMeta = true;
    next.isBlank = false;
    next.meta = upsertMetaList(next.meta, p);
    if (p.name) next.patientName = p.name;
    if (p.regNo) next.regNo = p.regNo;
    if (p.sexAge) next.sexAge = p.sexAge;
    if (p.dept) next.dept = p.dept;
    if (p.dx) next.dx = p.dx;
  } else if (proposal.kind === 'adr' && Array.isArray(proposal.payload.adrRows)) {
    next.adrRows = proposal.payload.adrRows as AdrRow[];
    next.isBlank = false;
  } else if (proposal.kind === 'suspect' && Array.isArray(proposal.payload.suspectRows)) {
    const rows = proposal.payload.suspectRows as SuspectRow[];
    next.suspectRows = rows;
    next.isBlank = false;
    if (rows[0]?.drug && !isPlaceholderText(rows[0].drug)) {
      next.suspectedDrug = rows[0].drug;
    }
  } else if (proposal.kind === 'concom' && Array.isArray(proposal.payload.concomRows)) {
    next.concomRows = proposal.payload.concomRows as ConcomRow[];
    next.isBlank = false;
  } else if (proposal.kind === 'symptomGroup') {
    // 사용자가 적용을 눌렀을 때만 증상 행을 하나의 진단명 행으로 묶는다.
    const symptoms = Array.from(new Set((Array.isArray(proposal.payload.symptoms) ? proposal.payload.symptoms : [])
      .map((s) => String(s || '').trim())
      .filter(Boolean)));
    const diagnosis = String(proposal.payload.diagnosis || '').trim();
    const matchedIdx: number[] = [];
    next.adrRows.forEach((r, idx) => {
      if (symptoms.includes(r.term.trim())) matchedIdx.push(idx);
    });
    if (diagnosis && symptoms.length >= 2 && symptoms.every((symptom) => next.adrRows.some((row) => row.term.trim() === symptom))) {
      const matched = matchedIdx.map((i) => next.adrRows[i]);
      const differs = (pick: (r: AdrRow) => string) => new Set(matched.map((row) => pick(row).trim()).filter(Boolean)).size > 1;
      if (differs((r) => r.startDate) || differs((r) => r.endDate) || differs((r) => r.outcome)) {
        next.pendingProposals = (next.pendingProposals || []).map((p) => p.id === proposal.id
          ? { ...p, warning: '증상별 날짜 또는 회복 결과가 다릅니다. 표에서 확인한 뒤 다시 적용해 주세요.' } : p);
        return next;
      }
      const firstNonEmpty = (pick: (r: AdrRow) => string) =>
        matched.map((r) => pick(r).trim()).find(Boolean) || '';
      if (isEndBeforeStart(firstNonEmpty((r) => r.startDate), firstNonEmpty((r) => r.endDate))) {
        next.pendingProposals = (next.pendingProposals || []).map((p) => p.id === proposal.id ? { ...p, warning: '묶은 날짜의 종료일이 발현일보다 빠릅니다. 표를 확인해 주세요.' } : p);
        return next;
      }
      // 묶은 진단의 중대성은 증상들 중 가장 무거운 값을 따른다.
      const saeRank = (sae: string) => {
        const s = sae.trim();
        if (!s) return 0;
        if (/사망/.test(s)) return 5;
        if (/생명위협/.test(s)) return 4;
        if (/장애|기형/.test(s)) return 3;
        if (/중대/.test(s) && !/비중대/.test(s)) return 2;
        return 1;
      };
      const merged: AdrRow = {
        ...matched[0],
        term: diagnosis,
        meddra: '',
        startDate: firstNonEmpty((r) => r.startDate),
        endDate: firstNonEmpty((r) => r.endDate),
        timeNote: Array.from(new Set(matched.map((r) => r.timeNote.trim()).filter(Boolean))).join(' · '),
        outcome: firstNonEmpty((r) => r.outcome),
        sae: matched.map((r) => r.sae).reduce((worst, cur) => (saeRank(cur) > saeRank(worst) ? cur : worst), ''),
        action: Array.from(new Set(matched.map((r) => r.action.trim()).filter(Boolean))).join(' · '),
      };
      const drop = new Set(matchedIdx);
      next.adrRows = next.adrRows
        .map((r, idx) => (idx === matchedIdx[0] ? merged : r))
        .filter((_, idx) => idx === matchedIdx[0] || !drop.has(idx));
      next.isBlank = false;
      // 묶인 증상의 쌍별 평가 항목은 더 이상 대응 행이 없으므로 정리한다.
      const keptTerms = new Set(next.adrRows.map((r) => r.term.trim()));
      const keptPairs = (next.evalSummary.pairEvals || []).filter((p) => keptTerms.has(p.term.trim()));
      next.evalSummary = { ...next.evalSummary, who: '미평가', kor: '미평가', naranjo: '미평가', ctcae: '미평가', kaersBox: '', emrBox: '', conditions: [], doubts: [], pairEvals: keptPairs, whoChecks: undefined, korItems: undefined, naranjoItems: undefined, ctcaeGrades: undefined, saeItems: undefined };
    } else {
      // 표에 묶을 증상 행이 없으면 반영하지 않고 이유만 카드에 표시한다.
      next.pendingProposals = (next.pendingProposals || []).map((p) =>
        p.id === proposal.id
          ? { ...p, warning: '이상반응 표에서 해당 증상 행을 찾지 못했습니다. 표 제안을 먼저 적용했는지 확인해 주세요.' }
          : p
      );
      return next;
    }
  } else if (proposal.kind === 'opinion' && typeof proposal.payload.opinion === 'string') {
    next.opinion = proposal.payload.opinion;
    next.showOpinion = true;
    next.customOpinionEdited = true;
    next.isBlank = false;
  }

  const drug = getDerivedDrug(next);
  if (drug) {
    next.suspectedDrug = drug;
    const adrTerm = next.adrRows.find((a) => !isPlaceholderText(a.term))?.term || '';
    if (!next.shortLabel || next.shortLabel === '새 보고서') {
      next.shortLabel = [next.patientName || '환자', drug, adrTerm].filter(Boolean).join(' · ');
    }
  }
  next.severityRank = getDerivedSeverityRank(next);
  next.timeline = buildTimelineFromCase(next);
  next.pendingProposals = (next.pendingProposals || []).map((p) =>
    p.id === proposal.id ? { ...p, applied: true, rejected: false } : p
  );
  return next;
}

export function applyAllStructuredProposals(prev: AdrCase): AdrCase {
  let next = prev;
  for (const prop of prev.pendingProposals || []) {
    // 분리·증상 묶기는 사용자가 카드에서 직접 수락할 때만 반영한다.
    if (isConfirmOnlyProposal(prop.kind)) continue;
    if (!prop.applied && !prop.rejected) {
      next = applyStructuredProposal(next, prop);
    }
  }
  return next;
}

export function computeReviewHash(c: AdrCase): string {
  return JSON.stringify({
    title: c.title.trim(),
    detail: c.detail.trim(),
    opinion: c.opinion.trim(),
    meta: c.meta,
    adrRows: c.adrRows,
    suspectRows: c.suspectRows,
    concomRows: c.concomRows,
  });
}
