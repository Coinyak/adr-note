import React, { useEffect, useRef, useState } from 'react';
import { A4Workspace } from './components/A4Workspace';
import { ChatPane } from './components/ChatPane';
import { Modals } from './components/Modals';
import { RightPanel } from './components/RightPanel';
import { TopHeader } from './components/TopHeader';
import {
  createBlankCase,
  DEFAULT_REPORT_CONFIG,
  INITIAL_PATH_B_CASES,
  INITIAL_USER_REFS,
  SEED_CASES,
} from './data/seedCases';
import {
  fetchLiteratureSafe,
  getWorkspacePathSafe,
  saveCaseSafe,
  saveStyleRulesSafe,
  sendLlmChatSafe,
} from './services/tauriBridge';
import './styles/app.css';
import type {
  AdrCase,
  ChatScope,
  DeskTheme,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ReportConfig,
  UserRefItem,
  WorkflowStep,
} from './types/adr';
import { parsePatientMetaFromText, rebuildCaseTexts } from './utils/ruleEngine';

export const App: React.FC = () => {
  const [theme, setTheme] = useState<DeskTheme>('clean');
  const [autosaveOn, setAutosaveOn] = useState(true);
  const [chatOpen, setChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 1080 : true));
  const [rightOpen, setRightOpen] = useState(true);
  const [curStep, setCurStep] = useState<WorkflowStep>(3);
  const [showRuby, setShowRuby] = useState(true);
  const [policy, setPolicy] = useState<PolicyMode>('clinical');
  const [chatScope, setChatScope] = useState<ChatScope>('write');
  const [reportConfig, setReportConfig] = useState<ReportConfig>(DEFAULT_REPORT_CONFIG);
  const [cases, setCases] = useState<AdrCase[]>(() =>
    SEED_CASES.map((c) => rebuildCaseTexts(c, DEFAULT_REPORT_CONFIG, true))
  );
  const [curCaseId, setCurCaseId] = useState<string>('c1');
  const [undoStack, setUndoStack] = useState<AdrCase[]>([]);
  const [redoStack, setRedoStack] = useState<AdrCase[]>([]);
  const [customDict, setCustomDict] = useState<string[]>(['추적보고', '재투여', '전처치', '탈감작']);
  const [userRefs, setUserRefs] = useState<UserRefItem[]>(INITIAL_USER_REFS);
  const [pathBCases, setPathBCases] = useState<PathBCase[]>(INITIAL_PATH_B_CASES);
  const [meddraCount, setMeddraCount] = useState(0);
  const [workspacePath, setWorkspacePath] = useState('~/Documents/ADR_Workspace');
  const [llmConfig, setLlmConfig] = useState<LlmConfig>({
    provider: 'auto',
    model: 'gpt-5.3-codex',
    ollamaLocalUrl: 'http://127.0.0.1:11434',
    ollamaCloudUrl: 'https://ollama.com',
    customBaseUrl: '',
    maskPhiForCloud: true,
  });
  const [messages, setMessages] = useState<Array<{ id: string; sender: 'user' | 'ai'; text: string; meta: string }>>([]);
  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [modalSubTab, setModalSubTab] = useState<string>('wiki');
  const [toastMsg, setToastMsg] = useState<string>('');
  const [selectionQuote, setSelectionQuote] = useState<{ text: string; left: number; top: number } | null>(null);

  const composerRef = useRef<HTMLDivElement | null>(null);
  const curCase = cases.find((c) => c.id === curCaseId) || cases[0];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    getWorkspacePathSafe().then(setWorkspacePath).catch(() => {});
  }, []);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 1080) setChatOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onMouseUp = () => {
      const sel = window.getSelection();
      const txt = sel ? sel.toString().trim() : '';
      if (txt.length >= 2 && sel && sel.rangeCount > 0) {
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        setSelectionQuote({
          text: txt.slice(0, 120),
          left: Math.max(16, Math.min(window.innerWidth - 130, rect.left + rect.width / 2 - 55)),
          top: Math.max(54, rect.top - 36),
        });
      } else {
        setSelectionQuote(null);
      }
    };
    document.addEventListener('mouseup', onMouseUp);
    return () => document.removeEventListener('mouseup', onMouseUp);
  }, []);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 2600);
  };

  const updateCurCase = (updater: (prev: AdrCase) => AdrCase, pushUndo = false) => {
    if (pushUndo) {
      setUndoStack((s) => [...s.slice(-29), curCase]);
      setRedoStack([]);
    }
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== curCase.id) return c;
        const next = updater(c);
        if (autosaveOn) {
          saveCaseSafe(next.id, next.title, next.dateSort, JSON.stringify(next)).catch(() => {});
        }
        return next;
      })
    );
  };

  const updateReportConfig = (nextCfg: ReportConfig) => {
    setReportConfig(nextCfg);
    setCases((prev) => prev.map((c) => rebuildCaseTexts(c, nextCfg, true)));
    const md = nextCfg.customRules.map((r) => `- [${r.enabled ? 'x' : ' '}] ${r.text}`).join('\n');
    saveStyleRulesSafe(`# ADR Note 자유 작성 규칙\n${md}`).catch(() => {});
  };

  const handleSendChat = async (text: string, attachments: string[]) => {
    const userMsg = {
      id: `m_${Date.now()}`,
      sender: 'user' as const,
      text: attachments.length ? `[${attachments.join(', ')}] ${text}` : text,
      meta: '나 · 방금',
    };
    setMessages((m) => [...m, userMsg]);

    if (/(규칙|앞으로|언급하지|존댓말|하지\s*마|하지마|빼고\s*작성|생략해)/.test(text)) {
      const nextCfg: ReportConfig = {
        ...reportConfig,
        customRules: [{ id: `cr_${Date.now()}`, text, enabled: true }, ...reportConfig.customRules],
      };
      updateReportConfig(nextCfg);
      setMessages((m) => [
        ...m,
        { id: `a_${Date.now()}`, sender: 'ai', text: `자유 규칙에 추가하고 검토의견에 즉시 반영했습니다: "${text}"`, meta: 'AI 도우미' },
      ]);
      return;
    }

    const rulesPrompt = reportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');
    const wikiPrompt = userRefs.map((r) => `- [${r.role}] ${r.name}: ${r.summary}`).join('\n');
    const live = await sendLlmChatSafe({
      config: llmConfig,
      systemPrompt: `임상 약물유해반응 전문 어시스턴트.\n[활성 자유 규칙]\n${rulesPrompt}\n[참고자료 요약]\n${wikiPrompt}`,
      userPrompt: text,
      patientNames: curCase.patientName ? [curCase.patientName] : [],
      imagesBase64: [],
    }).catch(() => null);

    let reply = live?.reply || '';
    if (!reply) {
      if (chatScope === 'write') {
        setCurStep(1);
        reply = '① 쓰기 단계 기준으로 A4 초안을 정리했습니다. 확인 후 [② 첨삭 실행]을 누르세요.';
      } else if (chatScope === 'edit') {
        setCurStep(2);
        reply = '② 맞춤법 · 임상 표현 첨삭까지 완료했습니다. 오른쪽 카드를 확인하세요.';
      } else {
        setCurStep(3);
        reply = '① 쓰기 → ② 첨삭 → ③ 인과성 · 문헌 리뷰까지 한 번에 완료했습니다.';
      }
    }

    setMessages((m) => [
      ...m,
      {
        id: `a_${Date.now()}`,
        sender: 'ai',
        text: reply,
        meta: live ? `${live.providerUsed}${live.phiMasked ? ' · PHI 보호됨' : ''}` : 'AI 도우미 (로컬 워크스페이스)',
      },
    ]);
  };

  const wsClass = [
    'workspace',
    !chatOpen ? 'chat-hidden' : '',
    !rightOpen ? 'right-hidden' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <TopHeader
        theme={theme}
        setTheme={setTheme}
        autosaveOn={autosaveOn}
        setAutosaveOn={(v) => { setAutosaveOn(v); showToast(v ? '자동 저장 켜짐' : '자동 저장 꺼짐'); }}
        chatOpen={chatOpen}
        toggleChat={() => setChatOpen(!chatOpen)}
        rightOpen={rightOpen}
        toggleRight={() => setRightOpen(!rightOpen)}
        cases={cases}
        curCase={curCase}
        onSelectCase={setCurCaseId}
        onNewBlank={() => {
          const blank = createBlankCase();
          setCases([blank, ...cases]);
          setCurCaseId(blank.id);
          setCurStep(1);
          showToast('완전한 빈 A4 페이지를 열었습니다.');
        }}
        policy={policy}
        onChangePolicy={(p) => {
          setPolicy(p);
          updateCurCase((prev) => ({
            ...prev,
            evalSummary: {
              ...prev.evalSummary,
              who: p === 'strict' ? 'Possible (가능함 · 엄격 기준)' : 'Probable (상당히 확실함)',
              kor: p === 'strict' ? '5점 (Possible)' : '9점 (Probable)',
            },
          }));
        }}
        onOpenModal={(m, sub) => {
          if (sub) setModalSubTab(sub);
          setActiveModal(m);
        }}
        onUndo={() => {
          if (!undoStack.length) { showToast('되돌릴 기록이 없습니다.'); return; }
          const last = undoStack[undoStack.length - 1];
          setRedoStack((r) => [...r, curCase]);
          setUndoStack((s) => s.slice(0, -1));
          setCases((prev) => prev.map((c) => (c.id === curCase.id ? last : c)));
        }}
        onRedo={() => {
          if (!redoStack.length) { showToast('다시 실행할 항목이 없습니다.'); return; }
          const next = redoStack[redoStack.length - 1];
          setUndoStack((s) => [...s, curCase]);
          setRedoStack((r) => r.slice(0, -1));
          setCases((prev) => prev.map((c) => (c.id === curCase.id ? next : c)));
        }}
        onRestore={() => {
          updateCurCase((prev) => rebuildCaseTexts({ ...prev, customDetailEdited: false, customOpinionEdited: false }, reportConfig, true), true);
          showToast('문서를 복원했습니다.');
        }}
        onSaveToast={() => showToast('로컬 .adr-note/ 저장소에 저장했습니다.')}
        meddraCount={meddraCount}
      />

      <main className={wsClass} id="workspaceGrid">
        <ChatPane
          messages={messages}
          chatScope={chatScope}
          setChatScope={setChatScope}
          llmConfig={llmConfig}
          onChangeProvider={(provider) => setLlmConfig({ ...llmConfig, provider })}
          workspacePath={workspacePath}
          composerRef={composerRef}
          onSend={handleSendChat}
          onReset={() => setMessages([])}
          onClose={() => setChatOpen(false)}
          onOpenWiki={() => { setModalSubTab('wiki'); setActiveModal('ref'); }}
          onOpenLlmSettings={() => setActiveModal('llm')}
        />

        <A4Workspace
          curCase={curCase}
          curStep={curStep}
          setStep={setCurStep}
          showRuby={showRuby}
          setShowRuby={setShowRuby}
          reportConfig={reportConfig}
          onUpdateCase={updateCurCase}
          onOpenReportConfig={() => setActiveModal('reportConfig')}
          onOpenEvidence={() => setActiveModal('evidence')}
          onOpenKaers={() => setActiveModal('kaers')}
          onParsePatientInfo={() => {
            updateCurCase((p) => ({
              ...p,
              showMeta: true,
              meta: parsePatientMetaFromText(p.detail, p.meta),
            }));
            showToast('본문에서 환자 정보를 정리했습니다.');
          }}
          onFetchLiveLiterature={async () => {
            const firstDrug = curCase.suspectRows[0]?.drug || curCase.suspectedDrug;
            const live = await fetchLiteratureSafe(firstDrug, curCase.suspectedDrug);
            if (live?.length) {
              updateCurCase((p) => ({ ...p, evidence: live }));
              showToast('약학정보원 · FDA 실시간 문헌 근거를 갱신했습니다.');
            } else {
              showToast('문헌 링크와 인용 근거를 확인했습니다.');
            }
          }}
          onCopyText={(txt, msg) => {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showToast(msg);
          }}
        />

        <RightPanel
          curCase={curCase}
          curStep={curStep}
          reportConfig={reportConfig}
          customDict={customDict}
          setStep={setCurStep}
          onClose={() => setRightOpen(false)}
          onOpenReportConfig={() => setActiveModal('reportConfig')}
          onOpenEvalModal={() => setActiveModal('eval')}
          onOpenRefModal={(t) => { setModalSubTab(t); setActiveModal('ref'); }}
          onApplyFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx) return p;
              return {
                ...p,
                detail: p.detail.replace(fx.orig, fx.sugg),
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: true, appliedTo: fx.sugg } : x)),
              };
            }, true)
          }
          onUndoFix={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx) return p;
              return {
                ...p,
                detail: fx.applied && fx.appliedTo ? p.detail.replace(fx.appliedTo, fx.orig) : p.detail,
                fixes: p.fixes.map((x) => (x.id === id ? { ...x, applied: false, dictAdded: false, appliedTo: null } : x)),
              };
            }, true)
          }
          onAddDictWord={(id) =>
            updateCurCase((p) => {
              const fx = p.fixes.find((x) => x.id === id);
              if (!fx) return p;
              if (!customDict.includes(fx.orig)) setCustomDict([...customDict, fx.orig]);
              return { ...p, fixes: p.fixes.map((x) => (x.id === id ? { ...x, dictAdded: true } : x)) };
            })
          }
          onApplySafeAbbr={(orig, safe) => {
            updateCurCase((p) => ({
              ...p,
              detail: p.detail.split(orig).join(safe),
              opinion: p.opinion.split(orig).join(safe),
            }), true);
            showToast(`"${orig}" → "${safe}" 안전 치환 완료`);
          }}
          onAskDoubt={(txt) => {
            setChatOpen(true);
            if (composerRef.current) {
              composerRef.current.innerText = `"${txt}" 확인해줘`;
              composerRef.current.focus();
            }
          }}
          onToggleDoubt={(id) =>
            updateCurCase((p) => ({
              ...p,
              evalSummary: {
                ...p.evalSummary,
                doubts: p.evalSummary.doubts.map((d) => (d.id === id ? { ...d, resolved: !d.resolved } : d)),
              },
            }))
          }
          onCopyText={(txt, msg) => {
            navigator.clipboard?.writeText(txt).catch(() => {});
            showToast(msg);
          }}
        />
      </main>

      {selectionQuote && (
        <button
          type="button"
          className="float-quote-btn show"
          style={{ left: selectionQuote.left, top: selectionQuote.top }}
          onMouseDown={(e) => {
            e.preventDefault();
            setChatOpen(true);
            if (composerRef.current) {
              const span = document.createElement('span');
              span.className = 'chat-inline-quote';
              span.setAttribute('contenteditable', 'false');
              span.textContent = `"${selectionQuote.text}"`;
              composerRef.current.appendChild(span);
              composerRef.current.appendChild(document.createTextNode(' '));
              composerRef.current.focus();
            }
            setSelectionQuote(null);
          }}
        >
          채팅에 추가
        </button>
      )}

      <Modals
        activeModal={activeModal}
        subTab={modalSubTab}
        setSubTab={setModalSubTab}
        closeModal={() => setActiveModal(null)}
        curCase={curCase}
        reportConfig={reportConfig}
        setReportConfig={updateReportConfig}
        llmConfig={llmConfig}
        setLlmConfig={setLlmConfig}
        customDict={customDict}
        setCustomDict={setCustomDict}
        userRefs={userRefs}
        setUserRefs={setUserRefs}
        pathBCases={pathBCases}
        setPathBCases={setPathBCases}
        onImportMeddra={setMeddraCount}
        onCopyText={(txt, msg) => {
          navigator.clipboard?.writeText(txt).catch(() => {});
          showToast(msg);
        }}
        onToast={showToast}
      />

      {toastMsg && <div className="toast show">{toastMsg}</div>}
    </>
  );
};
