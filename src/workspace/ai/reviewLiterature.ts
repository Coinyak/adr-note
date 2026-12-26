import type { AdrCase, FailedLiteratureTarget, LiteratureItem, SuspectRow } from '../../types/adr';
import {
  buildLiteratureTargetKey,
  collectCaseLiteratureTargets,
  hasIdentityConflict,
  isLinkOnlyLiteratureItem,
  parseDrugIdentity,
} from '../../utils/drugQuery';
import type { EvidenceFetchResult } from '../useCaseEvidence';
import type { StepAExtraction } from './longEmrPipelineSupport';

type EvidenceFetcher = (
  target: AdrCase,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
  excludeKeys?: Set<string>,
) => Promise<EvidenceFetchResult>;

const literatureItemKey = (item: LiteratureItem) =>
  [item.drug, item.sourceLabel, item.url, item.quote].map((v) => (v || '').trim()).join('\0');

/** 기존 문헌 순서를 유지한 채 중복 없이 새 문헌을 뒤에 병합한다. */
export function mergeLiteratureItems(
  existing: readonly LiteratureItem[],
  incoming: readonly LiteratureItem[],
): LiteratureItem[] {
  const seen = new Set<string>();
  const merged: LiteratureItem[] = [];
  for (const item of [...existing, ...incoming]) {
    const key = literatureItemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

/**
 * Step A에서 추출된 의심약 목록을 기존 문헌 및 이미 조회한 키와 대조해
 * 아직 문헌이 없는 대상(`missingKeys`)과 제외할 키(`excludeKeys`)를 계산한다.
 */
export function resolveStepBLiteraturePlan(
  suspectRows: readonly SuspectRow[],
  existingEvidence?: readonly LiteratureItem[],
  queriedKeys?: ReadonlySet<string>,
  fallbackDrug?: string,
): { missingKeys: string[]; excludeKeys: Set<string> } {
  const targets = collectCaseLiteratureTargets({ suspectRows: [...suspectRows] }, fallbackDrug);
  const existingIdentities = (existingEvidence ?? [])
    .filter((item) => !isLinkOnlyLiteratureItem(item) && Boolean((item.quote ?? '').trim()))
    .map((item) => parseDrugIdentity(item.drug));
  const excludeKeys = new Set(queriedKeys ?? []);
  const missingKeys: string[] = [];

  const isTargetCovered = (target: (typeof targets)[number]): boolean => {
    const targetIdentity = parseDrugIdentity(target.displayDrug, target.drugQuery);
    const targetStem = targetIdentity.productStem;
    const distinctQuery = Boolean(target.drugQuery.trim())
      && !target.displayDrug.trim().toLowerCase().startsWith(target.drugQuery.trim().toLowerCase());
    const queryStem = distinctQuery ? parseDrugIdentity(target.drugQuery).productStem : '';
    const stemMatches = (id: (typeof existingIdentities)[number]) =>
      Boolean(id.productStem)
      && (id.productStem === targetStem || (Boolean(queryStem) && id.productStem === queryStem));
    const matchesCompatible = (id: (typeof existingIdentities)[number]) => !hasIdentityConflict(id, targetIdentity);
    if (target.genericEn) {
      return existingIdentities.some(
        (id) => matchesCompatible(id)
          && (id.genericEn === target.genericEn || Boolean(id.genericEns?.includes(target.genericEn!)))
          && (id.isGenericRef || !id.productStem || stemMatches(id)),
      );
    }
    return existingIdentities.some((id) => matchesCompatible(id) && stemMatches(id));
  };

  for (const target of targets) {
    const key = buildLiteratureTargetKey(target);
    const displayKey = buildLiteratureTargetKey({ ...target, drugQuery: target.displayDrug });
    if (excludeKeys.has(key) || excludeKeys.has(displayKey) || isTargetCovered(target)) {
      excludeKeys.add(key);
    } else {
      missingKeys.push(key);
    }
  }
  return { missingKeys, excludeKeys };
}

/** Step B에서 미조회 의심약만 추가 조회해 기존 문헌에 병합한다. */
export async function resolveStepBEvidence(args: {
  rows: StepAExtraction;
  existingEvidence?: readonly LiteratureItem[];
  queriedKeys?: ReadonlySet<string>;
  skipLiterature?: boolean;
  fetchEvidence?: (rows: StepAExtraction, excludeKeys?: ReadonlySet<string>) => Promise<LiteratureItem[]> | LiteratureItem[];
}): Promise<LiteratureItem[]> {
  const existing = args.existingEvidence ? [...args.existingEvidence] : [];
  if (args.skipLiterature || !args.fetchEvidence) return existing;
  const plan = resolveStepBLiteraturePlan(args.rows.suspectRows, existing, args.queriedKeys);
  if (plan.missingKeys.length === 0) return existing;
  try {
    const fetched = await args.fetchEvidence(args.rows, plan.excludeKeys);
    return fetched.length > 0 ? mergeLiteratureItems(existing, fetched) : existing;
  } catch {
    return existing;
  }
}

/** 조회 결과를 키/실패 목록/문헌 배열에 일관되게 반영한다(pre-fetch·Step B 공용). */
export function recordFetchedEvidence(args: {
  result: EvidenceFetchResult;
  queriedTargetKeys: Set<string>;
  failedMap: Map<string, FailedLiteratureTarget>;
  currentItems: readonly LiteratureItem[];
}): { items: LiteratureItem[]; added: boolean } {
  for (const key of args.result.queriedKeys) args.queriedTargetKeys.add(key);
  for (const failed of args.result.failedTargets) args.failedMap.set(failed.key, failed);
  if (args.result.items.length === 0) {
    return { items: [...args.currentItems], added: false };
  }
  return { items: mergeLiteratureItems(args.currentItems, args.result.items), added: true };
}

/** Fetches review evidence while honoring both the work controller and the literature-only abort. */
export function fetchReviewEvidence(args: {
  targetCase: AdrCase;
  excludeKeys?: Set<string>;
  signal: AbortSignal;
  literatureSignal: AbortSignal;
  reportProgress: (message: string) => void;
  fetchEvidenceForCase: EvidenceFetcher;
}): Promise<EvidenceFetchResult> {
  return new Promise<EvidenceFetchResult>((resolve) => {
    const empty = (): EvidenceFetchResult => ({
      items: [],
      caseId: args.targetCase.id,
      requestId: -1,
      queriedKeys: [],
      failedTargets: [],
    });
    const controller = new AbortController();
    const abort = () => {
      controller.abort();
      done(empty());
    };
    const done = (result: EvidenceFetchResult) => {
      args.signal.removeEventListener('abort', abort);
      args.literatureSignal.removeEventListener('abort', abort);
      resolve(result);
    };
    args.signal.addEventListener('abort', abort, { once: true });
    args.literatureSignal.addEventListener('abort', abort, { once: true });
    if (args.signal.aborted || args.literatureSignal.aborted) {
      abort();
      return;
    }
    void args.fetchEvidenceForCase(args.targetCase, controller.signal, args.reportProgress, args.excludeKeys)
      .then(done, () => done(empty()));
  });
}
