import type { MeddraStatus } from '../services/tauri/meddra';
import type { LocalChatAction } from '../domain/chatActions';

export const MEDDRA_UNMODIFIED_FOOTER =
  '위 코드는 앱에 저장된 공식 MedDRA 인덱스에서 직접 조회했으며, 보고서 본문과 표는 수정하지 않았습니다.';

export function meddraStatusTitle(status: MeddraStatus): string {
  return `로컬 MedDRA DB 조회 결과 (한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건)`;
}

export function meddraUnavailableAction(): LocalChatAction {
  return {
    reply:
      '현재 웹 미리보기 모드에서는 로컬 MedDRA 데이터베이스에 접근할 수 없어요. 데스크톱 앱에서 공식 MedDRA `llt.asc` 파일을 임포트한 뒤 다시 요청해 주세요.',
    meta: '로컬 MedDRA 안내',
    meddra: { outcome: 'unavailable', terms: [] },
  };
}

export function meddraNoIndexAction(): LocalChatAction {
  return {
    reply:
      '이 PC의 작업공간에 공식 MedDRA 데이터(`llt.asc`)가 아직 등록되어 있지 않아요.\n상단 `[참고자료 · 사전 → MedDRA]`에서 한국어/영문 `llt.asc` 파일을 임포트하면 채팅에서 바로 8자리 LLT/PT 코드를 조회해 드립니다.',
    meta: '로컬 MedDRA 미임포트',
    meddra: { outcome: 'no-index', terms: [] },
  };
}

export function meddraNoTermsAction(status: MeddraStatus, fromCurrentCase: boolean): LocalChatAction {
  return {
    reply: `로컬 MedDRA DB에 한국어 ${status.koCount.toLocaleString()}건 · 영문 ${status.enCount.toLocaleString()}건이 연결되어 있어요. 조회할 증상이나 질환명을 함께 입력해 주세요.`,
    meta: '로컬 MedDRA 조회',
    meddra: { outcome: 'no-terms', terms: [], fromCurrentCase },
  };
}
