import type { AdrCase, LlmConfig, PhiMaskItem, PhiMaskResult, ProviderKind, ProviderStatus } from '../types/adr';
import { isOllamaCloudTag, resolveEffectiveProviderConfig } from './stageEffort';

const GENERIC_NON_NAMES = new Set([
  '미상',
  '불명',
  '없음',
  '환자',
  '성명',
  '이름',
  '익명',
  '해당없음',
  '남성',
  '여성',
  '소아',
  '성인',
  '약사',
  '의사',
  '간호사',
  '전문의',
  '전공의',
  '교수',
  '본인',
  '보호자',
  '의료진',
  '약제부',
  '약제팀',
  '원내',
  '외래',
  '병동',
  '담당약사',
  '담당의',
  '주치의',
  '확인되지',
  '보고서에',
  '기록됨',
  '기재됨',
  '미기재',
  '확인중',
  '미확인',
  '입력됨',
  '미입력',
]);

const GENERIC_NON_NAMES_ASCII = new Set([
  'unknown',
  'none',
  'na',
  'anonymous',
  'patient',
  'reporter',
  'author',
  'pharmacist',
  'physician',
  'doctor',
  'nurse',
  'female',
  'male',
  'adult',
  'child',
  'normal',
  'negative',
  'positive',
  'rash',
  'fever',
  'diagnosis',
]);

export function isGenericNonName(val: string): boolean {
  return GENERIC_NON_NAMES.has(val.trim());
}

function isAutoExtractedNonName(val: string): boolean {
  const trimmed = val.trim();
  return isGenericNonName(trimmed) || GENERIC_NON_NAMES_ASCII.has(trimmed.toLowerCase());
}

export function collectPatientNames(c: AdrCase, extraText: string): string[] {
  const names = new Set<string>();
  const addIfValid = (raw: string) => {
    const trimmed = raw.trim();
    if (Array.from(trimmed).length >= 2 && !isGenericNonName(trimmed)) {
      names.add(trimmed);
    }
  };
  if (c.patientName.trim()) addIfValid(c.patientName);
  for (const m of c.meta) {
    if ((m.k.includes('성명') || m.k.includes('환자')) && m.v.trim()) {
      addIfValid(m.v);
    }
  }
  const combined = `${c.rawEmr}\n${c.detail}\n${extraText}`;
  const reLabel = /(?:Patient(?:\s*Name)?|환자(?:성명|명)?|성명)\s*[:：=]\s*([가-힣]{2,4}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})/g;
  for (const match of combined.matchAll(reLabel)) {
    if (match[1] && !isAutoExtractedNonName(match[1])) addIfValid(match[1]);
  }
  const reMask = /([가-힣][OO○*]{2})/g;
  for (const match of combined.matchAll(reMask)) {
    if (match[1]) addIfValid(match[1]);
  }
  return Array.from(names);
}

function isAsciiDigit(ch: string | undefined): boolean {
  return Boolean(ch && ch >= '0' && ch <= '9');
}

function hasDigitBoundary(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : undefined;
  const next = end < text.length ? text[end] : undefined;
  return !isAsciiDigit(prev) && !isAsciiDigit(next);
}

function hasHangulSuffix(text: string, end: number): boolean {
  const next = end < text.length ? text[end] : '';
  return next >= '가' && next <= '힣';
}

function hasAsciiAlphaSuffix(text: string, end: number): boolean {
  const next = end < text.length ? text[end] : '';
  return /[A-Za-z]/.test(next);
}

function isValidRrnYymmdd(s: string): boolean {
  const digits = s.replace(/\D/g, '');
  if (digits.length !== 13) return false;
  const mm = Number(digits.slice(2, 4));
  const dd = Number(digits.slice(4, 6));
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
}

function precededByIssnOrIsbn(text: string, start: number): boolean {
  const before = text.slice(0, start).replace(/[:：\s]+$/, '');
  return /(?:ISSN|ISBN)$/i.test(before);
}

function replaceWithDigitBoundary(
  text: string,
  needle: string,
  replacement: string
): { next: string; count: number } {
  if (!needle) return { next: text, count: 0 };
  let out = '';
  let last = 0;
  let count = 0;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    const end = idx + needle.length;
    if (hasDigitBoundary(text, idx, end)) {
      out += text.slice(last, idx) + replacement;
      last = end;
      count += 1;
    }
    idx = text.indexOf(needle, end);
  }
  if (count === 0) return { next: text, count: 0 };
  out += text.slice(last);
  return { next: out, count };
}

function hasAsciiWordBoundary(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : '';
  const next = end < text.length ? text[end] : '';
  return !/[A-Za-z]/.test(prev) && !/[A-Za-z]/.test(next);
}

function replaceWithAsciiWordBoundary(
  text: string,
  needle: string,
  replacement: string
): { next: string; count: number } {
  if (!needle) return { next: text, count: 0 };
  let out = '';
  let last = 0;
  let count = 0;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    const end = idx + needle.length;
    if (hasAsciiWordBoundary(text, idx, end)) {
      out += text.slice(last, idx) + replacement;
      last = end;
      count += 1;
    }
    idx = text.indexOf(needle, end);
  }
  if (count === 0) return { next: text, count: 0 };
  out += text.slice(last);
  return { next: out, count };
}

function replaceExact(text: string, needle: string, replacement: string): { next: string; count: number } {
  if (!needle) return { next: text, count: 0 };
  const parts = text.split(needle);
  const count = parts.length - 1;
  if (count === 0) return { next: text, count: 0 };
  return { next: parts.join(replacement), count };
}

/**
 * Mirrors `src-tauri/src/clinical/phi.rs` (`mask_phi_with_extras`) for offline browser preview
 * and local fallback testing.
 */
export function previewPhiMaskLocal(
  text: string,
  patientNames: string[],
  extraTerms: string[] = []
): PhiMaskResult {
  let masked = text;
  const tokens: Record<string, string> = {};
  const items: PhiMaskItem[] = [];
  const usedValues = new Set<string>();
  const prefixCounts: Record<string, number> = {};

  const recordMasked = (
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    val: string,
    digitBoundary: boolean
  ) => {
    if (!val || usedValues.has(val)) return;
    const nextIdx = (prefixCounts[prefix] || 0) + 1;
    const tok = `[${prefix}_${nextIdx}]`;
    const isAsciiAlphaTerm = /[A-Za-z]/.test(val) && /^[ -~]+$/.test(val);
    const res = digitBoundary
      ? replaceWithDigitBoundary(masked, val, tok)
      : isAsciiAlphaTerm
        ? replaceWithAsciiWordBoundary(masked, val, tok)
        : replaceExact(masked, val, tok);
    if (res.count > 0) {
      masked = res.next;
      prefixCounts[prefix] = nextIdx;
      tokens[tok] = val;
      usedValues.add(val);
      items.push({
        token: tok,
        category,
        label,
        original: val,
        count: res.count,
      });
    }
  };

  const maskRegexMatches = (
    re: RegExp,
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    digitBoundary: boolean,
    filter: (snapshot: string, start: number, end: number) => boolean = () => true
  ) => {
    const snapshot = masked;
    const collected: string[] = [];
    for (const m of snapshot.matchAll(re)) {
      const val = m[0];
      const start = m.index ?? 0;
      const end = start + val.length;
      if ((!digitBoundary || hasDigitBoundary(snapshot, start, end)) && filter(snapshot, start, end)) {
        collected.push(val);
      }
    }
    for (const val of collected) {
      recordMasked(prefix, category, label, val, digitBoundary);
    }
  };

  const maskCaptureMatches = (
    re: RegExp,
    prefix: string,
    category: PhiMaskItem['category'],
    label: string,
    digitBoundaryFn: (val: string) => boolean,
    filter: (snapshot: string, start: number, end: number, val: string) => boolean
  ) => {
    const snapshot = masked;
    const collected: string[] = [];
    for (const m of snapshot.matchAll(re)) {
      const val = m[1];
      if (!val) continue;
      const fullStart = m.index ?? 0;
      const rel = m[0].lastIndexOf(val);
      const start = fullStart + (rel >= 0 ? rel : 0);
      const end = start + val.length;
      if (filter(snapshot, start, end, val)) {
        collected.push(val);
      }
    }
    for (const val of collected) {
      recordMasked(prefix, category, label, val, digitBoundaryFn(val));
    }
  };

  // 1. Explicit patient names (longest first)
  const names = Array.from(
    new Set(
      patientNames
        .map((s) => s.trim())
        .filter((s) => Array.from(s).length >= 2 && !isGenericNonName(s))
    )
  ).sort((a, b) => Array.from(b).length - Array.from(a).length);
  for (const name of names) {
    recordMasked('PATIENT', 'patient', '환자 성명', name, false);
  }

  // 2. Explicit extra terms (longest first)
  const extras = Array.from(
    new Set(extraTerms.map((s) => s.trim()).filter((s) => Array.from(s).length >= 2))
  ).sort((a, b) => Array.from(b).length - Array.from(a).length);
  for (const term of extras) {
    const digitsOnly = /^\d+$/.test(term);
    recordMasked('MASK', 'custom', '추가 마스킹', term, digitsOnly);
  }

  // 3. Korean RRN & Foreigner Registration Number
  maskRegexMatches(
    /\d{6}-?[1-8]\d{6}/g,
    'RRN',
    'rrn',
    '주민·외국인등록번호',
    true,
    (snapshot, start, end) => isValidRrnYymmdd(snapshot.slice(start, end))
  );

  // 4. Email addresses
  maskRegexMatches(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'EMAIL', 'email', '이메일', false);

  // 5. Mobile & Landline phone numbers
  maskRegexMatches(/01[016789](?:[-.\s]\d{3,4}[-.\s]\d{4}|\d{7,8})/g, 'PHONE', 'phone', '연락처', true);
  maskRegexMatches(/(?:02|0[3-6][1-5]|070)[-.\s]\d{3,4}[-.\s]\d{4}/g, 'PHONE', 'phone', '연락처', true);

  // 6. Labeled Dates of Birth only (never clinical event dates)
  maskCaptureMatches(
    /(?:생년월일|출생일|출생연월일|DOB|Birth(?:\s*Date)?|Date\s+of\s+Birth)\s*[:：=]?\s*(\d{4}[-./년]\s*\d{1,2}[-./월]\s*\d{1,2}일?|\d{6,8})/gi,
    'DOB',
    'dob',
    '생년월일',
    (val) => /^\d+$/.test(val),
    (snapshot, start, end, val) => !/^\d+$/.test(val) || hasDigitBoundary(snapshot, start, end)
  );

  // 7a. Labeled MRN / Hospital registration / Chart number variations
  maskCaptureMatches(
    /(?:환자\s*등록번호|등록번호|병록번호|차트번호|환자번호|의무기록번호|MRN|Chart\s*(?:No\.?|#)|Hospital\s*(?:ID|No\.?))\s*[:：=#]?\s*([A-Za-z]?\d{2,4}-\d{4,6}|[A-Za-z]?\d{6,10})/gi,
    'REG',
    'reg',
    '등록·병록번호',
    () => true,
    (snapshot, start, end) => hasDigitBoundary(snapshot, start, end)
  );

  // 7b. Standalone legacy 4-4 registration numbers (skipping ISSN / ISBN)
  maskRegexMatches(
    /\d{4}-\d{4}/g,
    'REG',
    'reg',
    '등록·병록번호',
    true,
    (snapshot, start) => !precededByIssnOrIsbn(snapshot, start)
  );

  // 8. Labeled patient names
  maskCaptureMatches(
    /(?:[Pp]atient(?:[ \t]*[Nn]ame)?|환자(?:성명|명)?|성명)\s*[:：=]\s*([가-힣]{2,4}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})/g,
    'PATIENT',
    'patient',
    '환자 성명',
    () => false,
    (snapshot, _start, end, val) =>
      !isAutoExtractedNonName(val) && !hasHangulSuffix(snapshot, end) && !hasAsciiAlphaSuffix(snapshot, end)
  );

  // 9. Labeled reporter / clinician names
  maskCaptureMatches(
    /(?:[Rr]eporter|[Aa]uthor|[Pp]harmacist|[Pp]hysician|보고자|작성자|평가자|담당자|담당의|주치의|처방의|진료의|담당약사|평가약사|보고약사|간호사)(?:[ \t]*(?:[Nn]ame|성명|이름))?\s*[:：=]\s*([가-힣]{2,4}|[가-힣][OO○*]{1,3}|[A-Z][A-Za-z*]{1,19}(?:[ \t]+[A-Z][A-Za-z*]{1,19}){0,2})/g,
    'REPORTER',
    'reporter',
    '보고자·의료진 성명',
    () => false,
    (snapshot, _start, end, val) =>
      !isAutoExtractedNonName(val) && !hasHangulSuffix(snapshot, end) && !hasAsciiAlphaSuffix(snapshot, end)
  );

  return { maskedText: masked, tokens, items };
}

export function unmaskPhiLocal(text: string, tokens: Record<string, string>): string {
  let restored = text;
  const entries = Object.entries(tokens).sort((a, b) => b[0].length - a[0].length);
  for (const [token, original] of entries) {
    restored = restored.split(token).join(original);
  }
  return restored;
}

/** Whether the actual recipient needs the pre-send PHI confirmation. */
export function isCloudRecipientNeedingConfirmation(
  config: LlmConfig,
  provider: ProviderKind | 'auto',
  model: string,
  hasImages = false,
): boolean {
  if (!config.maskPhiForCloud) return false;
  if (!config.confirmPhiBeforeSend && !hasImages) return false;
  if (provider === 'ollamaLocal' && !isOllamaCloudTag(model)) return false;
  return true;
}

/** The provider a pre-send approval applies to; undefined when auto is still unresolved. */
export function resolvePhiApprovalProvider(
  config: LlmConfig,
  statuses: ProviderStatus[],
  hasImages = false,
): ProviderKind | undefined {
  return resolvePhiApprovalRecipient(config, statuses, hasImages).provider;
}

/**
 * The actual recipient a pre-send approval covers.
 *
 * The model intentionally comes from the resolved config, not from the modal's
 * display fallback. Callers that later detect a model (Codex/Antigravity CLI with
 * an empty configured model) must let the attempt gate confirm the detected model.
 */
export function resolvePhiApprovalRecipient(
  config: LlmConfig,
  statuses: ProviderStatus[],
  hasImages = false,
): { provider?: ProviderKind; model: string } {
  const effective = config.provider === 'auto'
    ? resolveEffectiveProviderConfig(config, statuses, hasImages)
    : config;
  return {
    provider: effective.provider === 'auto' ? undefined : effective.provider,
    model: effective.model?.trim() || '',
  };
}

export function isCloudPhiConfirmNeeded(config: LlmConfig, statuses: ProviderStatus[], hasImages = false): boolean {
  if (!config.maskPhiForCloud) return false;
  if (!config.confirmPhiBeforeSend && !hasImages) return false;
  const effective = config.provider === 'auto'
    ? resolveEffectiveProviderConfig(config, statuses, hasImages)
    : config;
  // auto가 아직 확정되지 않았으면 실제 전송 시도에서 수신처를 확인한다.
  if (effective.provider === 'auto') return false;
  // Codex/Antigravity CLI는 요청 전에 모델을 탐지한다. 빈 모델로 먼저 확인하면
  // 실제 모델과 다른 대상을 승인하게 되므로 attempt gate가 실제 모델로 확인한다.
  if (
    config.provider !== 'auto' &&
    !effective.model?.trim() &&
    (effective.provider === 'codexCli' || effective.provider === 'antigravityCli')
  ) {
    return false;
  }
  const visibleFirst = (config.visibleModels?.[effective.provider] ?? [])
    .map((model) => model.trim())
    .find(Boolean) ?? '';
  const configuredModel = effective.model?.trim() || visibleFirst;
  return isCloudRecipientNeedingConfirmation(config, effective.provider, configuredModel, hasImages);
}

export function buildCasePhiPreviewText(c: AdrCase): string {
  const parts: string[] = [];
  const metaLines = c.meta
    .filter((m) => m.k.trim() && m.v.trim())
    .map((m) => `${m.k.trim()}: ${m.v.trim()}`);
  if (metaLines.length > 0) parts.push(metaLines.join('\n'));
  const body = (c.detail || c.rawEmr || '').trim();
  if (body) parts.push(body);
  const opinion = (c.opinion || '').trim();
  if (opinion) parts.push(opinion);
  return parts.join('\n\n');
}
