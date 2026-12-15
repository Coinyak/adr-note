import type { AdrCase, ChatChoicePrompt, ChatFieldJump, ChatMessage, CustomRule, MeddraChatRecord } from '../types/adr';
import { getTodayIsoLocal, isEndBeforeStart } from '../utils/dateValidation';
import { isDateValueEmpty, resolveDateField, type DateField, type DateRowKind } from '../utils/dateGaps';
import {
  hasRecentMeddraMessages,
  isMeddraInstructionOnly,
  meddraTopicForRequest,
  refersToPreviousMeddraLookup,
  splitStandaloneMeddraCodes,
} from './meddraChatBoundary';

export interface LocalChatAction {
  reply: string;
  meta: string;
  fieldJumps?: ChatFieldJump[];
  meddra?: MeddraChatRecord;
}

const VAGUE_CLEANUP_TARGET = /(?:이거|이걸|이\s*건|이\s*내용|이\s*자료|이\s*사례|이\s*문서|이\s*보고서)/;
const CLEANUP_ACTION = /(?:정리|요약|초안|다듬|작성)/;
const EXPLICIT_CHAT_OR_DOCUMENT_TARGET =
  /(?:채팅(?:에서|에만|으로)|대화(?:에서|에만|로)|세\s*줄|두\s*줄|한\s*줄|시간\s*순|목록으로|표로|본문(?:으로|에)|보고서\s*본문|첨삭|리뷰|빈칸|규칙)/;

/** Creates one local clarification card when a short cleanup request has no clear destination. */
export function buildAmbiguousChatChoice(text: string, attachmentLabels: string[] = []): ChatChoicePrompt | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 80) return null;
  if (!VAGUE_CLEANUP_TARGET.test(normalized) || !CLEANUP_ACTION.test(normalized)) return null;
  if (EXPLICIT_CHAT_OR_DOCUMENT_TARGET.test(normalized)) return null;

  const reference = attachmentLabels.length > 0 ? '현재 보고서와 첨부 내용' : '현재 보고서 내용';
  return {
    question: '어디에 쓸 내용으로 정리할까요?',
    originalRequest: normalized,
    attachmentLabels: [...attachmentLabels],
    options: [
      {
        id: 'summary',
        label: '채팅에서 세 줄로 요약',
        request: `${reference}을 채팅에서 세 줄로 요약해줘. 보고서와 규칙은 수정하지 마.`,
      },
      {
        id: 'draft',
        label: '현재 보고서의 본문 초안 제안',
        request: '현재 보고서를 바탕으로 본문 초안을 채팅에 제안해줘. 보고서는 수정하지 마.',
      },
      { id: 'custom', label: '직접 입력' },
    ],
  };
}

const PURE_EDIT_COMMAND_LINE_RE =
  /^(?:(?:이|위|아래|다음|해당)\s*)?(?:(?:EMR|emr|경과기록|내용|본문|자료|초안|문서|보고서)(?:을|를|도|만|좀)?\s*)?(?:첨삭|교정|다듬기|다듬어|검토)(?:\s*제안)?(?:\s*(?:만들어|생성해|실행해|진행해|해)\s*(?:줘|주세요|주십시오|줄래)?|\s*부탁(?:해|합니다))?[.\s!]*$/i;

/**
 * Extracts adoptable clinical/EMR source text from a chat message or attachments
 * when the A4 editor is empty, ignoring bare proofreading command phrases.
 */
export function extractChatEmrCandidate(text: string, attachedTexts: string[] = []): string {
  const cleanedAttached = attachedTexts.map((item) => item.trim()).filter(Boolean);
  const rawLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const filteredLines = rawLines.filter((line) => !PURE_EDIT_COMMAND_LINE_RE.test(line));
  const bodyFromText = filteredLines.join('\n').trim();
  const combined = [...cleanedAttached, ...(bodyFromText ? [bodyFromText] : [])].join('\n\n').trim();
  if (!combined) return '';
  if (cleanedAttached.length > 0) return combined;
  if (PURE_EDIT_COMMAND_LINE_RE.test(combined)) return '';
  if (looksLikeLongClinicalPaste(combined)) return combined;
  return combined.length >= 20 ? combined : '';
}

/**
 * When the A4 document is empty during proofreading scope and the user includes EMR/clinical text
 * in chat, offers explicit options instead of failing with "empty document" or silently overwriting.
 */
export function buildEmptyA4ProofreadChoice(
  text: string,
  attachedTexts: string[] = [],
  attachmentLabels: string[] = [],
): ChatChoicePrompt | null {
  const candidate = extractChatEmrCandidate(text, attachedTexts);
  if (!candidate) return null;
  return {
    question: 'A4 본문이 비어 있습니다. 채팅에 입력한 내용을 어떻게 반영할까요?',
    originalRequest: text.trim(),
    attachmentLabels: [...attachmentLabels],
    options: [
      {
        id: 'adopt_emr_edit',
        label: '채팅 내용을 A4 초안으로 반영하고 첨삭',
        request: '채팅에 입력한 내용을 A4 초안으로 반영하고 첨삭해줘.',
      },
      {
        id: 'adopt_emr_write',
        label: '채팅 내용으로 A4 보고서 초안 먼저 작성',
        request: '채팅에 입력한 EMR 내용을 바탕으로 A4 보고서 초안을 작성해줘.',
      },
      { id: 'custom', label: '직접 입력' },
    ],
  };
}

/** Returns the exact conversation prefix a re-request is allowed to see. */
export function messagesBeforeEditedRequest(messages: ChatMessage[], messageId: string): ChatMessage[] | null {
  const index = messages.findIndex((message) => message.id === messageId && message.sender === 'user');
  return index < 0 ? null : messages.slice(0, index);
}

export function isChatOnlyRequest(text: string): boolean {
  // 긴 EMR 본문 중간에 '대화에서' 같은 단어가 우연히 들어가도 가로채지 않도록,
  // 장문 붙여넣기에서는 마지막 2줄의 사용자 지시문만 확인하고 부정 표현("채팅에만 … 말고")을 배제한다.
  const scopeText = looksLikeLongClinicalPaste(text)
    ? text.trim().split(/\r?\n/).slice(-2).join('\n')
    : text;
  if (/(?:채팅|대화)(?:에서|에만|으로)[^.\n]{0,20}(?:하지\s*마|말고)/.test(scopeText)) {
    return false;
  }
  return /(?:채팅(?:에서|에만|으로)|대화(?:에서|에만)|(?:문서|보고서)(?:와|와?\s*규칙|는|를)?[^.\n]{0,20}수정하지\s*마)/.test(scopeText);
}

function isBlank(value: string | undefined): boolean {
  const trimmed = (value ?? '').trim();
  return !trimmed || /^Y{4}-MM-DD$/i.test(trimmed);
}

function asksForInformation(text: string): boolean {
  return /(뭐|무엇|알려|보여|목록|확인|조회|찾아|있어|있나|어때|체크|짚어|훑어)/.test(text);
}

function asksForActiveRules(text: string): boolean {
  const namesAppRuleContext = /(작성|저장된|설정된|현재)\s*(?:작성\s*)?(?:규칙|지침|스타일|가이드)/.test(text);
  const startsWithRuleQuestion = /^\s*(?:작성\s*)?(?:규칙|지침|스타일|가이드)\s*(?:목록|이|은|을|좀)?\s*(?:뭐|무엇|알려|보여|확인|조회|찾아)/.test(text);
  const requestsChange = /(추가해|저장해|등록해|삭제해|바꿔|변경해|적용해|넣어|설정해|작성해)/.test(text);
  return (namesAppRuleContext || startsWithRuleQuestion) && asksForInformation(text) && !requestsChange;
}

function asksForBlankFields(text: string): boolean {
  const requestsMutation = /(바꿔|고쳐|수정해|채워|넣어|입력해|적용해|반영해|추가해|삭제해)/.test(text);
  return /(빈\s*칸|빈칸|비어\s*있|누락|빠진\s*(값|항목|칸)|미입력)/.test(text) && asksForInformation(text) && !requestsMutation;
}

function asksForDateCheck(text: string): boolean {
  const mentionsDate = /(날짜|일자|발현일|종료일|시작일|투여일|시점)/.test(text);
  const asksVerification = /(맞는지|맞아|일치|불일치|안\s*맞|다른지|틀린|오류|확인|봐\s*줘|봐줘|점검|대조|비교|체크|짚어)/.test(text);
  const requestsMutation = /(바꿔|고쳐|수정해|채워|넣어|입력해|적용해|반영해|추가해|삭제해)/.test(text);
  return mentionsDate && asksVerification && !requestsMutation;
}

/**
 * 임상 질문·분석 의도가 섞인 발화인지 본다. `"발현일이 투여 종료 후인데 인과성 확인해줘"`처럼
 * 로컬 조회 단어와 임상 판단 요청이 함께 있으면 정적 단답 대신 LLM 문맥으로 보낸다.
 */
const CLINICAL_ANALYSIS_INTENT_RE =
  /(?:인과성|상관성|인과\s*관계|평가|판단|분석|해석|가능성|위험|원인|기전|감별|중대성|중증도|CTCAE|SAE|Naranjo|나란조|한국형|WHO[-\s]?UMC|상호작용|금기|허가사항|문헌|근거|치료|처치|예후|재투여)/i;

export function hasClinicalAnalysisIntent(text: string): boolean {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  return Boolean(normalized) && CLINICAL_ANALYSIS_INTENT_RE.test(normalized);
}

/** LLM 요청에 자동으로 첨부할 로컬 조회 종류(passive RAG). 정적 단답으로 끝나지 않은 요청에 쓴다. */
export function passiveLocalLookupKinds(text: string): { blanks: boolean; dates: boolean; meddra: boolean } {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  if (!normalized || looksLikeLongClinicalPaste(text)) {
    return { blanks: false, dates: false, meddra: false };
  }
  return {
    blanks: asksForBlankFields(normalized),
    dates: asksForDateCheck(normalized),
    meddra: isMeddraTopic(normalized),
  };
}

function ruleListReply(rules: CustomRule[], reportRules: string[] = []): string {
  const active = rules.filter((rule) => rule.enabled);
  const cleanReportRules = reportRules.map((rule) => rule.trim()).filter(Boolean);
  const reportBlock =
    cleanReportRules.length > 0
      ? [
          '',
          `이 보고서에만 적용 중인 임시 규칙 (${cleanReportRules.length}건):`,
          ...cleanReportRules.map((rule, index) => `- (${index + 1}) ${rule}`),
        ]
      : [];

  if (active.length === 0) {
    if (cleanReportRules.length > 0) {
      return [
        '공통 활성 작성 규칙은 없고, 이 보고서에만 적용 중인 임시 규칙이 있어요.',
        ...reportBlock,
        '',
        '모든 보고서에도 적용하려면 “앞으로 모든 보고서에도 그렇게 해줘”라고 말해 주세요.',
      ].join('\n');
    }
    return '현재 활성 작성 규칙이 없어요. 공통 규칙을 추가하려면 “앞으로 모든 보고서에서 …”라고 말해 주세요.';
  }
  const inactiveCount = rules.length - active.length;
  const lines = active.map((rule, index) => `${index + 1}. ${rule.text}`);
  return [
    `현재 활성 작성 규칙은 ${active.length}건이에요.`,
    ...(inactiveCount > 0 ? [`비활성 규칙 ${inactiveCount}건은 제외했어요.`] : []),
    '',
    ...lines,
    ...reportBlock,
  ].join('\n');
}

type BlankField = {
  row: string;
  field: string;
  targetAriaLabel: string;
};

function collectBlankFields(curCase: AdrCase): BlankField[] {
  const blanks: BlankField[] = [];
  const add = (row: string, field: string, value: string | undefined, targetAriaLabel: string) => {
    if (isBlank(value)) blanks.push({ row, field, targetAriaLabel });
  };
  const addDate = (
    row: string,
    field: string,
    value: string | undefined,
    targetAriaLabel: string,
    rowKind: DateRowKind,
    index: number,
    dateField: DateField
  ) => {
    if (!isDateValueEmpty(value)) return;
    if (resolveDateField(curCase, rowKind, index, dateField) !== 'open') return;
    blanks.push({ row, field, targetAriaLabel });
  };

  for (const [index, row] of curCase.adrRows.entries()) {
    const n = index + 1;
    const label = `이상반응 ${n} (${row.term.trim() || '이름 없음'})`;
    addDate(label, '발현일', row.startDate, `이상반응 발현일 ${n}`, 'adr', index, 'startDate');
    addDate(label, '종료일', row.endDate, `이상반응 종료일 ${n}`, 'adr', index, 'endDate');
    add(label, '결과', row.outcome, `이상반응 회복여부 ${n}`);
    add(label, '중대성', row.sae, `이상반응 중대성 ${n}`);
    add(label, '조치', row.action, `이상반응 조치 ${n}`);
  }

  for (const [index, row] of curCase.suspectRows.entries()) {
    const n = index + 1;
    const label = `의심약 ${n} (${row.drug.trim() || '이름 없음'})`;
    add(label, '용량', row.dose, `의심약 용량 ${n}`);
    add(label, '횟수', row.freq, `의심약 횟수 ${n}`);
    add(label, '간격', row.interval, `의심약 투여간격 ${n}`);
    addDate(label, '투여 시작일', row.startDate, `의심약 시작일 ${n}`, 'suspect', index, 'startDate');
    addDate(label, '투여 종료일', row.endDate, `의심약 종료일 ${n}`, 'suspect', index, 'endDate');
    add(label, '투여 목적', row.indication, `의심약 투여 목적 ${n}`);
    add(label, '투여 조치', row.action, `의심약 투여 조치 ${n}`);
    add(label, '재투여 여부', row.rechallenge, `의심약 재투여 여부 ${n}`);
  }

  for (const [index, row] of curCase.concomRows.entries()) {
    const n = index + 1;
    const label = `병용약 ${n} (${row.drug.trim() || '이름 없음'})`;
    add(label, '용량', row.dose, `병용약 용량 ${n}`);
    add(label, '횟수', row.freq, `병용약 횟수 ${n}`);
    add(label, '간격', row.interval, `병용약 투여간격 ${n}`);
    add(label, '투여 시작일', row.startDate, `병용약 시작일 ${n}`);
    add(label, '투여 종료일', row.endDate, `병용약 종료일 ${n}`);
    add(label, '투여 목적', row.indication, `병용약 투여 목적 ${n}`);
    add(label, '투여 조치', row.action, `병용약 투여 조치 ${n}`);
  }

  return blanks;
}

function blankFieldsAction(curCase: AdrCase): LocalChatAction {
  const hasTableRows = curCase.adrRows.length > 0 || curCase.suspectRows.length > 0 || curCase.concomRows.length > 0;
  if (!hasTableRows) {
    return {
      reply: '현재 보고서에는 이상반응·의심약·병용약 표 행이 없어서 확인할 빈칸이 없어요.',
      meta: '빈칸 확인',
    };
  }

  const blanks = collectBlankFields(curCase);
  if (blanks.length === 0) {
    return {
      reply: '현재 표의 발현일·종료일·결과·중대성·용량·투여 목적·조치 등에서 빈칸을 찾지 못했어요. 기록되지 않은 선택 항목은 없을 수 있으니 원문과 대조해 주세요.',
      meta: '빈칸 확인',
    };
  }

  return {
    reply: [
      `현재 표에서 확인된 빈칸은 ${blanks.length}개예요.`,
      '',
      ...blanks.map(({ row, field }) => `- ${row}: ${field}`),
      '',
      '아래 항목 버튼을 누르면 해당 입력칸으로 이동해요. 일부 종료일은 치료 중이라 비어 있을 수 있어요.',
    ].join('\n'),
    meta: '빈칸 확인',
    fieldJumps: blanks.map(({ row, field, targetAriaLabel }) => ({
      label: `${row.split(' (')[0]} · ${field}`,
      targetAriaLabel,
    })),
  };
}

type ParsedDayDate = {
  year?: number;
  month: number;
  day: number;
  mmdd: string;
  iso?: string;
  display: string;
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseIsoDayDate(value: string | undefined): ParsedDayDate | null {
  const trimmed = (value ?? '').trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return {
    year,
    month,
    day,
    mmdd: `${pad2(month)}-${pad2(day)}`,
    iso: trimmed,
    display: trimmed,
  };
}

function extractNarrativeDates(text: string): ParsedDayDate[] {
  if (!text.trim()) return [];
  const found: ParsedDayDate[] = [];
  const seen = new Set<string>();
  const push = (entry: ParsedDayDate) => {
    const key = entry.iso ?? entry.mmdd;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(entry);
  };

  for (const m of text.matchAll(/(?<!\d)(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)/g)) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const mmdd = `${pad2(month)}-${pad2(day)}`;
      push({ year, month, day, mmdd, iso: `${year}-${mmdd}`, display: `${year}-${mmdd}` });
    }
  }

  for (const m of text.matchAll(/(?<![\d./-])(\d{2})[-./](\d{1,2})[-./](\d{1,2})(?![\d./-])/g)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 12), start);
    const after = text.slice(start + m[0].length, start + m[0].length + 12);
    if (/(?:ver|v)\s*$/i.test(before)) continue;
    if (/^\s*(?:mg|mcg|g|ml|mL|mmHg|%|정|캡슐)/i.test(after)) continue;
    const year = 2000 + Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const mmdd = `${pad2(month)}-${pad2(day)}`;
      push({ year, month, day, mmdd, iso: `${year}-${mmdd}`, display: `${year}-${mmdd}` });
    }
  }

  for (const m of text.matchAll(/(?:(\d{4})\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
    const year = m[1] ? Number(m[1]) : undefined;
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const mmdd = `${pad2(month)}-${pad2(day)}`;
      const iso = year ? `${year}-${mmdd}` : undefined;
      push({ year, month, day, mmdd, iso, display: year ? `${year}년 ${month}월 ${day}일` : `${month}월 ${day}일` });
    }
  }

  for (const m of text.matchAll(/(?<![\d./-])(\d{1,2})\/(\d{1,2})(?![\d./-])/g)) {
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 20), start);
    const after = text.slice(start + m[0].length, start + m[0].length + 20);
    if (/(?:BP|SBP|DBP|혈압|VAS|NRS|MMT|GCS|ECOG|NYHA|score|점수|통증|근력|용량|처방|감량|증량)\s*[:=]?\s*$/i.test(before)) {
      continue;
    }
    if (/^\s*(?:점|정|알|캡슐|포|T\b|cap\b|tab\b|mg|mcg|g|ml|mL|mmHg|%|배|회|감량|증량|복용|투여|h\b|hr\b)/i.test(after)) {
      continue;
    }
    if (m[2] === '10' && /(?:VAS|NRS|통증|점수|score)/i.test(before)) {
      continue;
    }
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const mmdd = `${pad2(month)}-${pad2(day)}`;
      if (!found.some((item) => item.mmdd === mmdd)) {
        push({ month, day, mmdd, display: `${month}월 ${day}일` });
      }
    }
  }

  return found;
}

function dateCheckAction(curCase: AdrCase): LocalChatAction {
  const narrativeDates = extractNarrativeDates(curCase.detail || '');
  const tableDates: Array<{
    rowLabel: string;
    fieldLabel: string;
    parsed: ParsedDayDate;
    targetAriaLabel: string;
  }> = [];
  const findings: string[] = [];
  const jumps: ChatFieldJump[] = [];
  const seenJump = new Set<string>();

  const addJump = (label: string, targetAriaLabel: string) => {
    if (seenJump.has(targetAriaLabel)) return;
    seenJump.add(targetAriaLabel);
    jumps.push({ label, targetAriaLabel });
  };

  const inspectPair = (
    rowLabel: string,
    startField: string,
    endField: string,
    startRaw: string,
    endRaw: string,
    startAria: string,
    endAria: string,
  ) => {
    const start = parseIsoDayDate(startRaw);
    const end = parseIsoDayDate(endRaw);
    if (start) tableDates.push({ rowLabel, fieldLabel: startField, parsed: start, targetAriaLabel: startAria });
    if (end) tableDates.push({ rowLabel, fieldLabel: endField, parsed: end, targetAriaLabel: endAria });
    if (isEndBeforeStart(startRaw, endRaw)) {
      findings.push(`- ${rowLabel}: ${endField}(${endRaw.trim()})가 ${startField}(${startRaw.trim()})보다 앞서 있어요.`);
      addJump(`${rowLabel.split(' (')[0]} · ${endField}`, endAria);
    }
  };

  curCase.adrRows.forEach((row, index) => {
    const n = index + 1;
    inspectPair(
      `이상반응 ${n} (${row.term.trim() || '이름 없음'})`,
      '발현일',
      '종료일',
      row.startDate,
      row.endDate,
      `이상반응 발현일 ${n}`,
      `이상반응 종료일 ${n}`,
    );
  });

  curCase.suspectRows.forEach((row, index) => {
    const n = index + 1;
    inspectPair(
      `의심약 ${n} (${row.drug.trim() || '이름 없음'})`,
      '투여 시작일',
      '투여 종료일',
      row.startDate,
      row.endDate,
      `의심약 시작일 ${n}`,
      `의심약 종료일 ${n}`,
    );
  });

  curCase.concomRows.forEach((row, index) => {
    const n = index + 1;
    inspectPair(
      `병용약 ${n} (${row.drug.trim() || '이름 없음'})`,
      '투여 시작일',
      '투여 종료일',
      row.startDate,
      row.endDate,
      `병용약 시작일 ${n}`,
      `병용약 종료일 ${n}`,
    );
  });

  if (tableDates.length === 0 && narrativeDates.length === 0) {
    return {
      reply: '현재 보고서의 본문과 표에서 비교할 날짜를 찾지 못했어요.',
      meta: '날짜 확인',
    };
  }

  if (narrativeDates.length > 0) {
    for (const item of tableDates) {
      const matched = narrativeDates.some((nd) =>
        nd.iso && item.parsed.iso ? nd.iso === item.parsed.iso : nd.mmdd === item.parsed.mmdd
      );
      if (!matched) {
        const sameMonth = narrativeDates.filter((nd) => nd.month === item.parsed.month);
        const candidates = (sameMonth.length > 0 ? sameMonth : narrativeDates)
          .map((nd) => nd.display)
          .join(', ');
        findings.push(
          `- ${item.rowLabel} ${item.fieldLabel}: 표에는 ${item.parsed.display}, 본문에는 ${candidates}로 적혀 있어요.`
        );
        addJump(`${item.rowLabel.split(' (')[0]} · ${item.fieldLabel}`, item.targetAriaLabel);
      }
    }
  }

  if (findings.length === 0) {
    return {
      reply: '표의 날짜와 본문에 적힌 날짜 사이에 확인된 불일치가 없어요. 원기록과 한 번 더 대조해 주세요.',
      meta: '날짜 확인',
    };
  }

  return {
    reply: [
      `확인이 필요한 날짜 차이 ${findings.length}건을 찾았어요.`,
      '',
      ...findings,
      '',
      '어느 날짜가 맞는지는 원기록으로 확인해 주세요.',
    ].join('\n'),
    meta: '날짜 확인',
    fieldJumps: jumps,
  };
}

function dedupeFieldJumps(jumps: ChatFieldJump[]): ChatFieldJump[] {
  const seen = new Set<string>();
  const out: ChatFieldJump[] = [];
  for (const jump of jumps) {
    const key = `${jump.targetAriaLabel}::${jump.targetTestId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(jump);
  }
  return out;
}

const LOCAL_LOOKUP_MAX_CHARS = 300;
const LOCAL_LOOKUP_MAX_LINES = 4;
const LOCAL_PASTE_CLINICAL_CUE_RE =
  /(?:BP\s*\d|HR\s*\d|BT\s*\d|VAS\s*\d|POD\s*#?\d|HD\s*#?\d|\b(?:S|O|A|P)\)|#?\d{2,4}[-./]\d{1,2}[-./]\d{1,2}|복용하지\s*말|금기|투여\s*중단|입원|퇴원|외래|경과기록)/i;

/**
 * Long pasted EMR/clinical notes must reach the report model instead of matching a
 * short read-only lookup just because words like 시점/확인 appear inside them.
 */
export function looksLikeLongClinicalPaste(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  const lineCount = (text.match(/\n/g)?.length ?? 0) + 1;
  if (normalized.length > LOCAL_LOOKUP_MAX_CHARS || lineCount > LOCAL_LOOKUP_MAX_LINES) return true;
  return normalized.length > 80 && LOCAL_PASTE_CLINICAL_CUE_RE.test(normalized);
}

/**
 * Handles read-only questions with data that already exists in the app.
 * Call this before rule-save and LLM routing so a lookup never mutates settings.
 */
export function resolveLocalChatAction(
  text: string,
  rules: CustomRule[],
  curCase: AdrCase,
  reportRules: string[] = [],
  _todayIso: string = getTodayIsoLocal(),
): LocalChatAction | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  // 긴 EMR 경과기록/처방 기록은 시점·확인·빈칸 같은 단어가 섞여 있어도 로컬 조회가 아니라
  // 보고서 작성 요청이다. 여기서 가로채면 첫 생성이 본문 없이 끝난다.
  if (looksLikeLongClinicalPaste(text)) return null;

  const wantsBlanks = asksForBlankFields(normalized);
  const wantsDates = asksForDateCheck(normalized);
  // 임상 질문·분석 의도가 섞여 있으면 정적 단답으로 가로채지 않고
  // 워크플로가 로컬 조회 결과를 문맥으로 첨부해 LLM이 답하게 한다.
  if ((wantsBlanks || wantsDates) && hasClinicalAnalysisIntent(normalized)) {
    return null;
  }
  if (wantsBlanks && wantsDates) {
    const blanks = blankFieldsAction(curCase);
    const dates = dateCheckAction(curCase);
    return {
      reply: `${blanks.reply}\n\n---\n\n${dates.reply}`,
      meta: '빈칸 · 날짜 확인',
      fieldJumps: dedupeFieldJumps([...(blanks.fieldJumps ?? []), ...(dates.fieldJumps ?? [])]),
    };
  }
  if (wantsBlanks) {
    return blankFieldsAction(curCase);
  }
  if (wantsDates) {
    return dateCheckAction(curCase);
  }
  if (asksForActiveRules(normalized)) {
    return { reply: ruleListReply(rules, reportRules), meta: '작성 규칙' };
  }
  return null;
}

export type InProgressScopeNarrow = {
  action: 'skip_literature';
  label: string;
};

const SCOPE_NARROW_TARGET_RE = /(?:문헌|논문|pubmed|europe\s*pmc|근거\s*조회|문헌\s*조회|문헌\s*검색|레퍼런스)/i;
const SCOPE_NARROW_EXCLUDE_RE = /(?:빼|제외|건너뛰|스킵|skip|중단|그만|없이|안\s*해도|생략|하지\s*마|하지마|말고)/i;
const SCOPE_NARROW_QUESTION_RE = /(?:뭐야|찾아\s*줘|조회해\s*줘|검색해\s*줘|포함해)/;

/**
 * Recognizes a short mid-flight instruction that narrows active work scope (e.g., skipping literature).
 */
export function parseInProgressScopeNarrow(text: string): InProgressScopeNarrow | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 120) return null;
  if (SCOPE_NARROW_QUESTION_RE.test(normalized)) return null;
  if (SCOPE_NARROW_TARGET_RE.test(normalized) && SCOPE_NARROW_EXCLUDE_RE.test(normalized)) {
    return { action: 'skip_literature', label: '문헌 조회 제외' };
  }
  return null;
}

export type ChatRuleCommand =
  | { scope: 'report'; text: string; remainingRequest?: string }
  | {
      scope: 'global';
      text: string;
      promotedFromReport?: boolean;
      /** 한 입력에 이번 보고서 한정 규칙이 함께 있으면 같이 저장한다. */
      reportText?: string;
      /** 규칙 저장과 함께 들어온 남은 본문·질문 요청. */
      remainingRequest?: string;
    };

const KEEP_RULES_UNCHANGED_RE =
  /(?:규칙|지침|스타일|가이드)[^.\n]{0,20}(?:그대로|유지|수정하지\s*마|바꾸지\s*마|건드리지\s*마)/;
const REPORT_ONLY_SCOPE_RE =
  /(?:이번|이)\s*(?:문서|보고서|사례|건)(?:만|에만|에서만|에\s*한해|에\s*한해서)/;
const REPORT_ONLY_PREFIX_RE =
  /^\s*(?:이번|이)\s*(?:문서|보고서|사례|건)(?:만|에만|에서만|에\s*한해|에\s*한해서)\s*/;
const REPORT_STYLE_CUE_RE =
  /(?:존댓말|반말|평서체|보고체|개조식|서술형|짧게|간결|자세하게|자세히|길게|상세하게|문체|어조|말투|스타일|규칙|지침|가이드|하지\s*마|하지마|쓰지\s*마|쓰지마|말고|말라|금지|제외|빼고\s*(?:작성|써)|생략해|언급하지)/;
const GLOBAL_SCOPE_RE =
  /(?:앞으로|이제\s*부터|다음\s*부터|이후로는|앞으론|항상|모든\s*(?:문서|보고서))/;
const PROMOTE_REF_RE =
  /(?:그렇게|똑같이|동일하게|방금\s*(?:규칙|것|거|내용|설정)|이\s*(?:규칙|기준|방식)|그\s*(?:규칙|방식)|위\s*(?:규칙|내용))/;
const PROMOTE_VERB_RE =
  /(?:해\s*줘|해줘|해주세요|적용|반영|추가|저장|등록|써\s*줘|써줘|작성)/;
const GLOBAL_RULE_INTENT_RE =
  /(?:규칙|지침|스타일|가이드)|(?:앞으로|이제\s*부터|다음\s*부터|이후로는|앞으론|항상|무조건|절대)[^\n]{0,80}(?:하지\s*마|하지마|쓰지|말고|말라|금지|제외|빼|생략|언급|사용|표기|작성|간결|요약|존댓|문체|반영|적용|추가|넣어|고쳐|바꿔|해줘|해주세요)|(?:존댓말|하지\s*마|하지마|빼고\s*작성|생략해|언급하지)/;
const CLINICAL_PASTE_CUE_RE =
  /(?:BP\s*\d|HR\s*\d|BT\s*\d|VAS\s*\d|POD\s*#?\d|HD\s*#?\d|\b(?:S|O|A|P)\)|#?\d{2,4}[-./]\d{1,2}[-./]\d{1,2}|복용하지\s*말|금기|투여\s*중단|(?:복용|투여|처방|교육|안내)[^.\n]{0,16}(?:하라고|말라고|하도록|하지\s*말|말라|금지)|(?:복용|투여|처방|투약)[^.\n]{0,20}(?:기록|시간|용량|횟수|교육|안내|중단|금지))/i;
// '앞으로'와 '모든 보고서'는 범위 표현일 뿐 규칙 의도가 아니다. 이 둘을 규칙 메타로 인정하면
// "앞으로 합성약 A는 복용하지 말라고 교육해줘" 같은 임상 지시가 임상 문장 가드를 통과해
// 공통 작성 규칙으로 저장된다. 규칙·문체를 직접 가리키는 표현만 메타로 본다.
const EXPLICIT_RULE_META_RE =
  /(?:규칙|지침|스타일|가이드|문체|어조|말투|존댓말|반말|평서체|보고체|개조식|서술형)/;
// '앞으로'는 시간 범위이고, 공통 적용 범위는 '모든 보고서'·'공통' 같은 표현이 정한다.
const GLOBAL_APPLICABILITY_RE =
  /(?:모든|전체|공통)\s*(?:보고서|문서|사례|규칙|지침|스타일)/;
// 전역 적용 거부는 범위 표현에 부정 서술이 직접 붙은 경우만 본다. "모든 보고서에서
// 환자 이름은 제외해줘"처럼 범위 뒤의 다른 대상을 제외하는 규칙과 구분하기 위해,
// 범위와 부정 서술 사이에는 조사·부사·"이 규칙" 같은 적용 대상만 허용한다.
const GLOBAL_SCOPE_NEGATION_RE =
  /(?:모든|전체|공통)\s*(?:보고서|문서|사례|규칙|지침|스타일)\s*(?:에는|에|은|는|이|가|도|만)?\s*(?:(?:(?:앞으로|이제|더|계속|역시|절대|전혀|일절|똑같이|동일하게|같이|모두|전부|또|다시)(?:는|도)?|(?:이|그|위|방금|직전|해당)\s*(?:규칙|지침|스타일|내용|방식)(?:을|를|은|는|이|가)?)\s*)*(?:적용\s*(?:하지(?:는|도|만)?\s*(?:마|말|않)|(?:하라는|한다는|할|하는|한)\s*(?:뜻|의미|생각|것|건|게|거)?\s*(?:은|는|이|가)?\s*(?:아니|아님|아니다)|안\s*(?:돼|됨|함|해|하)|하지\s*말|금지|미적용)|빼고|제외하고|말고|미적용|필요\s*없|안\s*돼)/;
// 현재 환자·사례에 대한 기록 지시는 공통 규칙의 적용 범위가 아니다.
const CURRENT_PATIENT_SCOPE_RE =
  /(?:이|현재|해당|본)\s*(?:환자|사례|분|케이스)/;
// '이 환자에게만'은 현재 환자에게만 적용하라는 최종 범위다.
const CURRENT_PATIENT_ONLY_RE =
  /(?:이|현재|해당|본)\s*(?:환자|사례|분|케이스)(?:에게|한테|에|는|은|가|이|도)?\s*만/;
// '이번에만'·'이번 요청에만'은 이번 요청으로 범위를 한정한 지시다.
const THIS_REQUEST_ONLY_RE =
  /(?:이번|금번|지금)\s*(?:[^\s.,!?]{0,8}\s*)*(?:에만|에서만|만|에는)(?=\s|[.,!?]|$)/;

// 승격 조건은 한 절 안에서만 찾는다. 서로 다른 절의 범위·참조·동사를 합치면
// "이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야." 같은 문장이
// 전역 승격으로 오인된다. 문장부호와 연결어미를 절 경계로 본다.
const RULE_CLAUSE_BOUNDARY_RE =
  /(?:[!?。！？;\n]+)|(?:\.(?=\s|$))|(?:(?:말고|지만|는데|면서|으나|거나|니까|므로|든지)(?=\s|[,.!?]|$))/g;

type RuleClauseSegment = { text: string; boundary: string };

const RULE_CONNECTIVE_BOUNDARY_RE = /^(?:말고|지만|는데|면서|으나|거나|니까|므로|든지)$/;

// 연결어미는 앞 절의 부정 서술을 완성하므로("적용하지 말고") 경계를 앞 절 끝에 붙인다.
function splitRuleClauseSegments(text: string): RuleClauseSegment[] {
  const segments: RuleClauseSegment[] = [];
  let start = 0;
  for (const match of text.matchAll(RULE_CLAUSE_BOUNDARY_RE)) {
    const end = (match.index ?? 0) + match[0].length;
    const clause = text.slice(start, end).trim();
    if (clause) segments.push({ text: clause, boundary: match[0] });
    start = end;
  }
  const tail = text.slice(start).trim();
  if (tail) segments.push({ text: tail, boundary: '' });
  return segments;
}

function splitRuleClauses(text: string): string[] {
  return splitRuleClauseSegments(text).map((segment) => segment.text);
}

/**
 * Returns true only when one clause explicitly asks to apply the previous report-only
 * rule to all reports. Scope, reference, and verb must come from that same clause,
 * and the clause must not negate global application or limit itself to the patient.
 */
function hasExplicitGlobalPromotion(text: string): boolean {
  return splitRuleClauses(text).some((clause) => {
    if (CURRENT_PATIENT_ONLY_RE.test(clause)) return false;
    return (
      GLOBAL_APPLICABILITY_RE.test(clause) &&
      GLOBAL_SCOPE_RE.test(clause) &&
      PROMOTE_REF_RE.test(clause) &&
      PROMOTE_VERB_RE.test(clause) &&
      !GLOBAL_SCOPE_NEGATION_RE.test(clause)
    );
  });
}

function isCurrentPatientLimitedClause(clause: string): boolean {
  return CURRENT_PATIENT_ONLY_RE.test(clause) || CURRENT_PATIENT_SCOPE_RE.test(clause);
}

function isPositiveGlobalRuleClause(clause: string): boolean {
  return (
    !CURRENT_PATIENT_ONLY_RE.test(clause) &&
    !THIS_REQUEST_ONLY_RE.test(clause) &&
    GLOBAL_APPLICABILITY_RE.test(clause) &&
    GLOBAL_RULE_INTENT_RE.test(clause) &&
    !GLOBAL_SCOPE_NEGATION_RE.test(clause)
  );
}

/**
 * Returns the text that belongs to the explicit all-report rule request. Same-scope
 * sentences and continuations after a connective such as "말고" are kept together;
 * current-patient-only clauses are removed. The returned text is also what the
 * command stores, so the scope decision and the stored text stay aligned.
 */
function extractExplicitGlobalRuleText(text: string): string | null {
  const kept: string[] = [];
  let inGlobalChain = false;
  let previousBoundary = '';
  for (const segment of splitRuleClauseSegments(text)) {
    if (isPositiveGlobalRuleClause(segment.text)) {
      kept.push(segment.text);
      inGlobalChain = true;
    } else if (isCurrentPatientLimitedClause(segment.text)) {
      inGlobalChain = false;
    } else if (
      inGlobalChain &&
      RULE_CONNECTIVE_BOUNDARY_RE.test(previousBoundary) &&
      !GLOBAL_SCOPE_NEGATION_RE.test(segment.text) &&
      !THIS_REQUEST_ONLY_RE.test(segment.text)
    ) {
      kept.push(segment.text);
    } else {
      inGlobalChain = false;
    }
    previousBoundary = segment.boundary;
  }
  return kept.length > 0 ? kept.join(' ') : null;
}
// 공통 규칙으로 저장할 수 있는 문체·형식 표현.
const RULE_STYLE_CUE_RE =
  /(?:존댓말|반말|문체|어조|말투|평서체|보고체|개조식|서술형|표기|간결|요약|분량|길이|형식|서식)/;

// 규칙 지시와 함께 들어온 본문·작성·첨삭·질문 요청을 분리한다.
const RULE_COMPOUND_CONNECTIVE_RE =
  /^(.+?)\s*(?:작성해\s*주고|작성하고|써\s*주고|쓰고|하면서|하며|한\s*(?:뒤|후)|하고)\s+(.+)$/;
const RULE_COMPOUND_REQUEST_RE =
  /(?:(?:초안|본문|보고서|문서|상세내용|검토의견|내용|표)[^.\n]{0,16}(?:작성|만들|써|쓰|정리|요약|첨삭|리뷰|반영)|(?:작성|만들|써|쓰|정리|요약|첨삭|리뷰|질문|답변|검토|반영)\s*(?:해|하|을|를)?\s*(?:줘|주세요|볼래|줄래))/;

function splitCompoundRuleRequest(source: string): { rule: string; remainingRequest: string } | null {
  const match = source.trim().match(RULE_COMPOUND_CONNECTIVE_RE);
  if (!match) return null;
  const rule = match[1].trim();
  const remainingRequest = match[2].trim();
  if (!rule || !remainingRequest) return null;
  if (!RULE_COMPOUND_REQUEST_RE.test(remainingRequest)) return null;
  return { rule, remainingRequest };
}

/**
 * Classifies whether a short chat directive sets a report-only temporary rule,
 * promotes the previous report-only rule to global rules, or adds a new global rule.
 */
export function parseChatRuleCommand(
  text: string,
  lastReportRule?: string | null,
): ChatRuleCommand | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.length > 600 || (trimmed.match(/\n/g)?.length ?? 0) > 5) return null;

  const normalized = trimmed.replace(/\s+/g, ' ');
  if (
    KEEP_RULES_UNCHANGED_RE.test(normalized) ||
    asksForActiveRules(normalized) ||
    parseInProgressScopeNarrow(normalized)
  ) {
    return null;
  }
  if (CLINICAL_PASTE_CUE_RE.test(normalized) && !EXPLICIT_RULE_META_RE.test(normalized)) {
    return null;
  }

  const globalRuleCandidate = extractExplicitGlobalRuleText(normalized);
  if (REPORT_ONLY_SCOPE_RE.test(normalized)) {
    if (!REPORT_STYLE_CUE_RE.test(normalized)) return null;
    const stripped = trimmed.replace(REPORT_ONLY_PREFIX_RE, '').trim();
    // 복합 명령: "이번 보고서만 짧게. 앞으로 모든 보고서는 존댓말로."처럼
    // 보고서 한정 지시와 전역 규칙이 함께 오면 둘 다 보존한다.
    if (globalRuleCandidate) {
      const reportOnly = stripped
        .replace(/\s+/g, ' ')
        .replace(globalRuleCandidate, '')
        .replace(/^[\s,.!?。]+/, '')
        .trim();
      return {
        scope: 'global',
        text: globalRuleCandidate,
        ...(reportOnly.length >= 2 ? { reportText: reportOnly } : {}),
      };
    }
    const compound = splitCompoundRuleRequest(stripped);
    if (compound && REPORT_STYLE_CUE_RE.test(compound.rule)) {
      return { scope: 'report', text: compound.rule, remainingRequest: compound.remainingRequest };
    }
    return { scope: 'report', text: stripped.length >= 2 ? stripped : trimmed };
  }

  const cleanLastReportRule = (lastReportRule ?? '').trim();
  // 승격도 새 전역 규칙과 같은 적용 범위 기준을 쓴다. '앞으로'만 있고 현재 환자
  // 범위이거나 적용 범위가 없으면 보고서 한정 규칙을 공통 규칙으로 올리지 않는다.
  // 범위 부정은 범위와 부정 서술이 같은 절에 있을 때만 성립한다.
  const globalScopeNegated = splitRuleClauses(normalized).some(
    (clause) => GLOBAL_APPLICABILITY_RE.test(clause) && GLOBAL_SCOPE_NEGATION_RE.test(clause),
  );
  const globalApplicability = GLOBAL_APPLICABILITY_RE.test(normalized) && !globalScopeNegated;
  const currentPatientOnly = CURRENT_PATIENT_ONLY_RE.test(normalized);
  // 전역 적용으로 판정한 문장·연결절을 함께 새 공통 규칙의 저장 문구로 쓴다.
  const globalRuleText = extractExplicitGlobalRuleText(normalized);
  // 승격은 범위·참조·동사가 한 절 안에 있는 명시적 전역 적용 요청일 때만 한다.
  if (cleanLastReportRule && hasExplicitGlobalPromotion(normalized)) {
    return { scope: 'global', text: cleanLastReportRule, promotedFromReport: true };
  }

  // 현재 환자에 대한 기록·사진·교육 지시는 '앞으로'가 붙어도 공통 규칙이 아니다.
  if (CURRENT_PATIENT_SCOPE_RE.test(normalized) && !globalApplicability) return null;
  // '이 환자에게만' 지시는 별도의 긍정 전역 규칙 요청이 없는 한 공통 설정을 바꾸지 않는다.
  if (currentPatientOnly && !globalRuleText) return null;
  // '이번에만'·'이번 요청에만' 일회성 지시도 별도의 전역 규칙 절이 없으면 저장하지 않는다.
  if (THIS_REQUEST_ONLY_RE.test(normalized) && !globalRuleText) return null;
  // 전역 범위를 부정한 문장은 새 공통 규칙으로 저장하지 않는다.
  if (globalScopeNegated) return null;
  // 공통 적용 범위나 명시적 규칙 메타, 문체·형식 표현이 없으면 시간 표현만으로
  // 전역 규칙을 만들지 않는다.
  if (
    !globalApplicability &&
    !/(?:규칙|지침|스타일|가이드)/.test(normalized) &&
    !RULE_STYLE_CUE_RE.test(normalized)
  ) {
    return null;
  }

  if (globalRuleText) {
    const compound = splitCompoundRuleRequest(globalRuleText);
    if (compound) {
      return { scope: 'global', text: compound.rule, remainingRequest: compound.remainingRequest };
    }
    return { scope: 'global', text: globalRuleText };
  }
  if (GLOBAL_RULE_INTENT_RE.test(normalized)) {
    const compound = splitCompoundRuleRequest(trimmed);
    if (compound) {
      return { scope: 'global', text: compound.rule, remainingRequest: compound.remainingRequest };
    }
    return { scope: 'global', text: trimmed };
  }

  return null;
}
export type ProposalFollowupAction =
  | { kind: 'apply'; index: number }
  | { kind: 'undo' };

const ORDINAL_PATTERNS: ReadonlyArray<readonly [number, RegExp]> = [
  [0, /(?:첫째|첫\s*번째|1\s*(?:번째|번))/],
  [1, /(?:둘째|두\s*번째|2\s*(?:번째|번))/],
  [2, /(?:셋째|세\s*번째|3\s*(?:번째|번))/],
  [3, /(?:넷째|네\s*번째|4\s*(?:번째|번))/],
  [4, /(?:다섯째|다섯\s*번째|5\s*(?:번째|번))/],
];

/** Recognizes a chat command that targets an existing visible proposal. */
export function parseProposalFollowup(text: string): ProposalFollowupAction | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const undoFirst = /(?:아까|방금|직전|마지막|조금\s*전)[^.\n]{0,30}(?:되돌|취소|원래)/;
  const undoLast = /(?:되돌|취소|원래)[^.\n]{0,30}(?:아까|방금|직전|마지막|조금\s*전)/;
  if (undoFirst.test(normalized) || undoLast.test(normalized)) {
    return { kind: 'undo' };
  }

  if (!/(적용|반영)/.test(normalized) || /(모두|전부|한꺼번에)/.test(normalized)) {
    return null;
  }
  const ordinal = ORDINAL_PATTERNS.find(([, pattern]) => pattern.test(normalized));
  return ordinal ? { kind: 'apply', index: ordinal[0] } : null;
}

const MEDDRA_TOPIC_RE = /(?:meddra|메드라|\bllt\s*코드|\bpt\s*코드|표준\s*용어\s*코드)/i;
const MEDDRA_CODE_RE = /(?<![\d-])(10\d{6})(?![\d-])/;
const MEDDRA_CODE_GLOBAL_RE = /(?<![\d-])(10\d{6})(?![\d-])/g;
const EXPLICIT_DOCUMENT_WRITE_RE =
  /(?:(?:본문|보고서|상세내용|검토의견|문서|표)(?:에|으로)(?:(?!적힌|쓰인|작성된|기록된|있는|담긴|나온)[^.\n]){0,20}(?:요약|정리|써|쓰|작성|반영|넣|적용|수정|다듬|고쳐|채워|만들|추가)|(?:본문|보고서|상세내용|검토의견|문서|표)(?:에|의|를|로)?[^.\n]{0,24}(?:반영|작성|써|쓰|넣|적용|수정|고쳐|다듬|채워|만들|추가)|(?:초안|보고서)[^.\n]{0,12}(?:작성|만들|써|쓰)|(?:첨삭|리뷰)(?:를|을)?\s*(?:해|진행|실행|시작|돌려))/;
const MEDDRA_DOC_MUTATION_RE =
  /(?:(?:보고서|본문|상세내용|검토의견|문서|표|이상반응)(?:에|으로|를|을)[^.\n]{0,20}(?:작성|반영|적용|넣|수정|채워|입력|추가)|(?:초안|보고서)[^.\n]{0,10}(?:작성|만들)|(?:첨삭|리뷰)(?:를|을)?\s*(?:해|진행|실행|시작|돌려))/;
const MEDDRA_META_QUESTION_RE =
  /(?:어떻게\s*(?:임포트|등록|연결|설치|사용|올려)|왜\s*[^.\n]{0,30}(?:조회|검색|안\s*했|못\s*했|안\s*돼|안\s*되|작성)|(?:meddra|메드라)(?:\s*(?:llt|pt|표준\s*용어|코드))?\s*(?:가|는|란|이란|의)?\s*(?:뭐|뭔지|무엇|무슨|어떤|뜻|의미|설명|기준)|임포트\s*방법|연결\s*방법)/i;
// "코드는 빼고 문헌만"처럼 조회를 명시적으로 제외한 요청은 로컬 조회로 가로채지 않는다.
const MEDDRA_LOOKUP_EXCLUSION_RE =
  /(?:메드라|meddra|llt|pt|코드|용어)[^.\n]{0,20}(?:말고|빼고|제외|하지\s*마|하지마|필요\s*없)/i;
// MedDRA와 문헌을 함께 묻는 질문은 로컬 조회로 끝내지 않고 AI가 두 근거를 함께 쓰게 한다.
const MEDDRA_LITERATURE_RE = /(?:문헌|논문|pubmed|허가사항|라벨|출처|근거|openfda|dailymed)/i;
const MEDDRA_COMPARATIVE_RE =
  /(?:(?:둘|이|그)\s*중\s*(?:어느|어떤|무엇|뭐)|(?:어느|어떤)\s*(?:쪽|걸|게)|중\s*(?:어느|어떤|무엇|뭐)[^.\n]{0,12}(?:적절|맞|나아|좋|써)|차이|비교|구분해|계층|상위\s*pt)/i;
const MEDDRA_LOOKUP_CUE_RE =
  /(?:코드|llt|pt|조회|검색|찾아|알려|매핑|변환|보여|확인|뭐야|뭔가요|알고\s*싶|궁금)/i;
const LIST_ITEM_MARKER_RE = /^\s*(?:#\s*(?:\d{1,2}[.)]?|[.)])|\d{1,2}[.)]|[①-⑳]|[-•*])\s*\S/;
const LIST_ITEM_PREFIX_RE =
  /^\s*(?:#\s*(?:\d{1,2}[.)]?|[.)])(?:\s*\.)*\s*|\d{1,2}[.)](?:\s*\.)*\s*|[①-⑳]\s*|[-•*]\s+)/;
const EMR_EDGE_LINE_RE =
  /^\s*(?:\d{2,4}[-./]\d{1,2}[-./]\d{1,2}|(?:S|O|A|P)[)\]]|HD\s*#?\d|POD\s*#?\d)/i;
const EDGE_QUESTION_CUE_RE =
  /(?:알려\s*(?:줘|주세요|주십시오|줄래|줄\s*수)|찾아\s*(?:줘|주세요|줄래)|조회해\s*(?:줘|주세요)|검색해\s*(?:줘|주세요)|변환해\s*(?:줘|주세요)|번역해\s*(?:줘|주세요)|설명(?:만|좀|을|를)?\s*(?:해\s*)?(?:줘|주세요|주십시오|줄래|줄\s*수|부탁)|해석(?:만|좀|을|를)?\s*(?:해\s*)?(?:줘|주세요|주십시오|줄래|줄\s*수|부탁)|(?:요약|정리)만\s*(?:해\s*)?(?:줘|주세요|주십시오|줄래)|비교해\s*(?:줘|주세요)|매핑해\s*(?:줘|주세요)|코드(?:를|만|좀)?\s*(?:알려|찾아|조회|확인|검색|뭐|궁금|보여)|(?:무슨\s*뜻|무슨\s*말|이해가\s*안|읽어\s*(?:줘|주세요))|뭐야\s*[?？]?$|뭔가요\s*[?？]?$|무엇인가요\s*[?？]?$|알고\s*싶|어때\s*[?？]?$|인가요\s*[?？]?$)/;

/** Extracts unique 8-digit MedDRA codes (`10xxxxxx`) in appearance order. */
export function extractMeddraCodes(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(MEDDRA_CODE_GLOBAL_RE)) {
    if (!seen.has(match[1])) {
      seen.add(match[1]);
      found.push(match[1]);
    }
  }
  return found;
}

/** Returns true when the user message asks about MedDRA terminology or codes. */
export function isMeddraTopic(text: string): boolean {
  return MEDDRA_TOPIC_RE.test(text) || (!looksLikeLongClinicalPaste(text) && MEDDRA_CODE_RE.test(text));
}

/**
 * Recognizes direct MedDRA code/term lookup requests so they query the local SQLite index
 * without invoking a model, web search, or report modification.
 */
export function isMeddraLookupRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !isMeddraTopic(trimmed)) return false;
  // 임상 판단·분석이 함께 들어온 요청은 로컬 단답으로 끝내지 않고 문맥으로 전달한다.
  if (!looksLikeLongClinicalPaste(trimmed) && hasClinicalAnalysisIntent(trimmed)) return false;
  if (MEDDRA_DOC_MUTATION_RE.test(trimmed)) return false;
  if (MEDDRA_META_QUESTION_RE.test(trimmed)) return false;
  if (MEDDRA_COMPARATIVE_RE.test(trimmed)) return false;
  if (MEDDRA_LOOKUP_EXCLUSION_RE.test(trimmed)) return false;
  if (MEDDRA_LITERATURE_RE.test(trimmed)) return false;
  if (MEDDRA_LOOKUP_CUE_RE.test(trimmed)) return true;
  if (!looksLikeLongClinicalPaste(trimmed) && MEDDRA_CODE_RE.test(trimmed)) {
    if (
      /[?？]\s*$/.test(trimmed) ||
      /(?:있지\s*않|있어|있나|등재|확인|이거|이건|그거|그건)/.test(trimmed) ||
      (trimmed.length <= 60 && !/[\r\n]/.test(trimmed))
    ) {
      return true;
    }
  }
  const listLines = trimmed.split(/\r?\n/).filter((line) => LIST_ITEM_MARKER_RE.test(line));
  return listLines.length >= 2;
}

/**
 * Checks whether the leading or trailing lines of a message state an explicit question
 * or lookup instruction (e.g., a question above or below a numbered list), while ignoring
 * timestamped EMR progress lines and explicit document-write commands.
 */
export function hasExplicitEdgeQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || EXPLICIT_DOCUMENT_WRITE_RE.test(trimmed)) return false;
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  const edgeIndices = new Set<number>();
  for (let i = 0; i < Math.min(2, lines.length); i += 1) edgeIndices.add(i);
  for (let i = Math.max(0, lines.length - 2); i < lines.length; i += 1) edgeIndices.add(i);
  for (const idx of edgeIndices) {
    const line = lines[idx];
    if (EMR_EDGE_LINE_RE.test(line) || /r\/o\s*[?？]/i.test(line)) continue;
    if (EDGE_QUESTION_CUE_RE.test(line)) return true;
    if (/[?？]\s*$/.test(line) && line.length <= 120) return true;
  }
  return false;
}

const MEDDRA_SECTION_HEADER_RE =
  /^(?:past\s+medical\s+history|past\s+history|medical\s+history|pmhx?|history|underlying\s+diseases?|comorbidities|diagnosis|assessment|impression|problem\s+list|chief\s+complaint|cc|present\s+illness|pi|medications?|allerg(?:y|ies)|etc|others?|과거력|병력|기저\s*질환|진단명?|주호소|현병력|기타|특이사항|소견|문제\s*목록)\s*[:：]?\s*$/i;

function isMeddraSectionHeader(cleaned: string): boolean {
  return MEDDRA_SECTION_HEADER_RE.test(cleaned.trim());
}

function stripMeddraBoilerplate(line: string): string {
  return line
    .replace(LIST_ITEM_PREFIX_RE, '')
    .replace(
      /^(?:기타|과거력|기저\s*질환|병력|진단명?|주호소|현병력|Past\s+Medical\s+History|Past\s+History|PMHx?|Medical\s+History|History|Other|Etc)\s*[:：-]?\s+(?=\S)/i,
      '',
    )
    .replace(/^(?:(?:근데|그런데|혹시|잠깐|아니|그럼|그러면)\s+)+/, '')
    .replace(/(?:우리\s*(?:자료|DB|디비|데이터|사전|인덱스)|로컬\s*(?:자료|DB|디비|사전|인덱스)|앱\s*(?:자료|DB|인덱스))(?:에|에서|에는|에도)?\s*/gi, '')
    .replace(
      /\s*(?:의|에\s*대한)?\s*(?:(?:정확한|공식|로컬)\s*)?(?:meddra|메드라)(?:\s*(?:llt|pt))?(?:\s*표준\s*용어)?(?:\s*숫자)?\s*코드.*$/i,
      '',
    )
    .replace(/\s*(?:의|에\s*대한)?\s*(?:llt|pt)\s*코드.*$/i, '')
    .replace(
      /^(?:(?:아래|다음|위)\s*(?:항목(?:들)?|목록|증상(?:들)?|질환(?:들)?|용어(?:들)?|기저질환(?:들)?)(?:의|에\s*대한)?\s*|(?:이|현재|해당)\s*(?:보고서|문서|사례|케이스)(?:의|에\s*있는|에\s*적힌)?\s*(?:이상반응|증상|항목)?(?:의|에\s*대한)?\s*)/,
      '',
    )
    .replace(
      /\s*(?:이|가|은|는|도)?\s*(?:있지\s*않(?:아|나요|을까|을까요)?|있(?:어|나|나요|는지|을까|을까요)|맞(?:아|나|나요)|등재(?:되어\s*있어|돼\s*있어|됐어)?|들어가\s*있어|나와|뜨나|떠)\s*[?？!.]*$/,
      '',
    )
    .replace(
      /\s*(?:이거|이것|그거|그것|저거|저것|이건|그건)(?:는|은|이|가|도|좀)?\s*[?？!.]*$/,
      '',
    )
    .replace(
      /\s*(?:를|을|좀|만)?\s*(?:조회|검색|알려|찾아|매핑|변환|보여|확인)\s*(?:해\s*(?:봐|봐줘|줘|주세요|주십시오|줄래|보라고|보라니까|보세요)|해줘|해주세요|줘|주세요|주십시오|줄래)?[?？!.\s]*$/,
      '',
    )
    .trim();
}

const MEDDRA_CLINICAL_COMMA_QUALIFIER_RE =
  /(?:^|\s)(?:R\/O|Rt|Lt|b\/l|본원|OS|OL|f\/u|s\/p|C\/C)\b/i;

/** 번호 목록의 "구역, 오심"은 나누되 "LDDD, R/O Lt L5 radiculopathy" 같은 임상 표기는 보존한다. */
function splitMeddraListTerms(value: string): string[] {
  if (!/[,;·]/.test(value)) return [value];
  const parts = value.split(/[,;·]+/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return [value];
  const safeToSplit = parts.every((part) =>
    part.length <= 24 && !MEDDRA_CLINICAL_COMMA_QUALIFIER_RE.test(part));
  return safeToSplit ? parts : [value];
}

/**
 * Extracts clinical terms from a MedDRA chat query, supporting numbered/bulleted lists,
 * single-line comma-separated items, or falling back to the current report's ADR/dx rows.
 */
export function extractMeddraLookupTerms(
  text: string,
  curCase: AdrCase,
): { terms: string[]; fromCurrentCase: boolean } {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const numberedLines = lines.filter((line) => LIST_ITEM_MARKER_RE.test(line));
  const useLinePerItem = numberedLines.length >= 2 || lines.length >= 2;
  const extracted: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const clean = raw.replace(/\s+/g, ' ').trim();
    for (const candidate of splitStandaloneMeddraCodes(clean)) {
      const item = candidate.replace(/\s+/g, ' ').trim();
      if (item.length < 2 || isMeddraInstructionOnly(item) || isMeddraSectionHeader(item)) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      extracted.push(item);
    }
  };

  if (useLinePerItem) {
    const firstNumberedIdx =
      numberedLines.length >= 2 ? lines.findIndex((line) => LIST_ITEM_MARKER_RE.test(line)) : -1;
    const sourceLines = firstNumberedIdx >= 0 ? lines.slice(firstNumberedIdx) : lines;
    for (const line of sourceLines) {
      const cleaned = stripMeddraBoilerplate(line);
      if (isMeddraInstructionOnly(cleaned) || isMeddraSectionHeader(cleaned)) continue;
      // 번호 목록 안에서 쉼표로 나열한 용어도 각각 조회한다.
      for (const part of splitMeddraListTerms(cleaned)) push(part);
    }
  } else if (lines.length === 1) {
    // "구역 메드라 코드, 오심 메드라 코드 알려줘"처럼 한 줄에 코드 요청이 반복되면
    // 보일러플레이트를 지우기 전에 쉼표로 나눠야 두 번째 용어가 사라지지 않는다.
    const rawParts = lines[0]
      .split(/\s+\/\s+/)
      .flatMap((part) => splitMeddraListTerms(part))
      .map((part) => part.trim())
      .filter(Boolean);
    const parts = rawParts.length > 1 ? rawParts : [lines[0]];
    for (const part of parts) {
      const cleaned = stripMeddraBoilerplate(part);
      if (!isMeddraInstructionOnly(cleaned)) push(cleaned);
    }
  }

  if (extracted.length > 0) {
    return { terms: extracted, fromCurrentCase: false };
  }

  const adrTerms = curCase.adrRows.map((row) => row.term.trim()).filter(Boolean);
  if (adrTerms.length > 0) {
    for (const term of adrTerms) push(term);
    return { terms: extracted, fromCurrentCase: true };
  }

  if (curCase.dx.trim()) {
    for (const part of curCase.dx.split(/[,;·]+|\s+\/\s+/)) push(part);
    if (extracted.length > 0) {
      return { terms: extracted, fromCurrentCase: true };
    }
  }

  return { terms: [], fromCurrentCase: false };
}


const MEDDRA_FOLLOWUP_TOPIC_CHANGE_RE =
  /(?:원인|왜|어떻게|차이|비교|의미|설명|해석|관련|위험|치료|대처|기전|병태|예후|진단|감별|가능성|영향|적절|권고|문헌|근거|용량|복용|투여|부작용|이상반응)/;
const MEDDRA_FOLLOWUP_GENERIC_TERM_RE =
  /^(?:이거|이것|그거|그것|저거|저것|이건|그건|뭐|무엇|어떤|이\s*검사|이\s*약|그\s*약)$/;
// 감사·요약·작성 요청은 직전 조회의 용어 질문이 아니라 각자의 일반 채팅 경로로 보낸다.
const MEDDRA_FOLLOWUP_GENERAL_REQUEST_RE =
  /(?:고마워|고맙습니다|감사|알겠|이해했|요약|정리|작성|써\s*줘|번역|다시\s*해|취소|그만)/;
// 이전 답변·메시지를 다시 보여 달라는 요청도 MedDRA 용어 조회가 아니다.
const MEDDRA_FOLLOWUP_REPLAY_RE =
  /(?:(?:이전|직전|앞|위|방금|아까)\s*(?:답변|응답|메시지|내용)|다시\s*(?:보여|말해|설명|요약|출력|읽어)|답변\s*(?:다시|보여))/;
const MEDDRA_FOLLOWUP_REQUEST_SUFFIX_RE =
  /\s*(?:을|를|이|가|은|는|의|에|에서|으로|로|도|좀)?\s*(?:확인\s*(?:해\s*(?:봐|봐줘|줘|주세요|주십시오|보라고|보라니까|보세요)|해줘|해주세요|좀)?|찾아\s*(?:봐|봐줘|줘|주세요|주십시오)?|조회\s*(?:해\s*(?:봐|줘|주세요|주십시오)|해줘|해주세요)?|검색\s*(?:해\s*(?:봐|줘|주세요|주십시오)|해줘|해주세요)?|알려\s*(?:줘|주세요|주십시오)?|보여\s*(?:줘|주세요)?|매핑\s*(?:해\s*)?(?:줘|주세요)?|변환\s*(?:해\s*)?(?:줘|주세요)?|뭐야|뭔가요|무엇인가요|어때|코드)?\s*[?？!.]*$/;
const MEDDRA_FOLLOWUP_RECHECK_RE =
  /^(?:(?:직접|다시|한\s*번|좀|제대로|그럼)\s+)*(?:확인|조회|검색|찾아)\s*(?:해\s*(?:봐|봐줘|줘|주세요|주십시오|보라고|보라니까|보세요)|해줘|해주세요|좀)?\s*[?？!.]*$/;
const MEDDRA_FOLLOWUP_CASUAL_RE =
  /^(?:안녕|하이|헬로|hi|hello|hey|ㅎㅇ|네|넵|응|아니|아니요|오케이|ok|okay|ㅇㅋ|좋아|좋네|알겠어|알겠어요|알았어|맞아|맞아요|틀려|뭐래|잠깐|그냥|확인|조회|검색|찾아|다시|계속|ㅎㅎ|ㅋㅋ|ㄱㅅ)[?？!.~]*$/i;
const MEDDRA_FOLLOWUP_CONVERSATIONAL_ENDING_RE =
  /(?:해\s*줘|해요|합니다|할게|했어|했음|인데|거야|세요|군요|네요|잖아|라니까|보라고|라고|할래|줄래|볼래|나요|까요|어때|인가요|신가요|없어|없나|없지|있어|있나|인지|거든|같아|볼까|할까|줘요)[?？!.]*$/;
const MEDDRA_FOLLOWUP_SIMILARITY_RE =
  /(?:비슷한|유사한|가까운|대체할|대신할|관련된|추천|다른\s*(?:거|것|표현|용어|코드|후보)|없어|없나|없나요|없을까|있을까|있나요|뭐가\s*(?:있|좋|맞)|어울리|쓸\s*수\s*있)/;

/**
 * 직전 MedDRA 조회를 이어받는 짧은 후속 질문에서 새 검색어만 뽑는다.
 * "오심은?" → "오심", "구역 찾아봐" → "구역"처럼 조사와 요청 표현을 제거한다.
 */
export function extractMeddraFollowupTerms(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const stripped = stripMeddraBoilerplate(normalized)
    .replace(MEDDRA_FOLLOWUP_REQUEST_SUFFIX_RE, '')
    .replace(/[?？!.]+\s*$/, '')
    .trim();
  const terms = stripped
    .split(/[,;·]+|\s+\/\s+/)
    .map((part) => part.replace(/^(?:그리고|또|그럼|그러면)\s+/, '').trim())
    .filter((part) => part.length >= 2 && !isMeddraInstructionOnly(part) && !MEDDRA_FOLLOWUP_GENERIC_TERM_RE.test(part));
  return Array.from(new Set(terms));
}

function isBareMeddraFollowupTerm(normalized: string): boolean {
  if (normalized.length > 40) return false;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 3) return false;
  if (MEDDRA_FOLLOWUP_CASUAL_RE.test(normalized)) return false;
  if (MEDDRA_FOLLOWUP_CONVERSATIONAL_ENDING_RE.test(normalized)) return false;
  if (/(?:빈칸|빈\s*칸|날짜|작성\s*규칙|규칙|지침)/.test(normalized)) return false;
  if (MEDDRA_DOC_MUTATION_RE.test(normalized) || EXPLICIT_DOCUMENT_WRITE_RE.test(normalized)) return false;
  return true;
}

function hasExplicitMeddraFollowupCue(normalized: string): boolean {
  return (
    /(?:찾아|조회|검색|확인|알려|매핑|변환|코드|있지\s*않|있어|있나|등재|뭐야|뭔가요|무엇인가요|어때|궁금)/.test(normalized) ||
    /(?:은|는|이|가|도)\s*[?？]\s*$/.test(normalized) ||
    /[?？]\s*$/.test(normalized) ||
    MEDDRA_CODE_RE.test(normalized)
  );
}

/** 직전 조회 주제를 이어받을 수 있는 짧은 용어 질문인지 판단한다. */
export function isMeddraFollowupRequest(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 60 || /[\r\n]/.test(normalized)) return false;
  if (isMeddraLookupRequest(normalized)) return true;
  // 규칙 저장 명령과 대화 재생 요청은 짧더라도 MedDRA 용어 질문이 아니다.
  if (parseChatRuleCommand(normalized)) return false;
  if (MEDDRA_FOLLOWUP_REPLAY_RE.test(normalized)) return false;
  if (MEDDRA_FOLLOWUP_GENERAL_REQUEST_RE.test(normalized)) return false;
  if (MEDDRA_FOLLOWUP_TOPIC_CHANGE_RE.test(normalized)) return false;
  if (MEDDRA_FOLLOWUP_SIMILARITY_RE.test(normalized)) return false;
  if (/^(?:이거|이것|그거|그것|저거|저것|이건|그건)\s*(?:는|은|이|가|좀|도)?\s*(?:뭐야|뭔가요|무엇인가요|어때)?\s*[?？]?$/.test(normalized)) {
    return false;
  }
  const terms = extractMeddraFollowupTerms(normalized);
  if (terms.length === 0) return false;
  if (MEDDRA_FOLLOWUP_CASUAL_RE.test(normalized.replace(/[?？!.\s]+$/, ''))) return false;
  const hasLookupCue = /(?:찾아|조회|검색|확인|알려|매핑|변환|코드|있지\s*않|있어|있나|등재|뭐야|뭔가요|무엇인가요|어때|궁금)/.test(normalized);
  const particleQuestion = /(?:은|는|이|가|도)\s*[?？]\s*$/.test(normalized);
  // 조사 질문·단일 용어 물음표처럼 명시적인 질문 형태만 인정한다. 문장이 짧다는
  // 이유만으로 조회로 보내면 규칙·대화 요청까지 MedDRA 검색으로 흡수된다.
  const bareTermQuestion = /^[^\s?!.]{2,20}\s*[?？]+$/.test(normalized) && !MEDDRA_FOLLOWUP_CONVERSATIONAL_ENDING_RE.test(normalized);
  const bareTermNoMark = isBareMeddraFollowupTerm(normalized);
  return hasLookupCue || particleQuestion || bareTermQuestion || bareTermNoMark;
}

function inferMeddraRecordFromMessage(message: ChatMessage): MeddraChatRecord | null {
  // Only an AI reply can be an execution record. A user message may quote the
  // result phrase without any lookup having run.
  if (message.sender !== 'ai') return null;
  if (message.meddraLookup) return message.meddraLookup;
  const meta = message.meta || '';
  const text = message.text || '';
  // "실행 안내"는 실제 조회 기록이 아니라 설명 메시지다. 이 메시지만 보고 성공/실패를
  // 추정하면 두 번째 "왜 조회가 안 되지?"가 조회 성공으로 둔갑한다.
  if (/로컬 MedDRA 실행 안내/.test(meta)) return null;
  if (/로컬 MedDRA 미임포트/.test(meta) || (/llt\.asc/.test(text) && /등록되어 있지/.test(text))) {
    return { outcome: 'no-index', terms: [] };
  }
  if (/로컬 MedDRA 안내/.test(meta) || /웹 미리보기 모드에서는 로컬 MedDRA/.test(text)) {
    return { outcome: 'unavailable', terms: [] };
  }
  // DB 연결 안내만 하고 실제 검색을 하지 않은 경우. 검색 후 0건(no-match)과 구분한다.
  if (/조회할 증상이나 질환명/.test(text)) {
    return { outcome: 'no-terms', terms: [] };
  }
  if (/로컬 MedDRA/.test(meta) || /로컬 MedDRA DB 조회 결과/.test(text)) {
    const noMatch = /로컬 DB 일치 항목 없음/.test(text) && !/→[^\n]*(?:LLT\s*\d|\(\d{8}\))/.test(text);
    return { outcome: noMatch ? 'no-match' : 'matched', terms: [] };
  }
  return null;
}

function meddraExplainReply(record: MeddraChatRecord | null): { reply: string; meta: string } {
  const terms = record?.terms?.filter(Boolean) ?? [];
  const termText = terms.length > 0 ? `검색어: ${terms.join(', ')}\n` : '';
  if (!record) {
    return {
      reply: '이 대화에서 로컬 MedDRA 조회가 실행된 기록을 찾지 못했습니다. 증상이나 질환명과 함께 `메드라 코드 알려줘`처럼 요청하면 로컬 DB 조회를 실행합니다.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'no-index') {
    return {
      reply: '직전 MedDRA 조회는 로컬 DB에 공식 `llt.asc`가 등록되어 있지 않아 검색을 실행하지 못했습니다.\n상단 `[참고자료 · 사전 → MedDRA]`에서 한국어/영문 `llt.asc`를 임포트한 뒤 다시 요청해 주세요.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'unavailable') {
    return {
      reply: '직전 MedDRA 조회는 웹 미리보기 환경이라 로컬 SQLite에 접근하지 못해 실행되지 않았습니다. 데스크톱 앱에서 다시 요청해 주세요.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'no-terms') {
    return {
      reply: '직전 MedDRA 요청은 로컬 DB가 연결되어 있었지만 조회할 검색어가 없어 실제 검색을 실행하지 않았습니다.\n증상이나 질환명을 함께 입력해 주세요.',
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  if (record.outcome === 'no-match') {
    return {
      reply: `직전 MedDRA 조회는 실행됐지만 로컬 DB에서 일치 항목을 찾지 못했습니다.\n${termText}용어를 더 짧게 줄이거나 공식 한국어/영문 LLT 표기로 다시 조회해 주세요.`,
      meta: '로컬 MedDRA 실행 안내',
    };
  }
  return {
    reply: `직전 MedDRA 조회는 실행되어 결과가 있었습니다.\n${termText}결과가 보이지 않으면 어떤 용어의 결과가 빠졌는지 알려 주세요.`,
    meta: '로컬 MedDRA 실행 안내',
  };
}

function findRecheckMeddraTerms(messages: readonly ChatMessage[], record: MeddraChatRecord | null): string[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    const trimmed = message.text.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    if (message.sender === 'user') {
      if (MEDDRA_FOLLOWUP_RECHECK_RE.test(trimmed)) continue;
      const codes = extractMeddraCodes(trimmed);
      const terms = extractMeddraFollowupTerms(trimmed);
      if (terms.length > 0) {
        const missingCodes = codes.filter((code) => !terms.some((term) => term.includes(code)));
        return [...terms, ...missingCodes];
      }
      if (codes.length > 0) return codes;
    }
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.sender !== 'ai') continue;
    const codes = extractMeddraCodes(message.text);
    if (codes.length > 0) return codes;
  }
  return (record?.terms ?? []).filter(Boolean);
}

export type MeddraFollowUp =
  | { kind: 'lookup'; terms: string[] }
  | { kind: 'explain'; reply: string; meta: string; record: MeddraChatRecord | null };

/**
 * 같은 보고서·대화의 직전 조회를 이어받을지 결정한다.
 * 새 대화, 다른 보고서, 이전 메시지 편집, 주제 전환 질문에는 앞선 조회를 상속하지 않는다.
 */
export function resolveMeddraFollowUp(
  text: string,
  messages: readonly ChatMessage[],
  options: { sameCase: boolean; edited?: boolean },
): MeddraFollowUp | null {
  if (!options.sameCase || options.edited) return null;
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  const lastAi = [...messages].reverse().find((message) => message.sender === 'ai');
  const lastAiRecord = lastAi ? inferMeddraRecordFromMessage(lastAi) : null;
  // 일반 후속 답변이 끼어도 가장 가까운 실제 조회 실행 기록을 찾아 실패 원인과 결과를 설명한다.
  const record =
    lastAiRecord ??
    ([...messages]
      .reverse()
      .map((message) => inferMeddraRecordFromMessage(message))
      .find((item): item is MeddraChatRecord => Boolean(item)) ??
      null);
  const recentMeddra = hasRecentMeddraMessages(messages);
  const wantsExplain =
    /(?:왜|어째서|어떻게)[^.\n]{0,24}(?:조회|검색)[^.\n]{0,24}(?:안|못|실패|안\s*돼|안\s*되)/.test(normalized) ||
    /(?:조회|검색)[^.\n]{0,12}(?:안\s*돼|안\s*되|실패)/.test(normalized);
  // "왜 문헌 검색이 안 돼?" must not be answered with an older MedDRA record.
  const currentMeddraContext = refersToPreviousMeddraLookup(normalized) ||
    meddraTopicForRequest(normalized, {
      directTopic: isMeddraTopic(normalized),
      recentMeddra,
    });
  if (wantsExplain && currentMeddraContext) {
    return { kind: 'explain', ...meddraExplainReply(record), record };
  }
  if ((record || recentMeddra) && MEDDRA_FOLLOWUP_RECHECK_RE.test(normalized)) {
    const recheckTerms = findRecheckMeddraTerms(messages, record);
    if (recheckTerms.length > 0) {
      return { kind: 'lookup', terms: recheckTerms };
    }
  }
  // "구역 메드라 코드, 오심 메드라 코드 알려줘" 같은 명시적 조회는 직전 대화와 무관하게
  // 일반 MedDRA 경로가 원문에서 검색어를 모두 추출하게 한다.
  if (isMeddraLookupRequest(normalized)) return null;
  if (!record) return null;
  if (!isMeddraFollowupRequest(normalized)) return null;
  // 질문 표지·조회 단서·8자리 코드가 없는 단독 용어("가려움증")는 직전 응답이 MedDRA 조회일 때만 이어받는다.
  if (!hasExplicitMeddraFollowupCue(normalized) && !lastAiRecord) return null;
  const terms = extractMeddraFollowupTerms(normalized);
  return terms.length > 0 ? { kind: 'lookup', terms } : null;
}

/**
 * 확인 질문 입력창에서 온 짧은 문장이 답변 자체가 아니라 AI에게 판단을 맡기는 요청인지 본다.
 * 입력 위치가 이미 질문 카드이므로 어미·주어를 전부 열거하는 대신, 판단 동사와 요청 표현이
 * 함께 있고 사실을 진술하는 답변(예: "담당의가 평가함")이 아닐 때만 요청으로 인정한다.
 */
export function isClarificationJudgmentRequest(text: string): boolean {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length > 160) return false;
  // 완료·불가·담당자 진술은 사용자의 답변이므로 AI 판단 요청으로 바꾸지 않는다.
  if (
    /(?:판단|평가|검토)\s*(?:함|했음|하였음|됨|완료|어려움|불가|보류|못\s*함|안\s*함|하지\s*않)/.test(normalized) ||
    /(?:담당의|의사|전문의|약사|사용자|제가|내가)\s*(?:가|는|께서)?\s*(?:판단|평가|검토)/.test(normalized)
  ) {
    return false;
  }
  // 규칙·문체 변경은 판단 요청이 아니다. 다만 "지침을 보고 판단해줘"처럼
  // 지침을 근거로 판단을 요청하는 문장은 허용한다.
  if (
    /(?:규칙|지침|문체|어조|말투|존댓말|반말)/.test(normalized) &&
    !/(?:보고|따라|근거로|기준으로)\s*(?:판단|평가|검토)/.test(normalized)
  ) {
    return false;
  }
  // "이 질문 어떻게 답해야 해?"는 답변을 정해 달라는 요청이다.
  if (/(?:어떻게|어찌)\s*(?:답|응답|작성|입력|처리)/.test(normalized)) return true;
  if (/(?:답|답변|응답)\s*(?:을|은|를)?\s*(?:어떻게|뭐|무엇)/.test(normalized)) return true;
  if (!/(?:판단|평가|검토)/.test(normalized)) return false;
  return /(?:해\s*줘|해줘|해\s*주세요|해주세요|해\s*주십시오|해주십시오|해\s*봐|해봐|해\s*볼래|해볼래|해\s*줄래|해줄래|부탁|맡겨|맡기|알아서|네가|너가|니가|ai가|ai는|ai에게)/i.test(normalized);
}
