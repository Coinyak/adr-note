import type { AdrCase } from '../../types/adr';

export function CheckpointSection({
  checkpoints,
  onRestoreCheckpoint,
}: {
  checkpoints: NonNullable<AdrCase['checkpoints']>;
  onRestoreCheckpoint?: (checkpointId: string) => void;
}) {
  if (checkpoints.length === 0) return null;
  return (
              <section className="card checkpoint-card phase4-review-card" role="region" aria-label="수정 전 복원 지점">
                <div className="card-head">
                  <div className="card-title"><span className="dot-ind blue" />수정 전 복원 지점</div>
                  <span className="rule-badge-pill">{checkpoints.length}개</span>
                </div>
                <div className="checkpoint-list">
                  {checkpoints.map((checkpoint) => (
                    <div className="checkpoint-row" key={checkpoint.id}>
                      <div>
                        <strong>{checkpoint.label}</strong>
                        <span>{new Date(checkpoint.createdAt).toLocaleString('ko-KR')}{checkpoint.restoredAt ? ' · 복원됨' : ''}</span>
                      </div>
                      <button
                        type="button"
                        className="btn-xs"
                        disabled={!onRestoreCheckpoint}
                        onClick={() => onRestoreCheckpoint?.(checkpoint.id)}
                        aria-label={`복원 지점 ${checkpoint.label}로 되돌리기`}
                      >
                        되돌리기
                      </button>
                    </div>
                  ))}
                </div>
              </section>
  );
}
