import type {
  CitationBadge,
  LiteratureAuditInput,
  LiteratureAuditResult,
  VerificationViolation,
} from './types';
import { isLinkOnlyLiteratureItem } from '../../utils/drugQuery';
import { drugNameMatches } from '../../utils/drugNameMatch';

const LICENSE_MENTION_RE = /(?:허가사항|첨부문서|식약처\s*허가)/;
const LEGACY_LICENSE_RE = /(?:허가사항|라벨)/;
const NEGATED_OR_UNVERIFIED_LICENSE_RE =
  /(?:기재(?:되어|돼)?\s*있지\s*않|기재되지\s*않|명시(?:되어|돼)?\s*있지\s*않|명시되지\s*않|확인하지\s*못|확인되지\s*않|확인\s*불가|미확인|찾을\s*수\s*없|해당\s*사항\s*없|해당사항\s*없|언급되어\s*있지\s*않|언급되지\s*않)/;
// 조회 결과만 적은 독립 문장에 한정한다. 다른 절이나 허가 내용이 붙으면 기존 대조를 거친다.
const LOOKUP_STATUS_ONLY = /^(?:은|는|을|를|이|가)?\s*(?:조회하지\s*못(?:함|했(?:음|습니다))|조회되지\s*않(?:음|았습니다)|(?:조회\s*불가|미조회)(?:\s*상태)?(?:임|입니다)?)$/;
const LOOKUP_UNCERTAIN = /^(?:은|는|을|를|이|가)?\s*(?:조회되지\s*않아|조회\s*불가하여)\s+[^,;。]*?는지(?:는)?\s*알\s*수\s*없(?:음|습니다)$/;

function isLookupStatusOnly(sentence: string): boolean {
  const parts = sentence.split(LICENSE_MENTION_RE);
  return parts.length === 2 && (LOOKUP_STATUS_ONLY.test(parts[1]) || LOOKUP_UNCERTAIN.test(parts[1]));
}
import { isSubstantiveUserRef } from '../../utils/userRefsPrompt';
const LLT_CODE_RE = /^\d{8}$/;
const DRUG_STOPWORDS = new Set(['tab', 'tabs', 'cap', 'caps', 'inj', 'syr', 'sol', 'susp', 'mg', 'ml', 'mcg', 'iu', 'er', 'sr', 'xr', 'cr', 'dr']);
const DOSE_UNIT_SOURCE =
  '(?:mg|g|kg|mcg|ug|μg|µg|ng|ml|dl|l|iu|u|meq|mmol|mol|%|정|캡슐|포|앰플|바이알|병|tab|tabs|cap|caps|inj|syr)';
const DOSE_DENOM_SOURCE =
  '(?:\\d+(?:\\.\\d+)?)?(?:mg|g|kg|mcg|ug|μg|µg|ng|ml|dl|l|iu|u|meq|mmol|mol|m2|m²|hr|h|day|d|min|tab|cap|inj|syr)';
const DOSE_EXPR_RE = new RegExp(
  `(?<![0-9A-Za-z가-힣-])\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)?\\s*${DOSE_UNIT_SOURCE}(?:\\s*\\/\\s*${DOSE_DENOM_SOURCE})?(?![0-9A-Za-z가-힣])`,
  'gi',
);
const PURE_NUMBER_TOKEN_RE = /(?<![0-9A-Za-z가-힣-])\d+(?:\.\d+)?(?![0-9A-Za-z가-힣-])/g;

const PMID_LABEL_RE = /\bPMID\s*[:#]?\s*(\d{7,9})(?!\d)/gi;
const PMID_URL_RE = /pubmed\.ncbi\.nlm\.nih\.gov\/(\d{7,9})(?!\d)/gi;
const DOI_TOKEN_RE = /\b(10\.\d{4,9}\/[^\s\])}>,;]+)/gi;
const DOI_URL_RE = /doi\.org\/(10\.\d{4,9}\/[^\s\])}>,;]+)/gi;

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function compactText(value: string): string {
  return normalizeText(value).replace(/[\s()[\]{}·,.;:/_\-]+/g, '');
}

function normalizeDoi(raw: string): string {
  return raw.replace(/[.,;)]+$/, '').toLowerCase();
}

/** 텍스트에서 정규화된 PMID·DOI·지원 공식 URL 식별자 집합을 정확히 추출한다(부분 문자열 매칭 금지). */
export function extractNormalizedCitationKeys(text: string): Set<string> {
  const keys = new Set<string>();
  const source = text ?? '';
  for (const re of [PMID_LABEL_RE, PMID_URL_RE]) {
    for (const match of source.matchAll(new RegExp(re.source, re.flags))) {
      keys.add(`pmid:${match[1]}`);
    }
  }
  for (const re of [DOI_TOKEN_RE, DOI_URL_RE]) {
    for (const match of source.matchAll(new RegExp(re.source, re.flags))) {
      keys.add(`doi:${normalizeDoi(match[1])}`);
    }
  }
  return keys;
}

function citationKeysFromRaw(raw: string): string[] {
  const text = raw.trim();
  const keys = [...extractNormalizedCitationKeys(text)];
  if (keys.length === 0) keys.push(text.toLowerCase());
  return Array.from(new Set(keys));
}

function termInText(haystack: string, term: string): boolean {
  const cleanTerm = normalizeText(term);
  if (cleanTerm.length < 2) return false;
  if (normalizeText(haystack).includes(cleanTerm)) return true;
  const compact = compactText(term);
  return compact.length >= 2 && compactText(haystack).includes(compact);
}

function stripDoseAndFormTokens(raw: string): string {
  const withoutDose = raw
    .normalize('NFKC')
    .replace(DOSE_EXPR_RE, ' ')
    .replace(PURE_NUMBER_TOKEN_RE, ' ');
  return withoutDose
    .split(/\s+/)
    .map((token) => token.replace(/^[,.;:[\]{}]+|[,.;:[\]{}]+$/g, ''))
    .filter((token) => token && !DRUG_STOPWORDS.has(token.toLowerCase()))
    .join(' ')
    .trim();
}

function addDrugCandidate(out: Set<string>, raw: string): void {
  const cleaned = stripDoseAndFormTokens(raw);
  if (cleaned.length >= 2) out.add(cleaned);
}

function drugCandidateLabels(drug: string): string[] {
  const trimmed = drug.normalize('NFKC').trim();
  if (!trimmed) return [];
  const out = new Set<string>();
  const baseCleaned = stripDoseAndFormTokens(trimmed.replace(/\([^)]*\)/g, ' '));
  if (baseCleaned.length >= 2) {
    out.add(trimmed);
    out.add(baseCleaned);
    for (const part of baseCleaned.split(/\s*[+/]\s*/)) addDrugCandidate(out, part);
  }
  for (const match of trimmed.matchAll(/\(([^)]+)\)/g)) {
    const inner = stripDoseAndFormTokens(match[1]);
    if (inner.length >= 2) {
      out.add(inner);
      for (const part of inner.split(/\s*[+/]\s*/)) addDrugCandidate(out, part);
    }
  }
  return [...out];
}

function itemMatchesDrug(
  item: { drug?: string; sourceLabel?: string; source_label?: string; quote?: string },
  drugLabel: string,
): boolean {
  const meta = [item.drug ?? '', item.sourceLabel ?? item.source_label ?? ''].join(' ');
  const candidates = drugCandidateLabels(drugLabel);
  if (meta.trim() && candidates.some((cand) => drugNameMatches(meta, cand))) return true;
  return candidates.some((cand) => drugNameMatches(item.quote ?? '', cand));
}

function collectTargetTerms(input: LiteratureAuditInput): string[] {
  const terms: string[] = [];
  for (const row of input.adrRows ?? []) {
    const term = (row.term ?? '').trim();
    if (term.length >= 2) terms.push(term);
  }
  for (const row of input.suspectRows ?? []) {
    for (const cand of drugCandidateLabels(row.drug ?? '')) terms.push(cand);
  }
  return Array.from(new Set(terms));
}

function hasRelevantLicenseEvidence(
  readableEvidence: NonNullable<LiteratureAuditInput['evidence']>,
  input: LiteratureAuditInput,
): boolean {
  if (readableEvidence.length === 0) return false;
  const terms = collectTargetTerms(input);
  if (terms.length === 0) return readableEvidence.some((item) => (item.quote ?? '').trim().length > 0);
  return readableEvidence.some((item) => {
    const quote = (item.quote ?? '').trim();
    if (!quote) return false;
    return terms.some((term) => termInText(quote, term));
  });
}

function checkLicenseRelevance(
  opinion: string,
  text: string,
  readableEvidence: NonNullable<LiteratureAuditInput['evidence']>,
  input: LiteratureAuditInput,
): VerificationViolation[] {
  const sentences = opinion.split(/[.!?。]+(?=\s|$)|\n+/).map((s) => s.trim()).filter(Boolean);
  const affirmativeLicenseSentences = sentences.filter(
    (sentence) => LICENSE_MENTION_RE.test(sentence)
      && !NEGATED_OR_UNVERIFIED_LICENSE_RE.test(sentence)
      && !isLookupStatusOnly(sentence),
  );
  const hasAnyLicenseWord = LICENSE_MENTION_RE.test(opinion) || LEGACY_LICENSE_RE.test(text);
  if (readableEvidence.length === 0) {
    if (hasAnyLicenseWord) {
      return [{
        code: 'V6',
        severity: 'warning',
        message: '조회된 공식 문헌·허가사항 자료가 없어 글에 나온 허가사항 언급을 확인하지 못했습니다.',
      }];
    }
    return [];
  }
  if (affirmativeLicenseSentences.length === 0) return [];
  const suspectDrugs = (input.suspectRows ?? []).map((row) => (row.drug ?? '').trim()).filter((d) => d.length >= 2);
  const adrTerms = (input.adrRows ?? []).map((row) => (row.term ?? '').trim()).filter((t) => t.length >= 2);
  const violations: VerificationViolation[] = [];
  let checkedDrugSpecific = false;
  for (const sentence of affirmativeLicenseSentences) {
    const mentionedDrugs = suspectDrugs.filter((drug) =>
      drugCandidateLabels(drug).some((cand) => drugNameMatches(sentence, cand)),
    );
    if (mentionedDrugs.length === 0) continue;
    checkedDrugSpecific = true;
    const mentionedAdrs = adrTerms.filter((term) => termInText(sentence, term));
    for (const drug of mentionedDrugs) {
      const drugItems = readableEvidence.filter((item) => itemMatchesDrug(item, drug));
      if (drugItems.length === 0) {
        violations.push({
          code: 'V6',
          severity: 'warning',
          message: `검토의견이 '${drug}'의 허가사항·첨부문서를 언급하지만 선조회된 공식 문헌에서 해당 약물의 근거를 확인하지 못했습니다.`,
          details: { drug, reason: 'license_drug_mismatch' },
        });
        continue;
      }
      if (mentionedAdrs.length > 0 && !drugItems.some((item) => mentionedAdrs.some((adr) => termInText(item.quote ?? '', adr)))) {
        violations.push({
          code: 'V6',
          severity: 'warning',
          message: `검토의견이 '${drug}' 허가사항의 이상반응(${mentionedAdrs.join(', ')}) 기재를 언급하지만 해당 약물의 문헌 인용에서 확인하지 못했습니다.`,
          details: { drug, adrs: mentionedAdrs, reason: 'license_adr_unconfirmed' },
        });
      }
    }
  }
  if (!checkedDrugSpecific && !hasRelevantLicenseEvidence(readableEvidence, input)) {
    violations.push({
      code: 'V6',
      severity: 'warning',
      message: '검토의견이 허가사항·첨부문서 등 공식 근거를 언급하지만 선조회된 문헌에서 대상 이상반응·약물과 연결되는 내용을 확인하지 못했습니다.',
    });
  }
  return violations;
}

function collectMeddraRowCodes(input: LiteratureAuditInput): Array<{ label: string; code: string }> {
  const rows: Array<{ label: string; code: string }> = [];
  for (const row of input.adrRows ?? []) {
    const code = (row.meddra ?? '').trim();
    if (LLT_CODE_RE.test(code)) rows.push({ label: (row.term ?? '').trim() || '이상반응', code });
  }
  for (const [kind, list] of [
    ['의심약', input.suspectRows ?? []],
    ['병용약', input.concomRows ?? []],
  ] as const) {
    for (const row of list) {
      const code = (row.meddraCode ?? '').trim();
      if (LLT_CODE_RE.test(code)) rows.push({ label: (row.drug ?? '').trim() || kind, code });
    }
  }
  return rows;
}

/** V6. Literature & Citation Audit: 공식 선조회 근거·사용자 제공 참고자료·링크 전용·미존재 인용과 허가사항·MedDRA 코드를 구분 검증한다. */
export function verifyLiteratureCitationAudit(input: LiteratureAuditInput): LiteratureAuditResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const badges: CitationBadge[] = [];
  const text = [input.opinion ?? '', input.detail ?? ''].join('\n');
  const opinion = input.opinion ?? '';
  const evidenceItems = input.evidence ?? [];
  const readableEvidence = evidenceItems.filter(
    (item) => !isLinkOnlyLiteratureItem({ status: item.status ?? '' }) && Boolean((item.quote ?? '').trim()),
  );
  const linkOnlyEvidence = evidenceItems.filter(
    (item) => isLinkOnlyLiteratureItem({ status: item.status ?? '' }) || !Boolean((item.quote ?? '').trim()),
  );
  const officialReadableKeys = new Set<string>();
  for (const item of readableEvidence) {
    const blob = [item.quote, item.url, item.sourceLabel ?? item.source_label ?? '', item.drug].join(' ');
    for (const key of extractNormalizedCitationKeys(blob)) officialReadableKeys.add(key);
  }
  const linkOnlyKeys = new Set<string>();
  for (const item of linkOnlyEvidence) {
    const blob = [item.quote, item.url, item.sourceLabel ?? item.source_label ?? '', item.drug].join(' ');
    for (const key of extractNormalizedCitationKeys(blob)) linkOnlyKeys.add(key);
  }
  const userRefKeys = new Set<string>();
  for (const ref of input.userRefs ?? []) {
    if (!isSubstantiveUserRef(ref)) continue;
    for (const key of extractNormalizedCitationKeys([ref.name ?? '', ref.summary ?? ''].join(' '))) {
      userRefKeys.add(key);
    }
  }
  const audits = new Map<string, NonNullable<LiteratureAuditInput['citationAudits']>[number]>();
  for (const audit of input.citationAudits ?? []) {
    for (const key of citationKeysFromRaw(audit.raw)) {
      if (!audits.has(key)) audits.set(key, audit);
    }
  }
  const citations: Array<{ kind: 'pmid' | 'doi'; id: string; key: string }> = [];
  for (const match of text.matchAll(new RegExp(PMID_LABEL_RE.source, PMID_LABEL_RE.flags))) {
    citations.push({ kind: 'pmid', id: match[1], key: `pmid:${match[1]}` });
  }
  for (const match of text.matchAll(new RegExp(DOI_TOKEN_RE.source, DOI_TOKEN_RE.flags))) {
    const normalizedId = normalizeDoi(match[1]);
    citations.push({ kind: 'doi', id: normalizedId, key: `doi:${normalizedId}` });
  }

  violations.push(...checkLicenseRelevance(opinion, text, readableEvidence, input));

  const seen = new Set<string>();
  for (const citation of citations) {
    if (seen.has(citation.key)) continue;
    seen.add(citation.key);
    const audit = audits.get(citation.key);
    let status: CitationBadge['status'];
    let label: string;
    if (audit) {
      status = audit.status === 'ok' ? '확인됨'
        : audit.status === 'mismatch' ? '불일치'
          : audit.status === 'fabricated' ? '미존재' : '확인 불가';
      label = `${status}${audit.reason ? ` — ${audit.reason}` : ''}`;
      if (audit.status === 'mismatch' || audit.status === 'fabricated') {
        violations.push({
          code: 'V6',
          severity: 'error',
          message: audit.status === 'fabricated'
            ? `인용한 ${citation.kind.toUpperCase()} ${citation.id}은(는) 공식 서지 DB에서 찾을 수 없습니다.`
            : `인용한 ${citation.kind.toUpperCase()} ${citation.id}은(는) 문헌 제목·문맥과 일치하지 않습니다.`,
          details: { citation: citation.id, kind: citation.kind, status: audit.status },
        });
      }
    } else if (officialReadableKeys.has(citation.key)) {
      status = '확인됨';
      label = '확인됨 (선조회 공식 문헌에 존재)';
    } else if (userRefKeys.has(citation.key)) {
      // 사용자가 명시적으로 제공한 인용은 환각 오류나 불필요한 수리로 처리하지 않되, 공식 검증 완료로 승격하지도 않는다.
      status = '확인 불가';
      label = '사용자 제공 참고자료 (외부 미검증)';
    } else if (linkOnlyKeys.has(citation.key)) {
      status = '확인 불가';
      label = '링크만 제공됨 (본문 미확인)';
      violations.push({
        code: 'V6',
        severity: 'warning',
        message: `${citation.kind.toUpperCase()} ${citation.id}은(는) 링크만 연결되어 본문을 확인하지 못했습니다.`,
        details: { citation: citation.id, kind: citation.kind, provenance: 'link_only' },
      });
    } else {
      status = '미존재';
      label = '미존재 (제공·검증되지 않은 인용 — 환각 의심)';
      violations.push({
        code: 'V6',
        severity: 'error',
        message: `${citation.kind.toUpperCase()} ${citation.id}은(는) 제공되거나 선조회된 문헌 근거에 존재하지 않습니다.`,
        details: { citation: citation.id, kind: citation.kind, provenance: 'missing' },
      });
    }
    badges.push({ id: citation.id, kind: citation.kind, status, label });
  }
  if (input.meddraDictionary?.loaded) {
    const entries = new Map(input.meddraDictionary.entries.map((entry) => [entry.code.trim(), entry]));
    const failedCodes = new Set((input.meddraDictionary.failedCodes ?? []).map((code) => code.trim()));
    const seenCodes = new Set<string>();
    for (const { label, code } of collectMeddraRowCodes(input)) {
      const rowKey = `${label}:${code}`;
      if (seenCodes.has(rowKey)) continue;
      seenCodes.add(rowKey);
      const entry = entries.get(code);
      if (!entry && failedCodes.has(code)) continue;
      if (!entry) {
        violations.push({
          code: 'V6',
          severity: 'warning',
          message: `‘${label}’의 MedDRA 코드 ${code}를 로컬 사전에서 확인하지 못했습니다.`,
          details: { code },
        });
      } else if ((entry.currency ?? '').toUpperCase() !== 'Y') {
        violations.push({
          code: 'V6',
          severity: 'warning',
          message: `‘${label}’의 MedDRA 코드 ${code}는 현재 사용하지 않는 코드입니다.`,
          details: { code, currency: entry.currency },
        });
      }
    }
  }
  return { code: 'V6', ok: violations.length === 0, violations, warnings, badges };
}
