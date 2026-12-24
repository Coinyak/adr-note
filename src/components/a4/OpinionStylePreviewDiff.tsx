import type { OpinionStylePreviewResult } from '../../utils/opinionStyle';

/** 문장 다듬기의 변경 전·후 문장과 불변성 확인 결과. */
export function OpinionStylePreviewDiff({ preview }: { preview: OpinionStylePreviewResult }) {
  return (
    <div className="opinion-style-diff">
      <div className="opinion-style-diff-col">
        <div className="opinion-style-diff-head">
          <strong>변경 전</strong>
          <span>
            {preview.check.metrics.beforeSentences}문장 · {preview.check.metrics.beforeChars}자
          </span>
        </div>
        <p>{preview.beforeOpinion}</p>
      </div>
      <div className="opinion-style-diff-col">
        <div className="opinion-style-diff-head">
          <strong>변경 후</strong>
          <span>
            {preview.check.metrics.afterSentences}문장 · {preview.check.metrics.afterChars}자
          </span>
        </div>
        <p>{preview.afterOpinion}</p>
      </div>
      <div
        role="status"
        className={`opinion-style-status ${preview.check.ok ? 'ok' : 'err'}`}
      >
        {preview.check.ok ? (
          <>
            사실·약물별 등급·불확실성 유지 확인됨
            {preview.check.warnings.length > 0 && (
              <span> ({preview.check.warnings.join(' · ')})</span>
            )}
            {preview.error && <span> · {preview.error}</span>}
          </>
        ) : (
          <>적용 차단: {preview.check.violations.join(' / ')}</>
        )}
      </div>
    </div>
  );
}
