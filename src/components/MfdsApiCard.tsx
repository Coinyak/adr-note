import { useEffect, useRef, useState } from 'react';
import { MFDS_APPLY_PURPOSE, MFDS_SERVICES } from '../domain/mfdsServices';
import type { MfdsApiCheckItem } from '../services/tauri/settings';
import type { MedicalApiKeyField, MedicalApiSettingsProps } from './MedicalApiSettings';

type MfdsApiCardProps = Pick<MedicalApiSettingsProps, 'saveKey' | 'removeKey' | 'refreshStatus' | 'onCheckMfdsApis'> & { dataGoKr: MedicalApiKeyField };

const KEY_NAME = 'data_go_kr_api_key';
const CHECK_FAILED = '식약처 API 연결 확인 중 오류가 발생했습니다.';

/** 식약처 서비스마다 무엇을 얻는지, 지금 되는지, 안 되면 어디서 신청하는지를 한 줄에 보여 준다. */
export function MfdsApiCard({ dataGoKr, saveKey, removeKey, refreshStatus, onCheckMfdsApis }: MfdsApiCardProps) {
  const [checks, setChecks] = useState<MfdsApiCheckItem[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const requestRef = useRef(0);
  const { connected } = dataGoKr;

  const forgetChecks = () => {
    requestRef.current += 1;
    setChecking(false);
    setChecks(null);
  };
  const check = async () => {
    if (!onCheckMfdsApis) return;
    const request = ++requestRef.current;
    setChecking(true);
    const results = await onCheckMfdsApis()
      .catch(() => MFDS_SERVICES.map(({ id, label }) => ({ id, label, service: '', ok: false, status: '점검 실패', detail: CHECK_FAILED })));
    if (request !== requestRef.current) return;
    setChecks(results);
    setChecking(false);
  };
  const checkRef = useRef(check);
  checkRef.current = check;

  // 키가 있으면 화면을 열거나 키를 저장했을 때 바로 확인한다. 화면을 떠나면 늦게 온 결과를 버린다.
  useEffect(() => {
    if (connected) void checkRef.current();
    else forgetChecks();
    return () => { requestRef.current += 1; };
  }, [connected]);

  const rows = MFDS_SERVICES.map((service) => {
    const result = checks?.find(({ id }) => id === service.id);
    const idle = !connected ? '키 필요' : checking ? '확인 중…' : '미확인';
    // 회선이나 호출 한도 문제는 신청해도 풀리지 않으므로 신청 단추를 보이지 않는다.
    const needsApply = !connected || Boolean(result && !result.ok && result.status.startsWith('미신청'));
    return { ...service, needsApply, ok: result?.ok ?? false, status: result ? (result.ok ? '사용 중' : result.status) : idle, detail: result?.detail ?? '' };
  });
  const working = rows.filter(({ ok }) => ok).length;
  const allWorking = working === rows.length;
  const summary = !connected ? '키 미입력' : checks ? `${rows.length}개 중 ${working}개 사용 중` : checking ? '확인 중…' : '키 저장됨';

  const copyPurpose = async () => {
    await navigator.clipboard.writeText(MFDS_APPLY_PURPOSE).then(() => setCopied(true), () => setCopied(false));
  };

  return (
    <div className="card" data-testid="mfds-api-card">
      <div className="card-head">
        <div>
          <strong>식약처 공공데이터포털 (data.go.kr)</strong>
          <div className="api-note">무료입니다. 서비스마다 따로 신청하고, 인증키는 하나로 모두 씁니다.</div>
        </div>
        <span className={`provider-badge ${connected && (allWorking || !checks) ? 'ok' : 'off'}`}>{summary}</span>
      </div>

      <ul className="api-list" data-testid="mfds-service-status-list">
        {rows.map(({ id, label, gives, applyUrl, needsApply, ok, status, detail }) => (
          <li key={id}>
            <div className="api-what"><strong>{label}</strong><span className="api-note">{gives}</span></div>
            <span className={`provider-badge ${ok ? 'ok' : 'off'}`} title={detail}>{status}</span>
            {needsApply && (
              <a className="btn-xs primary" href={applyUrl} target="_blank" rel="noopener noreferrer" aria-label={`${label} 활용신청`}>활용신청 ↗</a>
            )}
          </li>
        ))}
      </ul>

      <div className="key-row">
        <input
          aria-label="식약처 공공데이터 API 키"
          type="password"
          className="field-inp"
          placeholder={connected ? '저장된 키를 쓰고 있습니다. 바꿀 때만 새 키를 넣으세요' : '일반 인증키를 붙여 넣으세요'}
          value={dataGoKr.value}
          onChange={(e) => dataGoKr.setValue(e.target.value)}
        />
        <button
          type="button"
          className="btn-xs primary"
          onClick={() => void saveKey(KEY_NAME, dataGoKr.value, () => dataGoKr.setValue(''), '식약처 공공데이터 API 키를 저장했습니다.', async () => {
            forgetChecks();
            await refreshStatus();
            if (connected) await check();
          })}
        >
          저장
        </button>
        {connected && (
          <button
            type="button"
            className="btn-xs"
            onClick={() => void removeKey(KEY_NAME, '식약처 API 키를 삭제했습니다.', async () => {
              forgetChecks();
              await refreshStatus();
            })}
          >
            해제
          </button>
        )}
        {onCheckMfdsApis && (
          <button type="button" className="btn-xs" disabled={!connected || checking} onClick={() => void check()}>
            {checking ? '확인 중…' : '연결 확인'}
          </button>
        )}
      </div>

      <details className="api-steps" open={rows.some(({ needsApply }) => needsApply)}>
        <summary>신청 방법 (약 5분, 자동 승인)</summary>
        <ol>
          <li><a href="https://www.data.go.kr" target="_blank" rel="noopener noreferrer">data.go.kr ↗</a>에 로그인합니다.</li>
          <li>위 목록에서 <b>활용신청</b>을 눌러 열리는 페이지마다 신청합니다. 활용목적은 <b>참고자료</b>를 고르고, 설명 칸에는 아래 글을 붙여 넣습니다.
            <div className="api-purpose">
              <span>{MFDS_APPLY_PURPOSE}</span>
              <button type="button" className="btn-xs" onClick={() => void copyPurpose()}>{copied ? '복사됨' : '복사'}</button>
            </div>
          </li>
          <li>{connected
            ? <>같은 계정으로 신청했으면 키를 다시 넣지 않아도 됩니다. <b>연결 확인</b>만 누르세요.</>
            : <>포털의 <b>마이페이지 → 데이터 활용 → Open API → 인증키 발급현황</b>에서 일반 인증키를 복사해 위 칸에 넣고 저장합니다.</>}
          </li>
        </ol>
        <div className="api-note">승인 직후에는 <b>미신청</b>으로 나올 수 있습니다. 포털에 반영되기까지 1~2시간쯤 걸립니다.</div>
      </details>
    </div>
  );
}
