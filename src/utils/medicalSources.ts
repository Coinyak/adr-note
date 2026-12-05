import type { CitationAuditItem, LiteratureItem } from '../types/adr';
import { BUILTIN_KO_EN_GENERIC_MAP } from './drugQuery';

export const OFFICIAL_MEDICAL_GUIDE = {
  label: '식약처 · 공식 검색 안내',
  url: 'https://nedrug.mfds.go.kr/',
};
export const OFFICIAL_HEALTH_GUIDE = {
  label: 'MedlinePlus · 공식 검색 안내',
  url: 'https://medlineplus.gov/',
};
export interface MedicalSource { label: string; url?: string }

type Concept = { pattern: RegExp; term: string };
const DRUGS = BUILTIN_KO_EN_GENERIC_MAP;
function containsTerm(text: string, term: string): boolean {
  if (/^[a-z ]+$/i.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z])${escaped}(?=$|[^a-z])`, 'i').test(text);
  }
  return text.includes(term);
}
const REACTIONS: Concept[] = [
  { pattern: /rash|발진/i, term: 'rash' },
  { pattern: /anaphylaxis|아나필락시스/i, term: 'anaphylaxis' },
  { pattern: /headache|두통/i, term: 'headache' },
  { pattern: /nausea|오심|메스꺼움/i, term: 'nausea' },
  { pattern: /hepatotoxicity|간독성/i, term: 'hepatotoxicity' },
  { pattern: /neutropenia|호중구감소/i, term: 'neutropenia' },
];
export function collectMedicalSourceTerms(text: string): { drug?: string; reaction?: string; medical: boolean } {
  const drug = DRUGS.find(([aliases, generic]) => [generic, ...aliases].some((term) => containsTerm(text.toLowerCase(), term.toLowerCase())))?.[1];
  const reaction = REACTIONS.find((concept) => concept.pattern.test(text))?.term;
  return { drug, reaction, medical: Boolean(drug || reaction || /약물|의약품|부작용|이상반응|증상|임상|의학|진단|치료|인과성|adr\b|emr/i.test(text)) };
}

export function isMedicalQuestion(text: string): boolean {
  if (/(?:리뷰|첨삭|검토|교정|작성|정리|요약|반영|수정|판정|평가)(?:를|을)?\s*(?:해\s*(?:줘|주세요|주십시오)|진행해|실행해|부탁해|시작해|돌려)/.test(text)) return false;
  return collectMedicalSourceTerms(text).medical && /[?？]|무엇|뭐|어떤|왜|어떻게|무슨|이란|설명|알려|인가|나요|는지|었어|일까/i.test(text);
}

export function safeMedicalSourceUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || parsed.hash) return undefined;
    if (parsed.hostname === 'pubmed.ncbi.nlm.nih.gov' && /^\/\d{5,9}\/?$/.test(parsed.pathname) && !parsed.search) return parsed.href;
    if (parsed.hostname === 'doi.org' && /^\/10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/.test(parsed.pathname) && !parsed.search) return parsed.href;
    if (parsed.hostname === 'nedrug.mfds.go.kr' && parsed.pathname === '/' && !parsed.search) return parsed.href;
    if (parsed.hostname === 'nedrug.mfds.go.kr' && parsed.pathname === '/searchDrug' && [...parsed.searchParams.keys()].every((key) => key === 'itemName') && DRUGS.some(([, generic]) => generic === parsed.searchParams.get('itemName'))) return parsed.href;
    if (parsed.hostname === 'api.fda.gov' && parsed.pathname === '/drug/label.json' && [...parsed.searchParams.keys()].every((key) => key === 'search') && /^id:"[a-f0-9-]{36}"$/i.test(parsed.searchParams.get('search') || '')) return parsed.href;
    if (parsed.hostname === 'www.health.kr' && /^\/(?:drug\/(?:\d{13}|A[0-9A-Z]{12})|drug-info\/ingredient\/I\d{6})$/.test(parsed.pathname) && !parsed.search) return parsed.href;
    if (parsed.hostname === 'dailymed.nlm.nih.gov' && parsed.pathname === '/dailymed/drugInfo.cfm' && [...parsed.searchParams.keys()].length === 1 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(parsed.searchParams.get('setid') || '')) return parsed.href;
    if (parsed.hostname === 'medlineplus.gov' && ['', '/', '/headache.html', '/rashes.html', '/nauseaandvomiting.html', '/anaphylaxis.html'].includes(parsed.pathname) && !parsed.search) return parsed.href;
    return undefined;
  } catch { return undefined; }
}

async function withDeadline<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, 8000);
    onAbort = () => resolve(undefined);
    if (signal?.aborted) resolve(undefined);
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([work, deadline]); }
  finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

type Lookup = (drugName: string, genericEn?: string, partner?: string, reactionHint?: string) => Promise<LiteratureItem[] | null>;
export async function prepareMedicalSources(terms: ReturnType<typeof collectMedicalSourceTerms>, lookup: Lookup, signal?: AbortSignal): Promise<{ sources: MedicalSource[]; prompt: string }> {
  let items: LiteratureItem[] = [];
  if (terms.drug) {
    try { items = await withDeadline(lookup(terms.drug, terms.drug, undefined, terms.reaction), signal) ?? []; } catch { /* Offline lookup is non-blocking. */ }
  }
  const verified = items.filter((item) => safeMedicalSourceUrl(item.url) && /실시간 확인됨|외부 공신력 문헌|학술 문헌|캐시 조회/.test(item.status) && item.quote && !/본문 미추출/.test(item.status));
  const sources: MedicalSource[] = verified.slice(0, 3).map((item) => ({ label: `성분 문헌 · ${item.sourceLabel.replace(/\s*↗/g, '')}`, url: safeMedicalSourceUrl(item.url) }));
  const evidence = verified.slice(0, 3).map((item) => `${item.sourceLabel}: ${item.quote.slice(0, 350)}\n${safeMedicalSourceUrl(item.url)}`).join('\n');
  const topicPages: Record<string, MedicalSource> = {
    headache: { label: 'MedlinePlus · 두통', url: 'https://medlineplus.gov/headache.html' },
    rash: { label: 'MedlinePlus · 발진', url: 'https://medlineplus.gov/rashes.html' },
    nausea: { label: 'MedlinePlus · 오심', url: 'https://medlineplus.gov/nauseaandvomiting.html' },
    anaphylaxis: { label: 'MedlinePlus · 아나필락시스', url: 'https://medlineplus.gov/anaphylaxis.html' },
  };
  if (terms.reaction && topicPages[terms.reaction]) sources.push(topicPages[terms.reaction]);
  if (!verified.length) sources.unshift({ label: '답변의 개별 근거를 확인하지 못했습니다.' });
  return {
    sources,
    prompt: `[의학 출처 확인] ${evidence || '확인된 개별 출처 없음'}. 제공된 출처에 없는 주장이나 URL, PMID, DOI를 만들어 내지 마세요. 조회 결과가 답변의 특정 주장과 일치하는지 확인할 수 없으면 근거가 확인되지 않았다고 밝히세요.`,
  };
}

type Audit = (text: string, expectedTerms: string[]) => Promise<CitationAuditItem[] | null>;
export async function verifyAnswerCitations(answer: string, expectedTerms: string[], audit: Audit, signal?: AbortSignal): Promise<MedicalSource[]> {
  const identifiers = answer.match(/\bPMID\s*[:#]?\s*\d{5,9}\b|\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/gi)?.slice(0, 10) ?? [];
  if (!identifiers.length) return [];
  try {
    const results = await withDeadline(audit(identifiers.join('\n'), expectedTerms), signal);
    if (!results) return [{ label: '응답의 인용 식별자 확인 불가' }];
    return results.map((item) => ({
      label: item.status === 'ok' ? `${item.raw}: 식별자 확인 (답변 근거 관련성 별도 확인)` : `${item.raw}: ${item.status === 'mismatch' ? '불일치' : item.status === 'fabricated' ? '미존재' : '확인 불가'}`,
      ...(item.status === 'ok' && safeMedicalSourceUrl(item.url) ? { url: safeMedicalSourceUrl(item.url) } : {}),
    }));
  } catch { return [{ label: '응답의 인용 식별자 확인 불가' }]; }
}
