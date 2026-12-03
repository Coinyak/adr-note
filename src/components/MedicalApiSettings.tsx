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
}

export function MedicalApiSettings({ dataGoKr, openFda, ncbi, saveKey, removeKey, refreshStatus }: MedicalApiSettingsProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="card">
        <div className="card-head">
          <div>
            <strong>식약처 공공데이터포털 (data.go.kr)</strong>
            <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
              의약품 제품허가 상세정보 · e약은요 이상반응 원문 조회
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
                () => refreshStatus()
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
                void removeKey('data_go_kr_api_key', '식약처 API 키를 삭제했습니다.', () => refreshStatus())
              }
            >
              해제
            </button>
          )}
        </div>
        <div style={{ fontSize: 11, color: 'var(--ink-soft)', marginTop: 6 }}>
          <a href="https://www.data.go.kr" target="_blank" rel="noopener noreferrer">
            data.go.kr 활용신청 페이지 ↗
          </a>{' '}
          (의약품개요정보 e약은요 · 의약품제품허가정보)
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
                  () => refreshStatus()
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
                  () => refreshStatus()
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
        약학정보원(KPIC) 링크 및 openFDA · PubMed 기본 조회는 API 키 없이도 동작하며, 키를 등록하면 호출 한도와 식약처 공공데이터 API 원문 조회가 활성화됩니다.
      </div>
    </div>
  );
}
