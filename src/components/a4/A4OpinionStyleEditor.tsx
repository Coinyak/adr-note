import React, { useEffect, useId, useRef, useState } from 'react';
import type { AdrCase, EvaluationProfile, ReportConfig, StyleRuleScope } from '../../types/adr';
import {
  suggestEndingRuleFromDiff,
  validateStyleOnlyRewrite,
  type OpinionStylePreviewResult,
  type StyleInvarianceCheck,
} from '../../utils/opinionStyle';
import { getActiveEvaluationProfile } from '../../utils/reportConfig';
import {
  extractDeterministicRuleSuggestions,
  type RuleSuggestionCandidate,
  type SuggestedRuleKind,
} from '../../utils/ruleSuggestion';

const OPINION_STYLE_SCOPE_DESCRIPTIONS: Record<StyleRuleScope, string> = {
  case: '앱을 열어 둔 동안 이 보고서에서만 규칙을 사용합니다.',
  profile: '이 평가 방식에 규칙을 저장하고, 이 방식을 사용할 때 적용합니다.',
  global: '평가 방식과 관계없이 사용합니다. 평가 방식 · 규칙에서 수정할 수 있습니다.',
};

export interface ManualOpinionDiff {
  before: string;
  after: string;
}

/**
 * Owns transient drawer visibility, manual diff tracking, rule candidates,
 * and preview state for the A4 section-4 opinion style editor.
 */
export function useOpinionStyleDrawer({
  curCase,
  reportConfig,
}: {
  curCase: AdrCase;
  reportConfig: ReportConfig;
}) {
  const [styleDrawerOpen, setStyleDrawerOpen] = useState(false);
  const [styleRuleText, setStyleRuleText] = useState('');
  const [styleScope, setStyleScope] = useState<StyleRuleScope>('case');
  const [ruleKind, setRuleKind] = useState<SuggestedRuleKind>('style');
  const [suggestedCandidates, setSuggestedCandidates] = useState<RuleSuggestionCandidate[]>([]);
  const [suggestNote, setSuggestNote] = useState('');
  const [stylePreview, setStylePreview] = useState<OpinionStylePreviewResult | null>(null);
  const [previewExpectedOpinion, setPreviewExpectedOpinion] = useState<string | null>(null);
  const [manualEditDiff, setManualEditDiff] = useState<ManualOpinionDiff | null>(null);

  const curCaseIdRef = useRef(curCase.id);
  curCaseIdRef.current = curCase.id;
  const styleRuleTextRef = useRef(styleRuleText);
  styleRuleTextRef.current = styleRuleText;
  const ruleKindRef = useRef(ruleKind);
  ruleKindRef.current = ruleKind;
  const drawerGenRef = useRef(0);
  const previewSeqRef = useRef(0);
  const suggestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    drawerGenRef.current += 1;
    setStyleDrawerOpen(false);
    setStyleRuleText('');
    setStylePreview(null);
    setPreviewExpectedOpinion(null);
    setManualEditDiff(null);
  }, [curCase.id]);

  const activeProfile = getActiveEvaluationProfile(
    reportConfig.evaluationProfiles,
    reportConfig.activeEvaluationProfileId,
  );
  const effectiveStyleScope: StyleRuleScope =
    ruleKind === 'criteria'
      ? styleScope === 'global' || !activeProfile
        ? 'global'
        : 'profile'
      : styleScope === 'profile' && !activeProfile
        ? 'case'
        : styleScope;

  const togglePolishDrawer = () => {
    drawerGenRef.current += 1;
    setRuleKind('style');
    setSuggestedCandidates([]);
    setSuggestNote('');
    setStylePreview(null);
    setPreviewExpectedOpinion(null);
    setStyleDrawerOpen((prev) => !prev);
  };

  const openFromManualDiff = () => {
    if (!manualEditDiff) return;
    drawerGenRef.current += 1;
    const detCandidates = extractDeterministicRuleSuggestions(
      manualEditDiff.before,
      manualEditDiff.after,
    );
    const first = detCandidates[0];
    const initialRule =
      first?.rule || suggestEndingRuleFromDiff(manualEditDiff.before, manualEditDiff.after);
    const initialKind: SuggestedRuleKind = first?.kind ?? 'style';
    const check = validateStyleOnlyRewrite({
      beforeCase: curCase,
      beforeOpinion: manualEditDiff.before,
      afterOpinion: manualEditDiff.after,
      ruleText: initialRule,
    });
    setRuleKind(initialKind);
    setSuggestedCandidates(detCandidates);
    setSuggestNote('');
    if (initialKind === 'criteria' && activeProfile) {
      setStyleScope('profile');
    }
    setStyleRuleText(initialRule);
    setStylePreview({
      ok: true,
      beforeOpinion: manualEditDiff.before,
      afterOpinion: manualEditDiff.after,
      source: 'manual',
      check,
    });
    setPreviewExpectedOpinion(manualEditDiff.after);
    setStyleDrawerOpen(true);
  };

  const resetAfterApply = () => {
    drawerGenRef.current += 1;
    setStyleDrawerOpen(false);
    setStylePreview(null);
    setPreviewExpectedOpinion(null);
    setManualEditDiff(null);
    setSuggestedCandidates([]);
    setSuggestNote('');
    setRuleKind('style');
  };

  const closeDrawer = () => {
    drawerGenRef.current += 1;
    setStyleDrawerOpen(false);
    setStylePreview(null);
    setPreviewExpectedOpinion(null);
    setSuggestedCandidates([]);
    setSuggestNote('');
    setRuleKind('style');
  };

  const runPreview = async (
    onPreviewOpinionStyle: (ruleText: string, baseOpinion: string) => Promise<OpinionStylePreviewResult>,
    baseText: string,
    savedOpinion: string,
  ) => {
    const reqCaseId = curCase.id;
    const reqGen = drawerGenRef.current;
    const reqSeq = ++previewSeqRef.current;
    const preview = await onPreviewOpinionStyle(styleRuleText, baseText);
    if (
      !mountedRef.current ||
      curCaseIdRef.current !== reqCaseId ||
      drawerGenRef.current !== reqGen ||
      previewSeqRef.current !== reqSeq
    ) {
      return;
    }
    setStylePreview(preview);
    setPreviewExpectedOpinion(savedOpinion);
  };

  const runSuggestRulesFromDiff = async (
    onSuggestRulesFromDiff: (
      beforeOpinion: string,
      afterOpinion: string,
    ) => Promise<{ candidates: RuleSuggestionCandidate[]; error?: string }>,
  ) => {
    if (!manualEditDiff) return;
    const reqCaseId = curCase.id;
    const reqGen = drawerGenRef.current;
    const reqSeq = ++suggestSeqRef.current;
    const startRuleText = styleRuleText;
    const startRuleKind = ruleKind;
    setSuggestNote('');
    const res = await onSuggestRulesFromDiff(
      manualEditDiff.before,
      manualEditDiff.after,
    );
    if (
      !mountedRef.current ||
      curCaseIdRef.current !== reqCaseId ||
      drawerGenRef.current !== reqGen ||
      suggestSeqRef.current !== reqSeq
    ) {
      return;
    }
    if (res.error) setSuggestNote(res.error);
    if (res.candidates.length > 0) {
      const det = extractDeterministicRuleSuggestions(
        manualEditDiff.before,
        manualEditDiff.after,
      );
      const merged = [...res.candidates, ...det];
      const seen = new Set<string>();
      const deduped = merged.filter((item) => {
        const key = `${item.kind}::${item.rule.toLowerCase()}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      setSuggestedCandidates(deduped);
      if (styleRuleTextRef.current === startRuleText && ruleKindRef.current === startRuleKind) {
        const preferred = res.candidates[0];
        setRuleKind(preferred.kind);
        setStyleRuleText(preferred.rule);
        if (preferred.kind === 'criteria' && activeProfile) {
          setStyleScope('profile');
        }
      }
    }
  };

  return {
    activeProfile,
    effectiveStyleScope,
    styleDrawerOpen,
    styleRuleText,
    setStyleRuleText,
    styleScope,
    setStyleScope,
    ruleKind,
    setRuleKind,
    suggestedCandidates,
    setSuggestedCandidates,
    suggestNote,
    setSuggestNote,
    stylePreview,
    setStylePreview,
    previewExpectedOpinion,
    setPreviewExpectedOpinion,
    manualEditDiff,
    setManualEditDiff,
    togglePolishDrawer,
    openFromManualDiff,
    resetAfterApply,
    closeDrawer,
    runPreview,
    runSuggestRulesFromDiff,
  };
}

export type OpinionStyleDrawerState = ReturnType<typeof useOpinionStyleDrawer>;

interface A4OpinionStyleEditorProps {
  drawer: OpinionStyleDrawerState;
  curCase: AdrCase;
  activeProfile: EvaluationProfile | null;
  opinionStyleBusy: boolean;
  ruleSuggestBusy: boolean;
  canUndoOpinionStyle: boolean;
  onPreviewOpinionStyle?: (ruleText: string, baseOpinion: string) => Promise<OpinionStylePreviewResult>;
  onSuggestRulesFromDiff?: (
    beforeOpinion: string,
    afterOpinion: string,
  ) => Promise<{ candidates: RuleSuggestionCandidate[]; error?: string }>;
  onApplyOpinionStyle?: (params: {
    nextOpinion: string;
    prevOpinion: string;
    expectedCaseId?: string;
    expectedCurrentOpinion?: string;
    ruleText: string;
    scope: StyleRuleScope;
    ruleKind?: SuggestedRuleKind;
    check: StyleInvarianceCheck;
  }) => boolean | void;
  onUndoOpinionStyle?: () => void;
}

/**
 * Renders the opinion-style preview/rule-saving drawer, manual edit suggestion banner,
 * and undo banner inside section 4 of the A4 worksheet.
 */
export const A4OpinionStyleEditor: React.FC<A4OpinionStyleEditorProps> = ({
  drawer,
  curCase,
  activeProfile,
  opinionStyleBusy,
  ruleSuggestBusy,
  canUndoOpinionStyle,
  onPreviewOpinionStyle,
  onSuggestRulesFromDiff,
  onApplyOpinionStyle,
  onUndoOpinionStyle,
}) => {
  const opinionStyleId = useId();
  const {
    effectiveStyleScope,
    styleDrawerOpen,
    styleRuleText,
    setStyleRuleText,
    styleScope,
    setStyleScope,
    ruleKind,
    setRuleKind,
    suggestedCandidates,
    suggestNote,
    stylePreview,
    setStylePreview,
    previewExpectedOpinion,
    setPreviewExpectedOpinion,
    manualEditDiff,
    openFromManualDiff,
    resetAfterApply,
    closeDrawer,
    runPreview,
    runSuggestRulesFromDiff,
  } = drawer;

  return (
    <>
      {manualEditDiff && !styleDrawerOpen && onApplyOpinionStyle && (
        <div className="opinion-style-bar">
          <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
            고친 검토의견 표현을 규칙으로 남길 수 있습니다.
          </span>
          <button type="button" className="btn-xs primary" onClick={openFromManualDiff}>
            이 표현을 규칙으로 저장
          </button>
        </div>
      )}
      {canUndoOpinionStyle && onUndoOpinionStyle && (
        <div className="opinion-style-bar">
          <span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>
            방금 적용한 표현과 규칙을 한 번에 되돌릴 수 있습니다.
          </span>
          <button type="button" className="btn-xs" onClick={onUndoOpinionStyle}>
            되돌리기
          </button>
        </div>
      )}
      {styleDrawerOpen && (
        <section className="opinion-style-panel" aria-labelledby={`${opinionStyleId}-heading`}>
          <h4 className="opinion-style-heading" id={`${opinionStyleId}-heading`}>문장 미리보기 · 규칙 저장</h4>
          <p className="opinion-style-note">
            {ruleKind === 'criteria'
              ? '저장한 질문은 다음 리뷰에서 사용합니다.'
              : '검토의견의 문체, 어미, 분량을 조정합니다.'}
          </p>
          {suggestedCandidates.length > 0 && (
            <div className="rule-candidate-list" aria-label="추천 규칙 후보">
              {suggestedCandidates.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  className={`rule-candidate-chip${styleRuleText.trim() === cand.rule && ruleKind === cand.kind ? ' active' : ''}`}
                  title={cand.rationale}
                  onClick={() => {
                    setRuleKind(cand.kind);
                    setStyleRuleText(cand.rule);
                    if (cand.kind === 'criteria' && activeProfile) {
                      setStyleScope('profile');
                    }
                    if (stylePreview?.source === 'manual') {
                      setStylePreview({
                        ...stylePreview,
                        check: validateStyleOnlyRewrite({
                          beforeCase: curCase,
                          beforeOpinion: stylePreview.beforeOpinion,
                          afterOpinion: stylePreview.afterOpinion,
                          ruleText: cand.rule,
                        }),
                      });
                    }
                  }}
                >
                  <span className={`rule-kind-tag ${cand.kind}`}>
                    {cand.kind === 'criteria' ? '평가 질문' : '표현'}
                  </span>
                  <span>{cand.rule}</span>
                </button>
              ))}
            </div>
          )}
          {suggestNote && (
            <p className="opinion-style-note" style={{ color: 'var(--danger)' }}>
              {suggestNote}
            </p>
          )}
          <div className="opinion-style-row">
            <input
              type="text"
              className="field-inp"
              aria-label={ruleKind === 'criteria' ? '평가 확인 질문 내용' : '표현 규칙 내용'}
              placeholder={
                ruleKind === 'criteria'
                  ? '예: 동시 중단 약물이 있으면 구분 가능 여부를 설명에 포함합니다.'
                  : "예: 검토의견의 마지막 문장을 '평가합니다.'로 끝냅니다."
              }
              value={styleRuleText}
              onChange={(e) => {
                const nextVal = e.target.value;
                setStyleRuleText(nextVal);
                if (stylePreview?.source === 'manual') {
                  setStylePreview({
                    ...stylePreview,
                    check: validateStyleOnlyRewrite({
                      beforeCase: curCase,
                      beforeOpinion: stylePreview.beforeOpinion,
                      afterOpinion: stylePreview.afterOpinion,
                      ruleText: nextVal,
                    }),
                  });
                } else if (stylePreview) {
                  setStylePreview(null);
                  setPreviewExpectedOpinion(null);
                }
              }}
            />
          </div>
          <div className="opinion-style-scopes" role="radiogroup" aria-label="규칙 종류">
            {(
              [
                ['style', '표현 규칙'],
                ['criteria', '평가 확인 질문'],
              ] as const
            ).map(([val, label]) => (
              <label key={val} className="opinion-style-scope-opt">
                <input
                  type="radio"
                  name={`opinionRuleKind_${curCase.id}`}
                  value={val}
                  checked={ruleKind === val}
                  onChange={() => {
                    setRuleKind(val);
                    if (val === 'criteria' && styleScope === 'case') {
                      setStyleScope(activeProfile ? 'profile' : 'global');
                    }
                  }}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <fieldset className="opinion-style-storage" aria-describedby={`${opinionStyleId}-scope-help`}>
            <legend>저장 범위</legend>
            <div className="opinion-style-scopes">
              {(
                [
                  ['case', '이 보고서', ruleKind === 'criteria', '평가 확인 질문은 평가 방식이나 공통 작성 규칙에 저장할 수 있습니다.'],
                  ['profile', '현재 평가 방식', !activeProfile, '사용자 정의 평가 방식을 선택하면 이 범위에 저장할 수 있습니다.'],
                  ['global', '공통 작성 규칙', false, ''],
                ] as const
              ).map(([val, label, disabled, disabledReason]) => (
                <label
                  key={val}
                  className={`opinion-style-scope-opt${disabled ? ' disabled' : ''}`}
                  title={disabled ? disabledReason : undefined}
                >
                  <input
                    type="radio"
                    name={`opinionStyleScope_${curCase.id}`}
                    value={val}
                    checked={effectiveStyleScope === val}
                    disabled={disabled}
                    onChange={() => setStyleScope(val)}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            <p className="opinion-style-note" id={`${opinionStyleId}-scope-help`}>
              {OPINION_STYLE_SCOPE_DESCRIPTIONS[effectiveStyleScope]}
            </p>
          </fieldset>
          <div className="opinion-style-actions">
            <button
              type="button"
              className="btn-xs"
              disabled={opinionStyleBusy || ruleSuggestBusy || !styleRuleText.trim() || !curCase.opinion.trim() || !onPreviewOpinionStyle}
              onClick={async () => {
                if (!onPreviewOpinionStyle) return;
                const baseText =
                  stylePreview?.source === 'manual' &&
                  manualEditDiff &&
                  curCase.opinion === manualEditDiff.after
                    ? manualEditDiff.before
                    : curCase.opinion;
                await runPreview(onPreviewOpinionStyle, baseText, curCase.opinion);
              }}
            >
              {opinionStyleBusy ? '미리보기 생성 중…' : '미리보기'}
            </button>
            {manualEditDiff && onSuggestRulesFromDiff && (
              <button
                type="button"
                className="btn-xs"
                disabled={opinionStyleBusy || ruleSuggestBusy}
                onClick={async () => {
                  await runSuggestRulesFromDiff(onSuggestRulesFromDiff);
                }}
              >
                {ruleSuggestBusy ? '후보 추출 중…' : 'AI로 규칙 후보 제안'}
              </button>
            )}
            <button
              type="button"
              className="btn-xs primary"
              disabled={
                opinionStyleBusy ||
                ruleSuggestBusy ||
                !stylePreview ||
                !stylePreview.check.ok ||
                !onApplyOpinionStyle
              }
              onClick={() => {
                if (!stylePreview || !onApplyOpinionStyle) return;
                const expectedCurrentOpinion =
                  previewExpectedOpinion ??
                  (stylePreview.source === 'manual' && manualEditDiff
                    ? manualEditDiff.after
                    : stylePreview.beforeOpinion);
                const applied = onApplyOpinionStyle({
                  nextOpinion: stylePreview.afterOpinion,
                  prevOpinion: stylePreview.beforeOpinion,
                  expectedCaseId: curCase.id,
                  expectedCurrentOpinion,
                  ruleText: styleRuleText,
                  scope: effectiveStyleScope,
                  ruleKind,
                  check: stylePreview.check,
                });
                if (applied !== false) resetAfterApply();
              }}
            >
              {styleRuleText.trim() ? '문장 적용 및 규칙 저장' : '문장 적용'}
            </button>
            <button type="button" className="btn-xs" onClick={closeDrawer}>
              닫기
            </button>
          </div>
          {!stylePreview && (
            <p className="opinion-style-note">
              [미리보기]를 먼저 눌러 변경 후 문장을 확인해야 [문장 적용 및 규칙 저장]이 활성화됩니다.
            </p>
          )}
          {stylePreview && !stylePreview.check.ok && (
            <p className="opinion-style-note" style={{ color: 'var(--red)' }}>
              {stylePreview.check.violations?.[0] || '변경 후 문장이 안전성 검사를 통과하지 못해 적용할 수 없습니다.'}
            </p>
          )}
          {stylePreview && (
            <div className="opinion-style-diff">
              <div className="opinion-style-diff-col">
                <div className="opinion-style-diff-head">
                  <strong>변경 전</strong>
                  <span>
                    {stylePreview.check.metrics.beforeSentences}문장 · {stylePreview.check.metrics.beforeChars}자
                  </span>
                </div>
                <p>{stylePreview.beforeOpinion}</p>
              </div>
              <div className="opinion-style-diff-col">
                <div className="opinion-style-diff-head">
                  <strong>변경 후</strong>
                  <span>
                    {stylePreview.check.metrics.afterSentences}문장 · {stylePreview.check.metrics.afterChars}자
                  </span>
                </div>
                <p>{stylePreview.afterOpinion}</p>
              </div>
              <div
                role="status"
                className={`opinion-style-status ${stylePreview.check.ok ? 'ok' : 'err'}`}
              >
                {stylePreview.check.ok ? (
                  <>
                    사실·약물별 등급·불확실성 유지 확인됨
                    {stylePreview.check.warnings.length > 0 && (
                      <span> ({stylePreview.check.warnings.join(' · ')})</span>
                    )}
                    {stylePreview.error && <span> · {stylePreview.error}</span>}
                  </>
                ) : (
                  <>적용 차단: {stylePreview.check.violations.join(' / ')}</>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </>
  );
};
