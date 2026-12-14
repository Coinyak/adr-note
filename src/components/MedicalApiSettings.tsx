
import { type MfdsApiCheckItem } from '../services/tauri/settings';import { useEffect, useRef, useState } from 'react';


interface MedicalApiKeyField {
  value: string;
  setValue: (value: string) => void;
  connected: boolean;
}

interface MedicalApiSettingsProps {
  dataGoKr: MedicalApiKeyField;
  openFda: MedicalApiKeyField;
  ncbi: MedicalApiKeyField;
  saveKey: (name: string, value: string, clear: () => void, message: string, afterSave: () => Promise<void>) => Promise<void>;
  removeKey: (name: string, message: string, afterRemove: () => Promise<void>) => Promise<void>;
  refreshStatus: () => Promise<void>;
  onCheckMfdsApis?: () => Promise<MfdsApiCheckItem[]>;
}

const DEFAULT_MFDS_SERVICES: Array<Pick<MfdsApiCheckItem, 'id' | 'label' | 'service'>> = [
  { id: 'perm_v08', label: '의약품 제품 허가정보 (v08)', service: 'DrugPrdtPrmsnInfoService08' },
  { id: 'easy_drug', label: '의약품개요정보 (e약은요)', service: 'DrbEasyDrugInfoService' },
  { id: 'dur', label: 'DUR 품목정보 (병용·노인·용량주의)', service: 'DURPrdlstInfoService03' },
];

export function MedicalApiSettings({
  dataGoKr,
  openFda,
  ncbi,
  saveKey,
  removeKey,
  refreshStatus,
  onCheckMfdsApis,
}: MedicalApiSettingsProps) {
  const [mfdsChecks, setMfdsChecks] = useState<MfdsApiCheckItem[] | null>(null);
  const [checkingMfds, setCheckingMfds] = useState(false);
  const checkRequestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      checkRequestSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!dataGoKr.connected) {
      checkRequestSeqRef.current += 1;
      setCheckingMfds(false);
      setMfdsChecks(null);
    }
  }, [dataGoKr.connected]);

  const handleCheckMfds = async () => {
    if (!onCheckMfdsApis || checkingMfds) return;
    const requestSeq = checkRequestSeqRef.current + 1;
    checkRequestSeqRef.current = requestSeq;
    setCheckingMfds(true);
    try {
      const results = await onCheckMfdsApis();
      if (!mountedRef.current || requestSeq !== checkRequestSeqRef.current) return;
      setMfdsChecks(results);
    } catch {
      if (!mountedRef.current || requestSeq !== checkRequestSeqRef.current) return;
      setMfdsChecks(
        DEFAULT_MFDS_SERVICES.map((svc) => ({
          ...svc,
          ok: false,
          status: '점검 실패',
          detail: '식약처 API 연결 확인 중 오류가 발생했습니다.',
        })),
      );
    } finally {
      if (mountedRef.current && requestSeq === checkRequestSeqRef.current) {
        setCheckingMfds(false);
      }
    }
  };

  const renderedMfdsServices: MfdsApiCheckItem[] =
    mfdsChecks ??
    DEFAULT_MFDS_SERVICES.map((svc) => ({
      ...svc,
      ok: dataGoKr.connected,
      status: dataGoKr.connected ? '키 저장됨 · 미점검' : '키 미입력',
      detail: dataGoKr.connected
        ? '연결 확인 버튼으로 포털 응답 상태를 점검할 수 있습니다.'
        : 'data.go.kr 일반 인증키를 저장하면 활성화됩니다.',
    }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="card" data-testid="saved-medical-apis-summary">
        <div className="card-head">
          <div>
            <strong>현재 저장 · 활성 의학 API</strong>
            <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
              저장된 API 키와 키 없이 자동 동작하는 무료 의학 출처 현황입니다
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          <span className={`provider-badge ${dataGoKr.connected ? 'ok' : 'off'}`}>
            식약처 data.go.kr · {dataGoKr.connected ? '키 저장됨' : '미입력'}
          </span>
          <span className={`provider-badge ${openFda.connected ? 'ok' : 'off'}`}>
            FDA openFDA · {openFda.connected ? '키 저장됨' : '기본 연결'}
          </span>
          <span className={`provider-badge ${ncbi.connected ? 'ok' : 'off'}`}>
            NCBI PubMed · {ncbi.connected ? '키 저장됨' : '기본 연결'}
          </span>
          <span className="provider-badge ok">NLM RxNorm · 기본 활성</span>
          <span className="provider-badge ok">NLM DailyMed · 기본 활성</span>
          <span className="provider-badge ok">CrossRef · 기본 활성</span>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <strong>식약처 공공데이터포털 (data.go.kr)</strong>
            <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
              의약품 제품허가 상세정보(v08) · e약은요 · DUR 안전정보(병용금기·노인주의·용량주의)
            </div>
          </div>
          <span className={`provider-badge ${dataGoKr.connected ? 'ok' : 'off'}`}>
            {dataGoKr.connected ? '연결됨' : '미입력'}
          </span>
        </div>
        <div className="key-row">
          <input
            aria-label="식약처 공공데이터 API 키"
            type="password"
            className="field-inp"
            placeholder="data.go.kr 일반 인증키 (Encoding / Decoding)"
            value={dataGoKr.value}
            onChange={(e) => dataGoKr.setValue(e.target.value)}
          />
          <button
            type="button"
            className="btn-xs primary"
            onClick={() =>
              void saveKey(
                'data_go_kr_api_key',
                dataGoKr.value,
                () => dataGoKr.setValue(''),
                '식약처 공공데이터 API 키를 저장했습니다.',
                async () => {
                  checkRequestSeqRef.current += 1;
                  setCheckingMfds(false);
                  setMfdsChecks(null);
                  await refreshStatus();
                },
              )
            }
          >
            저장
          </button>
          {dataGoKr.connected && (
            <button
              type="button"
              className="btn-xs"
              onClick={() =>
                void removeKey('data_go_kr_api_key', '식약처 API 키를 삭제했습니다.', async () => {
                  checkRequestSeqRef.current += 1;
                  setCheckingMfds(false);
                  setMfdsChecks(null);
                  await refreshStatus();
                })
              }
            >
              해제
            </button>
          )}
          {onCheckMfdsApis && (
            <button
              type="button"
              className="btn-xs"
              disabled={!dataGoKr.connected || checkingMfds}
              onClick={() => void handleCheckMfds()}
            >
              {checkingMfds ? '확인 중…' : '연결 확인'}
            </button>
          )}
        </div>
        <div
          data-testid="mfds-service-status-list"
          style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}
        >
          {renderedMfdsServices.map((svc) => (
            <div
              key={svc.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                fontSize: 11.5,
                padding: '4px 8px',
                borderRadius: 6,
                background: 'var(--bg-soft, rgba(127,127,127,0.06))',
              }}
            >
              <span title={`${svc.detail} · 내부 서비스: ${svc.service}`}>
                <strong>{svc.label}</strong>
              </span>
              <span className={`provider-badge ${svc.ok ? 'ok' : 'off'}`} title={svc.detail}>
                {svc.status}
              </span>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 6 }}>
          <a href="https://www.data.go.kr" target="_blank" rel="noopener noreferrer">
            data.go.kr 활용신청 페이지 ↗
          </a>{' '}
          (의약품 제품 허가정보 · 의약품개요정보 e약은요 · DUR 품목정보)
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <div className="card-head">
            <div>
              <strong>FDA openFDA API</strong>
              <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>미국 FDA 라벨 이상반응 조회 (키 선택)</div>
            </div>
            <span className={`provider-badge ${openFda.connected ? 'ok' : 'off'}`}>
              {openFda.connected ? '키 연결됨' : '기본 연결'}
            </span>
          </div>
          <div className="key-row">
            <input
              aria-label="FDA openFDA API 키"
              type="password"
              className="field-inp"
              placeholder="openFDA API Key (선택)"
              value={openFda.value}
              onChange={(e) => openFda.setValue(e.target.value)}
            />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() =>
                void saveKey(
                  'openfda_api_key',
                  openFda.value,
                  () => openFda.setValue(''),
                  'openFDA API 키를 저장했습니다.',
                  () => refreshStatus(),
                )
              }
            >
              저장
            </button>
            {openFda.connected && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKey('openfda_api_key', 'openFDA 키를 해제했습니다.', () => refreshStatus())
                }
              >
                해제
              </button>
            )}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 6 }}>
            <a href="https://open.fda.gov/apis/authentication/" target="_blank" rel="noopener noreferrer">
              open.fda.gov 키 발급 안내 ↗
            </a>
          </div>
        </div>

        <div className="card">
          <div className="card-head">
            <div>
              <strong>NCBI PubMed API</strong>
              <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>PubMed 문헌 검색 E-utilities (키 선택)</div>
            </div>
            <span className={`provider-badge ${ncbi.connected ? 'ok' : 'off'}`}>
              {ncbi.connected ? '키 연결됨' : '기본 연결'}
            </span>
          </div>
          <div className="key-row">
            <input
              aria-label="NCBI PubMed API 키"
              type="password"
              className="field-inp"
              placeholder="NCBI API Key (선택)"
              value={ncbi.value}
              onChange={(e) => ncbi.setValue(e.target.value)}
            />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() =>
                void saveKey(
                  'ncbi_pubmed_api_key',
                  ncbi.value,
                  () => ncbi.setValue(''),
                  'NCBI PubMed API 키를 저장했습니다.',
                  () => refreshStatus(),
                )
              }
            >
              저장
            </button>
            {ncbi.connected && (
              <button
                type="button"
                className="btn-xs"
                onClick={() =>
                  void removeKey('ncbi_pubmed_api_key', 'NCBI API 키를 해제했습니다.', () => refreshStatus())
                }
              >
                해제
              </button>
            )}
          </div>
          <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 6 }}>
            <a href="https://www.ncbi.nlm.nih.gov/account/settings/" target="_blank" rel="noopener noreferrer">
              NCBI 계정 설정에서 발급 ↗
            </a>
          </div>
        </div>
      </div>

      <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
        약학정보원(KPIC)·NLM RxNorm·DailyMed·CrossRef 및 openFDA·PubMed 기본 조회는 API 키 없이도 동작하며, 키를 등록하면 호출 한도와 식약처 공공데이터 API 원문·DUR 조회가 활성화됩니다.
      </div>
    </div>
  );
}
