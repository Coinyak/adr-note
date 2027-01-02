import { withoutRuleQuotes } from './chatRuleIntentGuards';

export interface RuleClauseSegment {
  text: string;
  boundary: string;
}

export const RULE_CONNECTIVE_BOUNDARY_RE = /^(?:말고|지만|는데|면서|으나|거나|니까|므로|든지)$/;

const RULE_CLAUSE_BOUNDARY_RE =
  /(?:[!?。！？;\n]+)|(?:\.(?=\s|$))|(?:(?:말고|지만|는데|면서|으나|거나|니까|므로|든지)(?=\s|[,.!?]|$))/g;

// 연결어미는 앞 절의 부정 서술을 완성하므로("적용하지 말고") 경계를 앞 절 끝에 붙인다.
export function splitRuleClauseSegments(text: string): RuleClauseSegment[] {
  const segments: RuleClauseSegment[] = [];
  let start = 0;
  for (const match of maskQuotedRuns(text).matchAll(RULE_CLAUSE_BOUNDARY_RE)) {
    const end = (match.index ?? 0) + match[0].length;
    const clause = text.slice(start, end).trim();
    if (clause) segments.push({ text: clause, boundary: match[0] });
    start = end;
  }
  const tail = text.slice(start).trim();
  if (tail) segments.push({ text: tail, boundary: '' });
  return segments;
}

function maskQuotedRuns(value: string): string {
  return value.replace(/“[^”]*”|"[^"\n]*"|‘[^’]*’|'[^'\n]*'/g, (match) => ' '.repeat(match.length));
}

export interface RuleTaskSplitMatchers {
  hasGlobalScope: (value: string) => boolean;
  hasReportScope: (value: string) => boolean;
  isCurrentPatientLimited: (value: string) => boolean;
  isThisRequestOnly: (value: string) => boolean;
  isSeparateTask: (value: string) => boolean;
}

function stripSharedEnding(value: string, connected: boolean) {
  const sharedEnding = connected ? ['작성해 주고', '작성하고', '써 주고', '써주고', '쓰고', '하면서', '하며', '하고']
        .find((ending) => value.endsWith(ending)) : undefined;
  return sharedEnding ? value.slice(0, -sharedEnding.length).trim() : value;
}

// Keep the original text on both sides of a boundary. A connector alone is
// insufficient: both sides must either have different rule scopes, or exactly
// one side needs rule scope and the other a task.
export function splitRuleTask(clause: string, matchers: RuleTaskSplitMatchers) {
  const masked = maskQuotedRuns(clause);
  const words: Array<{ raw: string; masked: string; start: number; end: number }> = [];
  for (const match of clause.matchAll(/\S+/g)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    words.push({ raw: match[0], masked: masked.slice(start, end), start, end });
  }
  const hasAnyScope = (v: string) => matchers.hasGlobalScope(v) || matchers.hasReportScope(v);
  const boundaries = words.flatMap(({ masked: word }, i) => {
    const separator = word === '그리고' || word === '후' || word === '뒤';
    const connected = (word.endsWith('고') && word !== '말고') || word.endsWith('하며') || word.endsWith('하면서');
    return i < words.length - 1 && (separator || connected || word.endsWith(','))
      ? [{ i, separator, connected }] : [];
  });
  for (const [index, { i, separator, connected }] of boundaries.entries()) {
    const leftEnd = separator ? words[i].start : words[i].end;
    const rightStart = words[i + 1].start;
    const left = clause.slice(0, leftEnd).trim();
    const right = clause.slice(rightStart).trim();
    const leftUnquoted = withoutRuleQuotes(left);
    const rightUnquoted = withoutRuleQuotes(right);
    if (!left || !right) continue;
    const leftScope = hasAnyScope(leftUnquoted);
    const rightScope = hasAnyScope(rightUnquoted);
    if (leftScope && rightScope) {
      const leftGlobal = matchers.hasGlobalScope(leftUnquoted);
      const rightGlobal = matchers.hasGlobalScope(rightUnquoted);
      const leftReport = matchers.hasReportScope(leftUnquoted);
      const rightReport = matchers.hasReportScope(rightUnquoted);
      if (leftGlobal && !leftReport && rightReport && !rightGlobal) {
        return { rule: left, reportRule: right, task: undefined };
      }
      if (leftReport && !leftGlobal && rightGlobal && !rightReport) {
        return { rule: right, reportRule: left, task: undefined };
      }
      continue;
    }
    if (leftScope === rightScope) continue;
    // Only the adjacent clause can justify a split. Keep subsequent tasks together.
    const next = boundaries[index + 1];
    const firstTask = next
      ? stripSharedEnding(withoutRuleQuotes(clause.slice(rightStart, words[next.i].end)), next.connected)
      : rightUnquoted;
    if (leftScope && matchers.isSeparateTask(firstTask)) {
      const rule = stripSharedEnding(left, connected);
      if (rule) return { rule, reportRule: undefined, task: right };
    }
    if (rightScope && matchers.isSeparateTask(leftUnquoted)) {
      return { rule: right, reportRule: undefined, task: left };
    }
  }
  return null;
}

export function separateRuleTasks(
  source: string,
  matchers: RuleTaskSplitMatchers,
): { rule: string; reportRule?: string; remainingRequest?: string } {
  const rules: string[] = [];
  const reportRules: string[] = [];
  const tasks: string[] = [];
  const hasAnyScope = (v: string) => matchers.hasGlobalScope(v) || matchers.hasReportScope(v);
  let continued = false;
  for (const segment of splitRuleClauseSegments(source)) {
    const clause = segment.text;
    const unquoted = withoutRuleQuotes(clause);
    const compound = splitRuleTask(clause, matchers);
    if (compound) {
      rules.push(compound.rule);
      if (compound.reportRule) reportRules.push(compound.reportRule);
      if (compound.task) tasks.push(compound.task);
    } else if (!hasAnyScope(unquoted) && !matchers.isCurrentPatientLimited(unquoted) && !matchers.isThisRequestOnly(unquoted) && matchers.isSeparateTask(unquoted) &&
      !RULE_CONNECTIVE_BOUNDARY_RE.test(segment.boundary) && !continued) {
      tasks.push(clause);
    } else {
      rules.push(clause);
    }
    continued = RULE_CONNECTIVE_BOUNDARY_RE.test(segment.boundary);
  }
  if (!tasks.length && !reportRules.length) return { rule: source };
  if (!rules.length) return { rule: source };
  return {
    rule: rules.join(' '),
    ...(reportRules.length ? { reportRule: reportRules.join(' ') } : {}),
    ...(tasks.length ? { remainingRequest: tasks.join(' ') } : {}),
  };
}
