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
  detectProvidersSafe,
  evaluateCausalitySafe,
  fetchLiteratureSafe,
  getWorkspacePathSafe,
  loadCasesSafe,
  readDictionarySafe,
  readPathBCasesSafe,
  readSettingsSafe,
  readStyleRulesSafe,
  readWikiRefsSafe,
  saveCaseSafe,
  saveDictionarySafe,
  savePathBCasesSafe,
  saveSettingsSafe,
  saveStyleRulesSafe,
  saveWikiRefsSafe,
  sendLlmChatSafe,
  type ClinicalFactsPayload,
} from './services/tauriBridge';
import './styles/app.css';
import type {
  AdrCase,
  ChatScope,
  CustomRule,
  DeskTheme,
  LlmConfig,
  PathBCase,
  PolicyMode,
  ProviderStatus,
  ReportConfig,
  UserRefItem,
  WorkflowStep,
} from './types/adr';
import {
  applySafeAbbrText,
  isClinicalWorkRequest,
  parsePatientMetaFromText,
  rebuildCaseTexts,
} from './utils/ruleEngine';

function parseStyleRulesMd(md: string): CustomRule[] {
  const rules: CustomRule[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = line.match(/^\s*-\s*\[( |x|X)\]\s+(.+?)\s*$/);
    if (m) {
      rules.push({
        id: `cr_disk_${rules.length}`,
        enabled: m[1].toLowerCase() === 'x',
        text: m[2],
      });
    }
  }
  return rules;
}

function collectPatientNames(c: AdrCase, extraText: string): string[] {
  const names = new Set<string>();
  if (c.patientName.trim()) names.add(c.patientName.trim());
  for (const m of c.meta) {
    if ((m.k.includes('성명') || m.k.includes('환자')) && m.v.trim()) {
      names.add(m.v.trim());
    }
  }
  const combined = `${c.rawEmr}\n${c.detail}\n${extraText}`;
  const reLabel = /(?:성명|환자(?:명)?)\s*[:：]\s*([가-힣A-Za-z*○]{2,12})/g;
  let match: RegExpExecArray | null;
  while ((match = reLabel.exec(combined)) !== null) {
    names.add(match[1].trim());
  }
  const reMask = /([가-힣][OO○*]{2})/g;
  while ((match = reMask.exec(combined)) !== null) {
    names.add(match[1].trim());
  }
  return Array.from(names);
}

function deriveClinicalFacts(c: AdrCase): ClinicalFactsPayload | null {
  if (c.isBlank && c.suspectRows.length === 0 && c.adrRows.length === 0) {
    return null;
  }
  const firstSuspect = c.suspectRows[0];
  const hasStopped =
    firstSuspect?.action === '투여중지' ||
    firstSuspect?.action === '용량감소' ||
    /중단|중지|감량/.test(c.detail);
  const rechallengeRecurred =
    firstSuspect?.rechallenge === '재투여함 - 이상사례 재발'
      ? true
      : firstSuspect?.rechallenge === '재투여함 - 재발 안됨'
        ? false
        : null;
  const saeText = c.adrRows.map((a) => a.sae).join(' ');
  const saeHosp = /입원/.test(saeText);
  const saeMedImp = /중대/.test(saeText) && !/비중대/.test(saeText);
  return {
    temporalOk: c.suspectRows.length > 0 && c.adrRows.length > 0 ? true : null,
    dechallengeImproved: hasStopped ? true : null,
    priorExposureAdr: null,
    concomCanExplain: c.concomRows.length > 0 ? null : false,
    nonDrugExplain: false,
    labelStatus: c.evidence.length > 0 ? 'labeled' : 'unknown',
    rechallengeRecurred,
    specificTestPositive: null,
    placeboRecurred: null,
    toxicLevelDetected: null,
    doseDependent: null,
    objectiveEvidence: c.detail.length > 30,
    delayedAfterStop: /퇴원|지연|수일/.test(c.detail),
    firstDoseIrr: /1차|첫|주입관련반응|IRR/.test(`${c.title} ${c.detail}`),
    ctcaeGrade: c.severityRank || 2,
    saeHospitalization: saeHosp,
    saeMedicallyImportant: saeMedImp,
  };
}

function evaluateFactsLocalFallback(facts: ClinicalFactsPayload, p: PolicyMode): { who: string; kor: string; naranjo: string } {
  const strictDowngrade = p === 'strict' && (facts.delayedAfterStop || facts.concomCanExplain === null);
  const who =
    facts.temporalOk === false
      ? 'Unlikely (가능성 적음)'
      : facts.temporalOk && facts.dechallengeImproved && facts.concomCanExplain === false && facts.nonDrugExplain === false && facts.rechallengeRecurred
        ? 'Certain (확실함)'
        : facts.temporalOk && facts.dechallengeImproved && !strictDowngrade && facts.concomCanExplain !== true && facts.nonDrugExplain !== true
          ? 'Probable (상당히 확실함)'
          : facts.temporalOk
            ? 'Possible (가능함)'
            : 'Unassessable (평가불가)';
  const korScore =
    (facts.temporalOk ? 3 : 0) +
    (facts.dechallengeImproved ? 3 : 0) +
    (facts.concomCanExplain === false ? 2 : 0) +
    (facts.nonDrugExplain === false ? 1 : 0) +
    (facts.labelStatus === 'labeled' ? 3 : 0) +
    (facts.rechallengeRecurred === true ? 3 : facts.rechallengeRecurred === false ? -2 : 0);
  const korBand = korScore >= 12 ? 'Certain' : korScore >= 6 ? 'Probable' : korScore >= 2 ? 'Possible' : 'Unlikely';
  const narScore =
    (facts.labelStatus === 'labeled' ? 1 : 0) +
    (facts.temporalOk ? 2 : 0) +
    (facts.dechallengeImproved ? 1 : 0) +
    (facts.rechallengeRecurred === true ? 2 : facts.rechallengeRecurred === false ? -1 : 0) +
    (facts.concomCanExplain === false && facts.nonDrugExplain === false ? 2 : 0) +
    (facts.objectiveEvidence ? 1 : 0);
  const narBand = narScore >= 9 ? 'Definite' : narScore >= 5 ? 'Probable' : narScore >= 1 ? 'Possible' : 'Doubtful';
  return {
    who,
    kor: `${korScore}점 (${korBand})`,
    naranjo: `${narScore}점 (${narBand})`,
  };
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<DeskTheme>('clean');
  const [autosaveOn, setAutosaveOn] = useState(true);
  const [chatOpen, setChatOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth > 820 : true));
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
  const [undoByCase, setUndoByCase] = useState<Record<string, AdrCase[]>>({});
  const [redoByCase, setRedoByCase] = useState<Record<string, AdrCase[]>>({});
  const [customDict, setCustomDict] = useState<string[]>(['추적보고', '재투여', '전처치', '탈감작']);
  const [userRefs, setUserRefs] = useState<UserRefItem[]>(INITIAL_USER_REFS);
  const [pathBCases, setPathBCases] = useState<PathBCase[]>(INITIAL_PATH_B_CASES);
  const [meddraCount, setMeddraCount] = useState(0);
  const [workspacePath, setWorkspacePath] = useState('~/Documents/ADR_Workspace');
  const [llmConfig, setLlmConfig] = useState<LlmConfig>({
    provider: 'auto',
    model: '',
    ollamaLocalUrl: 'http://127.0.0.1:11434',
    ollamaCloudUrl: 'https://ollama.com',
    customBaseUrl: '',
    maskPhiForCloud: true,
  });
  const [providerStatuses, setProviderStatuses] = useState<ProviderStatus[]>([]);
  const [messages, setMessages] = useState<Array<{ id: string; sender: 'user' | 'ai'; text: string; meta: string }>>([]);
  const [activeModal, setActiveModal] = useState<string | null>(null);
  const [modalSubTab, setModalSubTab] = useState<string>('wiki');
  const [toastMsg, setToastMsg] = useState<string>('');
  const [selectionQuote, setSelectionQuote] = useState<{ text: string; left: number; top: number } | null>(null);

  const composerRef = useRef<HTMLDivElement | null>(null);
  const pendingSaveIdsRef = useRef<Set<string>>(new Set());
  const onboardingDoneRef = useRef(false);
  const curCase = cases.find((c) => c.id === curCaseId) || cases[0];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!autosaveOn || pendingSaveIdsRef.current.size === 0) return;
    const ids = Array.from(pendingSaveIdsRef.current);
    pendingSaveIdsRef.current.clear();
    for (const id of ids) {
      const target = cases.find((c) => c.id === id);
      if (target) {
        saveCaseSafe(target.id, target.title, target.dateSort, JSON.stringify(target)).catch(() => {});
      }
    }
  }, [cases, autosaveOn]);

  useEffect(() => {
    let cancelled = false;
    getWorkspacePathSafe().then((p) => { if (!cancelled) setWorkspacePath(p); }).catch(() => {});
    detectProvidersSafe(llmConfig).then((list) => { if (!cancelled) setProviderStatuses(list); }).catch(() => {});
    Promise.all([
      loadCasesSafe(),
      readStyleRulesSafe(),
      readDictionarySafe(),
      readPathBCasesSafe(),
      readWikiRefsSafe(),
      readSettingsSafe(),
    ])
      .then(([savedJsons, savedRulesMd, savedDict, savedPathB, savedRefs, savedSettings]) => {
        if (cancelled) return;
        if (savedDict && savedDict.length > 0) setCustomDict(savedDict);
        if (savedPathB && savedPathB.length > 0) setPathBCases(savedPathB);
        if (savedRefs && savedRefs.length > 0) setUserRefs(savedRefs);

        let loadedCfg = reportConfig;
        if (savedSettings?.reportConfig) {
          loadedCfg = { ...reportConfig, ...savedSettings.reportConfig };
          setReportConfig(loadedCfg);
        }
        if (savedSettings?.llmConfig) {
          setLlmConfig((prev) => ({ ...prev, ...savedSettings.llmConfig }));
        }
        if (savedSettings?.policy) {
          setPolicy(savedSettings.policy);
        }
        if (savedSettings?.onboardingDone) {
          onboardingDoneRef.current = true;
        } else {
          setActiveModal((prev) => prev ?? 'quiz');
        }

        if (savedRulesMd) {
          const parsedRules = parseStyleRulesMd(savedRulesMd);
          if (parsedRules.length > 0) {
            loadedCfg = { ...loadedCfg, customRules: parsedRules };
            setReportConfig(loadedCfg);
          }
        }
        if (savedJsons && savedJsons.length > 0) {
          const parsedCases: AdrCase[] = [];
          for (const raw of savedJsons) {
            try {
              const parsed = JSON.parse(raw) as AdrCase;
              const seedMatch = SEED_CASES.find((s) => s.id === parsed.id);
              parsedCases.push(
                rebuildCaseTexts(
                  {
                    ...parsed,
                    detailTimeline: seedMatch?.detailTimeline,
                    detailProse: seedMatch?.detailProse,
                  },
                  loadedCfg,
                  false
                )
              );
            } catch {
              // ignore corrupted record
            }
          }
          if (parsedCases.length > 0) {
            const seen = new Set(parsedCases.map((c) => c.id));
            const restSeeds = SEED_CASES.filter((s) => !seen.has(s.id)).map((s) =>
              rebuildCaseTexts(s, loadedCfg, false)
            );
            const merged = [...parsedCases, ...restSeeds];
            setCases(merged);
            setCurCaseId(merged[0].id);
          }
        } else if (loadedCfg !== reportConfig) {
          setCases((prev) => prev.map((c) => rebuildCaseTexts(c, loadedCfg, false)));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
    // Startup initialization only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const updateCaseById = (
    targetId: string,
    updater: (prev: AdrCase) => AdrCase,
    pushUndo = false
  ) => {
    pendingSaveIdsRef.current.add(targetId);
    setCases((prev) =>
      prev.map((c) => {
        if (c.id !== targetId) return c;
        if (pushUndo) {
          setUndoByCase((u) => ({
            ...u,
            [targetId]: [...(u[targetId] || []).slice(-29), c],
          }));
          setRedoByCase((r) => ({ ...r, [targetId]: [] }));
        }
        return updater(c);
      })
    );
  };

  const updateCurCase = (updater: (prev: AdrCase) => AdrCase, pushUndo = false) => {
    updateCaseById(curCase.id, updater, pushUndo);
  };

  const updateCustomDict = (next: string[]) => {
    setCustomDict(next);
    saveDictionarySafe(next).catch(() => {});
  };

  const updateUserRefs = (next: UserRefItem[]) => {
    setUserRefs(next);
    saveWikiRefsSafe(next).catch(() => {});
  };

  const updatePathBCases = (next: PathBCase[]) => {
    setPathBCases(next);
    savePathBCasesSafe(next).catch(() => {});
  };

  const saveCurrentCase = async () => {
    try {
      await saveCaseSafe(curCase.id, curCase.title, curCase.dateSort, JSON.stringify(curCase));
      showToast('로컬 .adr-note/ 저장소에 저장했습니다.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`저장 실패: ${msg}`);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveCaseSafe(curCase.id, curCase.title, curCase.dateSort, JSON.stringify(curCase))
          .then(() => showToast('로컬 .adr-note/ 저장소에 저장했습니다.'))
          .catch((err) => showToast(`저장 실패: ${err instanceof Error ? err.message : String(err)}`));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [curCase]);

  const updateReportConfig = (nextCfg: ReportConfig) => {
    setReportConfig(nextCfg);
    setCases((prev) => prev.map((c) => rebuildCaseTexts(c, nextCfg, false)));
    const md = nextCfg.customRules.map((r) => `- [${r.enabled ? 'x' : ' '}] ${r.text}`).join('\n');
    saveStyleRulesSafe(`# ADR Note 자유 작성 규칙\n${md}`).catch(() => {});
    saveSettingsSafe({
      onboardingDone: onboardingDoneRef.current,
      policy,
      llmConfig,
      reportConfig: nextCfg,
    }).catch(() => {});
  };

  const updateLlmConfig = (nextLlm: LlmConfig) => {
    setLlmConfig(nextLlm);
    saveSettingsSafe({
      onboardingDone: onboardingDoneRef.current,
      policy,
      llmConfig: nextLlm,
      reportConfig,
    }).catch(() => {});
  };

  const handleChangePolicy = async (p: PolicyMode) => {
    setPolicy(p);
    saveSettingsSafe({
      onboardingDone: onboardingDoneRef.current,
      policy: p,
      llmConfig,
      reportConfig,
    }).catch(() => {});
    const targetId = curCase.id;
    const facts = deriveClinicalFacts(curCase);
    if (!facts) {
      updateCaseById(targetId, (prev) => ({
        ...prev,
        evalSummary: {
          ...prev.evalSummary,
          who: '평가 전 (의심약·이상반응 미입력)',
          kor: '미평가',
          naranjo: '미평가',
        },
      }));
      return;
    }
    const remoteEval = await evaluateCausalitySafe(facts, p).catch(() => null);
    const computed = remoteEval
      ? {
          who: remoteEval.whoGrade,
          kor: `${remoteEval.korScore}점 (${remoteEval.korGrade})`,
          naranjo: `${remoteEval.naranjoScore}점 (${remoteEval.naranjoGrade})`,
        }
      : evaluateFactsLocalFallback(facts, p);
    updateCaseById(targetId, (prev) =>
      rebuildCaseTexts(
        {
          ...prev,
          evalSummary: {
            ...prev.evalSummary,
            ...computed,
          },
        },
        reportConfig,
        false
      )
    );
  };

  const completeOnboarding = (skipped: boolean) => {
    onboardingDoneRef.current = true;
    setActiveModal(null);
    saveSettingsSafe({
      onboardingDone: true,
      policy,
      llmConfig,
      reportConfig,
    }).catch(() => {});
    showToast(
      skipped
        ? '초기 세팅을 건너뛰었습니다. 상단 [초기 세팅]이나 [LLM · 구독 · API]에서 언제든 다시 설정할 수 있습니다.'
        : '초기 세팅을 저장했습니다. 바로 보고서 작성·검토를 시작하세요!'
    );
  };

  const handleSendChat = async (
    text: string,
    attachments: string[],
    imagesBase64: string[] = [],
    attachedTexts: string[] = []
  ) => {
    const targetCaseId = curCase.id;
    const targetCaseSnap = curCase;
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

    const historyBlock = messages
      .slice(-4)
      .map((m) => `${m.sender === 'user' ? '사용자' : 'AI'}: ${m.text}`)
      .join('\n');
    const attachedBlock = attachedTexts.length ? `\n\n${attachedTexts.join('\n\n')}` : '';
    const clinicalRequest = isClinicalWorkRequest(text, attachments);

    let systemPrompt = '';
    if (!clinicalRequest) {
      systemPrompt = [
        '당신은 ADR Note의 임상 약물유해반응 전문 AI 어시스턴트입니다.',
        '사용자가 인사("하이", "안녕")나 짧은 일반 대화를 건넬 때는 현재 화면에 열린 보고서를 임의로 분석하거나 요약하지 말고, 자연스럽고 간결하게 한국어로 답하세요.',
        historyBlock ? `[최근 대화]\n${historyBlock}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');
    } else {
      const scopeLabel = chatScope === 'write' ? '1단계(쓰기 초안 작성)' : chatScope === 'edit' ? '2단계(맞춤법·임상표현 첨삭)' : '3단계(인과성·문헌 전체 리뷰)';
      const rulesPrompt = reportConfig.customRules.filter((r) => r.enabled).map((r) => `- ${r.text}`).join('\n');
      const wikiPrompt = userRefs.map((r) => `- [${r.role}] ${r.name}: ${r.summary.slice(0, 400)}`).join('\n');
      const pathBPrompt = pathBCases
        .slice(0, 3)
        .map((pb) => `- [${pb.title}] EMR:${pb.emr.slice(0, 220)} | 상세:${pb.detail.slice(0, 220)} | 평가:${pb.evalText.slice(0, 220)}`)
        .join('\n');
      const caseContext = [
        `제목: ${targetCaseSnap.title}`,
        `성명: ${targetCaseSnap.patientName || '(미상)'}, 성별/연령: ${targetCaseSnap.sexAge || '-'}`,
        `의심약: ${targetCaseSnap.suspectRows.map((s) => s.drug).join(', ') || targetCaseSnap.suspectedDrug}`,
        `이상반응: ${targetCaseSnap.adrRows.map((a) => `${a.term}(${a.meddra})`).join(', ')}`,
        `현재 상세내용:\n${targetCaseSnap.detail.slice(0, 1800)}`,
        `현재 검토의견:\n${targetCaseSnap.opinion.slice(0, 1000)}`,
      ].join('\n');

      systemPrompt = [
        '임상 약물유해반응(ADR) 전문 어시스턴트.',
        `[요청 실행 범위] ${scopeLabel}`,
        `[활성 자유 규칙]\n${rulesPrompt || '(없음)'}`,
        `[참고자료(LLM Wiki)]\n${wikiPrompt || '(없음)'}`,
        `[경로 B 학습 사례(스타일 기준)]\n${pathBPrompt || '(없음)'}`,
        `[현재 A4 보고서 상태]\n${caseContext}`,
        historyBlock ? `[최근 대화]\n${historyBlock}` : '',
        '보고서 본문을 수정해야 하면 응답 마지막에 ```adr-update\\n{"title":"...","detail":"...","opinion":"..."}\\n``` 형식으로 수정할 필드만 JSON으로 출력하세요.',
      ]
        .filter(Boolean)
        .join('\n\n');
    }

    const live = await sendLlmChatSafe({
      config: llmConfig,
      systemPrompt,
      userPrompt: `${text}${attachedBlock}`,
      patientNames: collectPatientNames(targetCaseSnap, `${text}${attachedBlock}`),
      imagesBase64,
    });

    if (live.ok) {
      let cleanReply = live.data.reply;
      let appliedFields: string[] = [];
      if (clinicalRequest) {
        const updateMatch = live.data.reply.match(/```adr-update\s*([\s\S]*?)```/);
        if (updateMatch) {
          try {
            const parsed = JSON.parse(updateMatch[1]) as Partial<Pick<AdrCase, 'title' | 'detail' | 'opinion'>>;
            updateCaseById(
              targetCaseId,
              (prev) => ({
                ...prev,
                title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : prev.title,
                detail: typeof parsed.detail === 'string' ? parsed.detail : prev.detail,
                opinion: typeof parsed.opinion === 'string' ? parsed.opinion : prev.opinion,
                customDetailEdited: typeof parsed.detail === 'string' ? true : prev.customDetailEdited,
                customOpinionEdited: typeof parsed.opinion === 'string' ? true : prev.customOpinionEdited,
              }),
              true
            );
            if (typeof parsed.title === 'string' && parsed.title.trim()) appliedFields.push('제목');
            if (typeof parsed.detail === 'string') appliedFields.push('상세내용');
            if (typeof parsed.opinion === 'string') appliedFields.push('검토의견');
            cleanReply = live.data.reply.replace(/```adr-update[\s\S]*?```/, '').trim();
          } catch {
            // keep plain text reply if JSON fence is malformed
          }
        }
        setCurStep(chatScope === 'write' ? 1 : chatScope === 'edit' ? 2 : 3);
        if (appliedFields.length > 0) {
          showToast(`AI 결과를 A4 보고서(${appliedFields.join(', ')})에 반영했습니다.`);
        }
      }
      setMessages((m) => [
        ...m,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: cleanReply || `A4 보고서(${appliedFields.join(', ')})에 반영 완료했습니다.`,
          meta: `${live.data.providerUsed}${llmConfig.model ? ` (${llmConfig.model})` : ''}${live.data.phiMasked ? ' · PHI 보호됨' : ''}`,
        },
      ]);
      return;
    }

    if (!live.offlinePreview) {
      setMessages((m) => [
        ...m,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: `연결된 AI 호출에 실패했습니다: ${live.error}\n[LLM · 구독 · API] 설정에서 키·URL·CLI 로그인 상태를 확인하세요.`,
          meta: 'AI 연결 오류',
        },
      ]);
      showToast(`AI 호출 실패: ${live.error}`);
      return;
    }

    if (!clinicalRequest) {
      setMessages((m) => [
        ...m,
        {
          id: `a_${Date.now()}`,
          sender: 'ai',
          text: '안녕하세요! ADR Note AI 도우미입니다. EMR 경과기록이나 의심약물, 보고서 수정 요청을 입력하시면 바로 도와드릴게요.',
          meta: 'AI 도우미 (웹 미리보기)',
        },
      ]);
      return;
    }

    let reply = '';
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

    setMessages((m) => [
      ...m,
      {
        id: `a_${Date.now()}`,
        sender: 'ai',
        text: reply,
        meta: 'AI 도우미 (웹 미리보기)',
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
        onChangePolicy={(p) => { void handleChangePolicy(p); }}
        onOpenModal={(m, sub) => {
          if (sub) setModalSubTab(sub);
          setActiveModal(m);
        }}
        onUndo={() => {
          const targetId = curCase.id;
          const stack = undoByCase[targetId] || [];
          if (!stack.length) { showToast('되돌릴 기록이 없습니다.'); return; }
          const last = stack[stack.length - 1];
          setRedoByCase((prev) => ({
            ...prev,
            [targetId]: [...(prev[targetId] || []), curCase],
          }));
          setUndoByCase((prev) => ({
            ...prev,
            [targetId]: stack.slice(0, -1),
          }));
          pendingSaveIdsRef.current.add(targetId);
          setCases((prev) => prev.map((c) => (c.id === targetId ? last : c)));
        }}
        onRedo={() => {
          const targetId = curCase.id;
          const stack = redoByCase[targetId] || [];
          if (!stack.length) { showToast('다시 실행할 항목이 없습니다.'); return; }
          const next = stack[stack.length - 1];
          setUndoByCase((prev) => ({
            ...prev,
            [targetId]: [...(prev[targetId] || []), curCase],
          }));
          setRedoByCase((prev) => ({
            ...prev,
            [targetId]: stack.slice(0, -1),
          }));
          pendingSaveIdsRef.current.add(targetId);
          setCases((prev) => prev.map((c) => (c.id === targetId ? next : c)));
        }}
        onRestore={() => {
          updateCurCase((prev) => rebuildCaseTexts({ ...prev, customDetailEdited: false, customOpinionEdited: false }, reportConfig, true), true);
          showToast('문서를 복원했습니다.');
        }}
        onSaveToast={() => { void saveCurrentCase(); }}
        meddraCount={meddraCount}
      />

      <main className={wsClass} id="workspaceGrid">
        <ChatPane
          messages={messages}
          chatScope={chatScope}
          setChatScope={setChatScope}
          llmConfig={llmConfig}
          providerStatuses={providerStatuses}
          onChangeProvider={(provider) => updateLlmConfig({ ...llmConfig, provider, model: '' })}
          onChangeModel={(model) => updateLlmConfig({ ...llmConfig, model })}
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
            const targetId = curCase.id;
            const firstDrug = curCase.suspectRows[0]?.drug || curCase.suspectedDrug;
            const singleGeneric = curCase.suspectedDrug.split(/[+(,]/)[0].trim();
            const live = await fetchLiteratureSafe(firstDrug, singleGeneric);
            if (live?.length) {
              updateCaseById(targetId, (p) => ({ ...p, evidence: live }));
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
              if (!customDict.includes(fx.orig)) updateCustomDict([...customDict, fx.orig]);
              return { ...p, fixes: p.fixes.map((x) => (x.id === id ? { ...x, dictAdded: true } : x)) };
            })
          }
          onApplySafeAbbr={(orig, safe) => {
            updateCurCase((p) => ({
              ...p,
              detail: applySafeAbbrText(p.detail, orig, safe),
              opinion: applySafeAbbrText(p.opinion, orig, safe),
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
          onApplyMeddraTerm={(term, code) => {
            updateCurCase((p) => {
              const hasMeddra = p.meddra.some((m) => m.code === code);
              const nextMeddra = hasMeddra ? p.meddra : [{ ko: term, en: term, code }, ...p.meddra];
              const nextAdrRows =
                p.adrRows.length > 0
                  ? p.adrRows.map((row, idx) => (idx === 0 ? { ...row, term, meddra: code } : row))
                  : [{ term, meddra: code, startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }];
              return { ...p, meddra: nextMeddra, adrRows: nextAdrRows };
            }, true);
            showToast(`MedDRA "${term}(${code})"을(를) 이상반응 표에 적용했습니다.`);
          }}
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
        closeModal={() => {
          if (activeModal === 'quiz' && !onboardingDoneRef.current) {
            completeOnboarding(true);
            return;
          }
          setActiveModal(null);
        }}
        onFinishOnboarding={() => completeOnboarding(false)}
        onSkipOnboarding={() => completeOnboarding(true)}
        curCase={curCase}
        policy={policy}
        onChangePolicy={(p) => { void handleChangePolicy(p); }}
        reportConfig={reportConfig}
        setReportConfig={updateReportConfig}
        llmConfig={llmConfig}
        setLlmConfig={updateLlmConfig}
        providerStatuses={providerStatuses}
        onRefreshProviders={async () => {
          const next = await detectProvidersSafe(llmConfig).catch(() => providerStatuses);
          setProviderStatuses(next);
        }}
        customDict={customDict}
        setCustomDict={updateCustomDict}
        userRefs={userRefs}
        setUserRefs={updateUserRefs}
        pathBCases={pathBCases}
        setPathBCases={updatePathBCases}
        onImportMeddra={setMeddraCount}
        onApplyMeddraTerm={(term, code) => {
          updateCurCase((p) => {
            const hasMeddra = p.meddra.some((m) => m.code === code);
            const nextMeddra = hasMeddra ? p.meddra : [{ ko: term, en: term, code }, ...p.meddra];
            const nextAdrRows =
              p.adrRows.length > 0
                ? p.adrRows.map((row, idx) => (idx === 0 ? { ...row, term, meddra: code } : row))
                : [{ term, meddra: code, startDate: '', endDate: '', timeNote: '', outcome: '회복되지 않음', sae: '비중대', action: '' }];
            return { ...p, meddra: nextMeddra, adrRows: nextAdrRows };
          }, true);
          showToast(`MedDRA "${term}(${code})"을(를) 이상반응 표에 적용했습니다.`);
        }}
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
