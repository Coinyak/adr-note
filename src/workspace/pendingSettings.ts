import type { PersistedSettings } from '../services/tauri/settings';
import type { ReportConfig } from '../types/adr';
import { mergeRules } from './useReferencePersistence';

/** 저장된 설정을 읽기 전에 사용자가 바꾼 내용. 보고서 설정은 바꾼 항목만 담는다. */
export type PendingSettings = Omit<Partial<PersistedSettings>, 'reportConfig'> & { reportConfig?: Partial<ReportConfig> };

/** Keeps the newer copy of an item and appends items that only exist in the other list. */
export function mergeById<T extends { id: string }>(primary: T[], secondary: T[]): T[] {
  const seen = new Set(primary.map((item) => item.id));
  return [...primary, ...secondary.filter((item) => !seen.has(item.id))];
}

/**
 * 화면의 보고서 설정에는 아직 읽지 못한 항목이 기본값으로 들어 있다.
 * 통째로 모아 두면 다시 불러올 때 저장된 평가 방식까지 기본값으로 덮으므로, 직전 값과 달라진 항목만 남긴다.
 */
export function queueSettingsPatch(
  pending: PendingSettings,
  latest: PersistedSettings,
  { reportConfig, ...rest }: Partial<PersistedSettings>,
): PendingSettings {
  if (!reportConfig) return { ...pending, ...rest };
  const changed = Object.fromEntries(
    Object.entries(reportConfig).filter(([key, value]) => value !== latest.reportConfig?.[key as keyof ReportConfig]),
  );
  return { ...pending, ...rest, reportConfig: { ...pending.reportConfig, ...changed } };
}

/** 저장된 보고서 설정에 그동안 바꾼 항목을 얹는다. 저장된 목록을 모르고 추가한 평가 방식과 규칙은 합친다. */
export function mergePendingReportConfig(saved: ReportConfig, pending: Partial<ReportConfig> | undefined): ReportConfig {
  return !pending ? saved : {
    ...saved,
    ...pending,
    evaluationProfiles: mergeById(pending.evaluationProfiles ?? [], saved.evaluationProfiles),
    customRules: mergeRules(saved.customRules, pending.customRules ?? []),
  };
}
