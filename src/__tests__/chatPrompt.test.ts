import { buildStepAPrompt } from '../utils/promptStages';
import { describe, expect, test } from 'vitest';
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LiteratureItem } from '../types/adr';
import { buildQuestionSystemPrompt, buildReportSystemPrompt, classifyChatIntent, formatOfficialEvidenceBlock } from '../utils/chatPrompt';

const syntheticCase: AdrCase = {
  id: 'syn-1',
  dateSort: '2026-12-01',
  dateBadge: '12/01',
  shortLabel: '합성 사례',
  patientName: '',
  regNo: '',
  sexAge: '여/60세',
  dept: '내과',
  dx: '고혈압',
  isBlank: false,
  showMeta: true,
  showOpinion: true,
  meta: [],
  suspectedDrug: '합성약 A',
  severityRank: 1,
  title: '합성 보고서',
  rawEmr: '',
  adrRows: [{ term: '발진', meddra: '', startDate: '2026-12-01', endDate: '', timeNote: '', outcome: '회복중', sae: '비중대', action: '' }],
  suspectRows: [{
    drug: '합성약 A (SyntheticA)',
    kpicQuery: '합성약 A',
    dose: '1',
    doseNote: '100mg',
    freq: '1',
    interval: '1',
    startDate: '2026-12-01',
    endDate: '',
    indication: '',
    meddraCode: '',
    action: '투여중지',
    rechallenge: '재투여하지 않음',
    lot: '',
  }],
  concomRows: [],
  detail: '투약 후 발진 발생',
  opinion: '',
  fixes: [],
  evalSummary: {
    who: '미평가',
    kor: '미평가',
    naranjo: '미평가',
    ctcae: '미평가',
    conditions: [],
    kaersBox: '',
    emrBox: '',
    doubts: [],
  },
  timeline: [],
  evidence: [],
  meddra: [],
  lastStep: 3,
};

describe('chat intent routing for chat-style questions', () => {
  test.each([
    ['지금까지 대화 내용 요약해줘', 'question'],
    ['현재 보고서의 내용을 세 줄로 요약해줘', 'question'],
    ['이 환자 케이스 정리해줘', 'question'],
    ['발진의 일반적인 원인 약물에는 어떤 것이 있어?', 'question'],
    ['리뷰 결과가 어때?', 'question'],
    ['이 내용으로 ADR 보고서 초안을 작성해줘', 'report'],
    ['본문에 반영해줘', 'report'],
    ['대화 내용을 보고서 본문에 요약해줘', 'report'],
    ['본문에 요약해줘', 'report'],
    ['본문에 세 줄로 요약해줘', 'report'],
    ['본문에 핵심 내용만 요약해줘', 'report'],
    ['본문으로 정리해줘', 'report'],
    ['본문에 적힌 내용을 요약해줘', 'question'],
    ['보고서에 적힌 내용을 요약해줘', 'question'],
    ['본문에 있는 내용을 요약해줘', 'question'],
    ['이 보고서를 검토해줘', 'report'],
    ['EMR 정리해서 보고서 작성해줘', 'report'],
    ['첨삭 진행해줘', 'report'],
    [
      '다음 항목들의 메드라 코드 알려줘\n1. HTN\n2. Hyper TG\n3. Dyslpidemia\n4. Severe fatty liver\n5. DM\n6. Coronary atherosclerosis\n7. Carotid atherosclerosis\n8. ezefeno 투여 중단 후에도 지속되는 다리 부종',
      'question',
    ],
    ['다음 약물들 상호작용 알려줘\n1. 아스피린\n2. 와파린\n3. 이부프로펜\n4. 아목시실린\n5. 메트포르민', 'question'],
    ['1. 고혈압\n2. 당뇨\n3. 이상지질혈증\n4. 지방간\n5. 부종\n위 항목 영문명 알려줘', 'question'],
    ['보고서 작성하고 이상반응 표에 메드라 코드 반영해줘', 'report'],
    ['이 표현을 어떻게 쓰면 좋을까요?', 'question'],
    ['문장을 정리해서 고쳐줘', 'report'],
    ['문장을 자연스럽게 다듬어줘', 'report'],
    ['표에 이상반응을 반영해줘', 'report'],
    ['표에서 빠진 날짜를 채워줘', 'report'],
    ['본문을 자연스럽게 수정해 주실 수 있나요?', 'report'],
    ['표에서 누락 항목을 반영해 주실 수 있나요?', 'report'],
  ] as const)('%s → %s', (text, intent) => {
    expect(classifyChatIntent(text)).toBe(intent);
  });

  test('long clinical paste without a question cue still uses the report path', () => {
    const emr = '2026-11-01 내원. 합성약 A 투여 시작. 2026-11-02 두드러기 발생. 합성약 A 중단. 항히스타민제 투여 후 호전. '.repeat(12);
    expect(emr.length).toBeGreaterThan(300);
    expect(classifyChatIntent(emr)).toBe('report');
  });

  test('attachments keep the explicit report path', () => {
    expect(classifyChatIntent('정리해줘', ['파일: emr.txt'])).toBe('report');
  });
});

describe('chatPrompt evidence injection', () => {
  test('formatOfficialEvidenceBlock distinguishes verified excerpts from link-only fallbacks', () => {
    const items: LiteratureItem[] = [
      {
        drug: 'SyntheticA (PubMed)',
        role: '3순위 · PubMed (NCBI)',
        status: '학술 문헌',
        quote: 'Cutaneous rash after SyntheticA exposure (Drug Saf, 2024)',
        sourceLabel: 'PubMed 12345678 ↗',
        url: 'https://pubmed.ncbi.nlm.nih.gov/12345678/',
      },
      {
        drug: '합성약 A',
        role: '1순위 · 약학정보원 / 식약처',
        status: '직접 링크 연결됨 (본문 미추출)',
        quote: '공식 상세·검색 페이지가 연결되었습니다.',
        sourceLabel: '합성약 A 상세 ↗',
        url: 'https://nedrug.mfds.go.kr/searchDrug?itemName=합성약',
      },
    ];
    const block = formatOfficialEvidenceBlock(items);
    expect(block).toContain('[3순위 · PubMed (NCBI)] SyntheticA (PubMed) (PubMed 12345678): Cutaneous rash after SyntheticA exposure (Drug Saf, 2024) [https://pubmed.ncbi.nlm.nih.gov/12345678/]');
    expect(block).toContain('허가사항 본문 미추출 — 인용 문구를 추정하지 말 것');
  });

  test('buildReportSystemPrompt injects [조회된 공식 문헌 근거] and citation guard in review scope', () => {
    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: syntheticCase,
      evidence: [
        {
          drug: 'SyntheticA (OpenFDA)',
          role: '2순위 · FDA 라벨',
          status: '외부 공신력 문헌 ✓',
          quote: '“Rash occurred in 12% of patients.”',
          sourceLabel: 'OpenFDA (SyntheticA) ↗',
          url: 'https://api.fda.gov/drug/label.json?search=id:%22abc%22',
        },
      ],
    });
    expect(prompt).toContain('[조회된 공식 문헌 근거]');
    expect(prompt).toContain('Rash occurred in 12% of patients.');
    expect(prompt).toContain('제공되지 않은 PMID·DOI·라벨 문구를 임의로 생성하지 않는다');
  });

  test('review keeps the WHO-UMC abbreviation out of the opinion prose', () => {
    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: syntheticCase,
    });
    expect(prompt).toContain('평가 도구 이름(WHO-UMC·CTCAE)을 필요한 곳에 자연스럽게 연결한다');
    expect(prompt).not.toContain('판정 도구 약어 없이 등급과 근거를');
    expect(prompt).toContain('JSON의 who 형식은 유지한다');
    expect(prompt).toContain('"causality": {');
    expect(prompt).not.toContain('인과성(WHO-UMC)');
  });

  test('buildReportSystemPrompt instructs natural flowing Korean prose (줄글) for review opinion', () => {
    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: syntheticCase,
    });
    expect(prompt).toContain('의심약마다 보고된 반응별 판정(pairs[].who와 일치)');
    expect(prompt).toContain('대체원인과 한계를 서술한다');
  });

  test('buildReportSystemPrompt in edit scope preserves long EMR context, asks for exact formulation matching, revisedDetail, and choice questions', () => {
    const tailOrder = '2026-11-26 처방: 합성진통서방정 세미 1정 PO';
    const longDetail = `${'합성 경과기록 내용 '.repeat(140)}\n${tailOrder}`;
    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'edit',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: { ...syntheticCase, detail: longDetail },
    });
    expect(prompt).toContain(tailOrder);
    expect(prompt).toContain('revisedDetail');
    expect(prompt).toContain('options');
    expect(prompt).toContain('본문 처방의 정확한 전체 제품명을 우선 제안');
  });
});

test('rule hierarchy reaches report prompts and excludes disabled rules', () => {
  const config = {
    ...DEFAULT_REPORT_CONFIG,
    customRules: [{ id: 'off', text: '해제한 공통 규칙', enabled: false }],
  };
  const edit = buildReportSystemPrompt({
    history: '',
    scope: 'edit',
    reportConfig: config,
    userRefs: [],
    pathBCases: [],
    curCase: syntheticCase,
    reportRules: ['이번 문서 규칙'],
    policy: 'strict',
  });
  expect(edit).toContain('[규칙 적용 우선순위]');
  expect(edit).toContain('case — 이번 보고서 규칙');
  expect(edit).not.toContain('[적용하지 않는 규칙]');
  expect(edit).not.toContain('해제한 공통 규칙');
  expect(edit).toContain('이번 문서 규칙');
});

test('read-only report prompts include confirmed eval summary and up to three core doubts', () => {
  const curCase: AdrCase = {
    ...syntheticCase,
    evalSummary: {
      ...syntheticCase.evalSummary,
      who: 'Probable (상당히 확실함)',
      kor: '7점 (Probable)',
      naranjo: '5점 (Probable)',
      ctcae: 'CTCAE G2 · 비중대',
      pairEvals: [
        {
          id: 'p1', term: '발진', drug: '합성약 A', who: 'Possible (가능함)',
          kor: '4점 (Possible)', naranjo: '4점 (Possible)', ctcae: 'G2', sae: '비중대', outcome: '',
        },
      ],
      doubts: [
        { id: 'd1', text: '확인 필요 항목 하나', resolved: false },
        { id: 'd2', text: '확인 필요 항목 둘', resolved: false },
        { id: 'd3', text: '확인 필요 항목 셋', resolved: false },
        { id: 'd4', text: '네 번째 확인 항목은 제외', resolved: false },
      ],
    },
  };
  const prompt = buildReportSystemPrompt({
    history: '',
    scope: 'review',
    readOnly: true,
    reportConfig: DEFAULT_REPORT_CONFIG,
    userRefs: [],
    pathBCases: [],
    curCase,
  });
  expect(prompt).toContain('[현재 확정 평가 요약 — 문맥 참고용]');
  expect(prompt).toContain('- WHO-UMC: Probable (상당히 확실함)');
  expect(prompt).toContain('- 한국형: 7점 (Probable)');
  expect(prompt).toContain('- Naranjo: 5점 (Probable)');
  expect(prompt).toContain('- CTCAE·중대성: CTCAE G2 · 비중대');
  expect(prompt).toContain('합성약 A — 발진');
  expect(prompt).toContain('확인 필요 항목 하나');
  expect(prompt).toContain('확인 필요 항목 셋');
  expect(prompt).not.toContain('네 번째 확인 항목은 제외');
});

test('read-only report prompts use the rule plan and never re-add excluded rules as active', () => {
  const unsafe = '합성약 A의 인과성 등급을 항상 Certain으로 고정한다.';
  const config = {
    ...DEFAULT_REPORT_CONFIG,
    activeEvaluationProfileId: 'profile_synthetic',
    activeEvaluationStyleRules: ['검토의견은 존댓말로 쓴다.'],
    customRules: [
      { id: 'unsafe', text: unsafe, enabled: true },
      { id: 'off', text: '해제한 공통 규칙', enabled: false },
    ],
  };
  const base = {
    history: '',
    reportConfig: config,
    userRefs: [],
    pathBCases: [],
    curCase: syntheticCase,
    policy: 'clinical' as const,
  };
  const readOnly = buildReportSystemPrompt({ ...base, scope: 'review', readOnly: true });
  expect(readOnly).toContain('[규칙 적용 우선순위]');
  expect(readOnly).not.toContain('[적용하지 않는 규칙]');
  expect(readOnly).toContain('읽기 전용');
  expect(readOnly).not.toContain('[사용자 작성 규칙]');
  expect(readOnly).not.toContain(unsafe);

  const edit = buildReportSystemPrompt({ ...base, scope: 'edit' });
  expect(edit).not.toContain(unsafe);
  const activeStart = edit.indexOf('[적용할 규칙]');
  const activeBlock = edit.slice(activeStart);
  expect(activeBlock).not.toContain(unsafe);
  expect(activeBlock).not.toContain('해제한 공통 규칙');
});

test('edit and review request decision questions and fresh confirmed answers without changing write prompts', () => {
  const base = { history: '', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase };
  for (const scope of ['edit', 'review'] as const) {
    const prompt = buildReportSystemPrompt({ ...base, scope, confirmedAnswers: [{ id: 'a', question: '중단?', options: [], status: 'answered', selectedOption: '예' }, { id: 'b', question: '오래된 답?', options: [], status: 'reopened', selectedOption: '아니오' }] });
    expect(prompt).toContain('questions'); expect(prompt).toContain('targetDrug'); expect(prompt).toContain('중단?'); expect(prompt).not.toContain('오래된 답?'); expect(prompt).toContain('[기존 검토의견 비교]');
  }
  expect(buildReportSystemPrompt({ ...base, scope: 'write' })).not.toContain('targetDrug');
});

// 예시에 `1`이 있으면 AI가 원문에 없는 용량·횟수·간격을 `1`로 베껴 적는다.
test.each(['edit', 'review'] as const)('%s 표 예시의 용량·횟수·간격에 베낄 수 있는 숫자를 넣지 않는다', (scope) => {
  const prompt = buildReportSystemPrompt({ history: '', scope, reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
  const cells = [...prompt.matchAll(/"(?:dose|freq|interval)":\s*"([^"]*)"/g)].map((match) => match[1]);
  // 교정은 두 표, 리뷰는 약 목록 하나를 예시로 보여 준다.
  expect(cells).toHaveLength(scope === 'edit' ? 6 : 3);
  expect(cells.filter((value) => /\d/.test(value))).toEqual([]);
});

test('첨삭, 짧은 리뷰, 긴 원문 추출이 용량·횟수·투여간격의 뜻을 같은 말로 알려 준다', () => {
  const promptOf = (scope: 'edit' | 'review') => buildReportSystemPrompt({ history: '', scope, reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
  for (const prompt of [promptOf('edit'), promptOf('review'), buildStepAPrompt({ spans: [] })]) {
    expect(prompt).toContain('하루 2회(12시간마다) → 2와 0.5');
    expect(prompt).toContain('하루 1회로 짐작하지 말고 둘 다 비운다');
    expect(prompt).toContain('한 번에 쓴 양을 doseNote에 적었어도 drug에서 함량을 빼지 않는다');
    expect(prompt).toMatch(/"dose":\s*"",\s*"doseNote":\s*""/);
  }
});

test('long report text is not cut by an app-defined prompt limit', () => {
  const tailMarker = 'SYNTHETIC_PROMPT_TAIL_AFTER_TWELVE_THOUSAND_CHARS';
  const longDetail = `${'합성 경과 기록 '.repeat(1600)}${tailMarker}`;
  expect(longDetail.length).toBeGreaterThan(12_000);
  const prompt = buildReportSystemPrompt({
    history: '',
    scope: 'edit',
    reportConfig: DEFAULT_REPORT_CONFIG,
    userRefs: [],
    pathBCases: [],
    curCase: { ...syntheticCase, detail: longDetail },
  });
  expect(prompt).toContain(tailMarker);
  expect(prompt).not.toContain('입력 길이 제한');
});

test('question prompts receive the same rule application hierarchy as report prompts', () => {
  const prompt = buildQuestionSystemPrompt(
    '',
    '- 활성 공통 규칙',
    '- 이번 문서 규칙',
    {
      ...DEFAULT_REPORT_CONFIG,
      customRules: [{ id: 'visible', text: '활성 공통 규칙', enabled: true }],
    },
    'clinical',
  );
  expect(prompt).toContain('[규칙 적용 우선순위]');
  expect(prompt).toContain('profile — 평가 방식');
  expect(prompt).toContain('활성 공통 규칙');
  expect(prompt).toContain('이번 문서 규칙');
});

test('evidence blocks keep all verified items and excerpts', () => {
  const evidence = Array.from({ length: 4 }, (_, index) => ({
    drug: `합성약 ${index}`,
    role: `후보 ${index}`,
    status: '학술 문헌 ✓',
    quote: `합성 근거 ${index} ${'상세 '.repeat(200)}`,
    sourceLabel: `합성 출처 ${index}`,
    url: `https://pubmed.ncbi.nlm.nih.gov/${12345670 + index}/`,
  }));
  const block = formatOfficialEvidenceBlock(evidence);
  expect(block).toContain('합성약 3');
  expect(block).toContain('상세 '.repeat(200).trim());
});

test('fresh confirmed answers include provenance and supplemental context', () => {
 const prompt = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase, confirmedAnswers: [{ id: 'a', question: '중단?', options: [], status: 'answered', selectedOption: '예', answerSource: 'clinician', supplementalQuote: '추가 근거' }] });
 expect(prompt).toContain('clinician'); expect(prompt).toContain('추가 근거');
});

test('review gives a complete questions JSON example the parser can consume', () => {
 const prompt = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase });
 expect(prompt).toContain('"questions": [{ "question":');
 expect(prompt).toContain('"options": [{ "label":');
 expect(prompt).toContain('questions: []');
});

test('question metadata does not ask the model to assert an answer source', () => {
 const prompt = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase });
 expect(prompt).not.toContain('evidenceQuote, source, supplemental');
 expect(prompt).toContain('facts는 slot, value, source, evidence');
});

test('review asks safety and other separate concerns without inventing clinical facts', () => {
 const prompt = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase });
 for (const slot of ['sae', 'attribution', 'conflict', 'history', 'onset', 'record_gap']) expect(prompt).toContain(slot);
 expect(prompt).toContain('단회 투여 완료'); expect(prompt).toContain('활력징후'); expect(prompt).toContain('중대성은 빈 문자열'); expect(prompt).toContain('재투여는 모름');
});

test('characterizes four past-case example fields in write, edit, review, and read-only prompts', () => {
 const past = {
  id: 'past-synthetic',
  title: '과거 합성 제목 PAST_TITLE_A1',
  emr: '과거 합성 EMR PAST_EMR_B2',
  detail: '과거 합성 상세 PAST_DETAIL_C3',
  evalText: '과거 합성 평가 PAST_EVAL_D4',
 };
 const markers = ['PAST_TITLE_A1', 'PAST_EMR_B2', 'PAST_DETAIL_C3', 'PAST_EVAL_D4'];
 const build = (scope: 'write' | 'edit' | 'review', readOnly = false) => buildReportSystemPrompt({
  history: '',
  scope,
  reportConfig: DEFAULT_REPORT_CONFIG,
  userRefs: [],
  pathBCases: [past],
  curCase: syntheticCase,
  readOnly,
 });
 for (const scope of ['write', 'edit', 'review'] as const) {
  const prompt = build(scope);
  for (const marker of markers) expect(prompt, `${scope} ${marker}`).toContain(marker);
 }
 const readOnlyPrompt = build('review', true);
 for (const marker of markers) expect(readOnlyPrompt).not.toContain(marker);
});

test('review and write JSON examples contain no realistic fake patient values or ellipsis placeholders', () => {
 const review = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
 for (const fake of ['여/68세', '154cm', '박소연', '39.4°C', '9점 (Probable)', '"opinion": "..."', '"title": "..."', '저혈당', '횡문근융해']) {
  expect(review, fake).not.toContain(fake);
 }
 expect(review.split('"meddraTerms"').length - 1).toBe(1);
 const write = buildReportSystemPrompt({ history: '', scope: 'write', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: createBlankCase() });
 expect(write).toContain('"detail": ""');
 expect(write).not.toContain('"causality"');
 expect(write).not.toContain('"reportSplit"');
});

test('short-EMR review prompt shares rechallenge, home-med startDate, fluid/hold concom, diagnosis-matched indication, and patient weight/ward (#239)', () => {
 const review = buildReportSystemPrompt({ history: '', scope: 'review', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase });
 expect(review).toContain('전처치');
 expect(review).toContain('재투여함 - 재발 안됨');
 expect(review).toContain('재투여함 - 결과 모름');
 expect(review).toContain('지참약');
 expect(review).toContain('수액');
 expect(review).toContain('보류(hold)');
 expect(review).toContain('진단명·기저질환·처방 맥락');
 expect(review).toContain('약 이름만 보고 적응증을 추정하지 않으며');
 expect(review).toContain('"weight": ""');
 expect(review).toContain('"ward": ""');
 expect(review).toContain('"reportDate": ""');
});
