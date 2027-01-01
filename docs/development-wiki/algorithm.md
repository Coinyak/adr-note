# AI 리뷰에서 값이 달라진 지점 찾기

예를 들어 복사한 보고서의 약물 함량이 틀렸다면, 원문 → 표의 약물 행 → 약물과 증상의 연결 → 문항 근거 → 재계산 → 복사문을 차례로 대조한다. **처음 값이 달라진 단계**를 찾으면 어느 코드를 고칠지 좁힐 수 있다.

## 1. 현재 트리에서 경로 찾기

저장소 루트에서 의존성을 설치한 뒤 실행한다. 설치 앱을 조사할 때는 앱 버전과 해당 빌드의 커밋도 확인한다.

```sh
git rev-parse --short HEAD
npm run verify -- context algorithm
npm run verify -- context algorithm 함량 pairEvals
npm run inspect:prompts
```

[경로별 코드와 테스트](workspace.md#리뷰-알고리즘)가 검색 원본이다. `가명`, `인용`, `WHO`, `KAERS` 등으로 좁힌다. 실제 사용자 사례나 설정을 진단 명령에 입력하지 않는다.

## 2. 지시문이 모델에 전달되는 위치 확인하기

[진단 명령](../../scripts/inspect-prompts.mjs)은 [합성 입력과 고정된 응답](../../scripts/replay-review.mjs)으로 이 트리의 생성 함수를 실행한다. 예를 들어 `npm run inspect:prompts -- opinion`은 장문 평가 요청에서 어떤 원문·표·문항 지침이 함께 들어가는지 보여 준다.

| 보고 싶은 것 | 명령 뒤에 붙일 값 | 함께 볼 경계 |
| --- | --- | --- |
| 단문 리뷰 | `-- single` | [보고서 사본과 시스템 지시문](../../src/workspace/ai/singleReviewPrompt.ts). 사용자 요청은 별도다. |
| 장문 경로 | `-- map`, `-- extract`, `-- opinion` | 각각 사건표, A 표 추출, C 평가·의견의 **사용자 메시지**다. [전송부](../../src/workspace/ai/decomposedReviewExecution.ts)가 시스템 지시문을 따로 붙인다. 이 예시는 B의 문헌 조회를 생략한다. |
| 재확인과 의견 수정 | `-- recheck`, `-- opinionFix` | 이 예시에서만 등급이 내려가도록 응답을 고정했다. 쌍별 최초 등급, 재질문에 들어간 문항, 채택한 응답과 의견을 구별한다. |
| 작성과 첨삭 | `-- write`, `-- edit`, `-- readOnly` | 기본 설정을 넣은 시스템 지시문이다. 읽기 전용 예시는 쓰기 범위에서 생성한다. 실제 적용 권한은 [채팅 실행 경로](../../src/workspace/ai/useChatSendWorkflow.ts)에서도 확인한다. |

길이는 자바스크립트 문자열 길이다. 토큰 수나 지연 시간으로 해석하지 않는다. 이 명령은 모델을 부르지 않는다. 실제 전송 시의 마스킹·공급자별 옵션, 네트워크 오류, 재요청과 대체 경로는 별도로 검증한다.

## 3. 한 약물의 근거를 복사문까지 따라가기

```sh
npm run inspect:prompts -- pairs
npm run inspect:prompts -- pairs-policy
npm run verify -- quick algorithm
```

가상의 동일 명칭 제제 8mg과 4mg을 쓴 예시다. C 응답은 8mg의 발진에만 근거를 남긴다. 이전 기록의 한국형 1번에는 두 줄짜리 잠금 메모가 있다. A의 연결 이름과 표 순서만 바꿔 어느 쌍이 이 값을 받는지 확인한다.

1. `표`와 `A`를 먼저 비교한다. 약물 행의 함량이 정확해도 A의 연결 이름에 함량이 없을 수 있다.
2. `C`는 재확인까지 처리한 `output.aiPairs`의 약명이다. 이 값과 `병합`을 비교한다. [병합 함수](../../src/workspace/ai/reviewReplySpans.ts)가 어떤 이름을 남겼는지 확인한다.
3. `적용직후`는 [응답 반영](../../src/workspace/reviewResult.ts) 직후, `pairs`는 재계산과 JSON 재열기 이후다. 두 시점에서 근거와 잠금 메모를 비교한다. `표내연결`이 거짓이어도 8mg의 근거와 메모가 표 밖 쌍에 남을 수 있다. `반영단계안내`는 적용과 인과성 가드가 만든 일부 안내다.
4. `복사문`은 KAERS 탭 6~8의 생성 문자열이다. 빈 줄 앞의 약물·증상 행과 뒤의 의견에서 각각 함량을 확인한다. `재열기동일`은 JSON 직렬화와 [재읽기](../../src/workspace/workspaceBootstrap.ts) 전후의 위 쌍 요약과 복사문만 비교한다. SQLite, 앱 재기동, 실제 클립보드는 [설치본 검증](desktop-verification.md) 범위다.

**관찰 예시** · 기준 `58b930cc`에서 C는 모두 8mg을 가리킨다.

| 합성 조건 | A 약물 표 / 연결 이름 | 근거의 최종 위치 | 기존 8mg 잠금 메모 |
| --- | --- | --- | --- |
| 명시 · 명시역순 | 두 함량 / 8mg 명시 | 8mg에만 연결 | 유지 |
| 축약 · 역순 | 두 함량 / 함량 생략 | 표 밖에 함량 없이 분리 | 적용 직후부터 어느 쌍에도 없음 |
| 함량충돌 | 4mg만 / 함량 생략 | 4mg에 잘못 연결, 의견에는 8mg | 적용 직후부터 어느 쌍에도 없음 |
| 함량충돌명시 | 4mg만 / 8mg 명시 | 표 밖의 8mg 쌍 | 표 밖의 8mg 쌍에 유지 |

마지막 두 조건은 표가 같다. [병합](../../src/workspace/ai/reviewReplySpans.ts)에서 A 이름에 C 평가를 붙인 뒤 [기존 잠금을 연결](../../src/workspace/pairEvaluation.ts)하는 시점에 약물 이름이 어떻게 달라지는지 본다. 이 예시에서는 잘못된 연결도 그대로 저장돼 재열기 비교가 참이다.

`pairs`는 관찰 결과를 출력한다. `pairs-policy`와 `pairs-policy --strict`는 동일하게 여섯 조건을 모두 요구하며 누락이나 실패가 있으면 종료 코드 1을 반환한다. 각 조건에서 첫 실패부터 읽는다.

- 고정 응답을 보내기 전에 실제 Step C 요청의 검증된 표와 A 쌍 연결을 대조한다. 4mg 단독 표의 원문과 사건표에도 8mg이 등장한다.
- 이 합성 입력에서만 C의 Probable, 재확인의 Possible, 의견 수정 응답과 처리된 의견을 대조한다. 병합과 적용 직후, 재계산 및 가드 적용 후, JSON 재열기에서 대상 쌍의 문항·점수·원답과 잠금 메모를 확인한다. 표 밖 분류는 재계산 후 확인한다.
- KAERS 대표 등급, 대상 행, 의견은 따로 확인한다. 다른 약물도 같은 등급을 받을 수 있다. 고정 응답으로 모델의 임상 정확도나 실제 전송·마스킹은 평가할 수 없다.


## 4. 변경 뒤 확인 범위 정하기

- 입력이 이미 잘못됐다면 원문 선택과 추출, 입력이 맞는데 결과가 달라졌다면 병합·재계산·저장 순서를 먼저 살핀다. 지시문 하나가 영향을 줬다고 판단하려면 같은 입력과 조건으로 해당 지시만 바꿔 비교한다.
- 점수와 의견을 검사할 때는 같은 약·증상·투여 회차에 관한 근거끼리 비교한다. 한국형·Naranjo·WHO의 결론이 서로 다르다는 사실만으로 오답을 정하지 않는다.
- 경로나 파일이 바뀌면 [추적표](workspace.md#리뷰-알고리즘)와 [검사 대상](../../scripts/areas.mjs)을 함께 갱신한다. 사용자에게 보이는 순서나 역할이 바뀌면 [공개 모식도](https://coinyak.github.io/adr-note/#review-path)와 대조한다. 공개 화면의 기준은 배포 버전이며 미병합 실험을 섞지 않는다.

## 정규화 지도

정규화 지도는 정규식과 문자열 정리가 값을 바꾸는 위치를 전수로 색인하고, 실제 경로 열 가지를 합성 반례로 추적한 조사다. 기준 커밋은 `896404ad`이며, 핵심 발견은 **검색할 때 같다고 본 값이 기록을 버리고 이전 답변을 이어받는 결정에도 쓰였다**는 점이다. 전체 지도는 메인 체크아웃의 로컬 폴더 `.artifacts/normalization-map-896404ad/`에 있으며 Git에 없어 작업 트리에는 포함되지 않는다.

상태 칸의 링크는 그 상태를 증명하는 테스트다. 동작이 달라지면 테스트가 실패하므로 표를 함께 고친다. **확인 안 함**은 고쳤는지 남았는지 판단하지 않았다는 뜻이다.

지도의 기준 커밋 이후에 늘거나 줄어든 정규식·정규화는 스크립트로 뽑는다. `npm run normalization`은 파일별 개수, `npm run normalization -- --list`는 위치·함수·원문, `npm run normalization -- origin/main`은 분기점 이후의 추가·삭제를 보여 준다(줄만 옮긴 것은 세지 않는다. 상수나 목록으로 조립한 `RegExp`는 식만 비교하므로 그 상수나 목록이 바뀐 것은 나오지 않는다. 0건이 패턴이 그대로라는 뜻은 아니다). PR의 CI는 같은 차이를 `test-and-lint` 작업 요약에 적기만 하고 실패시키지 않는다. 결과는 커밋하지 않는다.

| 경로 | 반례 | 지금 상태 (증명하는 테스트) | 코드 |
| --- | --- | --- | --- |
| 1. 잠금 메모와 원답 | 성분 순서만 다른 두 기록의 메모 `10⁹/L`·`109/L`가 같다고 처리돼 한 건이 사라짐 | [고침](../../src/__tests__/pairRecordPreservation.test.ts) | [pairRecordIdentity](../../src/workspace/pairRecordIdentity.ts) |
| 2. 확인 질문의 답변 승계 | 질문의 `10⁹/L`가 `109/L`로 바뀌어도 이전 '확인'이 붙음 | 일반 질문은 [고침](../../src/__tests__/clarification.test.ts). `slot`이 `attribution`이거나 `key`가 있는 질문은 문구를 비교하지 않아 [이전 답이 이어짐](../../src/__tests__/normalizationMap.test.ts) | [clarification](../../src/workspace/clarification.ts) |
| 3. 장문 빈 연결 | Step A의 빈 연결 때문에 Step C의 상충 평가 두 건이 모두 빠짐 | [고침](../../src/__tests__/pairRecordPreservation.test.ts) | [reviewReplySpans](../../src/workspace/ai/reviewReplySpans.ts) |
| 4. 부분 응답 병합 | 유효한 Unlikely 뒤에 '미평가' 조각이 오면 순서에 따라 결과가 달라짐 | [고침](../../src/__tests__/pairRecordPreservation.test.ts) | [longEmrPipelineSupport](../../src/workspace/ai/longEmrPipelineSupport.ts) |
| 5. WHO 의견 귀속 | '발진과 가상약 바다 4mg의 인과성은 …'을 표의 다른 약에 연결해 의견 수정을 추가 호출 | [일부 고침](../../src/__tests__/opinionWhoAttribution.test.ts). 함량 없이 '가상약 바다'라고만 쓰면 [**남아 있음**](../../src/__tests__/normalizationMap.test.ts) | [opinionPairAttribution](../../src/domain/opinionPairAttribution.ts) |
| 6. 약물 키의 용도 | `8mg`과 `8 mg`은 구조상 같지만 쌍 키가 다르고, 8mg과 4mg은 검증용 약물 키가 같음 | [남아 있음](../../src/__tests__/normalizationMap.test.ts) (용도 차이이며 지도도 결함으로 판정하지 않음) | [drugStructure](../../src/utils/drugStructure.ts) · [검증용 drugIdentity](../../src/domain/verification/drugIdentity.ts) · [pairEvaluation](../../src/workspace/pairEvaluation.ts) |
| 7. AI 응답과 원문 | 모델 텍스트 처리에서 기호와 일부 공백이 바뀌어 파서마다 결과가 다름 | [남아 있음](../../src/__tests__/normalizationMap.test.ts) | [modelText](../../src/utils/modelText.ts) · [adrResponseParser](../../src/utils/adrResponseParser.ts) |
| 8. 근거와 시각 | 코드 추적만 함. 시각을 같게 읽어도 어느 사건의 날짜인지는 별도 문제 | 확인 안 함 | [temporalCompare](../../src/domain/temporalCompare.ts) · [citationAudit](../../src/domain/verification/citationAudit.ts) |
| 9. 문항과 보고서 | 코드 추적만 함. 표시용 행이 다른 문항의 원답이나 저장 기록으로 쓰이지 않는지 | 확인 안 함 | [scaleTotal](../../src/domain/scaleTotal.ts) · [kaersValues](../../src/utils/kaersValues.ts) |
| 10. 전송과 저장 | 코드 추적만 함. 전송용 마스킹과 저장 검색이 문자를 따로 변환 | 확인 안 함 | [phi.rs](../../src-tauri/src/clinical/phi.rs) · [storage](../../src-tauri/src/storage/mod.rs) |

정규식·정규화·기록의 동일성 판단을 바꾸기 전에 해당 경로를 먼저 읽고, 리뷰 핵심부를 다시 만들 때는 이 반례들을 통과해야 할 사례로 삼는다. 지도는 앱이 값을 바꾸는 위치를 보여 줄 뿐 AI가 옳게 판단했는지는 말해 주지 않는다.
