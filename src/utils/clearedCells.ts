import { normalizeModelText } from './modelText';

/**
 * 사용자가 지우거나 모름으로 바꾸라고 한 표의 칸. AI가 말없이 비운 칸과 겉모습이 같으므로 AI가 답변에 따로 적는다.
 * 앱은 문장을 읽어 의도를 추측하지 않고 이 목록에 있는 칸만 비운다.
 */
export interface ClearedCell {
  table: 'adrRows' | 'suspectRows' | 'concomRows';
  /** 약 이름이나 이상반응명. */
  row: string;
  field: string;
}

export const CLEARED_CELLS_RULE = '- 사용자가 이번 요청에서 표의 칸을 지우거나 빼거나 모름·알 수 없음으로 바꾸라고 직접 말하면, 그 칸을 비우거나 "알 수 없음"으로 쓰고 clearedCells에도 반드시 적는다. 적지 않으면 앱이 이전 값을 되살린다. 예: "clearedCells":[{"table":"adrRows","row":"이상반응명","field":"outcome"}]. 사용자가 말하지 않은 칸은 값을 확인하지 못해 비웠더라도 적지 않는다.';

/** 리뷰·교정 단추가 보내는 기본 요청. 사용자가 쓴 글이 아니다. */
export const DEFAULT_REVIEW_REQUEST = '현재 보고서 내용을 바탕으로 의심약/이상반응 표, 인과성 평가, 검토의견을 최종 리뷰해 주세요.';
export const DEFAULT_EDIT_REQUEST = '다음 내용 전체(처방·투약·간호기록 포함)를 끝까지 대조해 ① 오타·정확한 제품명/제형·임상 표현 교정(edits), ② 날것의 EMR이라면 보고서용 상세내용 정리본(revisedDetail), ③ 애매하거나 확인이 필요한 선택지 질문(questions), ④ 표 구조화 제안(제목·환자·이상반응·의심약·병용약)을 만들어 주세요.';

/** 단추로 시작한 실행에는 지우라는 말이 있을 수 없으므로 AI가 목록을 적어도 쓰지 않는다. */
export function ignoreUnrequestedClears<T extends { clearedCells?: ClearedCell[] }>(answer: T, request: string | undefined): T {
  return request === DEFAULT_REVIEW_REQUEST || request === DEFAULT_EDIT_REQUEST ? { ...answer, clearedCells: undefined } : answer;
}

const TABLES = ['adrRows', 'suspectRows', 'concomRows'];

export function parseClearedCells(raw: unknown): ClearedCell[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((cell): cell is ClearedCell => TABLES.includes(cell?.table) && typeof cell.row === 'string' && typeof cell.field === 'string')
    .map((cell) => ({ ...cell, row: normalizeModelText(cell.row.trim()) }));
}

const FIELD_LABELS: Record<string, string> = {
  dose: '용량', freq: '횟수', interval: '투여간격', startDate: '시작일', endDate: '종료일', indication: '투여 목적', rechallenge: '재투여',
  lot: '제조번호', note: '비고', timeNote: '시간 정보', outcome: '회복 결과', sae: '중대성', meddra: 'MedDRA 코드', meddraCode: 'MedDRA 코드',
};

export function cellLabel({ table, row, field }: ClearedCell): string {
  const label = table === 'adrRows' && field === 'startDate' ? '발현일' : field === 'action' ? (table === 'adrRows' ? '처치' : '투여 조치') : FIELD_LABELS[field] ?? field;
  return `${row.trim()} ${label}`;
}
