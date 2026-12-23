import React from 'react';
import type { AdrCase, ReportConfig } from '../../types/adr';
import { resolveEvalToolSelection } from '../../utils/evalToolSelection';
import type { ReviewVerificationSummary } from '../../workspace/ai/reviewVerification';
import { normalizeClarificationQuestions } from '../../workspace/clarification';
import { isPlaceholderText } from '../../domain/adrUpdate';
import { formatMeddraKoCode } from '../../utils/ruleEngine';

const normPairKey = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

interface KaersModalProps {
  curCase: AdrCase;
  reportConfig?: Pick<ReportConfig, 'evalTools'>;
  reviewVerification?: ReviewVerificationSummary | null;
  onCopyText: (txt: string, msg: string) => void;
  onClose: () => void;
}

export const KaersModal: React.FC<KaersModalProps> = ({ curCase, reportConfig, reviewVerification, onCopyText, onClose }) => {
        const evalTools = resolveEvalToolSelection(reportConfig);
        const questions = normalizeClarificationQuestions(curCase.editQuestionItems, curCase.editQuestions);
        const hasOpenAttribution = questions.some((q) =>
          q.slot === 'attribution'
          && q.status !== 'answered'
          && q.status !== 'unknown'
          && q.status !== 'not_applicable'
          && !q.resolved);
        const hasUnknownSae = curCase.adrRows.some((row) => !row.sae.trim() || /미상|모름|확인\s*필요/.test(row.sae));
        const hasV5Fatal = Boolean(
          reviewVerification
          && reviewVerification.caseId === curCase.id
          && reviewVerification.violations.some((item) => item.code === 'V5' && item.severity === 'error'),
        );
        const safetyWarnings = [
          hasOpenAttribution ? '의심약 역할 미확인 질문이 남아 있습니다' : '',
          hasUnknownSae ? 'SAE(중대성) 미확인 이상반응이 있습니다' : '',
          hasV5Fatal ? 'V5 치명 검증 오류가 남아 있습니다' : '',
        ].filter(Boolean);
        const metaTxt = curCase.meta.filter((m) => m.v.trim()).map((m) => `${m.k}: ${m.v}`).join(' / ');
        const patientTxt = metaTxt || `${curCase.patientName || '-'} / ${curCase.sexAge || '-'}`;
        const drugTxt =
          [
            ...curCase.suspectRows.map((s) => `[의심약] ${s.drug} | 용량:${s.dose} 횟수:${s.freq} 간격:${s.interval} | ${s.startDate}~${s.endDate} | 조치:${s.action} | 재투여:${s.rechallenge}`),
            ...curCase.concomRows.map((c) => `[병용약] ${c.drug} | ${c.startDate}~${c.endDate} | 조치:${c.action}`),
          ].join('\n') || '입력된 의약품 없음';
        const adrTxt =
          curCase.adrRows
            .map((a) => `${formatMeddraKoCode(a.term, a.meddra)} | 발현:${a.startDate} 종료:${a.endDate} | 결과:${a.outcome || '미선택'} | 중대성:${a.sae} | 조치:${a.action}`)
            .join('\n') || '입력된 이상반응 없음';
        const activeAdrTerms = new Set(curCase.adrRows.map((r) => normPairKey(r.term)).filter((t) => t && !isPlaceholderText(t)));
        const activeSuspectDrugs = new Set(curCase.suspectRows.map((r) => normPairKey(r.drug)).filter((d) => d && !isPlaceholderText(d)));
        const validPairEvals = (curCase.evalSummary.pairEvals || []).filter((pe) => {
          const termKey = normPairKey(pe.term || '');
          const drugKey = normPairKey(pe.drug || '');
          if (!termKey || !activeAdrTerms.has(termKey)) return false;
          if (activeSuspectDrugs.size > 0) return Boolean(drugKey && activeSuspectDrugs.has(drugKey));
          return !drugKey;
        });
        const ctcaePart = evalTools.ctcae && curCase.evalSummary.ctcae && curCase.evalSummary.ctcae !== '미평가' ? ` / CTCAE: ${curCase.evalSummary.ctcae}` : '';
        const pairLines = validPairEvals
          .map((pe) => {
            const drugLabel = pe.drug?.trim() || '의심약 미지정';
            const ctcaeCell = evalTools.ctcae && pe.ctcae ? ` / CTCAE ${pe.ctcae}` : '';
            const aiNotice = pe.source === 'ai' ? ' / AI 추정·근거 확인 필요' : '';
            const conflictNotice = pe.gradeConflict ? ` / ${pe.gradeConflict}` : '';
            const grades = [
              evalTools.who ? `WHO-UMC ${pe.who}` : '',
              evalTools.kor ? `한국형 ${pe.kor}` : '',
              evalTools.naranjo ? `Naranjo ${pe.naranjo}` : '',
            ].filter(Boolean).join(' / ');
            return `- ${drugLabel} — ${pe.term}: ${grades}${ctcaeCell}${aiNotice}${conflictNotice}`;
          })
          .join('\n');
        const evalLines = [
          evalTools.who ? `WHO-UMC: ${curCase.evalSummary.who}` : '',
          evalTools.kor ? `한국형: ${curCase.evalSummary.kor}` : '',
          evalTools.naranjo ? `Naranjo: ${curCase.evalSummary.naranjo}` : '',
        ].filter(Boolean).join(' / ');
        const evalOpinionTxt = `${evalLines}${ctcaePart}${pairLines ? `\n${pairLines}` : ''}\n\n${curCase.opinion}`;
        const refsTxt = curCase.evidence.map((e) => `[${e.drug}] ${e.sourceLabel}: ${e.quote}`).join('\n') || '없음';
        const allText = [
          `[탭 1 · 기본정보] 제목: ${curCase.title || '-'} / 보고일: ${curCase.dateSort}`,
          `[탭 2 · 환자정보] ${patientTxt}`,
          `[탭 3 · 의약품]\n${drugTxt}`,
          `[탭 4 · 이상사례]\n${adrTxt}`,
          `[탭 5 · 상세내용]\n${curCase.detail}`,
          `[탭 6~8 · 인과성 및 검토의견]\n${evalOpinionTxt}`,
          `[참고문헌]\n${refsTxt}`,
        ].join('\n\n');
        return (
          <div className="modal wide" data-testid="kaers-8tab-modal">
            <div className="modal-head">
              <h3>KAERS 8탭 작성 · 복사용 도우미</h3>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button type="button" className="btn-xs primary" onClick={() => onCopyText(allText, 'KAERS 1~8탭 전체를 복사했습니다.')}>
                  전체 복사
                </button>
                <button type="button" className="icon-xs" onClick={onClose}>✕</button>
              </div>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {safetyWarnings.length > 0 && (
                <div className="kaers-safety-banner" role="status">
                  <strong>복사 전 확인:</strong> {safetyWarnings.join(' · ')}
                </div>
              )}
              <div className="card">
                <div className="card-head"><strong>탭 1 · 기본 · 보고 정보</strong><button type="button" className="btn-xs" onClick={() => onCopyText(`제목: ${curCase.title}\n보고일: ${curCase.dateSort}`, '탭 1 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12 }}>제목: {curCase.title || '-'} · 기준일: {curCase.dateSort}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 2 · 환자 정보</strong><button type="button" className="btn-xs" onClick={() => onCopyText(patientTxt, '탭 2 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12 }}>{patientTxt}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 3 · 의약품 정보 (의심약 · 병용약)</strong><button type="button" className="btn-xs" onClick={() => onCopyText(drugTxt, '탭 3 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{drugTxt}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 4 · 이상사례 정보</strong><button type="button" className="btn-xs" onClick={() => onCopyText(adrTxt, '탭 4 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{adrTxt}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 5 · 상세내용</strong><button type="button" className="btn-xs primary" onClick={() => onCopyText(curCase.detail, '상세내용 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{curCase.detail || '-'}</div>
              </div>
              <div className="card">
                <div className="card-head"><strong>탭 6~8 · 인과성 · 검토의견 · 참고문헌</strong><button type="button" className="btn-xs primary" onClick={() => onCopyText(evalOpinionTxt, '검토의견 복사됨')}>복사</button></div>
                <div style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>{evalOpinionTxt}</div>
              </div>
            </div>
          </div>
        );
};
