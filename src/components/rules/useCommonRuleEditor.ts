import { useEffect, useState } from 'react';
import { addNewestCustomRule } from '../../domain/governance/ruleOrder';
import { activeCustomRuleTexts, rulesReplacedByAdding } from '../../domain/governance/ruleReplacement';
import type { CustomRule, ReportConfig } from '../../types/adr';

type ChangeRules = (rules: CustomRule[]) => CustomRule[];

interface RuleRequest {
  text: string;
  /** 새 문장이 들어갈 자리의 나머지 규칙. 고치거나 켜는 규칙 자신은 뺀다. */
  others: readonly CustomRule[];
  /** 어긋나지 않을 때의 저장. 목록 순서를 바꾸지 않는 변경이 들어간다. */
  save: ChangeRules;
  /** 어긋나는데 새 규칙을 쓰기로 했을 때의 저장. 새 규칙이 가장 최근 자리에 온다. */
  saveAsNewest: ChangeRules;
  onSaved?: () => void;
  onKept?: () => void;
}

export interface RuleQuestion {
  text: string;
  replaced: string[];
  useNew: () => void;
  keepOld: () => void;
}

/** 같은 문장이 여러 번 저장돼 있어도 누른 규칙만 옮기도록 id로 찾는다. */
const moveToNewest = (rule: CustomRule): ChangeRules => (rules) => [rule, ...rules.filter((item) => item.id !== rule.id)];

/** 공통 규칙을 바꾸는 한 곳. 켜진 규칙과 어긋나면 저장하지 않고 어느 규칙을 쓸지 먼저 묻는다. */
export function useCommonRuleEditor({ reportConfig, setReportConfig, context }: {
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  /** 사용자가 지금 보고 있는 입력과 화면. 질문은 물은 순간의 문장에 대한 것이므로 이 값이 바뀌면 닫는다. */
  context: ReadonlyArray<string | number | boolean | null>;
}) {
  const [pending, setPending] = useState<(RuleRequest & { replaced: string[] }) | null>(null);
  const contextKey = JSON.stringify(context);
  useEffect(() => { setPending(null); }, [contextKey]);

  const change = (update: ChangeRules) => {
    setPending(null);
    setReportConfig({ ...reportConfig, customRules: update(reportConfig.customRules) });
  };
  const request = (next: RuleRequest) => {
    const replaced = rulesReplacedByAdding(
      reportConfig, activeCustomRuleTexts(reportConfig.customRules), next.text, activeCustomRuleTexts(next.others),
    );
    if (replaced.length > 0) {
      setPending({ ...next, replaced });
      return;
    }
    change(next.save);
    next.onSaved?.();
  };

  const withoutRule = (rule: CustomRule) => reportConfig.customRules.filter((item) => item.id !== rule.id);

  const add = (text: string, onSaved?: () => void) => {
    const save: ChangeRules = (rules) => addNewestCustomRule(rules, text);
    request({ text, others: reportConfig.customRules, save, saveAsNewest: save, onSaved });
  };
  const edit = (rule: CustomRule, text: string, callbacks: Pick<RuleRequest, 'onSaved' | 'onKept'>) => {
    const edited = { ...rule, text };
    const save: ChangeRules = (rules) => rules.map((item) => (item.id === rule.id ? edited : item));
    if (!rule.enabled || text === rule.text) {
      change(save);
      callbacks.onSaved?.();
      return;
    }
    request({ text, others: withoutRule(rule), save, saveAsNewest: moveToNewest(edited), ...callbacks });
  };
  const setEnabled = (rule: CustomRule, enabled: boolean) => {
    const save: ChangeRules = (rules) => rules.map((item) => (item.id === rule.id ? { ...item, enabled } : item));
    if (!enabled) {
      change(save);
      return;
    }
    request({ text: rule.text, others: withoutRule(rule), save, saveAsNewest: moveToNewest({ ...rule, enabled }) });
  };
  const remove = (rule: CustomRule) => change((rules) => rules.filter((item) => item.id !== rule.id));

  const question: RuleQuestion | null = pending && {
    text: pending.text,
    replaced: pending.replaced,
    useNew: () => {
      change(pending.saveAsNewest);
      pending.onSaved?.();
    },
    keepOld: () => {
      setPending(null);
      pending.onKept?.();
    },
  };
  return { question, add, edit, setEnabled, remove };
}
