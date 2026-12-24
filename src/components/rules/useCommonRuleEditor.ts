import { useCallback, useState } from 'react';
import { addNewestCustomRule } from '../../domain/governance/ruleOrder';
import { activeCustomRuleTexts, rulesReplacedByAdding } from '../../domain/governance/ruleReplacement';
import type { CustomRule, ReportConfig } from '../../types/adr';

type ChangeRules = (rules: CustomRule[]) => CustomRule[];

interface RuleRequest {
  text: string;
  /** 새 문장과 비교할 기존 규칙. */
  against: readonly CustomRule[];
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

/** 공통 규칙을 바꾸는 한 곳. 켜진 규칙과 어긋나면 저장하지 않고 어느 규칙을 쓸지 먼저 묻는다. */
export function useCommonRuleEditor({ reportConfig, setReportConfig }: {
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
}) {
  const [pending, setPending] = useState<(RuleRequest & { replaced: string[] }) | null>(null);
  const dismissQuestion = useCallback(() => setPending(null), []);

  const change = (update: ChangeRules) => {
    setPending(null);
    setReportConfig({ ...reportConfig, customRules: update(reportConfig.customRules) });
  };
  const request = (next: RuleRequest) => {
    const replaced = rulesReplacedByAdding(reportConfig, activeCustomRuleTexts(next.against), next.text);
    if (replaced.length > 0) {
      setPending({ ...next, replaced });
      return;
    }
    change(next.save);
    next.onSaved?.();
  };

  const add = (text: string, onSaved?: () => void) => {
    const save: ChangeRules = (rules) => addNewestCustomRule(rules, text);
    request({ text, against: reportConfig.customRules, save, saveAsNewest: save, onSaved });
  };
  const edit = (rule: CustomRule, text: string, callbacks: Pick<RuleRequest, 'onSaved' | 'onKept'>) => {
    const edited = { ...rule, text };
    const others = reportConfig.customRules.filter((item) => item.id !== rule.id);
    const save: ChangeRules = (rules) => rules.map((item) => (item.id === rule.id ? edited : item));
    if (!rule.enabled || text === rule.text) {
      change(save);
      callbacks.onSaved?.();
      return;
    }
    request({
      text, against: others, save, ...callbacks,
      saveAsNewest: (rules) => [edited, ...rules.filter((item) => item.id !== rule.id)],
    });
  };
  const setEnabled = (rule: CustomRule, enabled: boolean) => {
    const save: ChangeRules = (rules) => rules.map((item) => (item.id === rule.id ? { ...item, enabled } : item));
    if (!enabled) {
      change(save);
      return;
    }
    request({ text: rule.text, against: reportConfig.customRules, save, saveAsNewest: (rules) => addNewestCustomRule(rules, rule.text.trim()) });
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
  return { question, dismissQuestion, add, edit, setEnabled, remove };
}
