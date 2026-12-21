import { describe, expect, test, vi } from 'vitest';
import phiFixture from '../../src-tauri/tests/fixtures/phi-cases.json';
import {
  collectPatientNames,
  collectStructuredPhiTerms,
  isCloudPhiConfirmNeeded,
  previewPhiMaskLocal,
  unmaskPhiLocal,
} from '../utils/phiMask';
import { previewPhiMaskSafe } from '../services/tauri/ai';

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: mockInvoke }));
import { createBlankCase, DEFAULT_REPORT_CONFIG } from '../data/seedCases';
import { buildReportSystemPrompt } from '../utils/chatPrompt';
import type { LlmConfig, ProviderStatus } from '../types/adr';

const baseConfig: LlmConfig = {
  provider: 'openAiApi',
  model: '',
  ollamaLocalUrl: 'http://127.0.0.1:11434',
  ollamaCloudUrl: 'https://ollama.com',
  customBaseUrl: '',
  maskPhiForCloud: true,
  confirmPhiBeforeSend: true,
};

describe('phiMask offline de-identification', () => {
  test('masks patient/reporter names, MRN/RRN/DOB/phone/email variants, and extra terms with clean round-trip', () => {
    const raw = [
      '환자명: 이서연 (59/F), 생년월일: 1967-01-01',
      '병록번호: 01234567, 차트번호 24-123456, MRN: A1234567, 외국인번호 900101-5123456',
      '등록번호2405-8831번, 연락처 02-1234-5678 / 010.1234.5678, 이메일 clinician@example.org',
      '보고자: 김지훈 (한국합성병원)',
    ].join('\n');

    const res = previewPhiMaskLocal(raw, [], ['한국합성병원']);
    for (const leaked of [
      '이서연',
      '1967-01-01',
      '01234567',
      '24-123456',
      'A1234567',
      '900101-5123456',
      '2405-8831',
      '02-1234-5678',
      '010.1234.5678',
      'clinician@example.org',
      '김지훈',
      '한국합성병원',
    ]) {
      expect(res.maskedText).not.toContain(leaked);
    }

    expect(res.maskedText).toContain('환자명: [PATIENT_1]');
    expect(res.maskedText).toContain('생년월일: [DOB_1]');
    expect(res.maskedText).toContain('보고자: [REPORTER_1] ([MASK_1])');
    expect(res.items.some((item) => item.category === 'patient' && item.token === '[PATIENT_1]')).toBe(true);
    expect(res.items.some((item) => item.category === 'dob' && item.token === '[DOB_1]')).toBe(true);
    expect(res.items.some((item) => item.category === 'reporter' && item.token === '[REPORTER_1]')).toBe(true);
    expect(res.items.some((item) => item.category === 'email' && item.token === '[EMAIL_1]')).toBe(true);
    expect(res.items.some((item) => item.category === 'custom' && item.token === '[MASK_1]')).toBe(true);
    expect(unmaskPhiLocal(res.maskedText, res.tokens)).toBe(raw);
  });

  test('preserves clinical dates, PMIDs, ISSNs, drug doses, invalid 13-digit numbers, and generic roles', () => {
    const raw = [
      '투약일: 2026-05-12, 발현일 2026.05.14, 용량 500 mg / 1000 mL',
      'PMID: 12345678, ISSN 1234-5678, 로트번호 9999991234567',
      '보고자: 약제팀, 담당약사: 미상',
    ].join('\n');

    const res = previewPhiMaskLocal(raw, ['미상']);
    expect(res.maskedText).toBe(raw);
    expect(res.tokens).toEqual({});
    expect(res.items).toEqual([]);
  });

  test('collectPatientNames excludes generic stop words while keeping real/masked names', () => {
    const blank = createBlankCase();
    const c = {
      ...blank,
      patientName: '박OO',
      meta: [
        { k: '성명', v: '미상' },
        { k: '환자명', v: '이서연' },
      ],
      detail: '환자 최OO 경과 관찰',
    };
    const names = collectPatientNames(c, '성명: 없음');
    expect(names).toContain('박OO');
    expect(names).toContain('이서연');
    expect(names).toContain('최OO');
    expect(names).not.toContain('미상');
    expect(names).not.toContain('없음');
  });

  test('guardian-name meta reaches the assembled prompt and is masked', () => {
    const base = createBlankCase();
    const c = {
      ...base,
      meta: [
        ...base.meta,
        { k: '보호자명', v: '합성이름' },
        { k: '보호자 이름', v: '합성보호자' },
        { k: '환자 이름', v: '합성환자' },
      ],
      detail: '보호자명: 합성이름',
      rawEmr: '환자 이름: 합성환자',
    };
    const prompt = buildReportSystemPrompt({
      history: '',
      scope: 'review',
      reportConfig: DEFAULT_REPORT_CONFIG,
      userRefs: [],
      pathBCases: [],
      curCase: c,
    });
    expect(prompt).toContain('합성이름');
    expect(prompt).toContain('합성보호자');
    const result = previewPhiMaskLocal(
      prompt,
      collectPatientNames(c, ''),
      [],
      collectStructuredPhiTerms(c),
    );
    for (const leaked of ['합성이름', '합성보호자', '합성환자']) {
      expect(result.maskedText, `leaked ${leaked}`).not.toContain(leaked);
    }
    expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(prompt);
  });

  test('isCloudPhiConfirmNeeded respects maskPhiForCloud, confirmPhiBeforeSend, ollamaLocal, and auto order', () => {
    const localFirst: ProviderStatus[] = [
      { id: 'ollamaLocal', label: 'Ollama Local', category: 'local', available: true, detail: '', models: ['llama3'] },
      { id: 'openAiApi', label: 'OpenAI', category: 'api_key', available: true, detail: '', models: ['gpt'] },
    ];
    const cloudFirst: ProviderStatus[] = [
      { id: 'openAiApi', label: 'OpenAI', category: 'api_key', available: true, detail: '', models: ['gpt'] },
    ];

    expect(isCloudPhiConfirmNeeded({ ...baseConfig, maskPhiForCloud: false }, cloudFirst)).toBe(false);
    expect(isCloudPhiConfirmNeeded({ ...baseConfig, confirmPhiBeforeSend: false }, cloudFirst)).toBe(false);
    expect(isCloudPhiConfirmNeeded({ ...baseConfig, provider: 'ollamaLocal' }, localFirst)).toBe(false);
    expect(isCloudPhiConfirmNeeded({ ...baseConfig, provider: 'auto' }, localFirst)).toBe(false);
    expect(
      isCloudPhiConfirmNeeded(
        { ...baseConfig, provider: 'auto', fallbackOrder: ['openAiApi', 'ollamaLocal'] },
        localFirst
      )
    ).toBe(true);
    expect(isCloudPhiConfirmNeeded(baseConfig, cloudFirst)).toBe(true);

    // 텍스트 전용 ollamaLocal만 있으면 이미지 요청은 클라우드 비전 공급자로 라우팅되므로 확인창이 필요하다.
    const textOnlyLocalAndGemini: ProviderStatus[] = [
      { id: 'ollamaLocal', label: 'Ollama Local', category: 'local', available: true, detail: '', models: ['qwen2.5:14b'] },
      { id: 'geminiApi', label: 'Gemini', category: 'api_key', available: true, detail: '', models: ['gemini-2.5-flash'] },
    ];
    expect(
      isCloudPhiConfirmNeeded({ ...baseConfig, provider: 'auto', confirmPhiBeforeSend: false }, textOnlyLocalAndGemini, true)
    ).toBe(true);
    // 명시적 ollamaLocal이라도 :cloud 태그 모델은 클라우드 전송 확인창이 필요하다.
    expect(
      isCloudPhiConfirmNeeded({ ...baseConfig, provider: 'ollamaLocal', model: 'qwen3-vl:235b-cloud', confirmPhiBeforeSend: false }, localFirst, true)
    ).toBe(true);
  });

  test('masks labeled patient name alongside unsuffixed age while preserving vitals, dates, stent sizes, and doses', () => {
    const sample =
      '환자명 : 합성환자 남성 72\n2026-11-24 SBP : 58, DBP : 38, NRS : 4, Tridol 50mg/1ml inj, Xience-sky 3.0(48)';
    const masked = previewPhiMaskLocal(sample, ['합성환자']);
    expect(masked.maskedText).toContain('환자명 : [PATIENT_1] 남성 72');
    expect(masked.maskedText).not.toContain('합성환자');
    expect(masked.maskedText).toContain('2026-11-24');
    expect(masked.maskedText).toContain('SBP : 58');
    expect(masked.maskedText).toContain('DBP : 38');
    expect(masked.maskedText).toContain('NRS : 4');
    expect(masked.maskedText).toContain('50mg/1ml');
    expect(masked.maskedText).toContain('3.0(48)');
  });

  test('ignores prompt status phrases such as 확인되지 않음 and 보고서에 기록됨', () => {
    const promptLines = '환자 성명: 확인되지 않음\n등록번호: 확인되지 않음\n환자 성명: 보고서에 기록됨';
    const masked = previewPhiMaskLocal(promptLines, []);
    expect(masked.maskedText).toBe(promptLines);
    expect(masked.items).toEqual([]);
  });

  test('collects 환자이름 and 환자 이름 meta keys but not a generic Patient symptom phrase', () => {
    const c = {
      ...createBlankCase(),
      meta: [
        { k: '환자이름', v: '합성이름' },
        { k: '환자 이름', v: '합성둘' },
        { k: '환자나이', v: '65' },
      ],
    };
    const names = collectPatientNames(c, 'Patient: fever and rash');
    expect(names).toContain('합성이름');
    expect(names).toContain('합성둘');
    expect(names).not.toContain('65');
    expect(names.join(' ')).not.toContain('fever');
    expect(previewPhiMaskLocal('환자이름: 합성이름', names).maskedText).toBe('환자이름: [PATIENT_1]');
  });

  test('collects core and spaced name variants without treating patient age as a name', () => {
    const c = {
      ...createBlankCase(),
      patientName: '이서연 (59/F)',
      meta: [
        { k: '환자나이', v: '65' },
        { k: '환자명', v: '홍 길동 남성 72' },
        { k: '환자 성명', v: '김철수 (70/F)' },
      ],
    };
    const names = collectPatientNames(c, '');
    expect(names).toContain('이서연');
    expect(names).toContain('홍 길동');
    expect(names).toContain('홍길동');
    expect(names).toContain('김철수');
    expect(names).not.toContain('65');
    expect(previewPhiMaskLocal('65 mg', names, [], []).maskedText).toBe('65 mg');
  });

  test('collects structured identifiers separately from manual words and includes the title in name collection', () => {
    const c = {
      ...createBlankCase(),
      title: '환자명: 이서연',
      regNo: 'AB123456',
      meta: [
        { k: '생년월일', v: '1970-01-01' },
        { k: '주소', v: '서울시 합성구 123' },
        { k: '연락처', v: '010-1234-5678' },
        { k: '보고자', v: '김지훈' },
        { k: '환자나이', v: '65' },
      ],
    };
    expect(collectStructuredPhiTerms(c)).toEqual([
      { category: 'reg', value: 'AB123456' },
      { category: 'dob', value: '1970-01-01' },
      { category: 'address', value: '서울시 합성구 123' },
      { category: 'phone', value: '010-1234-5678' },
      { category: 'reporter', value: '김지훈' },
    ]);
    expect(collectPatientNames(c, '')).toContain('이서연');
  });

  test('shared synthetic PHI cases match the same shape in the offline TS engine', () => {
    type FixtureCase = {
      name: string;
      text: string;
      patientNames: string[];
      extraTerms: string[];
      structuredTerms: Array<{ category: 'reg' | 'dob' | 'phone' | 'address' | 'reporter'; value: string }>;
      expectedShape: string;
      mustNotContain: string[];
      mustContain: string[];
      restore: boolean;
    };
    const fixture = phiFixture as unknown as { cases: FixtureCase[] };
    const categoryLabels: Record<string, string> = {
      patient: 'PATIENT',
      reporter: 'REPORTER',
      rrn: 'RRN',
      reg: 'REG',
      dob: 'DOB',
      phone: 'PHONE',
      email: 'EMAIL',
      address: 'ADDRESS',
      custom: 'MASK',
    };
    for (const item of fixture.cases) {
      const result = previewPhiMaskLocal(
        item.text,
        item.patientNames,
        item.extraTerms,
        item.structuredTerms,
      );
      let shape = result.maskedText;
      for (const masked of result.items) {
        shape = shape.split(masked.token).join(`[${categoryLabels[String(masked.category)] ?? String(masked.category)}]`);
      }
      expect(shape, item.name).toBe(item.expectedShape);
      for (const leaked of item.mustNotContain) {
        expect(result.maskedText, `${item.name}: leaked ${leaked}`).not.toContain(leaked);
      }
      for (const kept of item.mustContain) {
        expect(result.maskedText, `${item.name}: missing ${kept}`).toContain(kept);
      }
      if (item.restore) {
        expect(unmaskPhiLocal(result.maskedText, result.tokens), item.name).toBe(item.text);
      }
    }
  });

  test('mock cloud request body masks address lines while keeping the dose delimiter and round-trip', () => {
    const system = '보고서 작성';
    const user = '주소: 가상특별시 합성대로 123번길 45 101동 202호\n거주지: 가상시 모의로 9 / 투약량: 50mg';
    const combined = `${system}\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n${user}`;
    const result = previewPhiMaskLocal(combined, [], [], []);
    for (const leaked of ['가상특별시', '101동', '202호', '모의로']) {
      expect(result.maskedText, `leaked ${leaked}`).not.toContain(leaked);
    }
    expect(result.maskedText).toContain('/ 투약량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(combined);
  });

  test.each([
    {
      label: 'slashes',
      user: '주소: 가상시 합성로 12 / 연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg',
      kept: [' / 연락처: ', ' / 거주지: ', ' / 투약량: 50mg'],
    },
    {
      label: 'commas',
      user: '주소: 가상시 합성로 12, 연락처: 010-0000-0000, 거주지: 모의시 예제로 34 101동 202호, 투약량: 50mg',
      kept: [', 연락처: ', ', 거주지: ', ', 투약량: 50mg'],
    },
    {
      label: 'semicolons',
      user: '주소: 가상시 합성로 12; 연락처: 010-0000-0000; 거주지: 모의시 예제로 34 101동 202호; 투약량: 50mg',
      kept: ['; 연락처: ', '; 거주지: ', '; 투약량: 50mg'],
    },
    {
      label: 'vertical bars',
      user: '주소: 가상시 합성로 12 | 연락처: 010-0000-0000 | 거주지: 모의시 예제로 34 101동 202호 | 투약량: 50mg',
      kept: [' | 연락처: ', ' | 거주지: ', ' | 투약량: 50mg'],
    },
    {
      label: 'slashes without spaces',
      user: '주소: 가상시 합성로 12/연락처: 010-0000-0000/거주지: 모의시 예제로 34 101동 202호/투약량: 50mg',
      kept: ['/연락처: ', '/거주지: ', '/투약량: 50mg'],
    },
    {
      label: 'a newline and a second address on the same line',
      user: '주소: 가상시 합성로 12\n연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg',
      kept: ['\n연락처: ', ' / 거주지: ', ' / 투약량: 50mg'],
    },
    {
      label: 'a note and full-width unit digits',
      user: '주소: 가상시 합성로 12 / 비고: 전달 / 거주지: 모의시 예제로 34 １０１동 ２０２호 / 투약량: 50mg',
      kept: [' / 비고: 전달', ' / 거주지: ', ' / 투약량: 50mg'],
    },
  ])('mock cloud request body masks every address joined by $label', ({ user, kept }) => {
    const combined = `보고서 작성\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n${user}`;
    const result = previewPhiMaskLocal(combined, [], [], []);
    for (const leaked of [
      '가상시',
      '합성로',
      '모의시',
      '예제로',
      '101동',
      '202호',
      '１０１동',
      '２０２호',
      '010-0000-0000',
    ]) {
      expect(result.maskedText, `leaked ${leaked}`).not.toContain(leaked);
    }
    expect(result.maskedText).toContain('보고서 작성\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n');
    for (const keptValue of kept) {
      expect(result.maskedText, `missing ${keptValue}`).toContain(keptValue);
    }
    expect(result.maskedText).toContain('[ADDRESS_2]');
    expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(combined);
  });

  test('previewPhiMaskSafe falls back to the local engine when the IPC preview fails', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
    mockInvoke.mockRejectedValueOnce(new Error('ipc unavailable'));
    const text =
      '주소: 가상시 합성로 12 / 연락처: 010-0000-0000 / 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg';
    try {
      const result = await previewPhiMaskSafe({ text, patientNames: [] });
      expect(result.maskedText).not.toContain('모의시');
      expect(result.maskedText).not.toContain('101동');
      expect(result.maskedText).toContain(' / 거주지: ');
      expect(result.maskedText).toContain(' / 투약량: 50mg');
      expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(text);
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
      mockInvoke.mockReset();
    }
  });

  test('consecutive and compound address labels replace each value exactly once', () => {
    const cases: Array<[string, string, string]> = [
      [
        'empty address before a residence label',
        '주소: 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg',
        '주소: 거주지: [ADDRESS] / 투약량: 50mg',
      ],
      [
        'empty address before a second address',
        '주소: 주소: 가상시 합성로 12',
        '주소: 주소: [ADDRESS]',
      ],
      [
        'shipping address label',
        '주소: 가상시 합성로 12 / 배송주소: 모의시 예제로 34 / 용량: 50mg',
        '주소: [ADDRESS] / 배송주소: [ADDRESS] / 용량: 50mg',
      ],
    ];
    for (const [label, text, expected] of cases) {
      const result = previewPhiMaskLocal(text, [], [], []);
      let shape = result.maskedText;
      for (const item of result.items) {
        shape = shape.split(item.token).join(`[${String(item.category).toUpperCase()}]`);
      }
      expect(shape, label).toBe(expected);
      // A leftover or nested bracket would mean two replacements overlapped.
      const withoutTokens = result.maskedText.replace(/\[[A-Z]+_\d+\]/g, '');
      expect(withoutTokens, label).not.toContain('[');
      expect(withoutTokens, label).not.toContain(']');
      expect(unmaskPhiLocal(result.maskedText, result.tokens), label).toBe(text);
    }
  });

  test.each([
    [
      'no separator',
      '주소: 가상시합성동거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1]거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
    [
      'a space',
      '주소: 가상시 합성동 거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1] 거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
    [
      'a tab',
      '주소: 가상시 합성동\t거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1]\t거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
    [
      'a slash',
      '주소: 가상시 합성동/거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1]/거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
    [
      'a comma',
      '주소: 가상시 합성동,거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1],거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
    [
      'a semicolon',
      '주소: 가상시 합성동;거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1];거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
    [
      'a vertical bar',
      '주소: 가상시 합성동|거주지: 모의시 예제로 34 / 투약량: 50mg',
      '주소: [ADDRESS_1]|거주지: [ADDRESS_2] / 투약량: 50mg',
    ],
  ])('address boundary %s separates the value from the confirmed label', (label, text, expected) => {
    const result = previewPhiMaskLocal(text, [], [], []);
    expect(result.maskedText, label).toBe(expected);
    for (const leaked of ['가상시', '합성동', '모의시', '예제로']) {
      expect(result.maskedText, `${label}: leaked ${leaked}`).not.toContain(leaked);
    }
    expect(result.maskedText).toContain('/ 투약량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens), label).toBe(text);
  });

  test.each([
    '가나다라마바사주소',
    '가나다라마바사아주소',
    '가나다라마바사아자주소',
    '가나다라마바사아자차주소',
  ])('a separated long compound label stays intact: %s', (label) => {
    const text = `주소: 가상시 합성로 12 / ${label}: 모의시 예제로 34 / 투약량: 50mg`;
    const result = previewPhiMaskLocal(text, [], [], []);
    expect(result.maskedText).toContain(` / ${label}: `);
    expect(result.maskedText).not.toContain('모의시');
    expect(result.maskedText).not.toContain('예제로');
    expect(result.maskedText).toContain('/ 투약량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens), label).toBe(text);
  });

  test.each(['/', ',', ';', '|'])('a %s before CRLF stays outside the address token', (separator) => {
    const text = `주소: 가상시 합성로 12${separator}\r\n거주지: 모의시 예제로 34 / 투약량: 50mg`;
    const result = previewPhiMaskLocal(text, [], [], []);
    expect(result.maskedText).toContain(`${separator}\r\n거주지: `);
    expect(result.maskedText).not.toContain('가상시');
    expect(result.maskedText).not.toContain('모의시');
    expect(result.maskedText).toContain('/ 투약량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens), separator).toBe(text);
  });

  test('address masking keeps an existing token and full-width unit digits', () => {
    const text = '주소: [ADDRESS_1] １０１동 ２０２호 / 배송주소: 모의시 예제로 34 / 용량: 50mg';
    const result = previewPhiMaskLocal(text, [], [], []);
    expect(result.maskedText).toContain('[ADDRESS_1]');
    expect(result.tokens['[ADDRESS_1]']).toBeUndefined();
    for (const leaked of ['１０１동', '２０２호', '모의시', '예제로']) {
      expect(result.maskedText).not.toContain(leaked);
    }
    expect(result.maskedText).toContain(' / 배송주소: ');
    expect(result.maskedText).toContain(' / 용량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(text);
  });

  test('mock cloud request body keeps a shipping address label and dose', () => {
    const user = '주소: 가상시 합성로 12 / 배송주소: 모의시 예제로 34 / 용량: 50mg';
    const combined = `보고서 작성\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n${user}`;
    const result = previewPhiMaskLocal(combined, [], [], []);
    for (const leaked of ['가상시', '합성로', '모의시', '예제로']) {
      expect(result.maskedText, `leaked ${leaked}`).not.toContain(leaked);
    }
    expect(result.maskedText).toContain('주소: [ADDRESS_1] / 배송주소: [ADDRESS_2] / 용량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(combined);
  });

  test('mock cloud request body keeps glued labels and CRLF separators', () => {
    const user =
      '주소: 가상시 합성동거주지: 모의시 예제로 34 / 투약량: 50mg\r\n' +
      '주소: 가상시 합성로 12 /\r\n배송주소: 예제로 모의동 56 / 용량: 50mg';
    const combined = `보고서 작성\n<<<ADR_NOTE_PROMPT_SPLIT>>>\n${user}`;
    const result = previewPhiMaskLocal(combined, [], [], []);
    for (const leaked of ['가상시', '합성동', '모의시', '예제로', '모의동']) {
      expect(result.maskedText, `leaked ${leaked}`).not.toContain(leaked);
    }
    expect(result.maskedText).toContain('거주지: ');
    expect(result.maskedText).toContain(' /\r\n배송주소: ');
    expect(result.maskedText).toContain('/ 용량: 50mg');
    expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(combined);
  });

  test('glued address labels are masked on the IPC fallback path', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
    try {
      const text = '주소: 가상시 합성동거주지: 모의시 예제로 34 / 투약량: 50mg';
      mockInvoke.mockRejectedValueOnce(new Error('ipc unavailable'));
      const result = await previewPhiMaskSafe({ text, patientNames: [] });
      expect(result.maskedText).toBe('주소: [ADDRESS_1]거주지: [ADDRESS_2] / 투약량: 50mg');
      expect(result.maskedText).not.toContain('가상시');
      expect(result.maskedText).not.toContain('모의시');
      expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(text);
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
      mockInvoke.mockReset();
    }
  });

  test('consecutive address labels are masked on the IPC fallback path', async () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });
    try {
      const text = '주소: 거주지: 모의시 예제로 34 101동 202호 / 투약량: 50mg';
      mockInvoke.mockRejectedValueOnce(new Error('ipc unavailable'));
      const result = await previewPhiMaskSafe({ text, patientNames: [] });
      expect(result.maskedText).toContain('주소: 거주지: [ADDRESS_1] / 투약량: 50mg');
      expect(result.maskedText).not.toContain('모의시');
      expect(result.maskedText).not.toContain('101동');
      expect(unmaskPhiLocal(result.maskedText, result.tokens)).toBe(text);
    } finally {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
      mockInvoke.mockReset();
    }
  });

  test('masks labeled English patient/reporter names while preserving generic/clinical phrases', () => {
    const sample = [
      '환자명: Jane Doe',
      '환자: 홍길동',
      '보고자:\n김지훈',
      'Patient Name: John Smith',
      'Reporter: KIM MINSU',
      'Patient: Unknown',
      'Patient: fever and rash',
      'Na 경과',
    ].join('\n');
    const collected = collectPatientNames(createBlankCase(), '환자: 홍길동\nPatient: Unknown');
    expect(collected).toContain('홍길동');
    expect(collected).not.toContain('Unknown');

    const masked = previewPhiMaskLocal(sample, ['Na']);
    expect(masked.maskedText).not.toContain('Jane Doe');
    expect(masked.maskedText).not.toContain('홍길동');
    expect(masked.maskedText).not.toContain('김지훈');
    expect(masked.maskedText).not.toContain('John Smith');
    expect(masked.maskedText).not.toContain('KIM MINSU');
    expect(masked.maskedText).not.toContain('Na 경과');
    expect(masked.maskedText).toContain('Patient: Unknown');
    expect(masked.maskedText).toContain('Patient: fever and rash');
    expect(unmaskPhiLocal(masked.maskedText, masked.tokens)).toBe(sample);
  });

  test('does not collect mid-word jamo suffixes as masked names while keeping standalone names', () => {
    const collected = collectPatientNames(createBlankCase(), '투약 완료ㅇㅇ\n김ㅇㅇ님 내원\n박ㅇㅇ 확인');
    expect(collected).not.toContain('료ㅇㅇ');
    expect(collected).toContain('김ㅇㅇ');
    expect(collected).toContain('박ㅇㅇ');
  });
});
