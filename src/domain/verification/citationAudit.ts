import type {
  CitationBadge,
  LiteratureAuditInput,
  LiteratureAuditResult,
  VerificationViolation,
} from './types';

/** V6. Literature & Citation Audit: 선조회 근거에 없는 PMID/DOI/허가사항 인용 창작을 차단한다. */
export function verifyLiteratureCitationAudit(input: LiteratureAuditInput): LiteratureAuditResult {
  const violations: VerificationViolation[] = [];
  const warnings: string[] = [];
  const badges: CitationBadge[] = [];
  const text = [input.opinion ?? '', input.detail ?? ''].join('\n');
  const evidenceText = (input.evidence ?? [])
    .map((item) => [item.quote, item.url, item.sourceLabel ?? item.source_label ?? '', item.drug].join(' '))
    .join('\n');
  const audits = new Map((input.citationAudits ?? []).map((audit) => [audit.raw.trim(), audit]));
  const citations: Array<{ kind: 'pmid' | 'doi'; id: string; raw: string }> = [];
  for (const match of text.matchAll(/\bPMID\s*[:#]?\s*(\d{7,9})\b/gi)) {
    citations.push({ kind: 'pmid', id: match[1], raw: match[0] });
  }
  for (const match of text.matchAll(/\b(10\.\d{4,9}\/[^\s\])}>,;]+)/g)) {
    citations.push({ kind: 'doi', id: match[1].replace(/[.,;]+$/, ''), raw: match[0] });
  }
  if (/\b(?:허가사항|라벨)\b/.test(text) && (input.evidence ?? []).length === 0) {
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
    const audit = audits.get(citation.raw.trim());
    let status: CitationBadge['status'];
    let label: string;
    if (audit) {
      status = audit.status === 'ok' ? '확인됨'
        : audit.status === 'mismatch' ? '불일치'
          : audit.status === 'fabricated' ? '미존재' : '확인 불가';
      label = `${status}${audit.reason ? ` — ${audit.reason}` : ''}`;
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
  return { code: 'V6', ok: violations.length === 0, violations, warnings, badges };
}

export function verifyV6LiteratureAudit(input: LiteratureAuditInput): LiteratureAuditResult {
  return verifyLiteratureCitationAudit(input);
}
