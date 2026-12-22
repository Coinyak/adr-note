import type { AdrCase, ReportConfig, WorkflowStep } from '../types/adr';
import { SAMPLE_CASES } from '../data/seedCases';
import { rebuildCaseTexts } from '../utils/ruleEngine';
import { isConfirmOnlyProposal } from '../domain/adrUpdate';
import type { SettingsReadFailure } from './useAppSettings';

/** 구 저장 문서의 lastStep: 2(첨삭 단계)는 2단계 UI의 리뷰(3)로 정규화한다. 저장 JSON은 바꾸지 않는다. */
export function getSavedWorkflowStep(c: AdrCase): WorkflowStep {
  const saved = c.lastStep === 2 ? 3 : c.lastStep;
  return saved ?? (c.isBlank || (c.id.startsWith('blank_') && !c.reviewedAt) ? 1 : 3);
}

/** 미적용 교체·구조화 제안과 글 위 제안을 합친 교정 항목 수. */
export function unresolvedCorrectionCount(c: AdrCase): number {
  const fixes = c.fixes.filter((fx) => !fx.applied && !fx.dictAdded).length;
  const proposals = (c.pendingProposals || []).filter(
    (proposal) => !proposal.rejected && !proposal.applied && !isConfirmOnlyProposal(proposal.kind),
  ).length;
  return fixes + proposals;
}

export function hasUnappliedCorrections(c: AdrCase): boolean {
  return unresolvedCorrectionCount(c) > 0;
}

export function parseSavedCases(savedJsons: string[] | null, cfg: ReportConfig): AdrCase[] {
  if (!savedJsons || savedJsons.length === 0) return [];
  const parsedCases: AdrCase[] = [];
  for (const raw of savedJsons) {
    try {
      const parsed = JSON.parse(raw) as AdrCase;
      const sampleMatch = SAMPLE_CASES.find((s) => s.id === parsed.id);
      parsedCases.push(
        rebuildCaseTexts(
          {
            ...parsed,
            detailTimeline: sampleMatch?.detailTimeline,
            detailProse: sampleMatch?.detailProse,
          },
          cfg,
          false,
        ),
      );
    } catch {
      // A corrupted saved record must not block the remaining documents.
    }
  }
  return parsedCases;
}

export function buildWorkspaceLoadError(casesOk: boolean, settingsFailures: SettingsReadFailure[]): string | null {
  const settingsFailed = settingsFailures.length > 0;
  if (casesOk && !settingsFailed) return null;
  if (!casesOk && settingsFailed) {
    return '저장된 문서와 설정을 불러오지 못했습니다. 업데이트 전에 다시 불러와 주세요.';
  }
  if (!casesOk) return '저장된 문서를 불러오지 못했습니다. 업데이트 전에 다시 불러와 주세요.';
  return settingsFailures.includes('settings')
    ? '저장된 설정을 불러오지 못했습니다. 업데이트 전에 다시 불러와 주세요.'
    : '일부 설정을 불러오지 못했습니다. 업데이트 전에 다시 불러와 주세요.';
}
