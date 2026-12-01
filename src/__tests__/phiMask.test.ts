import { describe, expect, test } from 'vitest';
import {
  collectPatientNames,
  isCloudPhiConfirmNeeded,
  previewPhiMaskLocal,
  unmaskPhiLocal,
} from '../utils/phiMask';
import { createBlankCase } from '../data/seedCases';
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
  });
});
