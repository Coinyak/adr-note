# ADR Note 코드 리뷰

저장소의 [작업 지침](../AGENTS.md)과 [유지할 동작](../docs/development-wiki/workspace.md)을 참고한다. 현재 PR에서 실제로 생긴 회귀와 검증 누락을 파일과 동작으로 짚는다. 특히 첨삭의 본문 보존과 글 위 표시, 리뷰 기준 선택, 기존에 제거한 요소의 재등장을 확인한다.

삭제된 출력 필드·UI 조작·저장값과 관련 테스트의 기대값을 변경 목적과 대조한다. Windows 설치 문제라면 [설치본 검증](../docs/development-wiki/desktop-verification.md)에 따라 PR에서 시험한 설치 파일, 실패했던 단계의 재현 결과, CI에서 건너뛴 작업을 확인한다.
