import type {
  CitationBadge,
  LiteratureAuditInput,
  LiteratureAuditResult,
  VerificationViolation,
} from './types';

const LICENSE_MENTION_RE = /(?:허가사항|첨부문서|식약처\s*허가)/;
const LEGACY_LICENSE_RE = /(?:허가사항|라벨)/;
const LLT_CODE_RE = /^\d{8}$/;
const DRUG_STOPWORDS = new Set(['tab', 'cap', 'inj', 'syr', 'mg', 'ml', 'mcg', 'iu', 'er', 'sr']);

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function compactText(value: string): string {
  return normalizeText(value).replace(/[\s()[\]{}·,.;:/_\-]+/g, '');
}

function citationKeysFromRaw(raw: string): string[] {
  const text = raw.trim();
  const keys: string[] = [];
  for (const match of text.matchAll(/\bPMID\s*[:#]?\s*(\d{7,9})\b/gi)) keys.push(`pmid:${match[1]}`);
  for (const match of text.matchAll(/\b(10\.\d{4,9}\/[^\s\])}>,;]+)/g)) {
    keys.push(`doi:${match[1].replace(/[.,;]+$/, '').toLowerCase()}`);
  }
  if (keys.length === 0) keys.push(text.toLowerCase());
  return Array.from(new Set(keys));
}

function collectTargetTerms(input: LiteratureAuditInput): string[] {
  const terms: string[] = [];
  for (const row of input.adrRows ?? []) {
    const term = (row.term ?? '').trim();
    if (term.length >= 2) terms.push(term);
  }
  for (const row of input.suspectRows ?? []) {
    const drug = (row.drug ?? '').trim();
    if (!drug) continue;
    for (const token of drug.split(/[\s()[\]{}+/,]+/)) {
      const clean = token.replace(/[^0-9A-Za-z가-힣-]/g, '').toLowerCase();
      if (clean.length >= 3 && !/^\d+$/.test(clean) && !DRUG_STOPWORDS.has(clean)) terms.push(clean);
    }
    const base = drug.replace(/\([^)]*\)/g, '').trim();
    if (base.length >= 3) terms.push(base);
  }
  return Array.from(new Set(terms));
}

function hasRelevantLicenseEvidence(input: LiteratureAuditInput): boolean {
  const evidence = input.evidence ?? [];
  if (evidence.length === 0) return false;
  const terms = collectTargetTerms(input);
  if (terms.length === 0) {
    return evidence.some((item) => (item.quote ?? '').trim().length > 0);
  }
  return evidence.some((item) => {
    const quote = (item.quote ?? '').trim();
    if (!quote) return false;
    const haystack = normalizeText(quote);
    const compactHaystack = compactText(quote);
    return terms.some((term) => {
      const normalized = normalizeText(term);
      if (normalized.length >= 2 && haystack.includes(normalized)) return true;
      const compact = compactText(term);
      return compact.length >= 2 && compactHaystack.includes(compact);
    });
  });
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

/** V6. Literature & Citation Audit: 선조회 근거·허가사항 문구·MedDRA 코드 실존을 검증한다. */
export function verifyLiteratureCitationAudit(input: LiteratureAuditInput): LiteratureAuditResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const badges: CitationBadge[] = [];
  const text = [input.opinion ?? '', input.detail ?? ''].join('\n');
  const opinion = input.opinion ?? '';
  const evidenceItems = input.evidence ?? [];
  const evidenceText = evidenceItems
    .map((item) => [item.quote, item.url, item.sourceLabel ?? item.source_label ?? '', item.drug].join(' '))
    .join('\n');
  const audits = new Map<string, NonNullable<LiteratureAuditInput['citationAudits']>[number]>();
  for (const audit of input.citationAudits ?? []) {
    for (const key of citationKeysFromRaw(audit.raw)) {
      if (!audits.has(key)) audits.set(key, audit);
    }
  }
  const citations: Array<{ kind: 'pmid' | 'doi'; id: string; raw: string }> = [];
  for (const match of text.matchAll(/\bPMID\s*[:#]?\s*(\d{7,9})\b/gi)) {
    citations.push({ kind: 'pmid', id: match[1], raw: match[0] });
  }
  for (const match of text.matchAll(/\b(10\.\d{4,9}\/[^\s\])}>,;]+)/g)) {
    citations.push({ kind: 'doi', id: match[1].replace(/[.,;]+$/, ''), raw: match[0] });
  }
  const licenseMentioned = LICENSE_MENTION_RE.test(opinion);
  if (licenseMentioned) {
    if (evidenceItems.length === 0) {
      violations.push({
        code: 'V6',
        severity: 'warning',
        message: '선조회된 공식 문헌·허가사항 근거 없이 허가사항을 인용했습니다.',
      });
    } else if (!hasRelevantLicenseEvidence(input)) {
      violations.push({
        code: 'V6',
        severity: 'warning',
        message: '검토의견이 허가사항·첨부문서 등 공식 근거를 언급하지만 선조회된 문헌에서 대상 이상반응·약물과 연결되는 내용을 확인하지 못했습니다.',
      });
    }
  } else if (LEGACY_LICENSE_RE.test(text) && evidenceItems.length === 0) {
    violations.push({
      code: 'V6',
      severity: 'warning',
      message: '선조회된 공식 문헌·허가사항 근거 없이 허가사항을 인용했습니다.',
    });
  }
  const seen = new Set<string>();
  for (const citation of citations) {
    const key = `${citation.kind}:${citation.id.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const audit = audits.get(key);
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
    } else if (evidenceText.toLowerCase().includes(citation.id.toLowerCase())) {
      status = '확인됨';
      label = '확인됨 (선조회 근거에 존재)';
    } else {
      status = '미존재';
      label = '미존재 (선조회 근거에 없는 인용 — 환각 의심)';
      violations.push({
        code: 'V6',
        severity: 'error',
        message: `${citation.kind.toUpperCase()} ${citation.id}은(는) 선조회된 공식 문헌 근거에 존재하지 않습니다.`,
        details: { citation: citation.id, kind: citation.kind },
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

export function verifyV6LiteratureAudit(input: LiteratureAuditInput): LiteratureAuditResult {
  return verifyLiteratureCitationAudit(input);
}
