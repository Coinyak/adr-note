import type { MfdsApiCheckItem } from '../services/tauri/settings';
import { MfdsApiCard } from './MfdsApiCard';

export interface MedicalApiKeyField {
  value: string;
  setValue: (value: string) => void;
  connected: boolean;
}

export interface MedicalApiSettingsProps {
  dataGoKr: MedicalApiKeyField;
  openFda: MedicalApiKeyField;
  ncbi: MedicalApiKeyField;
  saveKey: (name: string, value: string, clear: () => void, message: string, afterSave: () => Promise<void>) => Promise<void>;
  removeKey: (name: string, message: string, afterRemove: () => Promise<void>) => Promise<void>;
  refreshStatus: () => Promise<void>;
  onCheckMfdsApis?: () => Promise<MfdsApiCheckItem[]>;
}

const OPEN_SOURCES = [
  { label: 'FDA openFDA · DailyMed', gives: '미국 라벨의 이상반응 원문' },
  { label: 'NCBI PubMed', gives: '관련 논문 10편의 제목과 초록' },
  { label: 'NIH LiverTox', gives: '약별 간손상 등급과 설명 (앱에 들어 있음)' },
  { label: 'NLM RxNorm · CrossRef', gives: '영문 성분명 찾기 · 논문 인용 확인' },
] as const;

export function MedicalApiSettings({ dataGoKr, openFda, ncbi, saveKey, removeKey, refreshStatus, onCheckMfdsApis }: MedicalApiSettingsProps) {
  const optionalKeys = [
    { name: 'openfda_api_key', label: 'FDA openFDA', field: openFda, issueUrl: 'https://open.fda.gov/apis/authentication/' },
    { name: 'ncbi_pubmed_api_key', label: 'NCBI PubMed', field: ncbi, issueUrl: 'https://www.ncbi.nlm.nih.gov/account/settings/' },
  ];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <MfdsApiCard dataGoKr={dataGoKr} saveKey={saveKey} removeKey={removeKey} refreshStatus={refreshStatus} onCheckMfdsApis={onCheckMfdsApis} />

      <div className="card" data-testid="open-medical-sources">
        <div className="card-head">
          <div>
            <strong>신청 없이 쓰는 자료</strong>
            <div className="api-note">키를 넣지 않아도 바로 조회합니다.</div>
          </div>
          <span className="provider-badge ok">사용 중</span>
        </div>
        <ul className="api-list">
          {OPEN_SOURCES.map(({ label, gives }) => (
            <li key={label}><div className="api-what"><strong>{label}</strong><span className="api-note">{gives}</span></div></li>
          ))}
        </ul>
        <details className="api-steps">
          <summary>조회 한도를 늘리는 키 (선택)</summary>
          <div className="api-note">조회가 자주 끊길 때만 넣으세요.</div>
          {optionalKeys.map(({ name, label, field, issueUrl }) => (
            <div key={name} className="key-row">
              <input
                aria-label={`${label} API 키`}
                type="password"
                className="field-inp"
                placeholder={field.connected ? `${label} 키 저장됨` : `${label} 키 (선택)`}
                value={field.value}
                onChange={(e) => field.setValue(e.target.value)}
              />
              <button
                type="button"
                className="btn-xs primary"
                aria-label={`${label} 키 저장`}
                onClick={() => void saveKey(name, field.value, () => field.setValue(''), `${label} API 키를 저장했습니다.`, refreshStatus)}
              >
                저장
              </button>
              {field.connected && (
                <button type="button" className="btn-xs" aria-label={`${label} 키 해제`} onClick={() => void removeKey(name, `${label} API 키를 해제했습니다.`, refreshStatus)}>해제</button>
              )}
              <a className="btn-xs" href={issueUrl} target="_blank" rel="noopener noreferrer" aria-label={`${label} 키 발급`}>발급 ↗</a>
            </div>
          ))}
        </details>
      </div>
    </div>
  );
}
