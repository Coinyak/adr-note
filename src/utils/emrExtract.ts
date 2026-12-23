/**
 * 외래경과 EMR 원문을 ADR 보고서 상세내용 형식으로 결정론적으로 발췌·정리한다.
 * 같은 입력에서 같은 결과를 내도록 LLM 없이 동작하며, 정규화된 결과를 쓰기 프롬프트의
 * 입력으로 넘겨 토큰과 추론 시간을 줄인다.
 */

export interface EmrExtractOptions {
  /** 여러 외래 방문의 P] 항목과 검사 표를 하나로 합친다. */
  mergeVisits: boolean;
  /** 반복 활력징후·빈 음주/흡연·작성자·미래 예정 오더를 뺀다. */
  removeNoise: boolean;
  /** LDL·CK·LFT 같은 검사 시계열 표를 원문 형식으로 보존한다. */
  preserveLabTables: boolean;
  /** P] 날짜 줄 아래에 해당 날짜 정규 오더를 붙이고 교체약은 `기존약 -> 변경약`으로 표시한다. */
  attachOrders: boolean;
}

export const DEFAULT_EMR_EXTRACT_OPTIONS: EmrExtractOptions = {
  mergeVisits: true,
  removeNoise: true,
  preserveLabTables: true,
  attachOrders: true,
};

export interface OutpatientVisit {
  date: string;
  dept: string;
  raw: string;
}

export interface SwitchPair {
  from: string;
  to: string;
  date?: string;
}

export interface EmrExtractResult {
  text: string;
  visitCount: number;
  visitDate: string;
  dept: string;
  labTableCount: number;
  orderCount: number;
  switchPairs: SwitchPair[];
}

const VISIT_HEADER_RE = /외래경과\s+작성과\s*[:：]\s*([^\n(]+?)\s*\(\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s*\)/g;
const ORDER_LINE_RE = /^\s*\((\d+)\)\s*(.+)$/;
const LAB_HEADER_RE = /^\s*검사명\s/;
const LAB_REF_RE = /^\s*참고치\s/;
const LAB_VALUE_RE = /^\s*\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\S+/;
const BP_TITLE_RE = /^(left|right)\s*arm\s*blood\s*pressure\b/i;
const BP_VALUE_RE = /^\s*\d+\)\s*[\d/]*\s*\d*\s*bpm\s*$/i;
const EMPTY_HABIT_RE = /^\s*(음주|흡연)\s*\(\s*\)\s*$/;
const AUTHOR_RE = /^\s*작성자\b/;
const WRITTEN_AT_RE = /^\s*작성일자\b/;
// "Assessment & Plan"뿐 아니라 Assessment(A])·Assessment(A])·A] 헤더 변형을 모두 인식한다.
const ASSESSMENT_HEADER_RE = /^\s*(?:Assessment\b[^\n]*|A\]\)?)\s*$/i;
const PLAN_HEADER_RE = /^\s*(?:P\]|Plan\b[^\n]*|치료\s*계획)\s*$/i;
const PLAN_STOP_RE = /^\s*(?:정규\s*오더|추가\s*오더|작성자|작성일자|\[?정규\s*오더|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+외래경과)/;
const SCHEDULED_ORDER_RE = /(?:검사희망일|희망일|예약일|시행\s*예정|예정\s*오더|scheduled|future\s*order)/i;

function normalizeWhitespace(line: string): string {
  return line.replace(/\s+/g, ' ').trim();
}

/** 날짜 문자열의 구분자(`.`, `/`, `-`)와 한 자리 월·일을 `YYYY-MM-DD`로 정규화한다. */
export function normalizeDateKey(raw: string): string {
  const match = raw.trim().match(/^(\d{4})[-/.]\s*(\d{1,2})[-/.]\s*(\d{1,2})$/);
  if (!match) return raw.trim();
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function normalizeOption(value: Partial<EmrExtractOptions> | undefined): EmrExtractOptions {
  return {
    mergeVisits: value?.mergeVisits !== false,
    removeNoise: value?.removeNoise !== false,
    preserveLabTables: value?.preserveLabTables !== false,
    attachOrders: value?.attachOrders !== false,
  };
}

/** 외래경과 머리글을 기준으로 방문 블록을 나누고 날짜순으로 정렬한다. 머리글이 없으면 빈 배열. */
export function parseOutpatientVisits(raw: string): OutpatientVisit[] {
  const text = raw.replace(/\r\n?/g, '\n');
  const matches = Array.from(text.matchAll(VISIT_HEADER_RE));
  const visits = matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index ?? text.length : text.length;
    return {
      date: normalizeDateKey(match[2]),
      dept: normalizeWhitespace(match[1] || ''),
      raw: text.slice(start, end),
    };
  });
  return visits.sort((a, b) => a.date.localeCompare(b.date));
}

function sectionAfter(block: string, heading: RegExp): string {
  const lines = block.split('\n');
  const index = lines.findIndex((line) => heading.test(line));
  return index < 0 ? '' : lines.slice(index + 1).join('\n');
}

function abnormalBpLine(line: string): boolean {
  const match = line.match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
  if (!match) return false;
  const sys = Number(match[1]);
  const dia = Number(match[2]);
  return sys < 90 || sys > 180 || dia < 60 || dia > 120;
}

function assessmentSectionLines(block: string): string[] {
  const lines = block.split('\n');
  const start = lines.findIndex((line) => ASSESSMENT_HEADER_RE.test(line.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (i > start && (PLAN_HEADER_RE.test(trimmed) || PLAN_STOP_RE.test(trimmed))) break;
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('');
      continue;
    }
    out.push(lines[i].replace(/\s+$/, ''));
  }
  while (out.length > 0 && out[0].trim() === '') out.shift();
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** 소견 영역에서 반복 정상 혈압만 접고, 이상 혈압·음주/흡연·작성자·검사 표를 분리한다. */
function cleanNoteLines(block: string, removeNoise: boolean): string[] {
  const assessmentStart = block.split('\n').findIndex((line) =>
    ASSESSMENT_HEADER_RE.test(line.trim()) || PLAN_HEADER_RE.test(line.trim()));
  const note = assessmentStart >= 0 ? block.split('\n').slice(0, assessmentStart).join('\n') : block;
  const lines = note.split('\n');
  const out: string[] = [];
  let bpBuffer: string[] | null = null;
  let bpAbnormal = false;
  const flushBp = () => {
    if (!bpBuffer) return;
    if (!removeNoise || bpAbnormal) out.push(...bpBuffer);
    bpBuffer = null;
    bpAbnormal = false;
  };
  let inLabTable = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (removeNoise && BP_TITLE_RE.test(trimmed)) {
      flushBp();
      bpBuffer = [line.replace(/\s+$/, '')];
      bpAbnormal = false;
      inLabTable = false;
      continue;
    }
    if (bpBuffer) {
      if (trimmed && BP_VALUE_RE.test(trimmed)) {
        if (abnormalBpLine(trimmed)) bpAbnormal = true;
        bpBuffer.push(line.replace(/\s+$/, ''));
        continue;
      }
      flushBp();
    }
    if (removeNoise && (EMPTY_HABIT_RE.test(trimmed) || AUTHOR_RE.test(trimmed) || WRITTEN_AT_RE.test(trimmed))) {
      inLabTable = false;
      continue;
    }
    if (LAB_HEADER_RE.test(line)) {
      inLabTable = true;
      continue;
    }
    // 검사명 머리글로 시작된 시계열 표 내부의 줄만 소견에서 분리하고, 일반 날짜 소견은 보존한다.
    if (inLabTable) {
      if (trimmed && (LAB_REF_RE.test(line) || LAB_VALUE_RE.test(line))) {
        continue;
      }
      inLabTable = false;
    }
    if (/^\s*소견\s*$/.test(line)) continue;
    if (!trimmed && out[out.length - 1] === '') continue;
    out.push(line.replace(/\s+$/, ''));
  }
  flushBp();
  // Assessment(A]) 섹션도 소견과 함께 보존한다.
  for (const line of assessmentSectionLines(block)) {
    if (out.length > 0 && line === '' && out[out.length - 1] === '') continue;
    out.push(line);
  }
  while (out.length > 0 && out[0].trim() === '') out.shift();
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** P] 목록에서 날짜가 붙은 항목과 비날짜 Plan 줄을 모두 순서대로 보존한다. */
function planLines(block: string): string[] {
  const plan = sectionAfter(block, /^\s*P\s*\]/i);
  const out: string[] = [];
  for (const rawLine of plan.split('\n')) {
    const line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trim();
    if (!trimmed) {
      if (out.length > 0) break;
      continue;
    }
    if (PLAN_STOP_RE.test(trimmed)) break;
    if (/^\s*\(\d+\)\s*/.test(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

/** 검사명/참고치/날짜-값 형태의 시계열 표를 원문 줄 형태로 추출한다. */
function labTables(block: string): string[] {
  const lines = block.split('\n');
  const tables: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!LAB_HEADER_RE.test(lines[i])) continue;
    const table: string[] = [lines[i].replace(/\s+$/, '')];
    let cursor = i + 1;
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (!line.trim()) break;
      if (LAB_REF_RE.test(line) || LAB_VALUE_RE.test(line) || LAB_HEADER_RE.test(line)) {
        table.push(line.replace(/\s+$/, ''));
        cursor += 1;
        continue;
      }
      break;
    }
    if (table.length >= 3) tables.push(table.join('\n'));
    i = cursor - 1;
  }
  return tables;
}

interface OrderLine {
  date: string;
  raw: string;
  product: string;
}

function orderProduct(orderLine: string): string {
  const withoutNumber = orderLine.replace(/^\s*\(\d+\)\s*/, '');
  const cut = withoutNumber.indexOf(' (');
  const product = (cut >= 0 ? withoutNumber.slice(0, cut) : withoutNumber).trim();
  return product.replace(/\s+/g, ' ');
}

function orderLines(block: string, visitDate: string): OrderLine[] {
  const orderSection = sectionAfter(block, /^\s*(?:정규|추가)\s*오더\s*>?/);
  const normalizedDate = normalizeDateKey(visitDate);
  return orderSection
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''))
    .flatMap((line) => {
      const match = line.match(ORDER_LINE_RE);
      if (!match) return [];
      const raw = line.trim();
      // 검사희망일·예약일·시행 예정 등 미래 예정 오더는 실제 처방 오더에서 제외한다.
      if (SCHEDULED_ORDER_RE.test(raw)) return [];
      const product = orderProduct(line);
      if (!product) return [];
      return [{ date: normalizedDate, raw, product }];
    });
}

function tokenKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9가-힣]+/g, '')
    .trim();
}

function sameDrug(a: string, b: string): boolean {
  const left = tokenKey(a);
  const right = tokenKey(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

/** 연속한 외래 방문의 오더를 비교해, 방문마다 빠진 약과 새로 생긴 약을 돌려준다. */
export function visitOrderChanges(raw: string): Array<{ date: string; note: string; stopped: string[]; added: string[] }> {
  const visits = parseOutpatientVisits(raw).map((visit) => {
    const drugs: string[] = [];
    for (const { product } of orderLines(visit.raw, visit.date)) {
      if (product && !drugs.some((existing) => sameDrug(existing, product))) drugs.push(product);
    }
    return { date: visit.date, note: visit.raw, drugs };
  });
  return visits.slice(1).map(({ date, note, drugs }, index) => {
    const before = visits[index].drugs;
    return {
      date, note,
      stopped: before.filter((drug) => !drugs.some((next) => sameDrug(next, drug))),
      added: drugs.filter((drug) => !before.some((prev) => sameDrug(prev, drug))),
    };
  });
}

/** 원문에서 `기존약 -> 변경약` 또는 연속 방문 간 1:1 약제 대체(중단 1종 · 신규 1종)로 교체약을 찾는다. */
export function detectSwitchPairs(raw: string): SwitchPair[] {
  const text = raw.replace(/\r\n?/g, '\n');
  const pairs: SwitchPair[] = [];
  for (const line of text.split('\n')) {
    // P] 문장의 `-->` 화살표는 약제 교체 표기가 아니므로 단일 `->`만 인정한다.
    const match = line.match(/^\s*[-*]?\s*(.+?)\s*(?<!-)->(?!>)\s*(.+?)\s*$/);
    if (!match) continue;
    const from = orderProduct(match[1]);
    const to = orderProduct(match[2]);
    if (from && to && !sameDrug(from, to)) pairs.push({ from, to });
  }
  for (const { date, stopped, added } of visitOrderChanges(text)) {
    // 여러 약물이 동시에 추가·중단된 경우에는 임의 조합으로 교체를 단정하지 않고 1:1 대체만 확정한다.
    if (stopped.length === 1 && added.length === 1) pairs.push({ from: stopped[0], to: added[0], date });
  }
  const seen = new Set<string>();
  return pairs.filter((pair) => {
    const key = `${tokenKey(pair.from)}>${tokenKey(pair.to)}@${pair.date ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildPlanBlock(
  allPlanLines: string[],
  orders: OrderLine[],
  switches: SwitchPair[],
  attachOrders: boolean,
): string[] {
  if (!attachOrders) return allPlanLines;
  const byDate = new Map<string, OrderLine[]>();
  for (const order of orders) {
    const key = normalizeDateKey(order.date);
    byDate.set(key, [...(byDate.get(key) ?? []), order]);
  }
  const emitted = new Set<string>();
  const out: string[] = [];
  for (const line of allPlanLines) {
    out.push(line);
    const rawDate = line.match(/^[-*]\s*(\d{4}[-/.]\s*\d{1,2}[-/.]\s*\d{1,2})/)?.[1];
    if (!rawDate) continue;
    const dateKey = normalizeDateKey(rawDate);
    for (const order of byDate.get(dateKey) ?? []) {
      const emitKey = `${dateKey}\n${order.raw}`;
      if (emitted.has(emitKey)) continue;
      emitted.add(emitKey);
      const pair = switches.find(
        (candidate) =>
          sameDrug(candidate.to, order.product) &&
          (!candidate.date || candidate.date === dateKey),
      );
      out.push(pair && !sameDrug(pair.from, pair.to) ? ` ${pair.from} -> ${order.raw}` : order.raw);
    }
  }
  return out;
}

/**
 * 외래경과 원문을 `# 날짜 외래경과 작성과:` 머리글, 소견, 검사 표, P] + 정규 오더 형식으로 정리한다.
 * 방문 머리글이 없으면 빈 문자열을 돌려주며 호출부는 원문을 그대로 쓴다.
 */
export function buildEmrExtract(raw: string, options?: Partial<EmrExtractOptions>): EmrExtractResult {
  const opts = normalizeOption(options);
  const visits = parseOutpatientVisits(raw);
  if (visits.length === 0) {
    return { text: '', visitCount: 0, visitDate: '', dept: '', labTableCount: 0, orderCount: 0, switchPairs: [] };
  }
  const latest = visits[visits.length - 1];
  // mergeVisits가 꺼져 있으면 날짜순 최신 방문 하나만 기준으로 삼는다.
  const includedVisits = opts.mergeVisits ? visits : [latest];
  const noteLines = cleanNoteLines(latest.raw, opts.removeNoise);
  const seenNote = new Set(noteLines.map((line) => normalizeWhitespace(line)));
  if (opts.mergeVisits) {
    for (const visit of visits.slice(0, -1)) {
      for (const line of cleanNoteLines(visit.raw, opts.removeNoise)) {
        const key = normalizeWhitespace(line);
        if (!key || seenNote.has(key)) continue;
        // 접두사만 같은 다른 과거 소견을 조용히 버리지 않고 정확한 중복만 제거한다.
        seenNote.add(key);
        noteLines.push(line);
      }
    }
  }

  const tables: string[] = [];
  if (opts.preserveLabTables) {
    const seenTables = new Set<string>();
    for (const visit of includedVisits) {
      for (const table of labTables(visit.raw)) {
        if (seenTables.has(table)) continue;
        seenTables.add(table);
        tables.push(table);
      }
    }
  }

  const plan = includedVisits.flatMap((visit) => planLines(visit.raw));
  const seenPlan = new Set<string>();
  const uniquePlan = plan.filter((line) => {
    const key = normalizeWhitespace(line);
    if (seenPlan.has(key)) return false;
    seenPlan.add(key);
    return true;
  });
  const orders = includedVisits
    .flatMap((visit) => orderLines(visit.raw, visit.date))
    .filter((order) => order.product);
  const switches = opts.mergeVisits ? detectSwitchPairs(raw) : detectSwitchPairs(latest.raw);
  const planBlock = buildPlanBlock(uniquePlan, orders, switches, opts.attachOrders);

  const parts = [`# ${latest.date} 외래경과     작성과: ${latest.dept}`.trimEnd()];
  if (noteLines.length) parts.push(noteLines.join('\n'));
  if (tables.length) parts.push(tables.join('\n\n'));
  if (planBlock.length) parts.push(planBlock.join('\n'));
  return {
    text: parts.join('\n\n').trim(),
    visitCount: visits.length,
    visitDate: latest.date,
    dept: latest.dept,
    labTableCount: tables.length,
    orderCount: orders.length,
    switchPairs: switches,
  };
}

/** 교체·대체 처방약(switch drug)은 발현 당시 병용약이 아니므로 병용약 목록에서 제외한다. */
export function removeSwitchDrugsFromConcom<T extends { drug: string }>(
  rows: T[],
  switchPairs: Array<{ from: string; to: string }>,
): T[] {
  if (switchPairs.length === 0) return rows;
  return rows.filter((row) => !switchPairs.some((pair) => sameDrug(pair.to, row.drug)));
}
