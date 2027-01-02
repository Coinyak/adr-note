import { useRef, useState, type RefObject } from 'react';

import { auditCitationsSafe, fetchLiteratureSafe } from '../services/tauri/literature';
import type { AdrCase, FailedLiteratureTarget, LiteratureItem } from '../types/adr';
import { getDerivedDrug } from '../domain/adrUpdate';
import { carryReactionQuotes } from '../domain/labelQuote';
import { buildLiteratureTargetKey, collectCaseLiteratureTargets, collectCitationExpectedTerms, extractEnglishGeneric, hasCitationIdentifier } from '../utils/drugQuery';
import { sameLiverToxScope, validLiverToxMap } from './ai/liverTox';

export type EvidenceFetchResult = {
  items: LiteratureItem[];
  caseId: string;
  requestId: number;
  queriedKeys: string[];
  failedTargets: FailedLiteratureTarget[];
};

interface CaseEvidenceOptions {
  currentCaseId: RefObject<string>;
  trackBackgroundWork: <T>(work: () => Promise<T>) => Promise<T>;
  updateCaseById: (id: string, update: (current: AdrCase) => AdrCase) => void;
  showToast: (message: string) => void;
}

/**
 * 병용금기를 함께 찾아볼 상대약. 상호작용한 약은 모두 의심약에 적으므로(대조표 D2) 비고에 적힌 병용약이 없으면 둘째 의심약을 본다.
 * 식약처가 병용금기로 정한 조합일 때만 안내가 나온다.
 */
export function findInteractionPartner({ concomRows, suspectRows }: Pick<AdrCase, 'concomRows' | 'suspectRows'>) {
  return concomRows.find((row) => /상호작용|interact/i.test(row.note)) ?? suspectRows[1];
}

export function useCaseEvidence({ currentCaseId, trackBackgroundWork, updateCaseById, showToast }: CaseEvidenceOptions) {
  const evidenceRequestSeq = useRef(0);
  const latestEvidenceRequestByCase = useRef(new Map<string, number>());
  const citationAuditSeqRef = useRef(0);
  const [litBusy, setLitBusy] = useState(false);
  const litBusyTokenRef = useRef(0);
  const [citationAuditBusy, setCitationAuditBusy] = useState(false);

  const invalidateEvidenceRequests = () => {
    evidenceRequestSeq.current += 1;
    latestEvidenceRequestByCase.current.clear();
    litBusyTokenRef.current += 1;
    setLitBusy(false);
    citationAuditSeqRef.current += 1;
    setCitationAuditBusy(false);
  };

  const isLatestEvidenceRequest = (result: EvidenceFetchResult) => (
    result.requestId === evidenceRequestSeq.current &&
    latestEvidenceRequestByCase.current.get(result.caseId) === result.requestId &&
    currentCaseId.current === result.caseId
  );

  /** 의심약 각각(복합제 보조 성분 포함)에 대해 문헌을 조회하고, 대응 이상반응을 반응 힌트로 넘긴다. */
  const fetchEvidenceForCase = async (
    target: AdrCase,
    signal?: AbortSignal,
    onProgress?: (message: string) => void,
    excludeKeys?: Set<string>,
    explicitTargets?: FailedLiteratureTarget[]
  ): Promise<EvidenceFetchResult> => {
    const allTargets = collectCaseLiteratureTargets(target, getDerivedDrug(target));
    const list: FailedLiteratureTarget[] = explicitTargets
      ? explicitTargets
      : (excludeKeys
          ? allTargets.filter((item) => !excludeKeys.has(buildLiteratureTargetKey(item)))
          : allTargets
        ).map((item, idx) => {
          const origIdx = allTargets.indexOf(item);
          const hintIdx = typeof item.rowIndex === 'number' ? item.rowIndex : origIdx >= 0 ? origIdx : idx;
          const reactionHint = target.adrRows[hintIdx]?.term || target.adrRows[0]?.term || '';
          const partnerRow =
            idx === 0 && !excludeKeys?.size
              ? findInteractionPartner(target)
              : undefined;
          const partner = partnerRow
            ? extractEnglishGeneric(partnerRow.drug, partnerRow.kpicQuery) || partnerRow.drug
            : undefined;
          return {
            key: buildLiteratureTargetKey(item),
            drugQuery: item.drugQuery,
            genericEn: item.genericEn,
            displayDrug: item.displayDrug,
            reactionHint,
            partner,
          };
        });
    if (list.length === 0) {
      return { items: [], caseId: target.id, requestId: -1, queriedKeys: [], failedTargets: [] };
    }
    const requestId = ++evidenceRequestSeq.current;
    latestEvidenceRequestByCase.current.set(target.id, requestId);
    const tauriRuntime = typeof window !== 'undefined' &&
      Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    const collected: LiteratureItem[] = [];
    const queriedKeys: string[] = [];
    const nullTargets: FailedLiteratureTarget[] = [];
    let sawRejection = false;
    let sawNonNull = false;

    for (let idx = 0; idx < list.length; idx += 1) {
      if (signal?.aborted) break;
      const item = list[idx];
      onProgress?.(`문헌 조회 (${idx + 1}/${list.length}) · ${[item.displayDrug, item.reactionHint].filter(Boolean).join(' · ')}`);
      let rejected = false;
      const lit = await fetchLiteratureSafe(
        item.drugQuery,
        item.genericEn,
        item.partner,
        item.reactionHint,
        onProgress
      ).catch(() => {
        rejected = true;
        return null;
      });
      if (signal?.aborted || requestId !== evidenceRequestSeq.current) break;
      queriedKeys.push(item.key);
      if (rejected) {
        sawRejection = true;
        nullTargets.push(item);
        onProgress?.(`문헌 조회 실패 · ${item.displayDrug}`);
        continue;
      }
      if (lit === null) {
        nullTargets.push(item);
        onProgress?.(`문헌 응답 없음 · ${item.displayDrug}`);
        continue;
      }
      sawNonNull = true;
      const seenUrls = new Set<string>();
      let loggedSources = 0;
      for (const entry of lit) {
        const cleanUrl = entry.url?.trim() || '';
        if (/^https?:\/\//i.test(cleanUrl)) {
          if (seenUrls.has(cleanUrl)) continue;
          seenUrls.add(cleanUrl);
          if (seenUrls.size <= 5) {
            onProgress?.(
              `근거 링크 · ${entry.sourceLabel || item.displayDrug}${entry.status ? ` (${entry.status})` : ''} · ${cleanUrl}`,
            );
          }
        } else if (entry.sourceLabel?.trim() && loggedSources < 2) {
          loggedSources += 1;
          onProgress?.(`근거 확인 · ${entry.sourceLabel.trim()} · ${item.displayDrug}`);
        }
      }
      onProgress?.(`조회 완료 · ${item.displayDrug} · 결과 ${lit.length}건`);
      if (lit.length) collected.push(...lit);
    }

    const failedTargets = signal?.aborted
      ? []
      : (sawRejection || tauriRuntime || sawNonNull)
        ? nullTargets
        : [];
    return { items: collected, caseId: target.id, requestId, queriedKeys, failedTargets };
  };

  const handleAuditCitations = async (target: AdrCase) => {
    if (citationAuditBusy) return;
    const auditText = [target.opinion, target.detail].filter(Boolean).join('\n');
    const targetId = target.id;
    const seq = ++citationAuditSeqRef.current;
    if (!hasCitationIdentifier(auditText)) {
      if (target.citationAudits?.length) {
        updateCaseById(targetId, (p) => ({ ...p, citationAudits: undefined }));
      }
      showToast('검토의견과 본문에 확인할 PMID·DOI 인용이 없습니다.');
      return;
    }
    setCitationAuditBusy(true);
    try {
      const audits = await trackBackgroundWork(() =>
        auditCitationsSafe(auditText, collectCitationExpectedTerms(target))
      ).catch(() => null);
      if (seq !== citationAuditSeqRef.current || currentCaseId.current !== targetId) return;
      if (!audits) {
        showToast('인용 감사는 데스크톱 앱에서 외부 서지 DB와 대조해 실행됩니다.');
        return;
      }
      updateCaseById(targetId, (p) => ({ ...p, citationAudits: audits }));
      showToast('인용 감사를 완료했습니다.');
    } finally {
      if (seq === citationAuditSeqRef.current) setCitationAuditBusy(false);
    }
  };

  const handleFetchLiveLiterature = async (targetCase: AdrCase) => {
    if (litBusy) return;
    const targetId = targetCase.id;
    const token = ++litBusyTokenRef.current;
    setLitBusy(true);
    try {
      const result = await trackBackgroundWork(() => fetchEvidenceForCase(targetCase));
      if (!isLatestEvidenceRequest(result)) return;
      if (result.items.length > 0) {
        const nextScope = { suspectRows: targetCase.suspectRows, evidence: result.items };
        const validLiverTox = await validLiverToxMap(nextScope);
        if (!isLatestEvidenceRequest(result)) return;
        updateCaseById(targetId, (p) => ({
          ...p,
          evidence: carryReactionQuotes(result.items, p.evidence, {
            terms: p.adrRows.map((row) => row.term.trim()).filter(Boolean),
            validLiverTox: sameLiverToxScope({ suspectRows: p.suspectRows, evidence: result.items }, nextScope)
              ? validLiverTox
              : new Map<string, string>(),
          }),
        }));
        const failedNote =
          result.failedTargets.length > 0
            ? ` (${result.failedTargets.map((t) => t.displayDrug).join(', ')} 일부 조회 실패)`
            : '';
        showToast(`의심약별 문헌 근거 ${result.items.length}건을 갱신했습니다.${failedNote}`);
      } else if (result.failedTargets.length > 0) {
        showToast(`문헌 조회에 실패했습니다(${result.failedTargets.map((t) => t.displayDrug).join(', ')}).`);
      } else {
        showToast('조회할 약물이 없거나 공식 문헌 링크를 확인했습니다.');
      }
    } finally {
      if (token === litBusyTokenRef.current) setLitBusy(false);
    }
  };

  return {
    litBusy, citationAuditBusy, invalidateEvidenceRequests, isLatestEvidenceRequest,
    fetchEvidenceForCase, handleAuditCitations, handleFetchLiveLiterature,
  };
}
