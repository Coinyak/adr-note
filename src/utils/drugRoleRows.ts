/**
 * 긴 원문의 추출 단계는 약을 한 목록에 적고 약마다 역할을 고른다(ICH E2B의 약물 역할과 같은 방식).
 * 의심약과 병용약을 따로 적게 하면, 원인으로 본 약을 병용약에 두고 비고에만 적거나 어느 표에도 옮기지 않는 모델이 있다.
 */
export const DRUG_LIST_RULE = '- 약은 모두 drugRows 한 목록에 적는다. 약마다 이번 이상반응의 원인으로 볼 근거(causeBasis)를 먼저 적고, 그 판단에 맞는 role을 고른다. 보고된 의심약은 근거가 없어도 suspect다. 이 안내의 suspectRows는 role이 suspect인 행, concomRows는 role이 concomitant인 행을 가리킨다.';

export const DRUG_LIST_FIELD = '"drugRows":[{"drug":"","causeBasis":"원인으로 볼 근거. 없으면 없음","role":"suspect|concomitant","dose":"","doseNote":"","freq":"","interval":"","startDate":"","endDate":"","indication":"","action":"","rechallenge":"","note":"","evidenceSpans":[{"spanId":"S0001","quote":""}]}]';

/** AI가 고른 역할대로 두 표로 나눈다. 앱이 역할을 다시 판정하지 않으며, 역할을 알 수 없는 약은 버리지 않고 병용약에 둔다. */
export function splitDrugRoles(parsed: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(parsed.drugRows)) return parsed;
  const suspectRows: unknown[] = [];
  const concomRows: unknown[] = [];
  for (const entry of parsed.drugRows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { role, causeBasis: _causeBasis, note, rechallenge, ...row } = entry as Record<string, unknown>;
    if (String(role ?? '').trim().toLowerCase() === 'suspect') suspectRows.push({ ...row, rechallenge });
    else concomRows.push({ ...row, note });
  }
  const listed = (key: 'suspectRows' | 'concomRows') => (Array.isArray(parsed[key]) ? parsed[key] : []);
  return { ...parsed, suspectRows: [...suspectRows, ...listed('suspectRows')], concomRows: [...concomRows, ...listed('concomRows')] };
}
