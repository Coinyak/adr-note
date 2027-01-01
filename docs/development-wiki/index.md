# ADR Note 개발 위키

ADR Note를 수정할 때 작업이 바뀌거나 채팅이 끊겨도, 앞서 합의한 동작과 실제 확인한 결과를 다시 찾을 수 있도록 정리한다. 저장소 바깥의 채팅 기록을 열 수 없어도 이 페이지에서 시작할 수 있다.

| 찾는 내용 | 문서 |
| --- | --- |
| AI가 만든 값이 표·의견·저장·복사에서 달라졌다면 | [알고리즘 추적표](workspace.md#리뷰-알고리즘) · `npm run verify -- context algorithm 함량` · [합성 입력으로 확인하기](algorithm.md) |
| 정규식·문자열 정리·기록의 동일성 판단을 바꾸기 전에 확인할 경로와 반례 | [정규화 지도](algorithm.md#정규화-지도) |
| 쓰기·첨삭·리뷰가 어떻게 연결되는지, 변경 뒤 무엇이 계속 동작해야 하는지 | [현재 동작과 유지할 조건](workspace.md). 전체를 읽지 말고 `npm run verify -- context <영역> [키워드...]`로 짧은 첫 화면(기준 SHA·작업본 상태·진입 함수·관련 후보·첫 검사)을 먼저 보고, 전체 원문은 `--full`로 확인한다. |
| AI 리뷰의 현재 목표, 모델 선정 이유, 앱의 보완 효과와 부작용 측정, 방향을 재검토하는 방법 | [AI 리뷰 평가 방향](handoff.md#ai-리뷰-평가-방향) |
| 수정이 사라져 보이거나 이전 버전이 다시 나타날 때 확인할 순서, PR 검증 및 인수인계 | [작업과 인수인계](handoff.md) |
| 기능별 빠른 검사, 브라우저 재현, PR 필수 검사 | [개발 중 검증](quality-workflow.md) |
| “프로젝트 전체 점검해 줘”로 설계 대안과 반례를 읽기 전용으로 검토하거나, “첨삭 구조를 단순화하고 고쳐 줘”로 수정까지 요청하기 | [프로젝트 설계 점검과 단순화](../../.agents/skills/adr-audit/SKILL.md) |
| 저장·쓰기·첨삭·리뷰·채팅에서 작업이 완료되거나 차단되는 조건 | [작업 흐름과 상태 전이](workflow-states.md) |
| Mac에서 되던 기능이 Windows 설치 후 멈출 때, 신규 설치와 업그레이드 확인 방법 | [설치본 검증](desktop-verification.md) |
| 릴리스 서명 인증서·업데이트 서명 키·MCP 등록 등 배포 절차 | [릴리스 만들기](release.md) |
| 예전 릴리스에서 실제로 확인한 화면·환경·미검증 항목 | [이전 버전의 변경과 검증 기록](verification-history.md) |
| LLM 스트리밍의 첫 응답 지연·정지·느린 진행·사용자 중단 실측 결과와 현행 정책 판단 | [LLM 대기 정책 검증](llm-wait-policy.md) |
| H13 PHI 마스킹·H21 Gemini 표시·H16 리팩토링·H17 UI/UX·H18 Windows 창 깜빡임의 감사와 수정 계획 | [남은 작업 H13·H21·H16·H17·H18](remaining-work.md) |
| 챗봇이 질문·제안·적용을 구분하고 후속 지시를 이어받도록 하는 개선 제안 | [ADR Note 챗봇 개선안](../superpowers/specs/2026-11-30-adr-chat-proposal.md) |
| 선택지의 마지막에 직접 입력을 두고, 예전 메시지를 고쳐 다시 요청하는 방법 | [선택지와 메시지 편집 후속 메모](../superpowers/specs/2026-11-30-adr-chat-proposal.md#선택지와-이전-메시지-편집) |
| 최초 설계와 당시의 구현 목표 | [설계 문서](../superpowers/specs/2026-11-29-adr-note-design.md) |
| 누적 통계·스타일 학습 등 보류 결정과 이유, 향후 검토 후보 메모 | [외부 아이디어 검토 및 보류 메모](roadmap-memo.md) |
| 문헌 조회 정확도 개선·근거 선조회 리뷰·인용 감사 설계 | [근거 선조회 리뷰 및 인용 감사 스펙](../superpowers/specs/2026-12-01-evidence-first-review-and-citation-audit.md) |
| 중단·호전 분리, 평가 방식 저장/적용 분리, 표현/근거 분리 설계 | [인과성 계산 · 평가 방식 저장/적용 · 표현/근거 분리 설계](../superpowers/specs/2026-12-02-causality-profile-style-separation.md) |
| 검토의견 스타일 10건 실사용 테스트, 발견한 오류·UI 마찰, 메모→규칙 설계 리서치 | [실사용 테스트와 주관적 메모 → 규칙 설계 리서치](../superpowers/specs/2026-12-06-usability-test-and-rule-design.md) |
| 중립 가이드라인 최우선, 비파괴 10× 초장문 EMR, 추론·검증 분리 아키텍처와 단계별 로드맵 | [중립 가이드라인 · 비파괴 초장문 EMR · 추론/검증 분리 아키텍처 설계](../superpowers/specs/2026-12-16-neutral-guideline-long-emr-architecture.md) |
| 중단 뒤 기록이 없거나 의심약이 여럿인 경우처럼 판단이 갈리는 이상사례를 WHO-UMC·ICH·EMA 등이 어떻게 다루는지, 사례 118가지 | [애매한 약물이상사례의 판단 기준과 사례 목록](ambiguous-adr-cases.md) |
| 공공데이터포털 식약처 API 키 발급·등록과 앱 연결 확인 방법 | [data.go.kr 식약처 API 설정 가이드](../guides/data-go-kr-api-guide.md) |

사용자 결정이 바뀌면 ‘현재 동작과 유지할 조건’의 해당 항목과 테스트를 함께 갱신한다. 특정 버전의 실행 결과는 커밋·OS·확인 범위를 붙여 PR에 남긴다. 위키와 구현이 다르면 최근 사용자 결정, 관련 diff, 같은 입력으로 재현한 결과를 대조한다.

앱의 `.adr-note/wiki/`는 임상 업무에 쓰는 로컬 자료다. 이 개발 위키는 Git에서 관리하는 작업 기록이며, 앱의 프롬프트나 임상 판단에 주입하지 않는다.
