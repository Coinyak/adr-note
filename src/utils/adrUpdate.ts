import {
  KAERS_DRUG_ACTIONS,
  KAERS_OUTCOMES,
  KAERS_RECHALLENGE_OPTS,
  KAERS_SAE_OPTS,
} from '../constants/kaers';
import type {
  AdrCase,
  AdrRow,
  ConcomRow,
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

export function isEndBeforeStart(start: string, end: string): boolean {
  const s = start.trim();
  const e = end.trim();
  if (!s || !e) return false;
  if (!isValidIsoDate(s) || !isValidIsoDate(e)) return false;
  return e < s;
}

export function collectCaseDateAndFieldWarnings(c: AdrCase): string[] {
  const warns: string[] = [];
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
    if (r.startDate.trim() && !isValidIsoDate(r.startDate)) {
      warns.push(`${label} 시작일("${r.startDate}") 형식이 유효하지 않습니다.`);
    }
    if (r.endDate.trim() && !isValidIsoDate(r.endDate)) {
      warns.push(`${label} 종료일("${r.endDate}") 형식이 유효하지 않습니다.`);
    }
    if (isEndBeforeStart(r.startDate, r.endDate)) {
      warns.push(`${label} 종료일(${r.endDate})이 시작일(${r.startDate})보다 빠릅니다.`);
    }
  });
  c.concomRows.forEach((r, idx) => {
    const label = !isPlaceholderText(r.drug) ? r.drug : `병용약 ${idx + 1}행`;
    if (r.startDate.trim() && !isValidIsoDate(r.startDate)) {
      warns.push(`${label} 시작일("${r.startDate}") 형식이 유효하지 않습니다.`);
    }
    if (r.endDate.trim() && !isValidIsoDate(r.endDate)) {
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
  const saeText = c.adrRows.map((a) => a.sae).join(' ');
  if (/사망|생명/.test(saeText)) return 4;
  if (/입원|중대/.test(saeText) && !/비중대/.test(saeText)) return Math.max(3, c.severityRank || 0);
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
  name?: string;
  regNo?: string;
  sexAge?: string;
  dept?: string;
  dx?: string;
}

export interface ParsedAdrUpdate {
  title?: string;
  detail?: string;
  revisedDetail?: string;
  edits?: ParsedAdrEdit[];
  opinion?: string;
  patient?: ParsedPatientPatch;
  adrRows?: AdrRow[];
  suspectRows?: SuspectRow[];
  concomRows?: ConcomRow[];
  causality?: {
    who?: string;
    kor?: string;
    naranjo?: string;
    ctcae?: string;
    kaersBox?: string;
    emrBox?: string;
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
  if (/회복중|호전중/.test(s)) return '회복중';
  if (/후유/.test(s)) return '후유증 남음';
  if (/사망/.test(s)) return '사망';
  if (/회복|소실|완치|호전/.test(s)) return '회복됨';
  if (/모름|미상/.test(s)) return '모름';
  warnings.push(`이상반응 "${label}" 회복여부("${s}") 확인 필요`);
  return '';
}

function normalizeSae(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '비중대';
  if ((KAERS_SAE_OPTS as readonly string[]).includes(s)) return s;
  if (/비중대|경미/.test(s)) return '비중대';
  if (/사망/.test(s)) return '중대 (사망)';
  if (/생명/.test(s)) return '중대 (생명 위협)';
  if (/입원/.test(s)) return '중대 (입원·입원기간 연장)';
  if (/장애/.test(s)) return '중대 (영구적 장애)';
  if (/기형/.test(s)) return '중대 (선천성 기형)';
  if (/중대|의학적/.test(s)) return '중대 (의학적으로 중요)';
  warnings.push(`이상반응 "${label}" 중대성("${s}") 확인 필요`);
  return '비중대';
}

function normalizeDrugAction(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '알 수 없음';
  if ((KAERS_DRUG_ACTIONS as readonly string[]).includes(s)) return s;
  if (/중단|중지|변경/.test(s)) return '투여중지';
  if (/감량|감소/.test(s)) return '용량감소';
  if (/증량|증가/.test(s)) return '용량증가';
  if (/유지|동일|변경없음/.test(s)) return '용량변경없음';
  if (/해당/.test(s)) return '해당사항 없음';
  if (/모름|미상|알 수 없음/.test(s)) return '알 수 없음';
  warnings.push(`약물 "${label}" 투여 조치("${s}") 확인 필요`);
  return '알 수 없음';
}

function normalizeRechallenge(raw: unknown, warnings: string[], label: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '재투여하지 않음';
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

export function parseAdrUpdateResponse(rawReply: string): ParseAdrUpdateResult {
  const adrMatch = rawReply.match(/```adr-update\s*([\s\S]*?)```/i);
  const jsonFallback =
    !adrMatch ? rawReply.match(/```json\s*([\s\S]*?)```/i) : null;
  const blockMatch = adrMatch || jsonFallback;

  if (!blockMatch) {
    return {
      ok: false,
      reason: 'missing_block',
      rawReply,
      cleanReply: rawReply.trim(),
    };
  }

  const rawJson = blockMatch[1].trim();
  const cleanReply = rawReply.replace(blockMatch[0], '').trim();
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
    const patient: ParsedPatientPatch = {
      name: asTrimmedString(p.name) || undefined,
      regNo: asTrimmedString(p.regNo) || undefined,
      sexAge: asTrimmedString(p.sexAge) || undefined,
      dept: asTrimmedString(p.dept) || undefined,
      dx: asTrimmedString(p.dx) || undefined,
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
        dose: asTrimmedString(r.dose) || '1',
        doseNote: asTrimmedString(r.doseNote),
        freq: asTrimmedString(r.freq) || '1',
        interval: asTrimmedString(r.interval) || '1',
        startDate: asTrimmedString(r.startDate),
        endDate: asTrimmedString(r.endDate),
        indication: asTrimmedString(r.indication),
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
        dose: asTrimmedString(r.dose) || '1',
        doseNote: asTrimmedString(r.doseNote),
        freq: asTrimmedString(r.freq) || '1',
        interval: asTrimmedString(r.interval) || '1',
        startDate: asTrimmedString(r.startDate),
        endDate: asTrimmedString(r.endDate),
        indication: asTrimmedString(r.indication),
        meddraCode: asTrimmedString(r.meddraCode),
        action: normalizeDrugAction(r.action, warnings, drug),
        note: asTrimmedString(r.note),
      });
    }
    if (rows.length > 0) data.concomRows = rows;
  }

  if (obj.causality && typeof obj.causality === 'object' && !Array.isArray(obj.causality)) {
    const c = obj.causality as Record<string, unknown>;
    const causality = {
      who: asTrimmedString(c.who) || undefined,
      kor: asTrimmedString(c.kor) || undefined,
      naranjo: asTrimmedString(c.naranjo) || undefined,
      ctcae: asTrimmedString(c.ctcae) || undefined,
      kaersBox: asTrimmedString(c.kaersBox) || undefined,
      emrBox: asTrimmedString(c.emrBox) || undefined,
    };
    if (Object.values(causality).some(Boolean)) data.causality = causality;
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
  _curCase: AdrCase,
  warnings: string[] = []
): StructuredProposal[] {
  const proposals: StructuredProposal[] = [];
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
    const summary = [p.name, p.regNo, p.sexAge, p.dept, p.dx].filter(Boolean).join(' · ');
    proposals.push({
      id: `sp_patient_${Date.now()}`,
      kind: 'patient',
      label: '1. 환자 정보 구조화',
      summary: summary || '환자 정보 반영',
      payload: { patient: p },
      applied: false,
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
  return proposals;
}

function upsertMetaList(existing: MetaField[], patch: ParsedPatientPatch): MetaField[] {
  const next = existing.map((m) => ({ ...m }));
  const upsert = (k: string, v?: string) => {
    const clean = (v || '').trim();
    if (!clean) return;
    const hit = next.find((m) => m.k === k);
    if (hit) hit.v = clean;
    else next.push({ k, v: clean });
  };
  upsert('성명', patch.name);
  upsert('등록번호', patch.regNo);
  upsert('성별/연령', patch.sexAge);
  upsert('진료과', patch.dept);
  upsert('주진단', patch.dx);
  return next;
}

export function buildTimelineFromCase(c: AdrCase): TimelineEvent[] {
  const raw: Array<{ sortKey: string; label: string; tag: string; adr: boolean; detail: string }> = [];
  for (const s of c.suspectRows) {
    if (isPlaceholderText(s.drug)) continue;
    if (s.startDate.trim()) {
      raw.push({
        sortKey: `${s.startDate}_1`,
        label: s.drug,
        tag: '투약 개시',
        adr: false,
        detail: [s.dose ? `용량 ${s.dose}` : '', s.indication].filter(Boolean).join(' · ') || '의심약 투여 시작',
      });
    }
    if (s.endDate.trim()) {
      raw.push({
        sortKey: `${s.endDate}_3`,
        label: s.drug,
        tag: s.action && s.action !== '알 수 없음' ? s.action : '투여 종료',
        adr: false,
        detail: s.rechallenge || '투약 종료/조치',
      });
    }
  }
  for (const a of c.adrRows) {
    if (isPlaceholderText(a.term)) continue;
    if (a.startDate.trim()) {
      raw.push({
        sortKey: `${a.startDate}_2`,
        label: a.term,
        tag: '이상반응 발현',
        adr: true,
        detail: [a.sae, a.action].filter(Boolean).join(' · ') || '이상반응 발생',
      });
    }
    if (a.endDate.trim()) {
      raw.push({
        sortKey: `${a.endDate}_4`,
        label: a.term,
        tag: a.outcome || '경과 추적',
        adr: true,
        detail: '증상 회복/종료 시점',
      });
    }
  }
  raw.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  if (raw.length === 0) return c.timeline;
  const total = Math.max(1, raw.length - 1);
  return raw.map((ev, idx) => ({
    time: ev.sortKey.slice(0, 10),
    label: ev.label,
    tag: ev.tag,
    pct: raw.length === 1 ? 50 : Math.round((idx / total) * 100),
    single: true,
    adr: ev.adr,
    detail: ev.detail,
  }));
}

export function applyStructuredProposal(prev: AdrCase, proposal: StructuredProposal): AdrCase {
  let next: AdrCase = { ...prev };
  if (proposal.kind === 'title' && typeof proposal.payload.title === 'string') {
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
