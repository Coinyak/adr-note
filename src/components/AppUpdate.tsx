
import { useCallback, useEffect, useState } from 'react';
import { APP_FALLBACK_VERSION, checkAppUpdateSafe, installAppUpdateSafe, saveUpdateTokenSafe, type AppUpdateInfo, type AppUpdateStatus } from '../services/tauri/settings';

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function UpdateSettings({ onAvailable }: { onAvailable: (update: AppUpdateInfo) => void }) {
  const [status, setStatus] = useState<AppUpdateStatus | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const refresh = useCallback(async (showResult = false) => {
    const result = await checkAppUpdateSafe();
    setStatus(result);
    if (result.error) setMessage(result.error);
    else if (result.available) { setMessage(''); onAvailable(result.available); }
    else if (showResult) setMessage(result.configured && result.tokenSaved ? '최신 버전입니다.' : '업데이트 연결 설정을 확인해 주세요.');
  }, [onAvailable]);
  useEffect(() => { void refresh().catch((e) => setMessage(errorMessage(e))); }, [refresh]);
  const save = async (value: string) => {
    setBusy(true); setMessage('');
    try {
      await saveUpdateTokenSafe(value);
      setToken('');
      setMessage(value ? 'GitHub 업데이트 연결을 저장했습니다.' : '업데이트 연결을 해제했습니다.');
      await refresh();
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const currentVersion = status?.currentVersion || APP_FALLBACK_VERSION;
  const versionSummary = (
    <div className="settings-version-box" data-testid="update-version-info">
      <div className="settings-version-row">
        <span>현재 버전</span>
        <strong>ADR Note v{currentVersion}</strong>
      </div>
      <div className="settings-version-row">
        <span>마지막 업데이트</span>
        <span>{status?.installedAt || '설치 버전에서 설치 일시 확인 가능'}</span>
      </div>
    </div>
  );
  if (status && !status.supported) {
    return (
      <section>
        <h3>Windows 업데이트</h3>
        <p>업데이트 확인은 Windows 설치 버전에서 사용할 수 있습니다.</p>
        {versionSummary}
      </section>
    );
  }
  return <section>
    <h3>Windows 업데이트</h3>
    <p>비공개 저장소의 새 버전을 확인합니다. 설치 전에 확인을 요청하며, Windows의 안전한 저장소에 토큰을 보관합니다.</p>
    {status && !status.configured && <p role="status">이 앱 빌드에 업데이트 검증 키가 설정되지 않았습니다. 업데이트 기능이 포함된 Windows 설치본이 필요합니다.</p>}
    <p>GitHub에서 이 저장소에 대한 Contents 읽기 권한만 있는 개인 액세스 토큰을 발급해 입력하세요.</p>
    <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">GitHub 토큰 발급 ↗</a>
    <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
      <input type="password" autoComplete="off" aria-label="GitHub 업데이트 토큰" placeholder="GitHub 읽기 전용 토큰" value={token} onChange={(e) => setToken(e.target.value)} />
      <button type="button" className="btn-primary" disabled={busy || !token.trim()} onClick={() => void save(token)}>연결</button>
      <button type="button" disabled={busy || !status?.tokenSaved} onClick={() => void save('')}>연결 해제</button>
      <button type="button" disabled={busy || !status?.tokenSaved || !status.configured} onClick={() => { setBusy(true); setMessage(''); void refresh(true).catch((e) => setMessage(errorMessage(e))).finally(() => setBusy(false)); }}>업데이트 확인</button>
    </div>
    <p>{status?.tokenSaved ? 'GitHub 연결됨' : 'GitHub 미연결'}</p>
    {message && <p role="status">{message}</p>}
    {versionSummary}
  </section>;
}

export function UpdatePrompt({ update, ready, loadError, workInProgress, onClose, onRetry, retrying = false, beforeInstall }: { update: AppUpdateInfo; ready: boolean; loadError?: string | null; workInProgress: boolean; onClose: () => void; onRetry?: () => void; retrying?: boolean; beforeInstall: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const install = async () => {
    setBusy(true); setError('');
    try { await beforeInstall(); await installAppUpdateSafe(update.version); }
    catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return <div className="modal-backdrop open" style={{ zIndex: 10000 }}>
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="update-title" style={{ maxWidth: 520, padding: 24 }}>
      <h3 id="update-title">업데이트가 있습니다</h3>
      <p>ADR Note {update.version} 버전으로 업데이트하시겠습니까?</p>
      {update.notes && <p style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto' }}>{update.notes}</p>}
      <p>업데이트 전에 문서와 설정을 저장합니다. 설치 중 앱이 종료될 수 있습니다.</p>
      {!ready && <p>기존 문서와 설정을 불러온 뒤 업데이트할 수 있습니다. 불러오지 못했다면 다시 불러와 주세요.</p>}
      {loadError && <p role="alert" className="update-retry-guidance">{loadError}</p>}
      {workInProgress && <p>진행 중인 AI 작업이 끝나거나 중단된 후 업데이트할 수 있습니다.</p>}
      {error && <p role="alert">업데이트 실패: {error}</p>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {!ready && onRetry && <button type="button" disabled={busy || retrying} onClick={onRetry}>{retrying ? '다시 불러오는 중…' : '문서·설정 다시 불러오기'}</button>}
        <button type="button" disabled={busy} onClick={onClose}>나중에</button>
        <button type="button" className="btn-primary" disabled={busy || !ready || workInProgress} onClick={() => void install()}>{busy ? '설치 중…' : '업데이트'}</button>
      </div>
    </div>
  </div>;
}
