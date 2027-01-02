import fs from 'node:fs';

export const wikiPath = 'docs/development-wiki/workspace.md';

const tsxTests = new Set(['aiTableValuesKept', 'ungradedPair', 'labelQuoteReviewFlow', 'labelQuoteView', 'paperAndLiverTox', 'lltTableNames', 'chatRuleConfirm', 'chatWriteScope', 'whoChoice', 'ruleDelivery', 'ruleSoundness', 'sameListRuleConflict', 'sameListRuleOrder', 'opinionStyleRuleFile', 'settingsReload', 'referencePersistence', 'caseWorkspacePersistence', 'editQuestionsCard', 'questionSourceLinks', 'settingsModal', 'customApiSection', 'workspace.selectionContext', 'appUpdate', 'appUpdateGate', 'chatMarkdown', 'workspace.mascotLog', 'workspace.chatRegressions', 'workspace.writingDock', 'kaersTab', 'kaersAndAdrMeddra', 'meddraLltTable', 'meddraReviewPanel', 'meddraReviewCollapse', 'userRuleGovernance', 'userRuleSettingsIsolation', 'askOnRuleConflict', 'pairRepresentativeLockIsolation', 'evalChecklistEditResetIsolation', 'evalOwnershipAndSeverityIsolation', 'evalSeverityAndResetIsolation', 'evalOwnershipIntegrityMatrix', 'evalEditPreservation']);
const workspaceTests = {
  'workspace.persistence': 'src/__tests__/workspace.persistence.test.tsx',
  'workspace.writing': 'src/__tests__/workspace.writing.test.tsx',
  'workspace.review': 'src/__tests__/workspace.review.test.tsx',
  'workspace.chat': 'src/__tests__/workspace.chat.test.tsx',
  'workspace.selectionContext': 'src/__tests__/workspace.selectionContext.test.tsx',
  'appUpdate': 'src/__tests__/appUpdate.test.tsx',
  'appUpdateGate': 'src/__tests__/appUpdateGate.test.tsx',
  'workspace.mascotLog': 'src/__tests__/workspace.mascotLog.test.tsx',
};

export const workspaceTestTargets = Object.keys(workspaceTests);

export function testPathFor(name) {
  return workspaceTests[name] ?? `src/__tests__/${name}.test.${tsxTests.has(name) ? 'tsx' : 'ts'}`;
}

/** 영역마다 지켜야 할 workspace.md의 행과 먼저 실행할 테스트. 첫 행이 그 영역의 중심이다. */
export const areas = Object.fromEntries(Object.entries({
  algorithm: [[
    '요청 범위와 작성 규칙',
    '원문과 전송 경계',
    '단문과 장문 분기',
    '사건 시각과 인용',
    '약물 함량과 쌍 연결',
    '정규화와 기록 동일성',
    '척도 문항과 WHO 등급',
    '의견과 확인 답변',
    '표시와 저장 및 복사',
  ], [
    'chatPrompt', 'phiGateIntegration', 'neutralGuidelineLongEmr', 'issue240ConditionsAndLongEmr',
    'gradeRecheckPaths', 'gradeRecheckSignals', 'reviewCaseWhoPipeline', 'pairEval',
    'checklistOfficialScores', 'workspace.persistence', 'kaersTab', 'pairRecordPreservation', 'normalizationMap',
    'clarification', 'opinionWhoAttribution',
  ]],
  writing: [[
    '쓰기 원문과 첨삭본',
    'A4 쓰기 설정과 AI 작성',
    'A4 본문 메모',
    '초안 양식',
    '환자 정보 세트',
    'EMR 발췌·정리 프리셋',
    'AI 복원 지점과 평가 이력',
    '단계별 추론 강도와 프롬프트 구성',
  ], ['workspace.persistence', 'workspace.writing', 'workspace.writingDock', 'workflowBoundaries']],
  proofreading: [[
    '첨삭과 글 위 표시',
    '상세내용 H.1 정리',
    '본문 정리 제안',
    '확인 질문과 리뷰 종료',
    '확인 질문의 판단 위임과 답변 충돌',
    '날짜와 약물 표',
    '날짜와 제안 표시의 세부 조건',
    '외래 처방과 교체약 판정',
    '보고서 분리 · 증상 묶기 제안',
    '대화형 제안 조작',
    'AI가 비운 칸과 평가자의 값',
    '선택지 밖의 AI 표 값',
    '보류한 제안과 규칙 승인 뒤 처리',
    '검토의견 문장 다듬기와 규칙 저장',
  ], ['workspace.writing', 'workspace.writingDock', 'adrUpdate', 'adrUpdate.partialDate', 'yearlessDates', 'confirmProposals', 'proofreadingRun', 'workflowBoundaries', 'editQuestionsCard', 'questionSourceLinks', 'clarification', 'dateGaps', 'clinicalInvariants']],
  review: [[
    '평가 방식과 근거',
    'WHO-UMC 기준표',
    '의견의 약물 귀속',
    '평가 문항 잠금',
    '중립 거버넌스 · 비파괴 초장문 EMR',
    '리뷰 진행 · 재시도',
    '리뷰 실행 순서와 문헌 전달',
    '평가 방식 적용과 늦은 결과 차단',
    '환자 정보 추출과 줄글 검토의견',
    '상세내용 H.1 정리',
    '확인 질문과 리뷰 종료',
    '보고서 분리 · 증상 묶기 제안',
    'AI가 비운 칸과 평가자의 값',
    '근거 보존과 역할 분담',
    '수치와 날짜의 근거 판정',
    '횟수·투여간격을 원문과 대조하지 않는 이유',
    '용량·횟수·투여간격의 표기',
    '보류한 제안과 규칙 승인 뒤 처리',
    'AI 판단 보존과 근거 없는 서술 확인',
    'KAERS 8탭 진입',
    'KAERS / ICH E2B(R3) 보고 완성도 감사',
    'MedDRA LLT 표 · 복사 · 문맥 해석 · 리뷰 표준 용어',
    'MedDRA 확정 기준 · 자동 매핑 · 근거 재검증',
    'MedDRA 코드 표기와 공용 확정 규칙',
    '표의 한글 LLT명과 코드',
  ], ['workspace.review', 'ungradedPair', 'noHarm', 'noHarmMetrics', 'reversedOnset', 'whoChoice', 'kaersTab', 'evalChecklist', 'pairEval', 'pairAttributionIntegrity', 'pairMatchingAndEdits', 'pairOwnershipIntegrity', 'pairRecordPreservation', 'compoundDrugIdentity', 'opinionWhoAttribution', 'whoRecheckAttribution', 'checklistLocksBridge', 'pairRepresentativeLockIsolation', 'evalChecklistEditResetIsolation', 'evalOwnershipAndSeverityIsolation', 'evalSeverityAndResetIsolation', 'incompleteScaleDisplay', 'evalOwnershipIntegrityMatrix', 'evalEditPreservation', 'checklistOfficialScores', 'caseCausality', 'workflowBoundaries', 'clinicalInvariants', 'evalHarness', 'workspace.mascotLog', 'meddraReviewTerms', 'meddraReviewPanel', 'meddraReviewCollapse', 'meddraReviewWorkflow', 'meddraLltTable', 'meddraConfirmationRegression', 'labelQuote', 'labelQuotePick', 'labelQuoteReviewFlow', 'labelQuoteView', 'paperAndLiverTox', 'lltTableNames', 'numericGuardAutoApply', 'numericGuardBoundaryFixes', 'numericGuardTableValues', 'numericTableRows', 'numericDosing', 'numericLabTableDates', 'numericLabTableEdgeCases', 'opinionTimeline', 'realAnswerReplay', 'evidencePreservation', 'aiResultPreserved', 'aiTableValuesKept', 'stepCOpinionRecovery', 'drugIdentityAndDoseAttribution', 'reviewGuardrailsPrecision', 'pr219ReviewFixes', 'pr219AdditionalReview', 'aiFactAuthority', 'aiPolicyAcceptance', 'aiPolicyFollowupFixes', 'gradeRecheck', 'gradeRecheckSignals', 'gradeRecheckPaths', 'clarification']],
  chat: [[
    '채팅 입력',
    '채팅 선택 카드와 메시지 편집',
    '채팅 맥락과 규칙 우선순위',
    '챗봇 읽기 전용 조회 및 문서 한정 규칙',
    '채팅에서 규칙으로 다루는 말',
    '채팅 문맥과 후속 요청',
    '채팅 제안 카드와 입력 해석',
    '의학 질문의 출처',
    '대화형 제안 조작',
    '문서별 대화',
    'LLM 대기 · 재시도',
    '확인 질문의 판단 위임과 답변 충돌',
    '검토 요지 주입 계약',
    'MedDRA 후속 질문과 코드 조회',
    'MedDRA LLT 표 · 복사 · 문맥 해석 · 리뷰 표준 용어',
    'MedDRA 확정 기준 · 자동 매핑 · 근거 재검증',
  ], ['workspace.chat', 'workspace.chatRegressions', 'chatActions', 'chatRequestPlan', 'chatWriteScope', 'chatRuleEntry', 'chatRuleAnswer', 'chatRuleConfirm', 'chatPrompt', 'workflowBoundaries', 'useAiWorkflow', 'useAiWorkflow.regressions', 'chatResult', 'medicalSources', 'meddraLookup', 'meddraChatBoundary', 'meddraChatSources', 'meddraTable', 'meddraContextLookup', 'meddraChatFlow', 'meddraLltTable', 'meddraConfirmationRegression', 'chatMarkdown', 'workspace.selectionContext', 'workspace.mascotLog']],
  privacy: [[
    '오프라인 PHI 비식별화 · 전송 전 확인',
    '등록번호와 이름의 마스킹 범위',
    '검토 요지 주입 계약',
    'AI 제공자 연결',
    'LLM 대기 · 재시도',
  ], ['phiMask', 'workspace.chat', 'usePhiGate', 'phiGate', 'phiGateIntegration', 'reviewSendPreview', 'llmFallback']],
  settings: [[
    '간편 설정',
    '상단 도구',
    '화면 · UI/UX 설정·원문 전환과 3D AI 작동 효과',
    '앱과 AI 도우미 아이콘',
    '의학 API 설정과 확장 사전',
    'MedDRA 임포트 · 상태 표시',
    '평가 방식 설정 화면',
    '긴 글에서 규칙 후보 뽑기',
    '검토의견 문장 다듬기와 규칙 저장',
    '채팅 맥락과 규칙 우선순위',
    '채팅에서 규칙으로 다루는 말',
    'AI 제공자 연결',
    '사내 OpenAI 호환 API 모델 목록',
    '단계별 추론 강도와 프롬프트 구성',
    '화면과 설정의 세부 동작',
    '모달 상태와 파일 구성',
    '저장과 업데이트',
  ], ['reportConfig', 'workspace.chat', 'useAppSettings', 'useOpinionStyleRules', 'settingsModal', 'customApiSection', 'appUpdate', 'appUpdateGate', 'userRuleGovernance', 'ruleGradeGate', 'userRuleFactGuardReview', 'userRuleSettingsIsolation', 'ruleDelivery', 'ruleSoundness', 'sameListRuleConflict', 'sameListRuleOrder', 'ruleToneLength', 'opinionStyleRuleFile', 'settingsReload', 'pendingSettings', 'referencePersistence', 'askOnRuleConflict']],
  persistence: [[
    '저장과 업데이트',
    'AI 복원 지점과 평가 이력',
    '문서별 대화',
    '쓰기 원문과 첨삭본',
    '중립 거버넌스 · 비파괴 초장문 EMR',
  ], ['workspace.persistence', 'reportConfig', 'persistence', 'caseWorkspacePersistence', 'caseSearch']],
  clinical: [[
    '평가 방식과 근거',
    'WHO-UMC 기준표',
    '의견의 약물 귀속',
    '평가 문항 잠금',
    '중단 후 호전 계산',
    '인과성 동기화와 평가 불가 처리',
    'AI 판단 보존과 근거 없는 서술 확인',
    '중대성의 빈 값과 구분',
    'ANC 경계값',
    '임상 기준을 바꿀 때',
    '가드 회귀 방지 기준',
    '근거 보존과 역할 분담',
    '수치와 날짜의 근거 판정',
    '횟수·투여간격을 원문과 대조하지 않는 이유',
    '용량·횟수·투여간격의 표기',
    '외래 처방과 교체약 판정',
    '보고서 분리 · 증상 묶기 제안',
    'KAERS / ICH E2B(R3) 보고 완성도 감사',
    'MedDRA 코드 표기와 공용 확정 규칙',
  ], ['clinicalGolden', 'stopDate', 'evalChecklist', 'pairEval', 'pairAttributionIntegrity', 'pairMatchingAndEdits', 'pairOwnershipIntegrity', 'pairRecordPreservation', 'compoundDrugIdentity', 'opinionWhoAttribution', 'checklistLocksBridge', 'pairRepresentativeLockIsolation', 'evalChecklistEditResetIsolation', 'evalOwnershipAndSeverityIsolation', 'evalSeverityAndResetIsolation', 'incompleteScaleDisplay', 'evalOwnershipIntegrityMatrix', 'evalEditPreservation', 'caseCausality', 'ruleEngine', 'clinicalInvariants', 'evalHarness', 'kaersAndAdrMeddra', 'aiFactAuthority', 'aiPolicyAcceptance', 'aiPolicyFollowupFixes']],
  timeline: [[
    '타임라인과 문헌',
    '동시 투여 묶음과 문헌 매칭',
    '허가사항 문장 인용',
    '허가사항 본문 가져오기',
    'DUR 안내',
    '논문 초록과 LiverTox',
    '표의 이름 칸',
    '날짜와 약물 표',
    '날짜와 제안 표시의 세부 조건',
  ], ['timeline', 'adrUpdate', 'adrUpdate.partialDate', 'yearlessDates', 'workspace.review']],
}).map(([area, [evidence, names]]) => [area, { evidence, tests: names.map(testPathFor) }]));

const readWiki = () => fs.readFileSync(wikiPath, 'utf8');

/** 위키 표의 행을 제목으로 찾는다. 머리글과 구분선은 뺀다. */
export function wikiRows(wiki) {
  const lines = wiki.split(/\r?\n/).filter((line) => /^\| (?!---|영역 \|)/.test(line));
  return new Map(lines.map((line) => [line.slice(2, line.indexOf(' |', 2)), line]));
}

/** 영역에 연결된 행 제목. 제목 하나만 적은 예전 형식도 받는다. */
export const evidenceTitles = (area) => [area.evidence ?? []].flat();

export function validateArea(name, registry = areas, exists = fs.existsSync, wiki = readWiki()) {
  const area = registry[name];
  if (!area) throw new Error(`Unknown area: ${name}. Choose: ${Object.keys(registry).join(', ')}`);
  if (!Array.isArray(area.tests) || !area.tests.length) throw new Error(`Area ${name} must contain at least one test target`);
  for (const file of area.tests) if (!exists(file)) throw new Error(`Missing test target for ${name}: ${file}`);
  const rows = wikiRows(wiki);
  const titles = evidenceTitles(area);
  const missing = titles.filter((title) => !rows.has(title));
  if (!titles.length || missing.length) throw new Error(`Evidence row missing for ${name}: ${missing.join(', ') || '(empty)'} in ${wikiPath}`);
  return area;
}

/** 어느 영역에도 연결되지 않은 행. context로 찾을 수 없는 조건이 생기지 않게 한다. */
export function unmappedRows(registry = areas, wiki = readWiki()) {
  const mapped = new Set(Object.values(registry).flatMap(evidenceTitles));
  return [...wikiRows(wiki).keys()].filter((title) => !mapped.has(title));
}

/**
 * 위키 전체를 읽지 않아도 되도록, 영역에 연결된 행의 원문과 테스트만 모은다.
 * 키워드를 주면 하나라도 들어간 행만 원문으로 싣고, 빠진 행은 제목을 남겨 놓친 조건을 알아볼 수 있게 한다.
 */
export function areaContext(name, keywords = [], registry = areas, exists = fs.existsSync, wiki = readWiki()) {
  const area = validateArea(name, registry, exists, wiki);
  const rows = wikiRows(wiki);
  const titles = evidenceTitles(area);
  const terms = keywords.map((keyword) => keyword.trim().toLowerCase()).filter(Boolean);
  const matches = (title) => !terms.length || terms.some((term) => rows.get(title).toLowerCase().includes(term));
  const shown = titles.filter(matches);
  const omitted = titles.filter((title) => !matches(title));
  if (!shown.length) throw new Error(`No ${name} row contains: ${keywords.join(', ')}. Rows:\n- ${omitted.join('\n- ')}`);
  return [
    `# ${name}: 유지할 동작 (${wikiPath})`,
    ...shown.map((title) => rows.get(title)),
    ...(omitted.length ? [
      `# 키워드가 없어 제목만 표시한 행 ${omitted.length}개 (전체 ${titles.length}개). 관련 있으면 제목을 키워드로 다시 실행`,
      ...omitted.map((title) => `- ${title}`),
    ] : []),
    `# 먼저 실행할 테스트: npm run verify -- quick ${name}`,
    ...area.tests.map((file) => `- ${file}`),
  ].join('\n\n').replace(/\n\n(?=- )/g, '\n');
}
