import { describe, expect, test } from 'vitest';
import type { MeddraLltRow } from '../types/meddra';
import {
  buildMeddraListCopy,
  buildMeddraTableCopy,
  dedupeMeddraRows,
  formatMeddraHospitalValue,
  groupMeddraRows,
  meddraQuoteInSource,
  splitMeddraPhrases,
  stripMeddraCodeTokens,
  summarizeMeddraBulkCopyExclusion,
} from '../domain/meddraTable';

function row(over: Partial<MeddraLltRow> = {}): MeddraLltRow {
  return {
    id: 'r1',
    original: 'Reflux esophagitis, minimal',
    code: '10038262',
    koName: '역류성 식도염',
    enName: 'Reflux esophagitis',
    status: 'confirmed',
    role: 'general',
    ...over,
  };
}

describe('MedDRA hospital input value formatting', () => {
  test('formats Korean LLT name with one space before parenthesized 8-digit code', () => {
    expect(formatMeddraHospitalValue(row({ code: '10038263' }))).toBe('역류성 식도염 (10038263)');
    expect(formatMeddraHospitalValue(row({ koName: undefined }))).toBeNull();
    expect(formatMeddraHospitalValue(row({ code: undefined }))).toBeNull();
    expect(formatMeddraHospitalValue(row({ code: '123' }))).toBeNull();
  });

  test('list copy copies only confirmed Korean name (code), one per line, excluding originals and English', () => {
    const rows = [
      row({ id: 'a', original: 'Reflux esophagitis, minimal', code: '10038262', koName: '역류성 식도염' }),
      row({ id: 'b', original: 'Reflux oesophagitis', code: '10038263', koName: '역류성 식도염', enName: 'Reflux oesophagitis' }),
      row({ id: 'c', original: 'Candidate only', code: '10099999', koName: '후보', status: 'candidate' }),
      row({ id: 'd', original: 'Unmatched term', code: undefined, koName: undefined, enName: undefined, status: 'unmatched' }),
      row({ id: 'e', original: 'Needs check term', code: '10088888', koName: '확인대상', status: 'needs-check' }),
    ];
    const payload = buildMeddraListCopy(rows);
    expect(payload.text).toBe('역류성 식도염 (10038262)\n역류성 식도염 (10038263)');
    expect(payload.text).not.toContain('Reflux');
    expect(payload.text).not.toContain('minimal');
    expect(payload.excludedUnconfirmed).toBe(3);
    expect(payload.excludedMissingKo).toBe(0);
    expect(payload.excludedTotal).toBe(3);
    expect(summarizeMeddraBulkCopyExclusion(payload).message).toBe('미확정 3건 제외');
  });

  test('table copy uses tabs and newlines with group, target drug, Korean code, English LLT columns only', () => {
    const rows = [
      row({
        id: 'a',
        original: '고혈압 원문',
        code: '10020772',
        koName: '고혈압',
        enName: 'Hypertension',
        role: 'suspect_indication',
        targetDrug: '가상약 A',
      }),
      row({
        id: 'b',
        original: '당뇨 원문',
        code: '10012601',
        koName: '당뇨병',
        enName: 'Diabetes mellitus',
        role: 'concom_indication',
        targetDrug: '가상약 B',
      }),
      row({
        id: 'c',
        original: '확인 필요',
        code: '10011111',
        koName: '미확정',
        enName: 'Unconfirmed',
        status: 'candidate',
        role: 'diagnosis',
      }),
      row({
        id: 'd',
        original: '영문만 있는 코드',
        code: '10022222',
        koName: undefined,
        enName: 'English only',
        role: 'diagnosis',
      }),
    ];
    const payload = buildMeddraTableCopy(rows);
    expect(payload.text).toBe([
      '구분\t대상 약물\t한글명 (코드)\t영문 LLT명',
      '의심약 투여목적\t가상약 A\t고혈압 (10020772)\tHypertension',
      '병용약 투여목적\t가상약 B\t당뇨병 (10012601)\tDiabetes mellitus',
    ].join('\n'));
    expect(payload.text).not.toContain('원문');
    expect(payload.text).not.toContain('고혈압 원문');
    expect(payload.text).not.toContain('미확정');
    expect(payload.text).not.toContain('English only');
    expect(payload.excludedUnconfirmed).toBe(1);
    expect(payload.excludedMissingKo).toBe(1);
    expect(summarizeMeddraBulkCopyExclusion(payload).message).toBe('미확정 1건 · 한글명 미등록 1건 제외');
  });

  test('table copy omits target drug column when no confirmed row has a target drug and marks missing English', () => {
    const payload = buildMeddraTableCopy([
      row({ id: 'a', original: 'Reflux esophagitis, minimal', code: '10038262', koName: '역류성 식도염', enName: undefined, role: 'diagnosis' }),
    ]);
    expect(payload.text).toBe([
      '구분\t한글명 (코드)\t영문 LLT명',
      '진단명\t역류성 식도염 (10038262)\t영문명 미등록',
    ].join('\n'));
    expect(payload.text).not.toContain('Reflux esophagitis, minimal');
  });

  test('merged rows keep distinct originals, roles, drugs and codes; merge only exact four-field duplicates', () => {
    const base = row({ id: 'a', original: 'Reflux esophagitis, minimal', role: 'diagnosis' });
    const dup = row({ id: 'b', original: 'Reflux esophagitis, minimal', role: 'diagnosis' });
    const otherOriginal = row({ id: 'c', original: 'Reflux oesophagitis', role: 'diagnosis' });
    const otherRole = row({ id: 'd', original: 'Reflux esophagitis, minimal', role: 'history' });
    const otherCode = row({ id: 'e', original: 'Reflux esophagitis, minimal', role: 'diagnosis', code: '10038263', enName: 'Reflux oesophagitis' });
    const otherDrug = row({ id: 'f', original: 'Reflux esophagitis, minimal', role: 'diagnosis', targetDrug: '가상약 A' });
    const merged = dedupeMeddraRows([base, dup, otherOriginal, otherRole, otherCode, otherDrug]);
    expect(merged.map((item) => item.id)).toEqual(['a', 'c', 'd', 'e', 'f']);
  });

  test('splits multiple diagnoses/indications without altering the original phrases', () => {
    expect(splitMeddraPhrases('고혈압, 당뇨')).toEqual(['고혈압', '당뇨']);
    expect(splitMeddraPhrases('전율 / 떨림')).toEqual(['전율', '떨림']);
    expect(splitMeddraPhrases('위염 (H. pylori, 음성)')).toEqual(['위염 (H. pylori, 음성)']);
    expect(splitMeddraPhrases('폐결핵\n당뇨; 고혈압')).toEqual(['폐결핵', '당뇨', '고혈압']);
    expect(splitMeddraPhrases('   ')).toEqual([]);
  });

  test('validates exact evidence quotes and strips model numeric code tokens', () => {
    expect(meddraQuoteInSource('Reflux esophagitis, minimal', 'Reflux esophagitis, minimal')).toBe(true);
    expect(meddraQuoteInSource('Assessment & Plan\nReflux esophagitis, minimal', 'Reflux esophagitis')).toBe(true);
    expect(meddraQuoteInSource('Reflux esophagitis', 'Reflux oesophagitis')).toBe(false);
    expect(stripMeddraCodeTokens('역류성 식도염 10038263 코드')).toBe('역류성 식도염 코드');
  });

  test('groups review rows in required order', () => {
    const groups = groupMeddraRows([
      row({ id: '1', role: 'adverse_reaction' }),
      row({ id: '2', role: 'history' }),
      row({ id: '3', role: 'diagnosis' }),
      row({ id: '4', role: 'concom_indication' }),
      row({ id: '5', role: 'suspect_indication' }),
    ]);
    expect(groups.map((group) => group.role)).toEqual([
      'diagnosis',
      'history',
      'suspect_indication',
      'concom_indication',
      'adverse_reaction',
    ]);
  });
});
