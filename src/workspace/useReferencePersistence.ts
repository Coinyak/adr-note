import { useCallback, useRef, useState } from 'react';
import { saveStyleRulesSafe } from '../services/tauri/save';
import { saveDictionarySafe, savePathBCasesSafe, saveWikiRefsSafe } from '../services/tauri/settings';
import type { CustomRule, PathBCase, UserRefItem } from '../types/adr';

export type ReferenceSource = 'dictionary' | 'refs' | 'pathB' | 'rules';
type ReferenceLoadStatus = 'pending' | 'loaded' | 'failed';
type ReferenceLoadResult = 'unseen' | 'loaded' | 'failed';

export interface ReferenceBundle {
  savedRulesMd: string | null;
  savedDict: string[] | null;
  savedPathB: PathBCase[] | null;
  savedRefs: UserRefItem[] | null;
}

interface PendingReferenceEdits {
  dictionary?: string[];
  refs?: UserRefItem[];
  pathB?: PathBCase[];
  rules?: CustomRule[];
}

const SOURCES: ReferenceSource[] = ['dictionary', 'refs', 'pathB', 'rules'];

function mergeById<T extends { id: string }>(saved: T[], pending: T[]): T[] {
  const pendingIds = new Set(pending.map((item) => item.id));
  return [...saved.filter((item) => !pendingIds.has(item.id)), ...pending];
}

function mergeDictionary(saved: string[], pending: string[]): string[] {
  return [...new Set([...saved, ...pending])];
}

/** 파일을 읽기 전에 넣은 규칙이 더 최근 규칙이므로 저장된 규칙보다 위에 둔다. */
function mergeRules(saved: CustomRule[], pending: CustomRule[]): CustomRule[] {
  const pendingTexts = new Set(pending.map((rule) => rule.text.trim()));
  return [...pending, ...saved.filter((rule) => !pendingTexts.has(rule.text.trim()))];
}

export function parseStyleRulesMd(md: string): CustomRule[] {
  const rules: CustomRule[] = [];
  for (const line of md.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s*\[( |x|X)\]\s+(.+?)\s*$/);
    if (!match) continue;
    rules.push({
      id: `cr_disk_${rules.length}`,
      enabled: match[1].toLowerCase() === 'x',
      text: match[2],
    });
  }
  return rules;
}

function styleRulesMd(rules: CustomRule[]): string {
  return `# ADR Note 자유 작성 규칙\n${rules.map((rule) => `- [${rule.enabled ? 'x' : ' '}] ${rule.text}`).join('\n')}`;
}

/**
 * Keeps independent reference-file load states so an unavailable file is never
 * replaced with startup defaults. Edits made before the first successful read
 * are merged with disk data and saved only after that source becomes available.
 */
export function useReferencePersistence({ waitForPersistedSettings }: { waitForPersistedSettings: boolean }) {
  const [customDict, setCustomDict] = useState<string[]>([]);
  const [userRefs, setUserRefs] = useState<UserRefItem[]>([]);
  const [pathBCases, setPathBCases] = useState<PathBCase[]>([]);
  const initialStatus: ReferenceLoadStatus = waitForPersistedSettings ? 'pending' : 'loaded';
  const statusRef = useRef<Record<ReferenceSource, ReferenceLoadStatus>>({
    dictionary: initialStatus,
    refs: initialStatus,
    pathB: initialStatus,
    rules: initialStatus,
  });
  const resultRef = useRef<Record<ReferenceSource, ReferenceLoadResult>>({
    dictionary: 'unseen',
    refs: 'unseen',
    pathB: 'unseen',
    rules: 'unseen',
  });
  const pendingRef = useRef<PendingReferenceEdits>({});
  const loadedRulesRef = useRef<CustomRule[] | null>(null);
  loadedRulesRef.current = null;
  const savedReferenceRef = useRef<ReferenceBundle | null>(null);
  const currentRef = useRef({ customDict, userRefs, pathBCases });
  currentRef.current = { customDict, userRefs, pathBCases };
  const [, setRevision] = useState(0);

  const setStatus = (source: ReferenceSource, status: ReferenceLoadStatus) => {
    statusRef.current[source] = status;
    setRevision((value) => value + 1);
  };

  const queueIfUnavailable = (source: ReferenceSource, save: () => Promise<void>): boolean => {
    if (statusRef.current[source] !== 'loaded') return false;
    void save().catch(() => {});
    return true;
  };

  const updateCustomDict = (next: string[]) => {
    setCustomDict(next);
    if (statusRef.current.dictionary !== 'loaded') pendingRef.current.dictionary = next;
    return queueIfUnavailable('dictionary', () => saveDictionarySafe(next));
  };

  const updateUserRefs = (next: UserRefItem[]) => {
    setUserRefs(next);
    if (statusRef.current.refs !== 'loaded') pendingRef.current.refs = next;
    return queueIfUnavailable('refs', () => saveWikiRefsSafe(next));
  };

  const updatePathBCases = (next: PathBCase[]) => {
    setPathBCases(next);
    if (statusRef.current.pathB !== 'loaded') pendingRef.current.pathB = next;
    return queueIfUnavailable('pathB', () => savePathBCasesSafe(next));
  };

  const updateStyleRules = (next: CustomRule[]) => {
    if (statusRef.current.rules !== 'loaded') pendingRef.current.rules = next;
    return queueIfUnavailable('rules', () => saveStyleRulesSafe(styleRulesMd(next)));
  };

  const applyLoadedReferences = useCallback((bundle: ReferenceBundle, failures: readonly string[]) => {
    if (failures.length > 0 || !savedReferenceRef.current) savedReferenceRef.current = bundle;
    const disk = savedReferenceRef.current ?? bundle;
    const failed = new Set(failures);
    const nextDict = resultRef.current.dictionary === 'loaded'
      ? currentRef.current.customDict
      : failed.has('dictionary')
        ? currentRef.current.customDict
        : pendingRef.current.dictionary
          ? mergeDictionary(disk.savedDict ?? [], pendingRef.current.dictionary)
          : disk.savedDict ?? [];
    const nextRefs = resultRef.current.refs === 'loaded'
      ? currentRef.current.userRefs
      : failed.has('refs')
        ? currentRef.current.userRefs
        : pendingRef.current.refs
          ? mergeById(disk.savedRefs ?? [], pendingRef.current.refs)
          : disk.savedRefs ?? [];
    const nextPathB = resultRef.current.pathB === 'loaded'
      ? currentRef.current.pathBCases
      : failed.has('pathB')
        ? currentRef.current.pathBCases
        : pendingRef.current.pathB
          ? mergeById(disk.savedPathB ?? [], pendingRef.current.pathB)
          : disk.savedPathB ?? [];
    const savedRules = parseStyleRulesMd(disk.savedRulesMd ?? '');
    const nextRules = resultRef.current.rules === 'loaded'
      ? loadedRulesRef.current
      : failed.has('rules')
        ? loadedRulesRef.current
        : pendingRef.current.rules
          ? mergeRules(savedRules, pendingRef.current.rules)
          : savedRules;
    const loadedRules = nextRules && nextRules.length > 0 ? nextRules : null;

    if (resultRef.current.dictionary !== 'loaded') {
      setCustomDict(nextDict);
      setStatus('dictionary', failed.has('dictionary') ? 'failed' : 'loaded');
      resultRef.current.dictionary = failed.has('dictionary') ? 'failed' : 'loaded';
      if (!failed.has('dictionary') && pendingRef.current.dictionary) {
        void saveDictionarySafe(nextDict).catch(() => {});
      }
    }
    if (resultRef.current.refs !== 'loaded') {
      setUserRefs(nextRefs);
      setStatus('refs', failed.has('refs') ? 'failed' : 'loaded');
      resultRef.current.refs = failed.has('refs') ? 'failed' : 'loaded';
      if (!failed.has('refs') && pendingRef.current.refs) {
        void saveWikiRefsSafe(nextRefs).catch(() => {});
      }
    }
    if (resultRef.current.pathB !== 'loaded') {
      setPathBCases(nextPathB);
      setStatus('pathB', failed.has('pathB') ? 'failed' : 'loaded');
      resultRef.current.pathB = failed.has('pathB') ? 'failed' : 'loaded';
      if (!failed.has('pathB') && pendingRef.current.pathB) {
        void savePathBCasesSafe(nextPathB).catch(() => {});
      }
    }
    if (resultRef.current.rules !== 'loaded') {
      loadedRulesRef.current = loadedRules;
      setStatus('rules', failed.has('rules') ? 'failed' : 'loaded');
      resultRef.current.rules = failed.has('rules') ? 'failed' : 'loaded';
      if (!failed.has('rules') && pendingRef.current.rules) {
        void saveStyleRulesSafe(styleRulesMd(nextRules ?? [])).catch(() => {});
      }
    }

    return {
      customDict: nextDict,
      userRefs: nextRefs,
      pathBCases: nextPathB,
      loadedRules,
      referenceFailures: SOURCES.filter((source) => statusRef.current[source] !== 'loaded'),
    };
  }, []);

  return {
    customDict,
    userRefs,
    pathBCases,
    loadedRulesRef,
    updateCustomDict,
    updateUserRefs,
    updatePathBCases,
    updateStyleRules,
    applyLoadedReferences,
  };
}
