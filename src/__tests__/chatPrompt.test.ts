import { describe, expect, test } from 'vitest';
import { DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import type { AdrCase, LiteratureItem } from '../types/adr';
import { buildReportSystemPrompt, formatOfficialEvidenceBlock } from '../utils/chatPrompt';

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
    expect(prompt).toContain('"WHO-UMC" 같은 판정 도구 약어를 직접 노출하지 않는다');
    expect(prompt).toContain('causality.who');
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
    expect(prompt).toContain('자연스러운 한국어 줄글 문단');
    expect(prompt).toContain('딱딱한 항목 라벨 나열을 피하고');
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

test('edit and review request decision questions and fresh confirmed answers without changing write prompts', () => {
  const base = { history: '', reportConfig: DEFAULT_REPORT_CONFIG, userRefs: [], pathBCases: [], curCase: syntheticCase };
  for (const scope of ['edit', 'review'] as const) {
    const prompt = buildReportSystemPrompt({ ...base, scope, confirmedAnswers: [{ id: 'a', question: '중단?', options: [], status: 'answered', selectedOption: '예' }, { id: 'b', question: '오래된 답?', options: [], status: 'reopened', selectedOption: '아니오' }] });
    expect(prompt).toContain('questions'); expect(prompt).toContain('targetDrug'); expect(prompt).toContain('중단?'); expect(prompt).not.toContain('오래된 답?'); expect(prompt).toContain('[기존 검토의견 비교]');
  }
  expect(buildReportSystemPrompt({ ...base, scope: 'write' })).not.toContain('targetDrug');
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
