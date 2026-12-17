import type { AdrCase, ClarificationPreview, ClarificationValue, EditQuestionItem } from '../types/adr';
import { isDirectEntryOption } from '../utils/clarificationOptions';
import { applyClarificationPreview } from './clarificationApply';
export { deriveDateGapQuestions } from '../utils/dateGaps';

const clean = (s?: string) => (s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const drug = (q: EditQuestionItem) => q.targetDrug;
const adr = (q: EditQuestionItem) => q.targetAdr;
const evidence = (q: EditQuestionItem) => q.evidenceQuote;
/** Small deterministic digest; never stores source text. */
export function clarificationCoverageFingerprint(text: string): string {
  let a = 2166136261, b = 0x9e3779b9;
  for (const ch of clean(text)) { a = Math.imul(a ^ ch.charCodeAt(0), 16777619); b = Math.imul(b ^ ch.charCodeAt(0), 2246822519); }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}
const STATUS_PRIORITY: Record<NonNullable<EditQuestionItem['status']>, number> = {
  answered: 5,
  unknown: 4,
  not_applicable: 4,
  deferred: 3,
  reopened: 2,
  open: 1,
};

function identity(q: EditQuestionItem): string {
  if (q.key && q.key.trim()) return clarificationCoverageFingerprint(`key\u0000${clean(q.key)}`);
  const slot = clean(q.slot);
  if (slot === 'attribution') {
    const candidateValues = Array.from(
      new Set((q.options || []).filter((opt) => !isDirectEntryOption(opt)).map((opt) => clean(opt.value)).filter(Boolean)),
    ).sort();
    const anchor = candidateValues.length > 0 ? candidateValues.join('|') : clean(drug(q));
    if (anchor || adr(q)) {
      const targetScope = clean(adr(q)) || (candidateValues.length > 0 ? clean(q.question) : '');
      return clarificationCoverageFingerprint(['attribution', anchor, targetScope].join('\u0000'));
    }
  }
  const scoped = q.slot && (drug(q) || adr(q)) && evidence(q);
  return clarificationCoverageFingerprint(scoped ? [q.slot, drug(q), adr(q), evidence(q), q.purpose || q.question].map(clean).join('\u0000') : [q.question, evidence(q)].map(clean).join('\u0000'));
}
export function normalizeClarificationQuestions(items: EditQuestionItem[] = [], legacyStrings: string[] = []): EditQuestionItem[] {
  const all: EditQuestionItem[] = [...items.filter(q => q && typeof q.question === 'string' && q.question.trim() && Array.isArray(q.options)), ...legacyStrings.filter(s => typeof s === 'string' && s.trim() && !items.some(q => clean(q.question) === clean(s))).map(question => ({ id: '', question, options: [] }))];
  const out: EditQuestionItem[] = [];
  const semanticIndex = new Map<string, number>();
  for (const raw of all) {
    // "직접 입력"은 UI가 소유하는 열기 동작이므로 선택지·저장 답변 어디에도 남기지 않는다.
    const cleanedOptions = raw.options.filter(option => !isDirectEntryOption(option));
    const cleanedRaw: EditQuestionItem = { ...raw, options: cleanedOptions };
    // 직접 입력 선택지 유무만 다른 중복 attribution 질문도 같은 id로 합쳐지도록
    // 선택지 정리 뒤에 identity를 계산한다.
    const id = `cq_${identity(cleanedRaw)}`;
    const directEntrySelected =
      !!raw.selectedOption && isDirectEntryOption({ label: raw.selectedOption, value: raw.selectedOption });
    const status = directEntrySelected ? 'open' : (raw.status || (raw.resolved ? 'answered' : 'open'));
    const normalized: EditQuestionItem = {
      ...cleanedRaw,
      id,
      status,
      ...(directEntrySelected
        ? { resolved: false, selectedOption: undefined, selectedOptions: undefined, answerValue: undefined }
        : {}),
    };
    const dedupeKey = raw.key?.trim() || clean(raw.slot) === 'attribution' ? id : '';
    if (!dedupeKey) {
      out.push(normalized);
      continue;
    }
    const existingIdx = semanticIndex.get(dedupeKey);
    if (existingIdx === undefined) {
      semanticIndex.set(dedupeKey, out.length);
      out.push(normalized);
      continue;
    }
    const prev = out[existingIdx];
    const prevRank = STATUS_PRIORITY[prev.status || 'open'] ?? 0;
    const nextRank = STATUS_PRIORITY[status] ?? 0;
    const primary = nextRank > prevRank ? normalized : prev;
    const secondary = nextRank > prevRank ? prev : normalized;
    const mergedOptions = [...primary.options];
    for (const opt of secondary.options) {
      if (!mergedOptions.some(existing => existing.value === opt.value)) mergedOptions.push(opt);
    }
    out[existingIdx] = { ...secondary, ...primary, options: mergedOptions };
  }
  return out;
}
export function mergeClarificationQuestions(previous: EditQuestionItem[], incoming: EditQuestionItem[]): EditQuestionItem[] {
  const old = normalizeClarificationQuestions(previous), fresh = normalizeClarificationQuestions(incoming);
  const merged = [...old];
  for (const q of fresh) {
    const index = merged.findIndex(p => identity(p) === identity(q));
    if (index < 0) merged.push(q);
    else { const p = merged[index]; const options = q.options.map(o => ({ ...o, preview: o.preview || p.options.find(old => old.value === o.value)?.preview })); const selected = p.options.find(o => o.value === p.selectedOption); if (selected && !options.some(o => o.value === selected.value)) options.push({ ...selected, preview: selected.preview }); for (const value of p.selectedOptions || []) { const saved = p.options.find(o => o.value === value); if (saved && !options.some(o => o.value === value)) options.push({ ...saved, preview: saved.preview }); } merged[index] = { ...q, id: p.id, status: p.status, resolved: p.resolved, selectedOption: p.selectedOption, selectedOptions: p.selectedOptions, answerValue: p.answerValue, answerSource: p.answerSource, supplementalQuote: p.supplementalQuote, supplemental: q.supplemental ?? p.supplemental, options }; }
  }
  return merged;
}
/** Merge derived date questions and drop stale unresolved ones for rows that no longer need them. */
export function mergeDerivedClarifications(previous: EditQuestionItem[], incoming: EditQuestionItem[], currentDerived: EditQuestionItem[], opts?: { keepReopened?: boolean; addDerived?: boolean }): EditQuestionItem[] {
  const currentKeys = new Set(currentDerived.map(q => q.key).filter((key): key is string => !!key));
  const kept = normalizeClarificationQuestions(previous).filter(q => {
    if (!q.derived) return true;
    if (q.status === 'unknown' || q.status === 'not_applicable') return true;
    if (opts?.keepReopened && q.status === 'reopened') return true;
    return !!q.key && currentKeys.has(q.key);
  });
  const filteredIncoming = incoming.filter(q => !q.derived || (!!q.key && currentKeys.has(q.key)));
  const addedDerived = opts?.addDerived === false ? [] : currentDerived;
  return mergeClarificationQuestions(kept, [...filteredIncoming, ...addedDerived]);
}
function update(items: EditQuestionItem[], id: string, patch: Partial<EditQuestionItem>) { return items.map(q => q.id === id ? { ...q, ...patch } : q); }
export function setClarificationAnswer(items: EditQuestionItem[], id: string, selectedOption: string, answerValue?: ClarificationValue, selectedOptions?: string[]): EditQuestionItem[] {
  return items.map(q => {
    if (q.id !== id) return q;
    // 직접 입력 동작 자체를 답변으로 저장하면 적용 대상 미리보기가 오염된다.
    if (isDirectEntryOption({ label: selectedOption, value: selectedOption })) return q;
    const validated = q.options.find(o => o.value === selectedOption && o.structuredValue && answerValue && o.structuredValue.kind === answerValue.kind && o.structuredValue.value === answerValue.value)?.structuredValue;
    const choices = q.slot === 'attribution' && q.allowMultiple && selectedOptions?.length ? [...new Set(selectedOptions.filter(value => q.options.some(option => option.value === value)))] : undefined;
    return { ...q, status: 'answered', resolved: true, selectedOption, selectedOptions: choices?.length ? choices : undefined, answerValue: validated, answerSource: 'user' };
  });
}
export function deferClarificationQuestion(items: EditQuestionItem[], id: string): EditQuestionItem[] { return update(items, id, { status: 'deferred', resolved: false }); }
export function markClarificationUnknown(items: EditQuestionItem[], id: string, label = '미상'): EditQuestionItem[] { return update(items, id, { status: 'unknown', resolved: true, selectedOption: label, selectedOptions: undefined, answerValue: undefined, answerSource: 'user' }); }
export function markClarificationNotApplicable(items: EditQuestionItem[], id: string, label = '해당 없음'): EditQuestionItem[] { return update(items, id, { status: 'not_applicable', resolved: true, selectedOption: label, selectedOptions: undefined, answerValue: undefined, answerSource: 'user' }); }
export function orderClarificationQuestions(items: EditQuestionItem[]): EditQuestionItem[] {
  const ranks = { reopened: 0, open: 1, deferred: 2, unknown: 3, answered: 4, not_applicable: 5 };
  const impact = (q: EditQuestionItem) => /안전|safety/i.test(q.impact || '') ? 0 : /등급|grade/i.test(q.impact || '') ? 1 : 2;
  return [...items].sort((a, b) => impact(a) - impact(b) || ranks[a.status || 'open'] - ranks[b.status || 'open']);
}
export function clarificationQueue(items: EditQuestionItem[], previousIds: string[], pinnedId: string | null) {
  const ordered = orderClarificationQuestions(items);
  const present = new Map(ordered.map(q => [q.id, q]));
  const isOpenQuestion = (q: EditQuestionItem) => q.status === 'open' || q.status === 'reopened' || (!q.status && !q.resolved);
  const ids = previousIds.filter(id => {
    const question = present.get(id);
    return question !== undefined && question.status !== 'deferred';
  });
  for (const q of ordered) if (isOpenQuestion(q) && !ids.includes(q.id)) ids.push(q.id);
  const active = ordered.find(q => q.id === pinnedId && ids.includes(q.id)) || ordered.find(isOpenQuestion);
  return { ids, active, progress: active ? { current: ids.indexOf(active.id) + 1, total: ids.length } : undefined };
}
const sentences = (text: string) => text.normalize('NFKC').toLowerCase().split(/(?<=[.!?。])\s+|[\r\n]+/).map(clean).filter(Boolean);
export function reconcileClarificationsForDocumentChange(items: EditQuestionItem[], before: string, after: string): { questions: EditQuestionItem[]; staleFacts: boolean; staleEvaluation: boolean; needsReview: boolean } {
  if (clean(before) === clean(after)) return { questions: items, staleFacts: false, staleEvaluation: false, needsReview: false };
  const old = sentences(before), current = sentences(after);
  // Compare only sentence-ending punctuation as cosmetic; retain clinical punctuation inside sentences.
  const cosmetic = (s: string) => clean(s).replace(/[.!?。]+$/g, '').trim();
  const oldKeys = new Set(old.map(cosmetic));
  const currentKeys = new Set(current.map(cosmetic));
  const changed = [
    ...old.filter((s) => !currentKeys.has(cosmetic(s))),
    ...current.filter((s) => !oldKeys.has(cosmetic(s))),
  ];
  if (!changed.length) return { questions: items, staleFacts: false, staleEvaluation: false, needsReview: false };
  const changedKeys = new Set(changed);
  const added = current.filter((s) => !oldKeys.has(cosmetic(s)));
  const datePattern = /\d{1,4}\s*[-./년월일]|\d+\s*(?:일|주|개월|년)\s*(?:전|뒤|후|째)/;
  let needsReview = false, affected = false;
  const questions = items.map(q => {
    const quote = clean(evidence(q)), d = clean(drug(q)), a = clean(adr(q));
    const entities = changed.filter(s => (d && s.includes(d)) || (a && s.includes(a)));
    const slot = clean(q.slot);
    const markers: Record<string, RegExp> = { withdrawal: /중단|중지|끊|재개|stop|withdraw|discontinu/i, dechallenge: /중단|중지|끊|호전|회복|악화|stop|withdraw|improv|worsen/i, rechallenge: /재투여|재복용|재시작|재발|rechallenge|re-expos/i, exposure: /투여|복용|처방|expos|administ|prescri/i, onset: /발현|발생|시작|onset/i, record_gap: /기록|누락|미상|불명|확인|종료|회복/i, sae: /중대|사망|치명|sae/i, alternative_cause: /원인|기저|병용|감별|cause|disease|concomit/i };
    const marker = markers[slot];
    const adjacent = [old, current].some(sequence => sequence.some((s, index) => {
      if (!changedKeys.has(s) || !marker?.test(s) || index === 0) return false;
      const preceding = sequence[index - 1];
      const matching = items.filter(item => {
        const itemDrug = clean(drug(item)), itemAdr = clean(adr(item)), itemQuote = clean(evidence(item));
        return (itemQuote && cosmetic(preceding).includes(cosmetic(itemQuote))) || (itemDrug && preceding.includes(itemDrug)) || (itemAdr && preceding.includes(itemAdr));
      });
      if (matching.length > 1 && matching.includes(q)) needsReview = true;
      return matching.includes(q);
    }));
    const related = entities.some(s => !marker || marker.test(s)) || adjacent;
    if (entities.length && marker && !related) needsReview = true;
    const dateRelated = !!q.dateField && added.some(s => datePattern.test(s) && ((d && s.includes(d)) || (a && s.includes(a))));
    if (dateRelated) needsReview = true;
    const quoteLost = !!quote && clean(before).includes(quote) && !clean(after).includes(quote) && !current.some(s => cosmetic(s).includes(cosmetic(quote)));
    if (related || quoteLost || dateRelated) {
      affected = true;
      if (quoteLost || (!d && !a)) needsReview = true;
      return { ...q, status: 'reopened' as const, resolved: false };
    }
    if (!d && !a && !quote) needsReview = true;
    return q;
  });
  return { questions, staleFacts: affected || needsReview, staleEvaluation: affected || needsReview, needsReview };
}

export function previewForQuestion(question: EditQuestionItem): ClarificationPreview | undefined {
  if (question.status !== 'answered') return undefined;
  if (
    question.selectedOption &&
    isDirectEntryOption({ label: question.selectedOption, value: question.selectedOption })
  ) {
    return undefined;
  }
  const matches = question.options.filter((opt) => opt.value === question.selectedOption);
  if (matches.length !== 1) return undefined;
  const opt = matches[0];
  if (opt.preview) return opt.preview;
  if (!opt.replaceOrig) return undefined;
  if (!opt.target || opt.target === 'detail') {
    return { target: 'detail', field: 'detail', before: opt.replaceOrig, after: opt.value };
  }
  if (opt.target === 'suspect' || opt.target === 'concom' || opt.target === 'adr') {
    return {
      target: opt.target,
      field: opt.target === 'adr' ? 'term' : 'drug',
      rowKey: opt.replaceOrig,
      before: opt.replaceOrig,
      after: opt.value,
    };
  }
  return undefined;
}

function isPreviewAlreadyApplied(c: AdrCase, preview: ClarificationPreview): boolean {
  if (preview.before === preview.after) return false;
  const map = { suspect: ['suspectRows', 'drug'], concom: ['concomRows', 'drug'], adr: ['adrRows', 'term'] } as const;
  if (!preview.after) {
    if (!preview.before) return false;
    if (preview.target === 'detail' || preview.target === 'opinion') {
      return !c[preview.target].includes(preview.before) && applyClarificationPreview(c, preview) === c;
    }
    const entry = map[preview.target as keyof typeof map];
    if (!entry || !preview.rowKey) return false;
    const [collection, keyField] = entry;
    const rows = c[collection] as unknown as Record<string, string>[];
    const row = rows.find((item) => item[keyField] === preview.rowKey);
    return Boolean(row && row[preview.field] === '');
  }
  if (preview.target === 'detail' || preview.target === 'opinion') {
    const text = c[preview.target];
    if (!text.includes(preview.after)) return false;
    if (preview.before && text.includes(preview.before)) return false;
    return applyClarificationPreview(c, preview) === c;
  }
  const entry = map[preview.target as keyof typeof map];
  if (!entry) return false;
  const [collection, keyField] = entry;
  const rows = c[collection] as unknown as Record<string, string>[];
  if (preview.field === keyField) {
    const hasAfter = rows.some((row) => row[keyField] === preview.after);
    const stillHasBefore = Boolean(preview.before && rows.some((row) => row[keyField] === preview.before));
    return hasAfter && !stillHasBefore;
  }
  return rows.some((row) => row[keyField] === preview.rowKey && row[preview.field] === preview.after);
}

/** Returns IDs of answered clarification questions whose preview change is already reflected in the case. */
export function appliedClarificationQuestionIds(curCase: AdrCase): Set<string> {
  const normalized = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
  const applied = new Set<string>();
  for (const question of normalized) {
    const preview = previewForQuestion(question);
    if (preview && isPreviewAlreadyApplied(curCase, preview)) {
      applied.add(question.id);
    }
  }
  return applied;
}
