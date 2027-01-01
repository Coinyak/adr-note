import type { CompiledRuleSet } from '../../types/governance';
import type { WritingSettings } from '../../types/adr';
import { EXTRACTION_FULL_RE } from './ruleConflicts';

/**
 * 장문 Step A 프롬프트에 전달할 `추출 범위` 문자열을 결정한다.
 * `writingSettings.extractionScope` 명시 설정이나 원문 전체 보존 규칙(`EXTRACTION_FULL_RE`)만 허용하고,
 * 출력 문체·분량 규칙은 Step A에 승격시키지 않는다.
 */
export function resolveStepAExtractionScope(
  compiled: Pick<CompiledRuleSet, 'applied' | 'slots'>,
  writingSettings?: Pick<WritingSettings, 'extractionScope'>,
): string | undefined {
  const slot = compiled.slots.find((item) => item.slot === 'extractionScope');
  if (!slot?.overridden) return undefined;
  if (slot.source === 'writing_settings' && writingSettings?.extractionScope) {
    return slot.value.replace('추출 범위:', '').trim() || undefined;
  }
  const hasExplicitFullSource = compiled.applied.some(
    (rule) => rule.scope === slot.source && EXTRACTION_FULL_RE.test(rule.text),
  );
  if (!hasExplicitFullSource) return undefined;
  return slot.value.replace('추출 범위:', '').trim() || undefined;
}
