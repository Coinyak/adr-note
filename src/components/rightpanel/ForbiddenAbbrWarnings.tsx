export function ForbiddenAbbrWarnings({
  warnings,
  onApplySafeAbbr,
}: {
  warnings: Array<{ orig: string; safe: string; reason: string }>;
  onApplySafeAbbr: (orig: string, safe: string) => void;
}) {
  return (
    <>
            {warnings.map((w) => (
              <div key={w.orig} className="fix-card" style={{ borderColor: 'var(--red)', background: 'var(--red-bg)' }}>
                <div className="fix-head">
                  <div className="fix-title"><span className="dot-ind red" /><span>오류 유발 금지약어 경고 (KOPS·ISMP)</span></div>
                </div>
                <div className="fix-orig" style={{ color: 'var(--ink)' }}>감지된 표기: <b>"{w.orig}"</b></div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{w.reason}</div>
                <button type="button" className="btn-xs primary" onClick={() => onApplySafeAbbr(w.orig, w.safe)}>
                  안전 표기 "{w.safe}"(으)로 치환
                </button>
              </div>
            ))}
    </>
  );
}
