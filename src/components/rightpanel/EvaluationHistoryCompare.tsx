import React from 'react';
import type { AdrCase, EvaluationHistoryEntry } from '../../types/adr';
import { shortWhoLabel } from '../../domain/evalChecklist';

function latestHistory(curCase: AdrCase): EvaluationHistoryEntry | undefined {
  return curCase.evaluationHistory?.[curCase.evaluationHistory.length - 1];
}

function pairKey(drug: string, term: string): string {
  return `${drug.trim()}::${term.trim()}`;
}

function currentPairs(curCase: AdrCase) {
  const pairs = curCase.evalSummary.pairEvals || [];
  return pairs.map((pair, index) => ({
    key: pairKey(pair.drug, pair.term),
    term: pair.term,
    drug: pair.drug,
    who: shortWhoLabel(pair.who),
    sae: pair.sae,
    ctcae: pair.ctcae || (index === 0 ? curCase.evalSummary.ctcae : ''),
  }));
}

function modelLabel(model: { provider: string; model: string } | undefined): string {
  if (!model) return '기록 없음';
  return [model.provider, model.model].filter(Boolean).join(' · ') || '기록 없음';
}

function ruleLabel(entry: EvaluationHistoryEntry | undefined): string {
  if (!entry) return '기록 없음';
  return [
    entry.ruleSet.profileName || entry.ruleSet.profileId || '평가 방식 없음',
    `공통 ${entry.ruleSet.commonRuleIds.length}건`,
    `문서 ${entry.ruleSet.caseRules.length}건`,
    `방식 ${entry.ruleSet.profileRuleIds.length}건`,
  ].join(' · ');
}

function severityGrade(value: string | undefined): string {
  const text = (value || '').trim();
  const match = text.match(/(?:CTCAE\s*)?(G[1-5])/i);
  return match ? match[1].toUpperCase() : text || 'G 미상';
}

function changed(before: string, after: string): boolean {
  return severityGrade(before) !== severityGrade(after);
}

function gradeText(curCase: AdrCase): string {
  const value = curCase.evalSummary.ctcae || curCase.evalSummary.pairEvals?.[0]?.ctcae || '';
  const match = value.match(/(CTCAE\s*)?(G[1-5])/i);
  if (!match) return value || 'G 미상';
  const grade = match[2].toUpperCase();
  return /^CTCAE/i.test(value) ? `CTCAE ${grade}` : grade;
}

export const EvaluationHistoryCompare: React.FC<{ curCase: AdrCase }> = ({ curCase }) => {
  const latest = latestHistory(curCase);
  const previous = curCase.evaluationHistory?.[curCase.evaluationHistory.length - 2];
  // The document's evalSummary is the source of truth for "current". The latest
  // stored history entry can lag behind a profile/policy recalculation.
  const currentPairsForHistory = currentPairs(curCase);
  const previousPairs = previous?.pairs ?? [];
  const allKeys = Array.from(new Set([
    ...previousPairs.map((pair) => pair.key),
    ...currentPairsForHistory.map((pair) => pair.key),
  ]));
  const currentModelText = latest
    ? modelLabel(latest.model)
    : curCase.lastReviewModel
      ? modelLabel(curCase.lastReviewModel)
      : '현재 리뷰 모델 기록 없음';
  const currentSeverity = gradeText(curCase);
  const currentOpinion = curCase.opinion;
  const currentRuleText = latest ? ruleLabel(latest) : curCase.reviewRuleSetLabel || '현재 적용 규칙';

  return (
    <section className="card evaluation-history-card" role="region" aria-label="평가 이력 비교">
      <div className="card-head" style={{ flexWrap: 'wrap' }}>
        <div className="card-title"><span className="dot-ind amber" />평가 이력 비교</div>
        <span className="rule-badge-pill">{previous ? '직전 평가 대비' : latest ? '첫 평가 기록' : '비교할 이력 없음'}</span>
      </div>
      {!previous ? (
        <p style={{ margin: 0, fontSize: 11.5, color: 'var(--ink-muted)' }}>
          {latest
            ? `최근 저장 평가: ${modelLabel(latest.model)} · ${currentSeverity || 'G 미상'} · ${ruleLabel(latest)}. 모델이나 규칙을 바꿔 재평가하면 직전 결과와 나란히 비교합니다.`
            : '모델이나 규칙을 바꿔 재평가하면 직전 결과와 현재 결과를 나란히 표시합니다.'}
        </p>
      ) : (
        <>
          <div className="evaluation-history-meta">
            <div><span>직전 모델</span><strong>{modelLabel(previous.model)}</strong></div>
            <div><span>현재 모델</span><strong>{currentModelText}</strong></div>
            <div><span>직전 규칙</span><strong>{ruleLabel(previous)}</strong></div>
            <div><span>현재 규칙</span><strong>{currentRuleText}</strong></div>
          </div>

          <div className="evaluation-history-pairs">
            {allKeys.length === 0 ? (
              <div className="evaluation-history-empty">비교할 쌍별 평가가 없습니다.</div>
            ) : allKeys.map((key) => {
              const before = previousPairs.find((pair) => pair.key === key);
              const after = currentPairsForHistory.find((pair) => pair.key === key);
              return (
                <div
                  key={key}
                  className="evaluation-history-pair"
                  data-testid={`evaluation-history-pair-${encodeURIComponent(key)}`}
                >
                  <div className="evaluation-history-pair-title">
                    {after?.drug || before?.drug || '(약물)'} — {after?.term || before?.term || '(이상반응)'}
                  </div>
                  <div className={`evaluation-history-values ${changed(before?.who || '', after?.who || '') ? 'is-changed' : ''}`}>
                    {`${before?.who || '없음'} → ${after?.who || '없음'}`}
                  </div>
                  <div className={`evaluation-history-values ${changed(before?.sae || '', after?.sae || '') ? 'is-changed' : ''}`}>
                    {`${before?.sae || '없음'} → ${after?.sae || '없음'}`}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="evaluation-history-severity">
            <span className={changed(previous.severity, currentSeverity) ? 'is-changed' : ''}>
              {`${previous.severity || 'G 미상'} → ${currentSeverity}`}
            </span>
          </div>
          <div className="evaluation-history-opinions">
            <div><span>직전 검토의견</span><p>{previous.opinion || '(없음)'}</p></div>
            <div><span>현재 검토의견</span><p>{currentOpinion || '(없음)'}</p></div>
          </div>
        </>
      )}
    </section>
  );
};
