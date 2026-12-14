import React from 'react';
import { CTCAE_MEDDRA_VERSION, CTCAE_VERSION_LABEL } from '../../../constants/ctcaeGuideline';
import { QUICK_RULE_CHIPS } from '../../../constants/kaers';
import type { AdrCase, PolicyMode, ReportConfig } from '../../../types/adr';
import {
  getActiveEvaluationProfile,
  getEvaluationSelectionValue,
  POLICY_MODE_LABELS,
  PROFILE_SELECT_PREFIX,
} from '../../../utils/reportConfig';
import { LONG_TEXT_RULE_MIN_CHARS } from '../../../utils/ruleSuggestion';
import { CtcaeGuidelinePanel } from '../../CtcaeGuidelinePanel';
import { isImeComposing, type EvaluationProfileDraft } from './settingsUtils';
import type { EvaluationSettingsState } from './useEvaluationSettingsState';
import { analyzeRuleApplicationPlan } from '../../../utils/ruleApplication';

const EVALUATION_TOOLS = [
  ['who', 'WHO-UMC'],
  ['kor', '한국형 알고리즘'],
  ['naranjo', '나란조 (Naranjo)'],
  ['ctcae', 'CTCAE / SAE'],
] as const;

const OPINION_PARTS = [
  ['clinical', '임상 경과'],
  ['concomDiff', '병용약·기저질환 감별'],
  ['literature', '허가사항·문헌 근거'],
  ['causality', '선택한 인과성 결과'],
  ['severity', '중증도 (CTCAE/SAE)'],
  ['rechallenge', '재투여·알레르기 라벨'],
] as const;

const POLICY_DESCRIPTIONS: Record<PolicyMode, string> = {
  clinical: '시간 관계, 중단 후 경과, 대체 원인을 바탕으로 WHO-UMC 등급을 판정합니다.',
  strict: '대체 원인이 불명확하거나 중단 후 호전이 늦으면 더 보수적으로 판정하고, EMR 주의 경고 등록을 검토하도록 안내합니다.',
};

const DESCRIPTION_STYLE: React.CSSProperties = {
  fontSize: 11.5,
  color: 'var(--ink-soft)',
  lineHeight: 1.5,
  margin: 0,
};

function CriteriaPreview({ text, emptyText, style }: { text: string; emptyText?: string; style?: React.CSSProperties }) {
  const clean = text.trim();
  if (!clean) return emptyText ? <p style={style}>{emptyText}</p> : null;
  const items = clean
    .split(/\n+/)
    .map((item) => item.replace(/^\s*(?:\d+[.)]\s+|[-*•]\s+)/, '').trim())
    .filter(Boolean);
  if (items.length <= 2) return <div style={style}>{clean}</div>;
  return (
    <details className="criteria-preview">
      <summary>판정 원칙 {items.length}개 보기</summary>
      <ol>
        {items.map((item, index) => <li key={`${index}-${item.slice(0, 12)}`}>{item}</li>)}
      </ol>
    </details>
  );
}

function DraftStyleRulesBox({
  draftStyleRules,
  onDeleteRule,
}: {
  draftStyleRules: string[];
  onDeleteRule: (index: number) => void;
}) {
  return (
    <div className="cfg-box" style={{ marginTop: 10 }}>
      <h4>표현 규칙</h4>
      <p style={{ ...DESCRIPTION_STYLE, marginBottom: 6 }}>
        검토의견의 문체·구성을 정합니다. 저장하면 이 평가 방식에 함께 저장됩니다.
      </p>
      {draftStyleRules.length === 0 ? (
        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>아직 저장된 표현 규칙이 없습니다.</div>
      ) : (
        <div role="list" aria-label="평가 방식 표현 규칙" style={{ display: 'grid', gap: 5 }}>
          {draftStyleRules.map((rule, index) => (
            <div key={`${index}-${rule.slice(0, 12)}`} role="listitem" className="custom-rule-row">
              <span className="custom-rule-text">{rule}</span>
              <button
                type="button"
                className="btn-xs"
                aria-label={`표현 규칙 삭제 ${index + 1}`}
                onClick={() => onDeleteRule(index)}
              >
                삭제
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LongTextRuleSection({ state }: { state: EvaluationSettingsState }) {
  if (!state.evaluationProfileDraft) return null;
  const charCount = state.longTextSource.trim().length;
  const tooShort = charCount > 0 && charCount < LONG_TEXT_RULE_MIN_CHARS;
  return (
    <section className="longtext-rule-section" aria-label="긴 글·예시에서 규칙 후보 뽑기">
      <h4>긴 글·예시에서 규칙 후보 뽑기</h4>
      <p style={{ ...DESCRIPTION_STYLE, marginBottom: 6 }}>
        과거 검토의견 모음, 약물안전센터 기준, 작성 가이드라인을 붙여넣으면 AI가 판정 원칙과 표현 규칙 후보를
        제안합니다. 후보를 골라 ‘선택한 후보 채우기’를 눌러야 폼에 들어가며, 저장 전에는 적용되지 않습니다.
      </p>
      <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
        긴 글 원문
        <textarea
          className="field-inp"
          aria-label="규칙 후보를 뽑을 긴 글"
          rows={6}
          placeholder="예: 과거 검토의견 여러 건, 약물안전센터 판정 기준, 검토의견 작성 가이드라인을 붙여넣으세요. (합성 예시: 중단 후 호전 여부가 확인되지 않으면 미상으로 표시하고, 마지막 문장은 ‘평가합니다.’로 끝냅니다.)"
          value={state.longTextSource}
          onChange={(e) => {
            state.setLongTextSource(e.target.value);
            state.setLongTextError('');
          }}
        />
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 11, color: 'var(--ink-soft)' }}>
        <span>
          {charCount.toLocaleString()}자 · 최소 {LONG_TEXT_RULE_MIN_CHARS}자 · 앱 자체 길이 상한 없음
        </span>
        {tooShort && <span style={{ color: 'var(--danger)' }}>최소 {LONG_TEXT_RULE_MIN_CHARS}자 이상 입력해 주세요.</span>}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn-primary-sm"
          disabled={state.longTextBusy || charCount < LONG_TEXT_RULE_MIN_CHARS}
          onClick={() => { void state.extractLongTextRules(); }}
        >
          {state.longTextBusy ? 'AI가 후보를 추출하는 중…' : 'AI로 규칙 후보 추출'}
        </button>
        {state.longTextBusy && (
          <button type="button" className="btn-xs" onClick={state.abortLongTextExtraction}>
            중단
          </button>
        )}
      </div>
      {state.longTextError && (
        <p role="alert" style={{ ...DESCRIPTION_STYLE, color: 'var(--danger)' }}>
          {state.longTextError}
        </p>
      )}
      {state.longTextExcluded.count > 0 && (
        <p role="status" style={{ ...DESCRIPTION_STYLE, color: 'var(--ink)' }}>
          안전 기준(등급 고정·개인정보·날짜 포함)으로 {state.longTextExcluded.count}건 제외됨
          {state.longTextExcluded.reasons.length > 0 ? ` · ${state.longTextExcluded.reasons.join(', ')}` : ''}
        </p>
      )}
      {(state.longTextCandidates.length > 0 || Boolean(state.longTextEnding)) && (
        <div role="group" aria-label="추출된 규칙 후보 목록" style={{ display: 'grid', gap: 6, marginTop: 8 }}>
          {state.longTextCandidates.map((candidate, index) => (
            <div key={candidate.id} className="longtext-rule-candidate">
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                  <input
                    type="checkbox"
                    checked={candidate.selected}
                    aria-label={`후보 선택 ${candidate.kind === 'criteria' ? '판정 원칙' : '표현 규칙'} ${index + 1}`}
                    onChange={(e) => state.updateLongTextCandidate(candidate.id, { selected: e.target.checked })}
                  />
                  <span className={`rule-kind-tag ${candidate.kind}`}>
                    {candidate.kind === 'criteria' ? '판정 원칙' : '표현 규칙'}
                  </span>
                </label>
                {candidate.rationale && (
                  <span style={{ fontSize: 11, color: 'var(--ink-soft)' }}>근거: {candidate.rationale}</span>
                )}
              </div>
              <textarea
                className="field-inp"
                rows={2}
                aria-label={`규칙 후보 내용 ${index + 1}`}
                value={candidate.rule}
                onChange={(e) => state.updateLongTextCandidate(candidate.id, { rule: e.target.value })}
              />
            </div>
          ))}
          {state.longTextEnding && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
              <input
                type="checkbox"
                aria-label="추천 문장 어미 반영"
                checked={state.longTextApplyEnding}
                onChange={(e) => state.setLongTextApplyEnding(e.target.checked)}
              />
              추천 문장 어미: {state.longTextEnding === 'concise' ? '간결 보고체' : '정중한 존댓말'}도 함께 반영
            </label>
          )}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" className="btn-primary-sm" onClick={state.applyLongTextCandidates}>
              선택한 후보 채우기
            </button>
            <button
              type="button"
              className="btn-xs"
              onClick={state.clearLongTextCandidates}
            >
              후보 지우기
            </button>
          </div>
          <p style={DESCRIPTION_STYLE}>
            기존 평가 기준이 있으면 덮어쓰지 않고 줄바꿈으로 추가합니다. 표현 규칙은 중복 없이 추가됩니다.
          </p>
        </div>
      )}
    </section>
  );
}

interface EvaluationSettingsPanelProps {
  state: EvaluationSettingsState;
  curCase?: AdrCase;
  policy: PolicyMode;
  onChangePolicy: (policy: PolicyMode) => void;
  onApplyEvaluationConfig?: (draft: EvaluationProfileDraft) => void;
  reportConfig: ReportConfig;
  setReportConfig: (next: ReportConfig) => void;
  onToast: (message: string) => void;
}

export const EvaluationSettingsPanel: React.FC<EvaluationSettingsPanelProps> = ({
  state,
  policy,
  onChangePolicy,
  reportConfig,
  setReportConfig,
  onToast,
}) => {
  const { evaluationProfiles } = state;
  const activeProfile = getActiveEvaluationProfile(evaluationProfiles, reportConfig.activeEvaluationProfileId);
  const isEditingProfile = Boolean(state.editingEvaluationProfileId && state.evaluationProfileDraft);
  const profileCriteria = state.evaluationProfileDraft?.criteria ?? '';
  const profileEvalTools = state.evaluationProfileDraft?.evalTools ?? reportConfig.evalTools;
  const profileOpinionParts = state.evaluationProfileDraft?.opinionParts ?? reportConfig.opinionParts;
  const profileEnding = state.evaluationProfileDraft?.ending ?? reportConfig.ending;
  const draftStyleRules = state.evaluationProfileDraft?.styleRules ?? [];

  const updateProfileCriteria = (criteria: string) => {
    state.setEvaluationProfileDraft((current) => (current ? { ...current, criteria } : current));
  };
  const updateProfileEvalTool = (key: keyof ReportConfig['evalTools'], checked: boolean) => {
    state.setEvaluationProfileDraft((current) =>
      current ? { ...current, evalTools: { ...current.evalTools, [key]: checked } } : current,
    );
  };
  const updateProfileOpinionPart = (key: keyof ReportConfig['opinionParts'], checked: boolean) => {
    state.setEvaluationProfileDraft((current) =>
      current ? { ...current, opinionParts: { ...current.opinionParts, [key]: checked } } : current,
    );
  };
  const updateProfileEnding = (ending: ReportConfig['ending']) => {
    state.setEvaluationProfileDraft((current) => (current ? { ...current, ending } : current));
  };
  const deleteDraftStyleRule = (index: number) => {
    state.setEvaluationProfileDraft((current) => {
      if (!current) return current;
      return { ...current, styleRules: (current.styleRules ?? []).filter((_, idx) => idx !== index) };
    });
  };

  return (
    <>
      <section className="card" aria-label="현재 적용 중인 기존 설정">
        <div className="card-head" style={{ flexWrap: 'wrap' }}>
          <strong className="card-title" style={{ whiteSpace: 'normal' }}>
            현재 적용 중인 기존 설정
          </strong>
          <div className="evaluation-card-badges">
            <span className="rule-badge-pill evaluation-badge-existing">기존 설정 · 현재 적용 중</span>
          </div>
        </div>
        <p style={{ ...DESCRIPTION_STYLE, marginBottom: 8 }}>
          기본 방식은 인과성 판정 기준을, 세부 구성은 리뷰에서 사용할 도구와 검토의견을 정합니다.
        </p>
        <div className="cfg-box" role="region" aria-label="규칙 적용 우선순위">
          <h4>규칙 적용 순서</h4>
          <p style={DESCRIPTION_STYLE}>
            임상 사실 보존 &gt; 안전성/규칙 엔진 &gt; 문서별 규칙 &gt; 공통 스타일 규칙
          </p>
          <p style={DESCRIPTION_STYLE}>
            스타일 규칙은 표현만 바꿀 수 있으며 약물·용량·날짜·검사값·인과성 등급·불확실성·안전성 판정을 변경할 수 없습니다.
          </p>
          {(() => {
            const plan = analyzeRuleApplicationPlan({ reportConfig, policy });
            return (
              <p style={DESCRIPTION_STYLE}>
                적용 {plan.applied.length}건 · 적용하지 못함 {plan.notApplied.length}건 · 충돌 {plan.conflicts.length}건
              </p>
            );
          })()}
        </div>
        <h4 style={{ color: 'var(--accent)', fontSize: 12, margin: '0 0 6px' }}>세부 구성</h4>
        <div className="cfg-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
          <div className="cfg-box">
            <h4>기본 방식</h4>
            <select
              aria-label="기본 방식"
              className="policy-select"
              value={getEvaluationSelectionValue(policy, evaluationProfiles, reportConfig.activeEvaluationProfileId)}
              onChange={(e) => {
                const value = e.target.value;
                if (value.startsWith(PROFILE_SELECT_PREFIX)) {
                  const selected = evaluationProfiles.find(
                    (profile) => profile.id === value.slice(PROFILE_SELECT_PREFIX.length),
                  );
                  if (selected) {
                    state.applyEvaluationProfile(selected);
                    onToast('평가 방식을 적용했습니다.');
                  }
                  return;
                }
                onChangePolicy(value as PolicyMode);
              }}
            >
              <option value="clinical">{POLICY_MODE_LABELS.clinical}</option>
              <option value="strict">{POLICY_MODE_LABELS.strict}</option>
              {evaluationProfiles.map((profile) => (
                <option key={profile.id} value={`${PROFILE_SELECT_PREFIX}${profile.id}`}>
                  {profile.name}
                </option>
              ))}
            </select>
            <div style={{ display: 'grid', gap: 3, marginTop: 4 }}>
              {activeProfile ? (
                <>
                  <strong style={{ fontSize: 11.5 }}>
                    {reportConfig.activeEvaluationProfileName?.trim() || activeProfile.name}
                  </strong>
                  <CriteriaPreview
                    text={(
                      reportConfig.activeEvaluationCriteria !== undefined
                        ? reportConfig.activeEvaluationCriteria
                        : (activeProfile.criteria || '')
                    ).trim()}
                    emptyText="직접 정의한 평가 기준과 구성으로 리뷰·검토의견을 작성합니다."
                    style={DESCRIPTION_STYLE}
                  />
                </>
              ) : (
                <>
                  <strong style={{ fontSize: 11.5 }}>{POLICY_MODE_LABELS[policy]}</strong>
                  <p style={DESCRIPTION_STYLE}>{POLICY_DESCRIPTIONS[policy]}</p>
                </>
              )}
            </div>
          </div>
          <div className="cfg-box">
            <h4>평가 도구</h4>
            {EVALUATION_TOOLS.map(([key, label]) => (
              <label key={key} className="cfg-opt">
                <input
                  type="checkbox"
                  aria-label={`평가 도구 ${label}`}
                  checked={reportConfig.evalTools[key]}
                  onChange={(e) => setReportConfig({
                    ...reportConfig,
                    evalTools: { ...reportConfig.evalTools, [key]: e.target.checked },
                  })}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <div className="cfg-box">
            <h4>검토의견 표현</h4>
            {OPINION_PARTS.map(([key, label]) => (
              <label key={key} className="cfg-opt">
                <input
                  type="checkbox"
                  aria-label={`검토의견 표현 ${label}`}
                  checked={reportConfig.opinionParts[key]}
                  onChange={(e) => setReportConfig({
                    ...reportConfig,
                    opinionParts: { ...reportConfig.opinionParts, [key]: e.target.checked },
                  })}
                />
                <span>{label}</span>
              </label>
            ))}
            <label style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 11.5 }}>
              문장 어미
              <select
                aria-label="검토의견 문장 어미"
                className="policy-select"
                value={reportConfig.ending}
                onChange={(e) => setReportConfig({ ...reportConfig, ending: e.target.value as ReportConfig['ending'] })}
              >
                <option value="concise">간결 보고체</option>
                <option value="polite">정중한 존댓말</option>
              </select>
            </label>
          </div>
        </div>
      </section>

      <section className="card" aria-label="새 평가 방식 만들기">
        <div className="card-head">
          <strong className="card-title" style={{ whiteSpace: 'normal' }}>
            새 평가 방식 만들기
          </strong>
          <span className="rule-badge-pill">새로 만들기</span>
        </div>
        <p style={{ ...DESCRIPTION_STYLE, marginBottom: 8 }}>
          표준 보고나 엄격 규제에 매이지 않고 나만의 평가 기준·판정 원칙, 평가 도구, 검토의견 구성을 직접 만들어 저장합니다.
        </p>
        <button
          ref={state.saveEvaluationProfileButtonRef}
          type="button"
          className="btn-primary-sm"
          onClick={state.openNewProfileForm}
        >
          새 방식 만들기
        </button>
        {state.showEvaluationProfileForm && state.evaluationProfileDraft && (
          <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
              새 방식 이름
              <input
                ref={state.evaluationProfileNameInputRef}
                className="field-inp"
                aria-label="새 방식 이름"
                placeholder="예: 외래 표준 검토"
                value={state.evaluationProfileName}
                onChange={(e) => state.setEvaluationProfileName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isImeComposing(e)) {
                    e.preventDefault();
                    state.saveEvaluationProfile();
                  }
                }}
              />
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
              평가 기준 · 판정 원칙
              <textarea
                className="field-inp"
                aria-label="새 방식 평가 기준"
                rows={3}
                placeholder="예: 병용약이 2종 이상이면 약물별 감별 근거를 구분하고, 첫 투여 주입관련반응은 전처치 권고를 우선 서술합니다."
                value={profileCriteria}
                onChange={(e) => updateProfileCriteria(e.target.value)}
              />
            </label>
            <h4 style={{ color: 'var(--accent)', fontSize: 12, margin: 0 }}>세부 구성</h4>
            <div className="cfg-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
              <div className="cfg-box">
                <h4>평가 도구</h4>
                {EVALUATION_TOOLS.map(([key, label]) => (
                  <label key={key} className="cfg-opt">
                    <input
                      type="checkbox"
                      aria-label={`평가 도구 ${label}`}
                      checked={profileEvalTools[key]}
                      onChange={(e) => updateProfileEvalTool(key, e.target.checked)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <div className="cfg-box">
                <h4>검토의견 표현</h4>
                {OPINION_PARTS.map(([key, label]) => (
                  <label key={key} className="cfg-opt">
                    <input
                      type="checkbox"
                      aria-label={`검토의견 표현 ${label}`}
                      checked={profileOpinionParts[key]}
                      onChange={(e) => updateProfileOpinionPart(key, e.target.checked)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <div className="cfg-box">
                <h4>문장 어미</h4>
                <select
                  aria-label="검토의견 문장 어미"
                  className="policy-select"
                  value={profileEnding}
                  onChange={(e) => updateProfileEnding(e.target.value as ReportConfig['ending'])}
                >
                  <option value="concise">간결 보고체</option>
                  <option value="polite">정중한 존댓말</option>
                </select>
              </div>
            </div>
            <DraftStyleRulesBox draftStyleRules={draftStyleRules} onDeleteRule={deleteDraftStyleRule} />
            <LongTextRuleSection state={state} />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn-primary-sm"
                disabled={!state.evaluationProfileName.trim()}
                onClick={() => state.saveEvaluationProfile(false)}
              >
                저장
              </button>
              <button type="button" className="btn-xs" onClick={state.cancelNewProfile}>취소</button>
            </div>
          </div>
        )}
      </section>

      <div className="evaluation-profile-saved-group">
        <section className="card evaluation-profile-saved-card" aria-label="저장된 기존 방식">
          <div className="card-head">
            <strong className="card-title" style={{ whiteSpace: 'normal' }}>
              저장된 기존 방식
            </strong>
            <span className="rule-badge-pill evaluation-badge-existing">기존 저장 방식</span>
          </div>
          <p style={{ ...DESCRIPTION_STYLE, marginBottom: 8 }}>
            직접 만든 평가 방식이 여기에 저장되며, 상단과 리뷰 패널의 평가 방식 목록에서도 바로 선택할 수 있습니다.
          </p>
          <div role="list" aria-label="저장된 평가 방식" style={{ display: 'grid', gap: 6 }}>
            {evaluationProfiles.length === 0 && (
              <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>아직 저장된 평가 방식이 없습니다.</div>
            )}
            {evaluationProfiles.map((profile) => {
              const selectedTools = EVALUATION_TOOLS.filter(([key]) => profile.evalTools[key]).map(([, label]) => label);
              const selectedOpinions = OPINION_PARTS.filter(([key]) => profile.opinionParts[key]).map(([, label]) => label);
              const isActive = reportConfig.activeEvaluationProfileId === profile.id;
              const appliedCriteria = (
                reportConfig.activeEvaluationCriteria !== undefined
                  ? reportConfig.activeEvaluationCriteria
                  : (profile.criteria || '')
              ).trim();
              const hasUnappliedChanges =
                isActive &&
                (policy !== profile.policy ||
                  reportConfig.ending !== profile.ending ||
                  appliedCriteria !== (profile.criteria || '').trim() ||
                  JSON.stringify(reportConfig.evalTools) !== JSON.stringify(profile.evalTools) ||
                  JSON.stringify(reportConfig.opinionParts) !== JSON.stringify(profile.opinionParts));
              return (
                <div
                  key={profile.id}
                  role="listitem"
                  aria-label={`저장된 평가 방식 ${profile.name}`}
                  style={{ display: 'grid', gap: 6, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface-sub)' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <strong>{profile.name}</strong>
                    <div className="evaluation-card-badges">
                      <span className="rule-badge-pill evaluation-badge-existing">기존</span>
                      <span className="lit-role-tag">사용자 정의</span>
                      {isActive && <span className="rule-badge-pill">적용 중</span>}
                      {hasUnappliedChanges && <span className="lit-role-tag">수정됨 · 미적용</span>}
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>
                    {profile.criteria?.trim() && (
                      <>
                        기준: <CriteriaPreview text={profile.criteria || ''} />
                      </>
                    )}
                    {profile.styleRules && profile.styleRules.length > 0 && (
                      <>
                        표현 규칙: {profile.styleRules.join(' · ')}<br />
                      </>
                    )}
                    도구: {selectedTools.join(' · ') || '없음'}<br />
                    검토의견: {selectedOpinions.join(' · ') || '없음'} · {profile.ending === 'polite' ? '정중한 존댓말' : '간결 보고체'}
                  </div>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-xs primary"
                      aria-label={`평가 방식 적용 ${profile.name}`}
                      onClick={() => {
                        state.applyEvaluationProfile(profile);
                        state.cancelProfileEdit();
                        state.setShowEvaluationProfileForm(false);
                        onToast('평가 방식을 적용했습니다.');
                      }}
                    >
                      적용
                    </button>
                    <button
                      ref={(element) => {
                        if (element) state.evaluationProfileEditButtonRefs.current.set(profile.id, element);
                        else state.evaluationProfileEditButtonRefs.current.delete(profile.id);
                      }}
                      type="button"
                      className="btn-xs"
                      aria-label={`평가 방식 편집 ${profile.name}`}
                      onClick={() => state.openEditProfileForm(profile)}
                    >
                      편집
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      aria-label={`평가 방식 삭제 ${profile.name}`}
                      onClick={() => state.deleteEvaluationProfile(profile.id)}
                    >
                      삭제
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {isEditingProfile && state.evaluationProfileDraft && (
          <section className="card evaluation-profile-edit" aria-label="기존 방식 수정">
            <div className="card-head">
              <strong className="card-title">기존 방식 수정</strong>
              <span className="rule-badge-pill">기존 방식 수정</span>
            </div>
            <p role="status" style={{ ...DESCRIPTION_STYLE, marginBottom: 8, color: 'var(--ink)' }}>
              ‘저장만’은 저장된 방식만 고치고 현재 적용 중인 설정과 문서를 유지하며, ‘저장 후 적용’은 저장과 동시에 현재 설정에 반영합니다.
            </p>
            <label style={{ display: 'grid', gap: 4, fontSize: 11.5, marginBottom: 10 }}>
              평가 기준 · 판정 원칙
              <textarea
                className="field-inp"
                aria-label="수정할 평가 기준"
                rows={3}
                value={profileCriteria}
                onChange={(e) => updateProfileCriteria(e.target.value)}
              />
            </label>
            <h4 style={{ color: 'var(--accent)', fontSize: 12, margin: '0 0 6px' }}>수정할 세부 구성</h4>
            <div className="cfg-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
              <div className="cfg-box">
                <h4>평가 도구</h4>
                {EVALUATION_TOOLS.map(([key, label]) => (
                  <label key={key} className="cfg-opt">
                    <input
                      type="checkbox"
                      aria-label={`평가 도구 ${label}`}
                      checked={profileEvalTools[key]}
                      onChange={(e) => updateProfileEvalTool(key, e.target.checked)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <div className="cfg-box">
                <h4>검토의견 표현</h4>
                {OPINION_PARTS.map(([key, label]) => (
                  <label key={key} className="cfg-opt">
                    <input
                      type="checkbox"
                      aria-label={`검토의견 표현 ${label}`}
                      checked={profileOpinionParts[key]}
                      onChange={(e) => updateProfileOpinionPart(key, e.target.checked)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
                <label style={{ display: 'grid', gap: 4, marginTop: 8, fontSize: 11.5 }}>
                  문장 어미
                  <select
                    aria-label="검토의견 문장 어미"
                    className="policy-select"
                    value={profileEnding}
                    onChange={(e) => updateProfileEnding(e.target.value as ReportConfig['ending'])}
                  >
                    <option value="concise">간결 보고체</option>
                    <option value="polite">정중한 존댓말</option>
                  </select>
                </label>
              </div>
            </div>
            <DraftStyleRulesBox draftStyleRules={draftStyleRules} onDeleteRule={deleteDraftStyleRule} />
            <LongTextRuleSection state={state} />
            <div className="cfg-box" style={{ marginTop: 10 }}>
              <label style={{ display: 'grid', gap: 4, fontSize: 11.5 }}>
                평가 방식 이름
                <input
                  ref={state.evaluationProfileNameInputRef}
                  className="field-inp"
                  aria-label="평가 방식 이름"
                  value={state.evaluationProfileName}
                  onChange={(e) => state.setEvaluationProfileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isImeComposing(e)) {
                      e.preventDefault();
                      state.saveEvaluationProfile(false);
                    }
                  }}
                />
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-primary-sm"
                  disabled={!state.evaluationProfileName.trim()}
                  onClick={() => state.saveEvaluationProfile(true)}
                >
                  저장 후 적용
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!state.evaluationProfileName.trim()}
                  onClick={() => state.saveEvaluationProfile(false)}
                >
                  저장만
                </button>
                <button type="button" className="btn-xs" onClick={state.cancelProfileEdit}>취소</button>
              </div>
            </div>
          </section>
        )}
      </div>

      <div className="cfg-grid">
        <div className="cfg-box">
          <h4>공통 표시 항목</h4>
          <p style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.5, margin: '0 0 4px' }}>
            평가 방식과 상관없이 현재 보고서에 적용됩니다.
          </p>
          {(
            [
              ['patient', '1. 환자 정보'],
              ['adr', '2. 이상반응 (KAERS 표)'],
              ['detail', '3. 상세내용'],
              ['opinion', '4. 검토의견'],
              ['suspect', '5. 의심의약품 (KAERS 표)'],
              ['concom', '6. 병용의약품 (KAERS 표)'],
              ['refs', '7. 참고 문헌'],
            ] as const
          ).map(([k, lbl]) => (
            <label key={k} className="cfg-opt">
              <input
                type="checkbox"
                checked={reportConfig.sections[k]}
                onChange={(e) => setReportConfig({
                  ...reportConfig,
                  sections: { ...reportConfig.sections, [k]: e.target.checked },
                })}
              />
              <span>{lbl}</span>
            </label>
          ))}
          <label className="cfg-opt">
            <input
              type="checkbox"
              checked={reportConfig.showRegNo}
              onChange={(e) => setReportConfig({ ...reportConfig, showRegNo: e.target.checked })}
            />
            <span>등록번호 표시</span>
          </label>
        </div>
      </div>

      <div className="cfg-box" style={{ background: 'var(--accent-soft)' }}>
        <h4>공통 작성 규칙</h4>
        <p style={{ fontSize: 11.5, color: 'var(--ink-soft)', lineHeight: 1.5, margin: '0 0 6px' }}>
          평가 방식과 상관없이 모든 보고서에 적용됩니다.
        </p>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            className="field-inp"
            placeholder="예: 검토의견에 WHO-UMC로 평가하되 'WHO-UMC' 단어는 언급하지 마라"
            value={state.ruleInput}
            onChange={(e) => state.setRuleInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeComposing(e)) {
                e.preventDefault();
                state.addCustomRule(state.ruleInput);
              }
            }}
          />
          <button type="button" className="btn-primary-sm" onClick={() => state.addCustomRule(state.ruleInput)}>
            + 규칙 추가
          </button>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {QUICK_RULE_CHIPS.map((q) => (
            <button key={q} type="button" className="custom-rule-chip" onClick={() => state.addCustomRule(q)}>
              + {q}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          {reportConfig.customRules.map((r) => (
            <div key={r.id} className="custom-rule-row">
              <input
                type="checkbox"
                checked={r.enabled}
                onChange={(e) =>
                  setReportConfig({
                    ...reportConfig,
                    customRules: reportConfig.customRules.map((x) =>
                      (x.id === r.id ? { ...x, enabled: e.target.checked } : x),
                    ),
                  })
                }
              />
              {state.editingRuleId === r.id ? (
                <>
                  <input
                    ref={state.ruleEditInputRef}
                    className="field-inp custom-rule-text"
                    aria-label="작성 규칙 수정"
                    value={state.editingRuleText}
                    onChange={(e) => state.setEditingRuleText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-xs primary"
                    aria-label="규칙 수정 저장"
                    disabled={!state.editingRuleText.trim()}
                    onClick={() => {
                      setReportConfig({
                        ...reportConfig,
                        customRules: reportConfig.customRules.map((item) =>
                          (item.id === r.id ? { ...item, text: state.editingRuleText.trim() } : item),
                        ),
                      });
                      state.setEditingRuleId(null);
                      state.setEditingRuleText('');
                      onToast('작성 규칙을 수정했습니다.');
                    }}
                  >
                    저장
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    aria-label="규칙 수정 취소"
                    onClick={() => {
                      state.setEditingRuleId(null);
                      state.setEditingRuleText('');
                    }}
                  >
                    취소
                  </button>
                </>
              ) : (
                <>
                  <span className="custom-rule-text">{r.text}</span>
                  <button
                    ref={(element) => { state.ruleEditButtonRefs.current.set(r.id, element); }}
                    type="button"
                    className="btn-xs"
                    aria-label={`${r.text} 수정`}
                    onClick={() => {
                      state.ruleEditReturnFocusRef.current = r.id;
                      state.setEditingRuleId(r.id);
                      state.setEditingRuleText(r.text);
                    }}
                  >
                    수정
                  </button>
                </>
              )}
              <span className={`lit-role-tag ${r.enabled ? '' : 'concom'}`}>{r.enabled ? '적용중' : '대기'}</span>
              <button
                type="button"
                className="tbl-del-btn"
                onClick={() =>
                  setReportConfig({
                    ...reportConfig,
                    customRules: reportConfig.customRules.filter((x) => x.id !== r.id),
                  })
                }
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>

      <section className="card" aria-label="CTCAE v6.0 가이드라인" style={{ marginTop: 12 }}>
        <div className="card-head">
          <strong className="card-title">중증도 · 법정 중대성 가이드라인 ({CTCAE_VERSION_LABEL})</strong>
          <span className="rule-badge-pill">{CTCAE_MEDDRA_VERSION}</span>
        </div>
        <CtcaeGuidelinePanel />
      </section>
    </>
  );
};
