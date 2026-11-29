# 현재 동작과 유지할 조건

이 페이지는 UI를 수정할 때 지켜야 할 사용자 결정과 관련 코드의 위치를 모아 둔다. 테스트가 다루지 않는 화면 배치는 [작업과 인수인계](handoff.md)의 수동 확인을 따른다.

| 영역 | 유지할 동작 | 코드와 확인 진입점 |
| --- | --- | --- |
| 간편 설정 | 문서 목록과 편집 화면의 ‘설정’은 AI 연결 여부와 관계없이 첫 설정 카드를 연다. ‘자세한 설정’에서 ‘간편 설정 (카드형)’을 선택해도 카드로 돌아온다. 연결 상태는 카드 안에 표시한다. | [설정 카드](../../src/components/OnboardingWizard.tsx), [Modals](../../src/components/Modals.tsx), [workspace 테스트](../../src/__tests__/workspace.test.tsx). 연결된 AI가 있는 상태로 두 화면에서 설정을 연다. |
| 상단 도구 | 단계, 글꼴·줄 간격, 양식 설정, 글 위 제안 및 다시 실행은 앱 상단에 둔다. ‘다시 첨삭’과 ‘다시 리뷰’는 각각 해당 단계에서 문서 상단에 나온다. 분석 패널을 닫아도 쓸 수 있다. | [App](../../src/App.tsx), [A4Workspace](../../src/components/A4Workspace.tsx), [workspace 테스트](../../src/__tests__/workspace.test.tsx). 쓰기에서 첨삭과 리뷰로 이동하고 양쪽 패널을 닫아 확인한다. |
| 첨삭과 글 위 표시 | 기본 첨삭은 명백한 오타를 제안한다. 임상 약어 풀기, 문체 변경, 단순 띄어쓰기를 기본 교정에 넣지 않는다. 원문과 일치하는 본문 제안만 글 위에서 적용·되돌리기 할 수 있다. 구조화 제안은 분석 패널에서 보고, 확인 질문은 ‘확인할 내용’에서 펼친다. 다시 첨삭은 현재 본문으로 새 제안을 만든다. | [App](../../src/App.tsx)의 `runEditProofread`, [프롬프트](../../src/utils/chatPrompt.ts), [A4Workspace](../../src/components/A4Workspace.tsx), [RightPanel](../../src/components/RightPanel.tsx). 본문을 수정하지 않은 채 제안이 보이는지, 적용·되돌리기와 스위치가 동작하는지 확인한다. |
| 평가 기준과 근거 | 오른쪽의 ‘인과성 평가 기준’에서 임상 실무형·규제 감사형·교육·연구형을 고른다. 판정 행에서 세부 평가 항목을 연다. ‘의견 반영’ 배지와 AI·규칙 불일치 알림은 표시하지 않는다. WHO-UMC의 사례별 근거는 여러 줄로 읽고 편집할 수 있어야 한다. | [RightPanel](../../src/components/RightPanel.tsx), [Modals](../../src/components/Modals.tsx), [평가 항목](../../src/utils/evalChecklist.ts), [workspace 테스트](../../src/__tests__/workspace.test.tsx). |
| 날짜와 약물 표 | 연도가 없는 날짜에는 보고서 기준 연도를 적용하고, 원문에 명시된 연도는 보존하며, 미상 날짜는 빈칸으로 처리한다. 투여·발현 날짜의 검증을 유지한다. 긴 약물명·투여 목적·비고·선택값은 읽을 수 있게 줄바꿈하고 좁은 문서 영역에서는 약물별로 항목을 배치한다. | [ADR 변환](../../src/utils/adrUpdate.ts), [A4Workspace](../../src/components/A4Workspace.tsx), [스타일](../../src/styles/app.css), [날짜 테스트](../../src/__tests__/adrUpdate.test.ts). |
| 타임라인과 문헌 | 가로 차트에서 날짜가 같은 사건은 같은 위치에 두고, 기록된 경과와 약물 정보를 표시한다. ‘회복됨’은 초록색으로 구분한다. 문헌 인용문 옆에는 세로선을 두지 않는다. OpenFDA의 인용은 응답 라벨의 성분을 확인하고 해당 라벨로 링크한다. | [Modals](../../src/components/Modals.tsx), [RightPanel](../../src/components/RightPanel.tsx), [문헌 조회](../../src-tauri/src/lit/mod.rs). 날짜가 같은 여러 사건과 긴 인용문이 있는 합성 사례로 확인한다. |

리뷰는 현재 `runReview`에서 AI가 반환한 환자 정보·표·서술을 먼저 적용하고, 문헌을 조회한 뒤 보고서에서 추출한 정보로 규칙 평가를 실행한다. 화면의 자동 평가 등급은 규칙 평가 결과다. 이후 조회된 문헌이 앞선 AI 호출에 전달됐다고 설명하지 않는다. 사람이 수정한 평가 항목, AI 서술, 규칙 계산이 서로 다른 경로라는 점을 검증에 반영한다.

임상 기준, 공식 선택값, 날짜 해석, 약물과 문헌의 일치 조건을 바꿀 때는 출처와 테스트를 같이 갱신한다. AI가 입력에서 찾지 못한 내용을 사실로 확정하거나, 사례와 무관한 출처로 빈 칸을 채우지 않는다.
