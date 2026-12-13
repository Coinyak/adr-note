import React from 'react';
import { BUILTIN_MEDICAL_TERMS, BUILTIN_TERM_PACKS } from '../../../constants/kaers';
import type { MeddraStatus } from '../../../services/tauri/meddra';
import type { UserRefItem } from '../../../types/adr';
import { isImeComposing } from './settingsUtils';
import type { ReferenceMeddraState } from './useReferenceMeddraState';

const formatMeddraLangLabel = (lang: 'ko' | 'en') => (lang === 'ko' ? '한국어 (ko)' : '영문 (en)');

interface ReferenceMeddraPanelProps {
  subTab: string;
  state: ReferenceMeddraState;
  userRefs: UserRefItem[];
  setUserRefs: (next: UserRefItem[]) => void;
  customDict: string[];
  setCustomDict: (next: string[]) => void;
  meddraStatus: MeddraStatus;
  onApplyMeddraTerm: (term: string, code: string) => void;
  closeModal: () => void;
  onToast: (message: string) => void;
}

export const ReferenceMeddraPanel: React.FC<ReferenceMeddraPanelProps> = ({
  subTab,
  state,
  userRefs,
  setUserRefs,
  customDict,
  setCustomDict,
  meddraStatus,
  onApplyMeddraTerm,
  closeModal,
  onToast,
}) => {
  const isImporting = state.meddraImportState.kind === 'loading';

  return (
    <>
      {subTab === 'wiki' && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="field-inp"
                placeholder="새 참고자료 이름 또는 문서 제목"
                value={state.newRefName}
                onChange={(e) => state.setNewRefName(e.target.value)}
              />
              <select
                className="policy-select"
                value={state.newRefRole}
                onChange={(e) => state.setNewRefRole(e.target.value)}
              >
                <option>원내 기준(SOP)</option>
                <option>임상 가이드라인</option>
                <option>보조 참고 (기준 아님)</option>
              </select>
              <label className="btn-xs" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}>
                텍스트 파일 불러오기
                <input
                  type="file"
                  accept=".txt,.md"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const txt = await file.text();
                    state.setNewRefName((current) => (current.trim() ? current : file.name));
                    state.setNewRefSummary(txt.slice(0, 1500));
                  }}
                />
              </label>
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => {
                  if (!state.newRefName.trim()) return;
                  const summary = state.newRefSummary.trim() || '요약 미입력';
                  setUserRefs([
                    { id: `r_${Date.now()}`, name: state.newRefName.trim(), role: state.newRefRole, summary },
                    ...userRefs,
                  ]);
                  state.setNewRefName('');
                  state.setNewRefSummary('');
                  onToast('참고자료를 저장했습니다.');
                }}
              >
                + 등록
              </button>
            </div>
            <textarea
              className="field-inp"
              rows={2}
              placeholder="원내 SOP 핵심 기준이나 요약을 입력하면 AI 검토에 반영됩니다 (선택)."
              value={state.newRefSummary}
              onChange={(e) => state.setNewRefSummary(e.target.value)}
            />
          </div>
          {userRefs.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 참고자료가 없습니다.</div>
          )}
          {userRefs.map((r) => (
            <div key={r.id} className="card">
              <div className="card-head">
                <strong>{r.name}</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <span className="lit-role-tag">{r.role}</span>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setUserRefs(userRefs.filter((x) => x.id !== r.id))}
                  >
                    삭제
                  </button>
                </div>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{r.summary}</div>
            </div>
          ))}
        </>
      )}

      {subTab === 'builtin' && (
        <>
          <div className="cfg-grid">
            {BUILTIN_TERM_PACKS.map((p) => (
              <div key={p.id} className="card">
                <div className="card-head">
                  <strong>{p.name}</strong>
                  <a href={p.url} target="_blank" rel="noopener noreferrer">출처 ↗</a>
                </div>
                <div style={{ fontSize: 11, color: 'var(--ink-soft)' }}>{p.desc}</div>
              </div>
            ))}
          </div>
          <table className="wide-tbl">
            <thead>
              <tr><th>약어</th><th>영문 원어</th><th>한글 의미</th><th>출처</th></tr>
            </thead>
            <tbody>
              {BUILTIN_MEDICAL_TERMS.map((t) => (
                <tr key={t.term}>
                  <td><b>{t.term}</b></td>
                  <td>{t.full}</td>
                  <td>{t.ko}</td>
                  <td>{t.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {subTab === 'dict' && (
        <>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="field-inp"
              placeholder="예외 단어 입력"
              value={state.newDictWord}
              onChange={(e) => state.setNewDictWord(e.target.value)}
            />
            <button
              type="button"
              className="btn-primary-sm"
              onClick={() => {
                if (state.newDictWord.trim() && !customDict.includes(state.newDictWord.trim())) {
                  setCustomDict([...customDict, state.newDictWord.trim()]);
                  state.setNewDictWord('');
                }
              }}
            >
              + 추가
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {customDict.length === 0 && (
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '6px 2px' }}>등록된 예외 단어가 없습니다.</div>
            )}
            {customDict.map((w) => (
              <span key={w} className="att-chip">
                <span>{w}</span>
                <button type="button" onClick={() => setCustomDict(customDict.filter((x) => x !== w))}>×</button>
              </span>
            ))}
          </div>
        </>
      )}

      {subTab === 'meddra' && (
        <div className="card">
          <div className="card-head">
            <strong>공식 MedDRA `llt.asc` ($ 구분자 · Current 전용)</strong>
            <select
              aria-label="MedDRA 언어"
              className="policy-select"
              value={state.meddraLang}
              disabled={isImporting}
              onChange={(e) => state.setMeddraLang(e.target.value as 'ko' | 'en')}
            >
              <option value="ko">한국어 (ko)</option>
              <option value="en">영문 (en)</option>
            </select>
          </div>
          <div
            className={`meddra-status-bar ${meddraStatus.totalCount > 0 ? 'ready' : 'empty'}`}
            data-testid="meddra-status-bar"
          >
            {meddraStatus.totalCount > 0
              ? `로컬 인덱스 준비됨 · 총 ${meddraStatus.totalCount.toLocaleString()}건 (한국어 ${meddraStatus.koCount.toLocaleString()}건 · 영문 ${meddraStatus.enCount.toLocaleString()}건)`
              : '로컬 인덱스 미등록 · llt.asc 파일을 업로드하면 로컬 검색이 활성화됩니다.'}
          </div>
          <p style={{ fontSize: 12, color: 'var(--ink-soft)', marginBottom: 10 }}>
            언어를 선택한 뒤 공식 MedDRA <code>llt.asc</code> 파일을 업로드하면 유효 용어(<code>llt_currency='Y'</code>)만 로컬 인덱싱합니다.
          </p>
          <input
            type="file"
            accept=".asc,.csv,.txt"
            disabled={isImporting}
            onChange={(e) => {
              const inputEl = e.currentTarget;
              const file = inputEl.files?.[0];
              if (!file) return;
              void state.handleImportMeddraFile(inputEl, file);
            }}
          />
          {state.meddraImportState.kind === 'loading' && (
            <div className="meddra-import-feedback loading" role="status">
              &ldquo;{state.meddraImportState.fileName}&rdquo; ({formatMeddraLangLabel(state.meddraImportState.lang)}) 인덱싱 중… 대용량 파일은 수 초 걸릴 수 있습니다.
            </div>
          )}
          {state.meddraImportState.kind === 'success' && (
            <div className="meddra-import-feedback success" role="status">
              업로드 완료: &ldquo;{state.meddraImportState.fileName}&rdquo; · {formatMeddraLangLabel(state.meddraImportState.lang)} {state.meddraImportState.count.toLocaleString()}건 인덱싱됨
            </div>
          )}
          {state.meddraImportState.kind === 'error' && (
            <div className="meddra-import-feedback error" role="alert">
              업로드 실패 ({state.meddraImportState.fileName}): {state.meddraImportState.message}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, marginTop: 12 }}>
            <input
              aria-label="MedDRA 용어 검색"
              className="field-inp"
              placeholder="용어 또는 숫자 코드 검색"
              value={state.meddraQuery}
              onChange={(e) => {
                state.setMeddraQuery(e.target.value);
                state.setMeddraSearchedQuery('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !isImeComposing(e)) {
                  e.preventDefault();
                  void state.runMeddraSearch();
                }
              }}
            />
            <button
              type="button"
              className="btn-xs primary"
              onClick={() => { void state.runMeddraSearch(); }}
            >
              검색
            </button>
          </div>
          {state.meddraHits.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {state.meddraHits.slice(0, state.meddraShowAll ? state.meddraHits.length : 8).map((h) => (
                <div key={`${h.lang}-${h.code}`} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                  <span><b>{h.term}({h.code})</b> <span style={{ color: 'var(--ink-muted)' }}>[{h.lang}]</span></span>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      onApplyMeddraTerm(h.term, h.code);
                      closeModal();
                    }}
                  >
                    사례 적용
                  </button>
                </div>
              ))}
              {!state.meddraShowAll && state.meddraHits.length > 8 && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => state.setMeddraShowAll(true)}
                >
                  더 보기 (+{state.meddraHits.length - 8}건)
                </button>
              )}
            </div>
          )}
          {state.meddraSearchedQuery && state.meddraHits.length === 0 && (
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--ink-muted)' }}>
              일치하는 MedDRA 용어가 없습니다.
            </div>
          )}
        </div>
      )}
    </>
  );
};
