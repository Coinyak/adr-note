import { buildDrugIdentityIndex } from '../../src/domain/verification/drugIdentity';
import { normalizeDrugName } from '../../src/domain/verification/numericEvidence';
import type { Tables } from './score';

type Row = Record<string, unknown>;
const rowsOf = (rows: unknown): Row[] => (Array.isArray(rows) ? rows : []) as Row[];

export interface DrugDeltaMetrics {
  preserved: string[];
  aliasMatched: string[];
  roleShifted: string[];
  justifiedExcluded: string[];
  omitted: string[];
  falseAdded: string[];
  repairNetImprovement: number | 'N/A';
  normalDamaged: string[] | 'N/A';
  schemaProvided: boolean;
  denominators: {
    expectedDrugCount: number;
    expectedSuspectCount: number;
    expectedConcomCount: number;
    justifiedExcludedCount: number;
    actualDrugCount: number | 'N/A';
    comparableCellCount: number | 'N/A';
    beforeTrueCount: number | 'N/A';
  };
  preservationRate: number | 'N/A';
  damagedCellRate: number | 'N/A';
}

export interface DrugDeltaInput {
  sourceText?: string;
  expectedSuspect: string[];
  expectedConcom: string[];
  /** 부정·과거·미투약·교체약 등 표에 없어야 정당한 약물. */
  justifiedExcluded?: string[];
  /** 이전(또는 원본 AI) 채점 결과. 미제공이면 repairNetImprovement/normalDamaged는 'N/A'. */
  beforeCells?: Record<string, boolean> | null;
  /** 이후(앱 검증·수리 후) 채점 결과. 미제공이면 repairNetImprovement/normalDamaged는 'N/A'. */
  afterCells?: Record<string, boolean> | null;
  /** 실제 출력 표(undefined이면 미제출 스키마 -> schemaProvided: false). */
  tables?: Tables | null;
}

/**
 * 약 보존·역할이동·별칭일치·정당제외·누락·허위추가·교정순개선·정상 훼손 지표를 분리 집계한다.
 * 미제출 스키마나 비교 전후 채점이 없으면 0으로 왜곡하지 않고 'N/A'를 반환한다.
 */
export function computeDrugAndCellMetrics(input: DrugDeltaInput): DrugDeltaMetrics {
  const schemaProvided = Boolean(input.tables && (
    Array.isArray(input.tables.suspectRows) || Array.isArray(input.tables.concomRows)
  ));
  const repairComparable = Boolean(input.beforeCells && input.afterCells);
  let repairNetImprovement: number | 'N/A' = 'N/A';
  let normalDamaged: string[] | 'N/A' = 'N/A';
  let comparableCellCount: number | 'N/A' = 'N/A';
  let beforeTrueCount: number | 'N/A' = 'N/A';
  let damagedCellRate: number | 'N/A' = 'N/A';

  if (repairComparable) {
    const keys = new Set([...Object.keys(input.beforeCells!), ...Object.keys(input.afterCells!)]);
    let fixed = 0;
    let bTrue = 0;
    let compared = 0;
    const damaged: string[] = [];
    for (const key of keys) {
      if (!(key in input.beforeCells!) || !(key in input.afterCells!)) continue;
      compared += 1;
      const before = input.beforeCells![key];
      const after = input.afterCells![key];
      if (before === true) bTrue += 1;
      if (before === false && after === true) fixed += 1;
      if (before === true && after === false) damaged.push(key);
    }
    repairNetImprovement = fixed - damaged.length;
    normalDamaged = damaged;
    comparableCellCount = compared;
    beforeTrueCount = bTrue;
    damagedCellRate = bTrue > 0 ? damaged.length / bTrue : 'N/A';
  }

  const expectedDrugCount = input.expectedSuspect.length + input.expectedConcom.length;
  const baseDenominators = {
    expectedDrugCount,
    expectedSuspectCount: input.expectedSuspect.length,
    expectedConcomCount: input.expectedConcom.length,
    justifiedExcludedCount: (input.justifiedExcluded ?? []).filter(Boolean).length,
    comparableCellCount,
    beforeTrueCount,
  };

  if (!schemaProvided) {
    return {
      preserved: [],
      aliasMatched: [],
      roleShifted: [],
      justifiedExcluded: [],
      omitted: [],
      falseAdded: [],
      repairNetImprovement,
      normalDamaged,
      schemaProvided: false,
      denominators: { ...baseDenominators, actualDrugCount: 'N/A' },
      preservationRate: 'N/A',
      damagedCellRate,
    };
  }

  const suspectDrugs = rowsOf(input.tables!.suspectRows).map((row) => String(row.drug ?? '').trim()).filter(Boolean);
  const concomDrugs = rowsOf(input.tables!.concomRows).map((row) => String(row.drug ?? '').trim()).filter(Boolean);
  const excludedExpected = (input.justifiedExcluded ?? []).filter(Boolean);
  const identity = buildDrugIdentityIndex({
    sourceText: input.sourceText ?? '',
    knownDrugs: [...input.expectedSuspect, ...input.expectedConcom, ...excludedExpected],
    rowDrugs: [...suspectDrugs, ...concomDrugs],
  });

  const exactEq = (a: string, b: string) => {
    const na = normalizeDrugName(a);
    const nb = normalizeDrugName(b);
    return Boolean(na && nb && na === nb);
  };
  const matchDrugIn = (target: string, pool: string[]) => {
    const exact = pool.find((name) => exactEq(name, target));
    if (exact) return { kind: 'exact' as const, name: exact };
    const alias = pool.find((name) => identity.sameDrug(name, target));
    if (alias) return { kind: 'alias' as const, name: alias };
    return null;
  };

  const preserved: string[] = [];
  const aliasMatched: string[] = [];
  const roleShifted: string[] = [];
  const omitted: string[] = [];
  const matchedSuspectActual = new Set<string>();
  const matchedConcomActual = new Set<string>();

  const classifyExpected = (name: string, primaryPool: string[], secondaryPool: string[], primaryUsed: Set<string>, secondaryUsed: Set<string>) => {
    const primary = matchDrugIn(name, primaryPool);
    if (primary) {
      primaryUsed.add(primary.name);
      if (primary.kind === 'alias') aliasMatched.push(name);
      else preserved.push(name);
      return;
    }
    const shifted = matchDrugIn(name, secondaryPool);
    if (shifted) {
      secondaryUsed.add(shifted.name);
      roleShifted.push(name);
      return;
    }
    omitted.push(name);
  };

  for (const name of input.expectedSuspect) {
    classifyExpected(name, suspectDrugs, concomDrugs, matchedSuspectActual, matchedConcomActual);
  }
  for (const name of input.expectedConcom) {
    classifyExpected(name, concomDrugs, suspectDrugs, matchedConcomActual, matchedSuspectActual);
  }

  const allActual = [...suspectDrugs, ...concomDrugs];
  const justifiedExcluded: string[] = [];
  for (const name of excludedExpected) {
    if (!matchDrugIn(name, allActual)) justifiedExcluded.push(name);
  }

  const allowedAll = [...input.expectedSuspect, ...input.expectedConcom];
  const falseAdded = allActual.filter((actual) => {
    if (excludedExpected.some((bad) => exactEq(actual, bad) || identity.sameDrug(actual, bad))) return true;
    return !allowedAll.some((expected) => exactEq(actual, expected) || identity.sameDrug(actual, expected));
  });

  return {
    preserved,
    aliasMatched,
    roleShifted,
    justifiedExcluded,
    omitted,
    falseAdded,
    repairNetImprovement,
    normalDamaged,
    schemaProvided: true,
    denominators: { ...baseDenominators, actualDrugCount: allActual.length },
    preservationRate: expectedDrugCount > 0 ? (preserved.length + aliasMatched.length) / expectedDrugCount : 'N/A',
    damagedCellRate,
  };
}

export function summarizeCellMetrics(before: Record<string, boolean>, after: Record<string, boolean>) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  let preserved = 0;
  let fixed = 0;
  let damaged = 0;
  for (const key of keys) {
    if (before[key] === true && after[key] === true) preserved += 1;
    else if (before[key] === false && after[key] === true) fixed += 1;
    else if (before[key] === true && after[key] === false) damaged += 1;
  }
  return { preserved, fixed, damaged, netImprovement: fixed - damaged };
}
