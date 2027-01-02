/**
 * 리뷰는 약을 한 목록에 적고 약마다 역할을 고른다(ICH E2B의 약물 역할과 같은 방식). 의심약과 병용약을 따로 적게 하면
 * 원인으로 본 약을 병용약에 두고 비고에만 적는 모델이 있다. 앱은 근거 칸을 쓰지 않고 역할만 읽는다.
 */
const listRule = (choose: string) => `- 약은 모두 drugRows 한 목록에 적는다. 약마다 ${choose} 이 안내의 suspectRows는 role이 suspect인 행, concomRows는 role이 concomitant인 행을 가리킨다.`;
const ROLE_FIELDS = '"causeBasis":"원인으로 볼 근거. 없으면 없음","role":"suspect|concomitant"';

/** 긴 원문의 추출 단계. */
export const DRUG_LIST_RULE = listRule('이번 이상반응의 원인으로 볼 근거(causeBasis)를 먼저 적고, 그 판단에 맞는 role을 고른다. 보고된 의심약은 근거가 없어도 suspect다.');
export const DRUG_LIST_FIELD = `"drugRows":[{"drug":"",${ROLE_FIELDS},"dose":"","doseNote":"","freq":"","interval":"","startDate":"","endDate":"","indication":"","action":"","rechallenge":"","note":"","evidenceSpans":[{"spanId":"S0001","quote":""}]}]`;

/**
 * 짧은 원문은 표와 평가를 한 번에 답하므로, 보고된 의심약을 원인이 아니라며 병용약으로 옮기는 모델이 있다.
 * 보고된 약인지 먼저 적게 하면 막힌다. 긴 원문에서는 그런 일이 없고 이 칸이 다른 원인약을 놓치게 해 넣지 않는다.
 */
export const REPORTED_DRUG_LIST_RULE = listRule('보고된 의심약인지(reported)와 이번 이상반응의 원인으로 볼 근거(causeBasis)를 먼저 적고 role을 고른다. reported가 예인 약은 원인이 아니라고 판단해도 role은 suspect다. 보고자의 의심은 지우지 않고 인과성 등급으로 답한다.');
export const REPORTED_ROLE_FIELDS = `"reported":"보고된 의심약이면 예, 아니면 아니오",${ROLE_FIELDS}`;

/** 답 전체를 답 형식 이름(`adr-update`)의 칸 하나에 넣어 보내면 꺼낸다. 그대로 두면 표가 말없이 비워진다. 다른 이름의 칸은 짐작하지 않는다. */
export function unwrapAnswer(reply: Record<string, unknown>): Record<string, unknown> {
  const { 'adr-update': inner, ...outer } = reply;
  return inner && typeof inner === 'object' && !Array.isArray(inner) ? { ...outer, ...inner } : reply;
}

/** AI가 고른 역할대로 두 표로 나눈다. 앱이 역할을 다시 판정하지 않으며, 역할을 알 수 없는 약은 버리지 않고 병용약에 둔다. */
export function splitDrugRoles(reply: Record<string, unknown>): Record<string, unknown> {
  const parsed = unwrapAnswer(reply);
  if (!Array.isArray(parsed.drugRows)) return parsed;
  const suspectRows: unknown[] = [];
  const concomRows: unknown[] = [];
  for (const entry of parsed.drugRows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const { role, reported: _reported, causeBasis: _causeBasis, note, rechallenge, ...row } = entry as Record<string, unknown>;
    if (String(role ?? '').trim().toLowerCase() === 'suspect') suspectRows.push({ ...row, rechallenge });
    else concomRows.push({ ...row, note });
  }
  const listed = (key: 'suspectRows' | 'concomRows') => (Array.isArray(parsed[key]) ? parsed[key] : []);
  return { ...parsed, suspectRows: [...suspectRows, ...listed('suspectRows')], concomRows: [...concomRows, ...listed('concomRows')] };
}
