import { isDirectEntryOption } from './clarificationOptions';
import { normalizeDrugAction, normalizeOutcome, normalizeRechallenge, normalizeSae } from './kaersValues';
import type {
  AdrRow,
  ClarificationFact,
  ClarificationValue,
  ClarificationPreview,
  QuestionsStatus,
  CausalityChecklistItem,
  ConcomRow,
  EditQuestionItem,
  EditQuestionOption,
  SuspectRow,
} from '../types/adr';
import { isPlaceholderText, isUnknownText } from './casePlaceholder';
import { parseClearedCells, type ClearedCell } from './clearedCells';
import { hyphenateCompactDate } from './dateValidation';
import { drugKeyForRow } from '../domain/verification/numericEvidence';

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
  questionsStatus?: QuestionsStatus;
  facts?: ClarificationFact[];
  clinicalTags?: string[];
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
  clearedCells?: ClearedCell[];
  reportSplit?: ParsedReportSplit;
  symptomGroups?: ParsedSymptomGroup[];
  causality?: {
    who?: string;
    kor?: string;
    naranjo?: string;
    ctcae?: string;
    ctcaeReason?: string;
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

/** 문자열 안의 줄바꿈·탭과, `$\mu$g`처럼 JSON에 없는 역슬래시 때문에 답 전체를 버리지 않게 바로잡는다. 글자는 바꾸지 않는다. */
export function repairJsonStrings(raw: string): string {
  // 수식 안의 `\nu`·`\text`는 줄바꿈·탭이 아니라 명령이다. 이미 `\\`로 적은 것은 그대로 둔다.
  const input = raw.replace(/\$(?:\\.|[^$"\\\n])+\$/g, (math) => math.replace(/\\\\|\\(?=[a-z]{2})/gi, '\\\\'));
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (escaped) {
      const known = ch === 'u' ? /^[\da-f]{4}/i.test(input.slice(i + 1, i + 5)) : '"\\/bfnrt'.includes(ch);
      out += known ? ch : `\\${ch}`;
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

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

/** AI가 `dose: 10`이나 `startDate: 20261204`처럼 보낸 칸을 글자로 읽는다. JSON에서 이미 반올림된 큰 숫자는 읽지 않는다. */
export function readRowCells(row: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => {
    const text = typeof value === 'number' && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? String(value) : value;
    return [key, typeof text === 'string' && /^(?:start|end)Date$/.test(key) ? hyphenateCompactDate(text) : text];
  }));
}

/** AI가 반환한 한국형/Naranjo 문항 배열({label,state,score,note})을 느슨하게 파싱한다. */
export function parseChecklistItems(raw: unknown): CausalityChecklistItem[] | undefined {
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

export function parseClarificationValue(raw: unknown): ClarificationValue | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  const allowed: Record<string, string[]> = { drug_action: ['continued', 'stopped', 'reduced'], dechallenge: ['yes', 'no'], rechallenge: ['yes', 'no'], alternative_cause: ['disease', 'other_drug', 'procedure', 'other', 'none'] };
  if (typeof v.kind !== 'string' || typeof v.value !== 'string' || !allowed[v.kind]?.includes(v.value)) return undefined;
  return { kind: v.kind, value: v.value } as ClarificationValue;
}
function parsePreview(raw: unknown): ClarificationPreview | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  if (typeof v.target !== 'string' || !['detail', 'opinion', 'suspect', 'concom', 'adr', 'patient'].includes(v.target) || typeof v.field !== 'string' || !v.field.trim() || typeof v.before !== 'string' || !v.before || typeof v.after !== 'string') return undefined;
  if (['suspect', 'concom', 'adr', 'patient'].includes(v.target) && (typeof v.rowKey !== 'string' || !v.rowKey.trim())) return undefined;
  return { target: v.target as ClarificationPreview['target'], field: v.field, before: v.before, after: v.after, ...(typeof v.rowKey === 'string' ? { rowKey: v.rowKey } : {}) };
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
      obj = JSON.parse(repairJsonStrings(rawJson)) as Record<string, unknown>;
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
  const data: ParsedAdrUpdate = { questionsStatus: !Object.prototype.hasOwnProperty.call(obj, 'questions') ? 'omitted' : Array.isArray(obj.questions) ? (obj.questions.length ? 'present' : 'explicit_empty') : 'invalid' };
  if (Array.isArray(obj.clinicalTags)) data.clinicalTags = obj.clinicalTags.filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()).map(tag => tag.trim());
  if (Array.isArray(obj.facts)) {
    data.facts = obj.facts.flatMap((raw): ClarificationFact[] => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
      const f = raw as Record<string, unknown>;
      const slot = asTrimmedString(f.slot), value = asTrimmedString(f.value), evidence = asTrimmedString(f.evidence);
      const source = f.source;
      if (!slot || !value || (source !== 'recorded' && source !== 'inferred') || !evidence) return [];
      return [{ slot, value, source, ...(evidence ? { evidence } : {}), ...(asTrimmedString(f.drug) ? { drug: asTrimmedString(f.drug) } : {}), ...(asTrimmedString(f.adr) ? { adr: asTrimmedString(f.adr) } : {}), ...(Array.isArray(f.tags) ? { tags: f.tags.filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()).map(tag => tag.trim()) } : {}) }];
    });
  }
  if (Array.isArray(obj.questions)) {
    const questionItems: EditQuestionItem[] = [];
    let partial = false;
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
      const candidates = itemObj.slot === 'attribution' && Array.isArray(itemObj.candidates) ? [...new Set(itemObj.candidates.filter((value): value is string => typeof value === 'string' && !!value.trim() && !/(?:만$|모두|둘 다|보류|모름|직접 입력)/.test(value.trim())).map(value => value.trim()))] : [];
      const rawOptions = candidates.length ? candidates : Array.isArray(itemObj.options) ? itemObj.options : [];
      if (itemObj.options !== undefined && !Array.isArray(itemObj.options)) partial = true;
      const options: EditQuestionOption[] = [];
      let directEntryCount = 0;
      for (const opt of rawOptions) {
        if (typeof opt === 'string') {
          const val = opt.trim();
          if (val && isDirectEntryOption({ label: val, value: val })) directEntryCount++;
          else if (val) options.push({ label: val, value: val });
          continue;
        }
        if (!opt || typeof opt !== 'object') continue;
        const optObj = opt as Record<string, unknown>;
        const label = asTrimmedString(optObj.label) || asTrimmedString(optObj.value);
        const value = asTrimmedString(optObj.value) || label;
        if (!label || !value) continue;
        if (isDirectEntryOption({ label, value })) { directEntryCount++; continue; }
        const replaceOrig = asTrimmedString(optObj.replaceOrig) || undefined;
        const rawTarget = asTrimmedString(optObj.target) as EditQuestionOption['target'];
        const target = rawTarget && normalizedTargets.has(rawTarget) ? rawTarget : undefined;
        const candidate = parseClarificationValue(optObj.structuredValue);
        const slot = asTrimmedString(itemObj.slot);
        const expectedKind: Record<string, ClarificationValue['kind']> = { withdrawal: 'drug_action', drug_action: 'drug_action', dechallenge: 'dechallenge', dechallenge_result: 'dechallenge', rechallenge: 'rechallenge', alternative_cause: 'alternative_cause' };
        const structuredValue = candidate && expectedKind[slot] === candidate.kind ? candidate : undefined;
        const preview = parsePreview(optObj.preview);
        if ((optObj.structuredValue !== undefined && !structuredValue) || (optObj.preview !== undefined && !preview)) partial = true;
        options.push({
          ...(structuredValue ? { structuredValue } : {}),
          ...(preview ? { preview } : {}),
          label,
          value,
          ...(replaceOrig ? { replaceOrig } : {}),
          ...(target ? { target } : {}),
        });
      }
      const target = asTrimmedString(itemObj.targetDrug);
      const exactTarget = itemObj.slot === 'attribution' && !!target && options.length === 1 && options[0].label === target && options[0].value === target;
      if (options.length + directEntryCount !== rawOptions.length) partial = true;
      questionItems.push({
        id: `eq_${qi}`,
        question,
        ...(reason ? { reason } : {}),
        ...(candidates.length || exactTarget ? { allowMultiple: true } : {}),
        ...Object.fromEntries(['slot', 'purpose', 'impact', 'targetDrug', 'targetAdr', 'evidenceQuote', 'whyItMatters'].flatMap(key => asTrimmedString(itemObj[key]) ? [[key, asTrimmedString(itemObj[key])]] : [])),
        ...(typeof itemObj.supplemental === 'boolean' ? { supplemental: itemObj.supplemental } : {}),
        options,
      });
    }
    if (obj.questions.length > 0 && (questionItems.length !== obj.questions.length || partial)) data.questionsStatus = questionItems.length ? 'partial' : 'invalid';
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
    const knownPatientValue = (value: unknown) => (isUnknownText(asTrimmedString(value)) ? '' : asTrimmedString(value));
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

  /** 선택지 밖의 문장이라 읽지 못한 칸. AI가 비웠다고 표시했어도 비운 칸으로 보지 않는다. */
  const unread: string[] = [];
  const cellKey = ({ table, row, field }: ClearedCell) => [table, table === 'adrRows' ? row.trim() : drugKeyForRow(row), field].join('|');
  const readOption = (normalize: typeof normalizeOutcome, raw: unknown, label: string, cell: ClearedCell): string => {
    const before = warnings.length;
    const value = normalize(raw, warnings, `${label} "${cell.row}"`);
    if (warnings.length > before) unread.push(cellKey(cell));
    return value;
  };

  if (Array.isArray(obj.adrRows)) {
    const rows: AdrRow[] = [];
    for (const item of obj.adrRows) {
      if (!item || typeof item !== 'object') continue;
      const r = readRowCells(item);
      const term = asTrimmedString(r.term);
      if (!term || isPlaceholderText(term)) continue;
      const endTime = asTrimmedString(r.endTime);
      rows.push({
        term,
        meddra: asTrimmedString(r.meddra),
        startDate: asTrimmedString(r.startDate),
        endDate: asTrimmedString(r.endDate),
        ...(endTime ? { endTime } : {}),
        timeNote: asTrimmedString(r.timeNote),
        outcome: readOption(normalizeOutcome, r.outcome, '이상반응', { table: 'adrRows', row: term, field: 'outcome' }),
        sae: readOption(normalizeSae, r.sae, '이상반응', { table: 'adrRows', row: term, field: 'sae' }),
        action: asTrimmedString(r.action),
      });
    }
    if (rows.length > 0) data.adrRows = rows;
  }

function cleanOptionalField(v: unknown): string {
  const s = asTrimmedString(v);
  return s === '없음' || isUnknownText(s) ? '' : s;
}

  if (Array.isArray(obj.suspectRows)) {
    const rows: SuspectRow[] = [];
    for (const item of obj.suspectRows) {
      if (!item || typeof item !== 'object') continue;
      const r = readRowCells(item);
      const drug = asTrimmedString(r.drug);
      if (!drug || isPlaceholderText(drug)) continue;
      const startTime = asTrimmedString(r.startTime);
      const endTime = asTrimmedString(r.endTime);
      rows.push({
        drug,
        kpicQuery: asTrimmedString(r.kpicQuery) || drug.split(/[(\s]/)[0],
        dose: cleanOptionalField(r.dose),
        doseNote: cleanOptionalField(r.doseNote),
        freq: cleanOptionalField(r.freq),
        interval: cleanOptionalField(r.interval),
        startDate: asTrimmedString(r.startDate),
        ...(startTime ? { startTime } : {}),
        endDate: asTrimmedString(r.endDate),
        ...(endTime ? { endTime } : {}),
        indication: cleanOptionalField(r.indication),
        meddraCode: asTrimmedString(r.meddraCode),
        action: readOption(normalizeDrugAction, r.action, '의심약', { table: 'suspectRows', row: drug, field: 'action' }),
        rechallenge: readOption(normalizeRechallenge, r.rechallenge, '의심약', { table: 'suspectRows', row: drug, field: 'rechallenge' }),
        lot: asTrimmedString(r.lot),
      });
    }
    if (rows.length > 0) data.suspectRows = rows;
  }

  if (Array.isArray(obj.concomRows)) {
    const rows: ConcomRow[] = [];
    for (const item of obj.concomRows) {
      if (!item || typeof item !== 'object') continue;
      const r = readRowCells(item);
      const drug = asTrimmedString(r.drug);
      if (!drug || isPlaceholderText(drug)) continue;
      const startTime = asTrimmedString(r.startTime);
      const endTime = asTrimmedString(r.endTime);
      rows.push({
        drug,
        kpicQuery: asTrimmedString(r.kpicQuery) || drug.split(/[(\s]/)[0],
        dose: cleanOptionalField(r.dose),
        doseNote: cleanOptionalField(r.doseNote),
        freq: cleanOptionalField(r.freq),
        interval: cleanOptionalField(r.interval),
        startDate: asTrimmedString(r.startDate),
        ...(startTime ? { startTime } : {}),
        endDate: asTrimmedString(r.endDate),
        ...(endTime ? { endTime } : {}),
        indication: cleanOptionalField(r.indication),
        meddraCode: asTrimmedString(r.meddraCode),
        action: readOption(normalizeDrugAction, r.action, '병용약', { table: 'concomRows', row: drug, field: 'action' }),
        note: asTrimmedString(r.note),
      });
    }
    if (rows.length > 0) data.concomRows = rows;
  }
  if (Array.isArray(obj.clearedCells)) data.clearedCells = parseClearedCells(obj.clearedCells).filter((cell) => !unread.includes(cellKey(cell)));

  if (obj.causality && typeof obj.causality === 'object' && !Array.isArray(obj.causality)) {
    const c = obj.causality as Record<string, unknown>;
    const causality: NonNullable<ParsedAdrUpdate['causality']> = {
      who: asTrimmedString(c.who) || undefined,
      kor: asTrimmedString(c.kor) || undefined,
      naranjo: asTrimmedString(c.naranjo) || undefined,
      ctcae: asTrimmedString(c.ctcae) || undefined,
      ctcaeReason: asTrimmedString(c.ctcaeReason) || undefined,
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
          sae: normalizeSae(pr.sae, warnings, `이상반응 "${term}"`),
          outcome: normalizeOutcome(pr.outcome, warnings, `이상반응 "${term}"`),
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
