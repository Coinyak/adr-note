# 남은 작업 H13 · H21 · H16 — 코드 감사와 수정 계획

기준: main `72ac938` (PR #95·#96 머지 완료, 열린 PR 0개), 2026-12-12.
방법: 읽기 전용 정적 코드 감사. **테스트는 실행하지 않았다.** 아래 발견은 전부 코드 근거를 붙인 가설이며, 수정 전에 Phase 0에서 합성 입력으로 재현해 검증한 뒤 진행한다. 실제 환자 정보·EMR 원문은 이 문서에 넣지 않았고, 실패 패턴은 형태 설명으로만 적었다.

작업 원칙은 [AGENTS.md](../../AGENTS.md)를 따른다. 변경은 가볍게, 한 번에 하나씩, 동작 변경과 구조 변경을 섞지 않는다. LICENSE는 사용자 결정 보류 중이라 건드리지 않는다.

문서 수명: 이 문서는 H13·H21·H16 작업이 끝나면 삭제하거나 검증 기록으로 옮긴다. 보류 결정 메모는 [roadmap-memo.md](roadmap-memo.md)가 담당하므로, 이 문서에 장기 메모를 쌓지 않는다.

## 결론 먼저

| 순위 | 항목 | 판단 |
|---|---|---|
| 1 | H13 PHI 마스킹 | 코드 근거상 알려진 구멍 4개가 확인됐고(실행 재현은 미완), 구조화 식별값을 활용하지 않는 더 큰 구멍도 있음 |
| 2 | H21 Gemini 강도 표시 | 선택지를 제한하기보다 실제 전송값을 표시하는 쪽이 가볍고 완전함 |
| 3 | H16 리팩토링 | 제한 없는 최대 개선안으로 목표 아키텍처와 9단계 마이그레이션 경로 제시. 단계마다 독립 배포 가능 |

---

# H13 — PHI 마스킹

## 현재 구조

마스킹 엔진이 두 벌 있다.

- Rust 정본: `src-tauri/src/clinical/phi.rs:358-497`
- TS 미러: `src/utils/phiMask.ts:203-385`
- 정규식도 각각 `phi.rs:37-65`, `phiMask.ts:315-382`에 중복돼 있다.
- 육안으로는 패턴과 순서가 같아 보이지만, **TS와 Rust가 항상 같은 결과를 내는지 강제하는 패리티 테스트는 찾지 못했다.**

좋은 점은 실제 LLM 전송 경로가 Rust 한곳으로 모인다는 것이다.

- `src-tauri/src/llm/request.rs:612`에서 클라우드 전송 여부를 판단한다.
- `request.rs:621-631`에서 system/user 프롬프트를 합쳐 마스킹한다.
- CLI, Ollama, OpenAI 호환, Anthropic, Gemini 모두 마스킹된 텍스트를 사용한다.
- 프런트 호출도 `sendLlmChatSafe`를 거쳐 같은 Rust 경로로 모인다.
- 따라서 **마스킹 자체를 완전히 우회하는 LLM 경로는 찾지 못했다.**

문제는 전송 경로가 아니라, 마스킹 패턴과 수집 범위에 구멍이 있다는 것이다.

전제 하나를 명시한다. 마스킹 전체는 설정 `maskPhiForCloud`(기본 켜짐, `useAppSettings.ts:118` 부근)에 연동돼 있다. `request.rs:612`의 `phi_active`가 이 설정을 보므로, 사용자가 끄면 클라우드로 나가도 마스킹이 전혀 적용되지 않고 확인창도 뜨지 않는다. 아래 H13 논의는 이 설정이 켜져 있다는 전제다. 끌 때의 경고 문구나 기본값 정책은 별도 결정 사항이다.

이미지 경로도 있다. 첨부 이미지는 마스킹 대상이 아니며, `request.rs:613`에서 `allowCloudImages`가 켜지지 않으면 클라우드 전송 자체가 차단된다. 즉 이미지 PHI는 "가리는" 방식이 아니라 "막는" 방식으로 처리돼 있다. H13 수정 시 이 가드를 우회하지 않는지 함께 확인한다.

이미 가려지는 것 목록(중복 작업 방지용):

- 이메일 주소 (`RE_EMAIL`)
- 구분자 없는 휴대전화 포함 일반 휴대전화, 구분자 있는 유선·070
- 라벨 붙은 보고자·의료진 이름 (`RE_LABELED_REPORTER`)
- ISSN/ISBN을 제외한 단독 4-4 등록번호
- 월·일 유효성 검사를 통과한 주민등록번호(하이픈 또는 구분자 없음)

## 코드 근거로 확인된 실패 패턴 (실행 재현은 미완)

### 1. 라벨 없는 이름 — 조건부로 통과

구조화 필드인 `patientName`이나 meta의 성명·환자 항목에 이름이 있거나, 본문 어딘가에 라벨 붙은 형태로 한 번 등장하면 수집돼 본문 전체에서 치환된다.

하지만 다음 경우에는 통과할 수 있다.

- 구조화 필드가 비어 있고 본문 서술 중에만 이름이 등장
- 콜론 없는 환자명 표기
- 이름 뒤에 “환자는” 같은 서술이 바로 붙는 형태
- 한글 5자 이상 이름
- 소문자 영문 이름
- 하이픈·아포스트로피·이니셜이 들어간 영문 이름
- 4토큰 이상 영문 이름
- 보호자·가족 이름
- 성과 이름을 띄어 쓴 형태
- meta 키가 “이름”이나 “Name”인 경우

원인은 이름 마스킹이 명시 목록 치환과 라벨 패턴에만 의존하기 때문이다.

- 명시 목록 치환: `phi.rs:406-417`
- 라벨 패턴: `phi.rs:57-59`
- 이름 수집: `phiMask.ts:78-102`
- 수집 키는 주로 “성명”, “환자”만 본다: `phiMask.ts:88`
- 수집 정규식은 `Patient` 대소문자가 고정돼 있어 소문자 라벨을 놓칠 수 있다: `phiMask.ts:93`

또 `patientName` 값에 연령·성별·괄호 설명이 붙어 있으면 그 전체 문자열이 치환 단위가 된다. 본문에는 이름만 있는데 수집값은 이름+부가정보 전체라 서로 맞지 않을 수 있다.

수집 범위도 좁다. `collectPatientNames`는 `rawEmr + detail + extraText`만 스캔하므로(`phiMask.ts:91`), 검토의견 등 다른 필드에만 라벨 붙은 이름이 있으면 수집되지 않는다. 보고서 제목(`title`)은 `chatPrompt.ts:310`에서 프롬프트에 그대로 들어가는데, 제목 속 이름 역시 수집된 이름 목록에 있어야만 가려진다.

### 2. 라벨 없는 생년월일 — 통과하지만 의도적 설계

`RE_DOB`는 `phi.rs:44-49`에 있으며, 정해진 라벨과 특정 날짜 형식만 잡는다.

다음은 통과할 수 있다.

- 라벨 없는 날짜 형태의 생년월일
- 두 자리 연도 표기
- 영문 월 이름 표기
- “생일”, “출생”, “D.O.B.”, “Born” 같은 라벨 변형

다만 코드 주석에는 임상 사건 날짜를 가리지 않겠다는 의도가 명시돼 있다. 투약일·발현일·검사일까지 지우면 임상 판단이 망가지므로, **라벨 없는 날짜를 무조건 마스킹하는 것은 권하지 않는다.**

대신 meta에 생년월일 값이 구조화돼 있다면, 그 정확한 값만 본문에서 찾아 치환하는 방식이 안전하다. 현재는 그 구조화 값을 마스킹 목록에 넣지 않는다.

### 3. 공백·점·슬래시로 나뉜 주민등록번호 — 통과

`RE_RRN`은 `phi.rs:37`에 있으며 하이픈 또는 구분자 없는 형태만 허용한다.

따라서 앞부분과 뒷부분 사이에 공백, 점, 슬래시가 들어가면 통과한다. 전각 숫자도 마찬가지다.

최소 수정은 구분자 범위를 넓히는 것이다. 월·일 유효성 검사가 이미 있어 오탐은 낮지만, 검사 수치나 로트번호 같은 숫자 나열과 겹칠 가능성은 남는다.

체크섬 검증은 권하지 않는다. 최근 발급분은 뒷자리가 임의로 부여될 수 있어, 체크섬을 강제하면 오히려 실제 번호를 놓칠 수 있다.

### 4. 주소 — 전면 통과

주소 마스킹 패턴 자체가 없다.

- 라벨 붙은 주소도 통과한다.
- 도로명·지번 주소도 통과한다.
- 우편번호도 통과한다.
- meta의 주소 필드는 `chatPrompt.ts:313` 경로로 프롬프트에 들어갈 수 있다.

최소 수정은 라벨 뒤 한 줄을 통째로 가리는 방식이다. 예를 들어 주소·거주지·Address 라벨 뒤의 값을 한 토큰으로 치환한다.

라벨 없는 주소를 정규식으로 자동 탐지하는 것은 병원 주소, 제약사 주소, 학회지 주소를 함께 지울 위험이 크다. 이건 자동 마스킹보다 확인창 후보로 보여주는 편이 낫다.

### 5. 구조화 식별값을 활용하지 않음 — 가장 값싼 수정 지점

`AdrCase`에는 이미 `patientName`과 `regNo`가 있다.

- `src/types/adr.ts:512-513`
- meta 동기화: `patientInfo.ts:8-14`

그런데 마스킹 수집은 이름만 가져간다. `regNo`는 마스킹 목록에 들어가지 않는다.

그래서 병록번호가 일반적인 4-4 형식이 아니거나, 제목·본문에 라벨 없이 등장하면 통과할 수 있다. meta의 생년월일·주소·연락처·보고자 정보도 마찬가지다.

병록번호 라벨 패턴도 변형에 약하다.

- 수진번호, 접수번호, 진료번호, 환자ID
- 띄어 쓴 “등록 번호”
- 너무 짧거나 긴 숫자
- 하이픈이 두 개 이상인 형태
- 영문 접두사가 두 자 이상인 형태

특히 긴 병록번호는 캡처 상한과 숫자 경계 필터에 걸려 전체가 통과할 수 있다.

이 부분은 구조화 값을 수집해 기존 `extraMaskTerms` 경로로 항상 전달하면 된다. 사용자가 해당 환자의 식별값으로 확정한 정보라 오탐이 거의 없다. 단, 너무 짧은 일반 숫자는 본문 곳곳을 지울 수 있으므로 최소 길이와 형식 가드가 필요하다.

### 6. 전화번호 변형 — 일부 통과

현재 잡히는 것은 일반적인 휴대전화, 구분자 있는 유선전화, 070 번호다: `phi.rs:40-43`.

통과할 수 있는 형태는 다음과 같다.

- 국가번호가 붙은 휴대전화
- 괄호 지역번호
- 구분자 없는 유선전화
- 050 안심번호
- 내선번호 표기

국가번호, 괄호 지역번호, 050 패턴 추가는 오탐이 낮다. 구분자 없는 유선전화는 병록번호나 PMID와 겹치므로, 전화·연락처 라벨이 있을 때만 잡는 조건부 패턴이 안전하다.

### 7. 과거 작성 예시의 타 사례 원문

과거 사례 예시가 시스템 프롬프트에 들어간다: `chatPrompt.ts:302-306`.

현재 환자 이름 목록으로는 과거 사례 속 이름과 주소를 지울 수 없다. 예시 사례에는 구조화 이름 정보도 없다.

가장 단순하고 확실한 수정은 원문 예시를 빼거나, 문체 요약으로 바꾸는 것이다. 저장 시점에 마스킹을 거치는 방법도 있지만, 이미 저장된 예시를 어떻게 처리할지까지 정해야 한다.

### 8. 로컬에서 클라우드로 폴백할 때 확인창 우회

로컬 모델로 시작하면 PHI 확인창이 뜨지 않는다. 그런데 로컬 호출이 실패해 클라우드로 폴백하면, 다시 묻지 않고 전송될 수 있다.

- 확인창 판정: `phiMask.ts:396-411`
- 폴백: `src/services/tauriBridge.ts:328`, `385-406`

Rust 마스킹 자체는 적용되므로 무마스킹 전송은 아니다. 하지만 사용자는 “클라우드로 간다”는 사실을 모르고, 추가 마스킹 단어를 넣을 기회도 없다.

폴백이 로컬→클라우드 경계를 넘을 때는 확인을 거쳤거나 사용자가 폴백을 허용한 경우에만 진행하도록 막는 것이 좋다.

## 권장 단계

### 1단계 — 구조화 값 정확 치환

오탐이 거의 없고 효과가 크다. 예상 규모는 수집 함수 확장 + 전달 경로 확인으로 1~2파일, 수십 줄 수준이다.

- `regNo` 수집
- meta의 등록번호·병록번호·생년월일·주소·연락처·보고자 값 수집
- 이름 값에서 괄호·연령·성별 표기를 제거한 핵심 이름도 함께 등록
- 띄어 쓴 이름 변형도 함께 등록
- 수집한 값을 확인창 여부와 관계없이 항상 마스킹 경로에 전달 (단, `extraMaskTerms` 전달 경로가 현재 확인창 상태와 무관하게 동작하는지는 미검증이다. Phase 0에서 먼저 확인한다)
- 구조화 값의 치환 경계 처리: 영문+숫자 형태의 `regNo`는 현재 `extraMaskTerms` 치환이 ASCII 단어 경계 검사를 써서(`phiMask.ts`의 `recordMasked`), 더 긴 식별값 안에 붙어 있으면 가려지지 않는다. 값 전달만으로는 부족하므로 구조화 값에 맞는 경계 처리와 합성 회귀 사례를 함께 넣는다. 최소 길이·형식 가드는 유지한다. (CodeRabbit PR #97 지적, 코드 확인 완료)

### 2단계 — 라벨 패턴 확장

예상 규모는 Rust·TS 양쪽 패턴 추가와 테스트로 2~4파일, 패턴당 수 줄 + 테스트 케이스다. 단계 전체로는 100~200줄 수준으로 본다.

- 주소 라벨 캡처
- 생년월일 라벨 변형
- 병록번호 라벨 변형
- 보호자 라벨
- 영문 이름 변형
- 주민등록번호 구분자 확장
- 전화 국가번호·괄호 지역번호·050 패턴

정규식은 Rust와 TS 양쪽에 동일하게 넣어야 한다.

### 3단계 — 후보 표시

라벨 없는 주소, 이름+호칭, 연령·성별 옆 날짜처럼 오탐 위험이 큰 것은 자동 마스킹하지 말고 확인창 후보로만 보여준다.

단, 현재 확인창 기본값은 OFF다: `useAppSettings.ts:118-119`. 후보가 있을 때만 확인창을 띄우는 조건부 방식까지 함께 검토해야 실효성이 있다.

### 하지 말 것

로컬 NER 도입은 지금 단계에서는 권하지 않는다. 모델 번들, 오탐 관리, 유지보수 비용이 크고, 1~2단계만으로 실무 구멍 대부분을 닫을 수 있다.

## 테스트 현황

- `phiMask.test.ts`: 7건
- `phiConfirmModal.test.tsx`: 3건
- `usePhiGate.test.ts`: 9건
- Rust `phi.rs` 내부 테스트: 5건

없는 것은 다음과 같다.

- TS↔Rust 패리티 테스트
- 주소 회귀 테스트
- 공백 주민등록번호 테스트
- 국가번호 전화 테스트
- 라벨 없는 이름 테스트
- 로컬→클라우드 폴백 경계 테스트

수정할 때는 Rust와 TS에 같은 합성 케이스를 넣고, 가능하면 공유 픽스처로 패리티를 강제하는 것이 좋다.

## 확인 못 한 것

- 실제 EMR에서 각 변형이 얼마나 자주 등장하는지
- 정규식이 실제 실행에서도 정독 결과와 같은지
- Ollama 클라우드 태그 명명이 바뀔 가능성
- 내보내기·클립보드·KAERS 입력 등 LLM 외 경로
- TS/Rust 정규식의 기계적 동일성 (순서와 패턴 문자열은 육안으로 일치함을 확인했으나 자동 대조는 하지 않음)

## 추가 조사 후보

- HIPAA Safe Harbor 18개 식별자(팩스, URL, IP 주소, 계좌·면허번호 등)와 현재 커버리지 대조표. 한국 개인정보보호법상 민감정보 기준도 함께 본다. 지금 패턴이 어느 식별자를 비워뒀는지 한 번에 드러난다.
- Presidio 등 표준 마스킹 도구 조사. 도입 목적이 아니라 "로컬 NER 비권장" 판단의 근거 보강용이다.

---

# H21 — Gemini 3 Pro medium→high 조용한 매핑

## 현재 경로

사용자 선택지는 모델과 무관하게 고정돼 있다.

- 타입: `src/types/adr.ts:15`
- 채팅 팝오버: `src/components/ChatPane.tsx:78-83`
- 설정 모달: `src/components/Modals.tsx:1597-1607`
- 기본값은 `auto`: `useAppSettings.ts:122`

프런트 변환은 `src/utils/stageEffort.ts:9-15`에서 일어난다.

- 명시값은 그대로 사용
- `auto`이면 write/edit는 low, review는 medium
- 모델은 보지 않음

Rust에서는 프로바이더별로 다시 변환한다.

- Gemini: `request.rs:345-376`
- Anthropic: `request.rs:446-453`
- OpenAI 호환: `request.rs:477-492`
- Ollama: `request.rs:889-897`
- CLI: `mod.rs:186-260`

H21 본체는 `request.rs:357-362`다. `gemini-3-pro`로 시작하는 모델에서 medium이 high로 승격된다.

외부 근거(2026-12-12 확인): Gemini 3 Pro는 `thinkingLevel` low·high만 지원하고 medium은 Flash 계열과 3.1 Pro만 지원한다는 것이 여러 SDK 문서의 공통 설명이다. 즉 코드 주석의 전제는 맞다. 단, Google Cloud 공식 문서는 표에서는 3 Pro에 MEDIUM이 있다고 하고 본문에서는 없다고 해 서로 모순이므로, 인용할 때 주의한다. 3.1 Pro는 medium을 지원하는데 코드 접두사 `gemini-3-pro`는 `gemini-3.1-pro`에 걸리지 않아 medium이 정상 전송된다. 이 동작은 의도대로다.

모델명 변형은 별도 구멍이다. 접두사 검사는 모델명이 `gemini-3-pro`로 시작할 때만 동작하므로, `models/gemini-3-pro` 형태나 OpenRouter 경유 이름이면 medium이 그대로 나가 API가 거절할 수 있다. Phase 0에서 실제 모델 목록이 어떤 형태로 들어오는지 확인한다. 코드에 있는 `gemini-4`·`gemini-5` 접두사 선행 가정(thinkingLevel 사용)도 미검증이다.

## 사용자가 보는 값과 실제 전송값이 갈라지는 경우

| 조건 | 사용자가 보는 값 | 실제 전송 |
|---|---|---|
| Gemini 3 Pro + 명시 medium | 보통 | high |
| Gemini 3 Pro + auto + review | 자동 / 배너 medium | high |
| fallback으로 Gemini 3 Pro에 착지 + medium | 원래 모델 기준 표시 | high |
| 미지원 Anthropic/Gemini/OpenAI 모델 + 명시값 | 낮음·보통·높음 | 네이티브 파라미터 미전송, 텍스트 힌트만 |
| 미지원 모델 + auto | 자동 / 배너 low·medium | 미전송, 텍스트 힌트도 없음 |
| Gemini CLI | 선택값 표시 | effort 인자 자체가 없음 |
| Ollama medium/high | 보통과 높음 구분 | 둘 다 `think: true` |
| raw auto가 Rust까지 가는 일부 경로 + gpt-6 | 자동 | medium 강제 |
| MedDRA 확장 | 사용자 선택값 | 내부적으로 low 강제 |

특히 중요한 점은 **auto+review도 medium을 거쳐 high가 된다**는 것이다. 따라서 선택지에서 medium만 막아도 H21은 완전히 해결되지 않는다.

또 A4 배너는 이미 “실제 적용 강도”를 표시하는 구조가 있다.

- `stageEffort.ts:270-310`
- `useAiWorkflow.ts:270-276`
- `A4Workspace.tsx:163-170`

다만 실제값 보정은 Antigravity 모델 접미사에만 적용되고, Gemini 3 Pro 보정은 없다.

## 수정안 비교

### 안 A — 실제 전송값 표시, 권장

1. `resolveWorkBannerConfig`에 Gemini 3 Pro medium→high 보정을 추가한다.
   - 이미 effective provider/model이 계산돼 있어 조건 추가는 5~10줄 수준이다.
   - Antigravity 보정과 같은 자리, 같은 방식이라 구조 변경이 없다.
   - 단, provider가 `auto`이면 배너 계산이 Antigravity 분기로 빠지므로, 보정을 양쪽 분기에 넣어야 하는지 Phase 0에서 확인한다. 이 경우 규모 추정은 조금 늘어난다.
   - 폴백 착지 시 배너 갱신도 함께 넣는다. 배너 모델·강도는 `startMascotWork`(`useAiWorkflow.ts:262-279`)가 시작 시점에 한 번 저장하고 폴백 중에는 갱신하지 않으므로, 매핑 보정만으로는 폴백 후 배너가 이전 모델 기준으로 남는다. 폴백 시 실제 모델·강도를 배너에 전달하는 변경과 테스트를 포함한다. (CodeRabbit PR #97 지적, 코드 확인 완료)
2. `ChatPane`에서 현재 모델이 Gemini 3 Pro일 때 medium 설명에 “이 모델에서는 높음으로 전송” 같은 조건부 문구를 넣는다.
   - 이미 `llmConfig`와 `providerStatuses`를 props로 받고 있다.
   - 약 5~15줄 수준이다.
3. 필요하면 설정 모달에도 안내 한 줄을 추가한다.
4. 테스트를 추가한다.
   - 배너가 high로 표시되는 케이스
   - TS 보정과 Rust 매핑이 어긋나지 않는지 확인하는 동기화 검사

예상 규모는 **2~3파일, 25~45줄**이다. 저장 설정과 실제 전송 동작은 바뀌지 않는다.

단점은 TS/Rust 매핑 중복이 하나 늘어난다는 점이다. 다만 이미 모델 접두사 목록이 중복돼 있고 동기화 테스트도 있으므로, 같은 방식으로 방어할 수 있다.

### 안 B — 선택지 제한

Gemini 3 Pro일 때 medium을 비활성화하는 방법이다.

하지만 문제가 남는다.

- auto+review 경로는 여전히 medium을 거쳐 high가 된다.
- fallback으로 Gemini 3 Pro에 착지하는 경우도 막지 못한다.
- 모델을 바꿀 때 저장된 medium을 강제로 바꾸면 사용자 선호가 사라진다.
- `stageReasoningEffort`를 모델 인지형으로 바꾸면 호출 지점 여러 곳을 건드려야 한다.

예상 규모는 **4~6파일, 40~80줄 + 동작 변경**인데도 완전하지 않다.

## 판단

**안 A가 가볍고, H21 범위에서는 완전하다.** 위 표의 나머지 불일치(미지원 모델, Ollama, Gemini CLI 등)는 범위 밖이다.

다만 미지원 모델 탈락, Ollama medium/high 붕괴, Gemini CLI 무전송까지 한 번에 고치려 하면 배너가 프로바이더별 실제값 전체를 복제해야 한다. 그건 무거워진다.

H21 범위에서는 Gemini 3 Pro 보정만 넣고, 나머지는 별도 가설로 분리하는 것이 좋다.

## 테스트 현황

- `stageEffort.test.ts`: 9건
- Rust effort 관련 테스트: Anthropic, Gemini, OpenAI 등 존재
- Gemini medium→high 자체는 Rust 테스트에서 의도된 동작으로 고정돼 있다: `request.rs:1226` 부근
- UI 테스트는 effort 선택 후 트리거 라벨만 확인한다: `workspace.test.tsx:2107-2112`
- **Gemini 3 Pro에서 배너가 high로 표시되는지 확인하는 테스트는 없다.**

## 확인 못 한 것

- ~~Gemini API가 실제로 medium을 지원하지 않는지~~ → 2026-12-12 외부 문서로 확인: 3 Pro는 low·high만, medium은 Flash·3.1 Pro만. 단 Google Cloud 공식 문서 내부 모순 주의.
- 각 CLI의 기본 effort 값
- 저장 설정에 타입 외 값이 들어올 수 있는지
- ~~fallback 착지 후 진행 표시가 갱신되는지~~ → 2026-12-12 CodeRabbit 지적 + 코드 확인: 갱신되지 않는다. 안 A에 폴백 배너 갱신을 포함했다.
- 실제 모델 목록에서 Gemini 모델명이 어떤 형태로 들어오는지 (접두사 검사 통과 여부)

---

# H16 — 리팩토링: 목표 아키텍처와 마이그레이션 계획

이 절은 제한을 두지 않은 최대 개선안이다. 앞 절들(H13·H21)이 "가볍게"를 전제로 했다면, 여기는 도달 가능한 목표 구조를 먼저 그리고 거기까지 가는 단계 경로를 제시한다. 각 단계는 독립적으로 배포 가능해야 하며, 어느 단계에서 멈춰도 그 자체로 이득이 남아야 한다. 채택 여부는 단계마다 따로 판단한다.

## 현재 구조 실측 (main `72ac938`)

- `src/` 전체 약 36,000줄(테스트 제외). 의존성은 react, react-dom, Tauri API뿐으로 매우 가볍다. 상태 라이브러리, 라우터, CSS 프레임워크가 없다.
- 폴더는 타입 기준이다: `components/` 26파일, `utils/` 34파일, `workspace/` 22파일, `__tests__/` 52파일, `services/`·`types/`·`styles/` 각 1파일.
- 큰 파일 상위: `Modals.tsx` 3,366줄, `app.css` 2,349줄, `A4Workspace.tsx` 2,119줄, `useAiWorkflow.ts` 1,761줄, `App.tsx` 1,656줄, `evalChecklist.ts` 1,517줄, `adrUpdate.ts` 1,401줄, `RightPanel.tsx` 1,235줄, `chatActions.ts` 1,142줄, `meddraLookup.ts` 1,044줄, `ChatPane.tsx` 985줄.
- Rust: `llm/request.rs` 1,366줄, `lit/mod.rs` 1,300줄, `llm/mod.rs` 1,189줄, `llm/discovery.rs` 816줄.
- 결합 핫스팟(fan-in): `types/adr` 64곳, `adrUpdate` 20곳, `tauriBridge` 19곳, `evalChecklist` 12곳에서 import된다.
- Props 필드 수: `RightPanelProps` 49개, `A4WorkspaceProps` 43개, `ModalsProps` 42개, `ChatPaneProps` 32개. Context 사용 0건.
- `tsconfig`는 `strict` + `noUnusedLocals`가 이미 켜져 있다. 기반은 좋다.

진단: 문제는 파일 크기 자체가 아니라 **경계가 없다는 것**이다. 타입 기준 폴더에서는 기능 하나를 고칠 때 components/utils/workspace/__tests__ 네 곳을 오가야 하고, 상태가 전부 `App.tsx` 합성 루트에 모여 props로 내려가며, 도메인 로직(임상 평가)과 UI와 전송 계층이 같은 층에 섞여 있다.

## 목표 아키텍처

### 1. 기능 기준 폴더 + 테스트 동거

```
src/
  app/            # 셸, 합성 루트, 전역 레이아웃
  features/
    cases/        # 사례 목록·편집·저장
    writing/      # A4 문서 섹션, 첨삭
    review/       # 평가 체크리스트, 인과성, 검토의견
    chat/         # 챗봇 라우팅, 제안, 스레드
    meddra/       # MedDRA 조회·매핑
    literature/   # 문헌 조회
    settings/     # 설정 모달들
    phi/          # 마스킹, 확인창
  domain/         # 순수 임상 로직 (React·Tauri 무의존)
  platform/       # Tauri invoke 래퍼, 저장소, 업데이트
  shared/         # 공용 UI 부품, 훅, 유틸
```

- 각 feature는 `components/`, `hooks/`, `model/`(상태·타입), `*.test.tsx`를 안에 둔다. 테스트를 코드 옆에 동거시키면 분리·이동 때 테스트가 같이 움직인다.
- 의존 방향은 `app → features → domain/platform/shared` 단방향. feature끼리는 직접 import하지 않고 `domain`의 타입이나 이벤트로만 연결한다. 이 규칙은 새 도구를 들이지 않고 기존 `scripts/quality.mjs`의 `checkBoundaries`를 확장해 CI에서 강제한다. 검사가 두 곳으로 갈라지면 어느 쪽이 정본인지 흐려진다.
- `types/adr.ts`(646줄, 64곳 import)는 도메인별 타입으로 쪼개 각 feature/domain에 둔다. 거대 타입 파일이 사라지면 변경 영향 범위가 눈에 보인다.

### 2. 상태 아키텍처 — props drilling 제거

현재 props 40~49개짜리 인터페이스는 상태가 합성 루트에 몰린 결과다. 목표는 도메인별 스토어 분리다.

- 후보: **Zustand**(작고, Provider 없이, 셀렉터로 리렌더 범위 제어) 또는 Context+useReducer 조합. 솔로 프로젝트 규모에서는 Zustand가 도입 비용 대비 효과가 가장 크다. Redux는 이 규모에 과하다.
- 스토어 분리안: `caseStore`(현재 사례·목록·undo), `settingsStore`(LLM 설정·표시 설정), `chatStore`(스레드·메시지·제안), `evidenceStore`(문헌·MedDRA 상태). 모달 열림·탭 같은 UI 상태는 전역 스토어에 넣지 않고 트리거 가까이 또는 좁은 Context에 둔다(Kent C. Dodds의 경고, 아래 방법론 근거 참조). 토스트처럼 진짜 전역인 것만 작은 `uiStore` 후보로 남긴다.
- 효과: `App.tsx` 1,656줄이 셸 수준(수백 줄)으로 줄고, 컴포넌트 props는 콜백 몇 개 수준이 되며, 상태 전이를 스토어 액션으로 모아 테스트하기 쉬워진다.
- 주의: 모달 입력 상태 수명(닫아도 유지)이 현재 동작이다. 스토어로 옮기면 이 동작을 명시적으로 재현해야 한다. characterization test로 먼저 고정한다.

### 3. 컴포넌트 분해

- `Modals.tsx` 3,366줄 → 모달 레지스트리 패턴. 공통 껍데기(overlay, focus trap, Esc, 닫기) 1개 + 모달별 파일(설정, AI 패널, 평가 프로파일, 참고자료, MCP·보고서). 열림 상태는 전역 스토어가 아니라 트리거 가까이 또는 좁은 Context에 둔다. 모달은 `React.lazy`로 지연 로딩해 초기 번들에서 뺀다.
- `A4Workspace.tsx` 2,119줄 → 섹션별 컴포넌트(환자정보, 의심약 표, 병용약 표, 이상반응, 상세내용, 검토의견). 상세내용·검토의견의 contentEditable/IME/캐럿 로직은 전용 훅(`useRichTextSection`)으로 분리해 컴포넌트와 분리 테스트한다.
- `RightPanel.tsx` 1,235줄 → 표시 섹션별 컴포넌트. 상태가 거의 없어 가장 먼저, 가장 안전하게 쪼갤 수 있다.
- `ChatPane.tsx` 985줄 → 메시지 목록, 입력기, 제안 카드, 강도 팝오버로 분리.

### 4. 훅·워크플로 분해 — 상태 기계화

- `useAiWorkflow.ts` 1,761줄의 핵심 문제는 비동기 순서 가드와 undo ref가 핸들러마다 흩어져 있다는 것이다. 채팅 전송 파이프라인(라우팅 → PHI 게이트 → 전송 → 제안 적용/실행취소)을 명시적 상태 기계로 만들면 순서 버그가 구조적으로 줄어든다. XState 도입 또는 reducer 기반 수제 상태 기계 중 택일. 수제 reducer로 시작해 전이가 복잡해지면 XState를 검토하는 순서가 가볍다.
- 순수 판정 로직은 전부 `domain/`으로 내린다. 훅은 상태와 부수효과만 담당한다.
- `meddraLookup.ts` 1,044줄, `useOpinionStyleRules.ts` 687줄도 같은 원칙으로 순수 로직과 훅을 분리한다.

### 5. 도메인 계층 분리

- `evalChecklist.ts` 1,517줄, `adrUpdate.ts` 1,401줄, `chatActions.ts` 1,142줄은 임상·업무 규칙의 핵심이다. `domain/` 아래 주제별 모듈(인과성, CTCAE, KAERS 변환, 챗봇 라우팅 판정)로 나누고, React·Tauri import를 금지해 순수 함수로 유지한다.
- 임상 로직에는 커버리지 하한을 걸고, 가능하면 mutation testing(Stryker)으로 테스트가 실제로 규칙을 잡는지 검증한다. 규칙이 틀리면 보고서가 틀리는 영역이라 투자 가치가 가장 크다.

### 6. 플랫폼 계층 분리

- `tauriBridge.ts` 651줄 단일 파일을 도메인별 API 모듈(`platform/casesApi.ts`, `platform/llmApi.ts`, `platform/meddraApi.ts` 등)로 나누고, invoke 인자·반환 타입을 한곳에서 정의한다.
- 테스트용 목(mock) 구현을 같은 인터페이스로 제공하면, 현재 통합 테스트가 실제 Tauri 없이 도는 구조가 더 단단해진다.

### 7. CSS 구조화

- `app.css` 2,349줄 단일 파일 → 디자인 토큰(색, 간격, 글꼴) 변수 파일 + 컴포넌트별 CSS Modules. 전역 규칙은 리셋과 토큰만 남긴다.
- 패치 층이 앞 규칙을 덮는 현재 구조는 분리 과정에서 명시적 우선순위로 정리한다. 시각 회귀는 Playwright 스크린샷 비교로 잡는다.

### 8. 테스트 구조

- `workspace.test.tsx` 6,509줄 → feature별 테스트 파일로 분해하고 코드 옆에 동거시킨다. 공유 setup은 `test.extend` 픽스처로. 단, `scripts/quality.mjs`의 quick 영역 레지스트리가 테스트 경로를 `src/__tests__/` 아래로 고정하고 있으므로, 같은 단계에서 레지스트리와 검증 문서의 경로를 새 위치로 갱신해야 한다. 안 그러면 quick·frontend 검사가 삭제된 파일을 참조해 실패한다. (CodeRabbit PR #97 지적, 코드 확인 완료)
- `@vitest/coverage-v8` 도입, 도메인 계층 커버리지 하한 설정.
- 기존 Playwright 브라우저 테스트는 유지하고, 모달·섹션 분리 시 시각 회귀 케이스를 추가한다.

### 9. 도구 체인

- **knip**: 죽은 코드·미사용 export 탐지. 분리 전에 치우면 범위가 준다.
- **경계 검사 확장**: 순환 의존과 계층 위반은 기존 `checkBoundaries` 확장으로 차단한다. dependency-cruiser 같은 별도 도구는 기존 검사가 못 잡는 요구가 생길 때만 검토한다.
- **React Compiler**: 수동 memo 없이 리렌더 최적화. 도입하면 컴포넌트 분리 기준이 단순해진다. 단, 컴파일러 친화적 코드 규칙(렌더 중 부수효과 금지 등)을 먼저 점검한다. 컴파일러가 들어가면 Zustand 셀렉터의 리렌더 이득이 줄어들므로, 스토어 도입(4단계)과 컴파일러 도입(7단계) 중 어느 쪽이 먼저인지에 따라 스토어 설계의 무게중심이 달라진다.
- **ESLint `max-lines`**: 목표가 아니라 경보선으로. 500줄 경고부터 시작해 점진적으로 낮춘다. 공식 정량 기준은 없으므로 숫자에 매달리지 않는다.
- **Biome 또는 Prettier**: 포맷 통일. 기존 ESLint와 역할이 겹치지 않게 설정한다.
- 번들 분석(rollup-plugin-visualizer)으로 모달 지연 로딩 효과를 측정한다.

### 10. Rust 쪽

- `llm/request.rs` 1,366줄 → 프로바이더별 모듈(gemini, anthropic, openai_compat, ollama, cli) + 공통 전송 파이프라인. H21의 강도 매핑이 프로바이더 모듈 안에 모이면 표시 보정과 동기화 테스트가 쉬워진다.
- `lit/mod.rs` 1,300줄, `llm/mod.rs` 1,189줄도 같은 방식으로 주제별 분리.
- clippy 경고 수준 상향, cargo-deny로 의존성 정책 고정.
- PHI 마스킹 엔진 단일화 검토: Rust 정본을 WASM으로 컴파일해 프런트에서 쓰는 방안, 또는 공유 픽스처로 패리티를 강제하는 방안. 전자는 빌드 복잡도가 늘고, 후자는 중복이 남는다. H13 2단계에서 패리티 테스트를 먼저 깔고 판단한다.

### 11. H21 확장 — 프로바이더 역량표

강도 매핑이 Rust 곳곳의 조건문에 흩어져 있는 것이 H21류 버그의 근본 원인이다. 프로바이더·모델별 지원 강도를 데이터 표(capability table) 하나로 만들고, Rust 전송과 프런트 표시가 같은 표를 참조하게 하면 "표시와 실제가 갈라지는" 버그 자체가 구조적으로 사라진다. 표는 Rust에 두고 프런트에는 빌드 시 생성하거나, 공용 JSON을 양쪽이 읽는다.

## 파일 축소·분리·dead code 제거 기법 (조사 근거)

2026-12-12 조사, 공식 문서·원저자 글 기준. 어설프게 하면 고장 나지만, 겁먹고 적게 개선하는 것도 피한다는 전제로 골랐다.

### Dead code 제거 — knip 사다리

- 주 도구는 **knip** 하나로 충분하다. 미사용 파일/export/타입/의존성, 순환 의존까지 프로젝트 전체 그래프로 본다. ESLint·tsc는 파일 내부만 보므로 보완 관계이고, 파일 내부 dead code는 knip을 빠져나간다고 knip 공식 FAQ가 명시한다 ([knip.dev](https://knip.dev/reference/faq)).
- 안전한 삭제 사다리: ① knip 보고 ② `--fix`로 export 키워드만 제거(선언은 남음) ③ tsc/ESLint가 드러내는 미사용 선언 삭제 ④ 반복. 각 단계가 컴파일러 검증을 거치므로 한 번에 지우는 것보다 확신 있게 크게 지울 수 있다 ([knip.dev](https://knip.dev/features/auto-fix)).
- **configuration hint가 0이 되기 전에는 삭제 금지.** 오탐의 주원인은 설정(진입점 누락)이다. 진입점(`index.html`→`main.tsx`, 직접 실행 스크립트, Playwright/Vitest 설정)을 먼저 확정한다.
- 기본 모드와 `--production` 모드를 둘 다 돌린다. 테스트 전용 export는 `@internal`, 규정상 남겨야 하는 코드는 `@public`+이유로 의도를 고정한다. `ignore` 패턴은 보고만 숨겨 사각지대를 만들므로 남용하지 않는다.
- tree-shaking은 번들 최적화일 뿐 소스 삭제 근거가 아니다. Rollup도 정적 분석의 한계를 명시한다.

### 커버리지와의 교집합

- 커버리지 0%는 dead code가 아니라 **미테스트의 증거**다 (Fowler, [martinfowler.com](https://www.martinfowler.com/bliki/TestCoverage.html)). 오류 처리·드문 임상 경계 조건이 먼저 지워지는 함정을 피해야 한다.
- 삭제 후보 = knip 미사용 ∩ 커버리지 0 ∩ 문자열 참조 없음. knip상 살아 있는데 커버리지 0이면 삭제가 아니라 characterization test 보강 대상이다.
- Vitest는 `coverage.include`를 명시해야 한 번도 import 안 된 파일이 보고서에 나온다. 안 잡으면 dead 파일이 안 보여 "커버리지 양호"로 착각한다.

### 파일 크기 거버넌스 — ratchet

- ESLint 공식 문서 스스로 객관적 최대치가 없다고 한다(권고 100~500줄, `max-lines` 기본 300, 함수 50, complexity 기본 20). 숫자는 판결이 아니라 트립와이어다.
- 개수 기반 baseline(ESLint bulk suppressions)은 3,366줄→3,000줄 감소를 못 잡으므로, **파일별 실제 줄 수를 저장하는 ratchet**이 맞다. 프로젝트의 기존 ratchet 방식이 이 형태다.
- 조임 장치 세 가지: baseline 증가 시 CI 실패, 개선됐는데 baseline을 안 낮추면 실패(prune 강제), 신규 파일에는 baseline 없이 최종 상한 적용. prune 강제가 없으면 baseline은 화석이 된다.
- 파일 종류별 상한을 다르게 둔다(컴포넌트/훅/타입/테스트). 테스트 파일은 케이스 나열이 본질이라 상한을 따로 둔다.
- 줄 수보다 나은 우선순위 신호는 중첩 깊이(cognitive complexity)다. 단, Sonar 백서는 자사 지표 제안이므로 방향성만 취한다.

### 파일 쪼개기 기법 선택

- 기본형은 **Parallel Change 축소판**: 새 파일로 이동 + 옛 위치 re-export 병존(expand) → import 점진 교체(migrate) → re-export 제거(contract). 어느 단계에서든 릴리스 가능하다 ([martinfowler.com](https://www.martinfowler.com/bliki/ParallelChange.html)). contract까지가 한 작업 단위다.
- 순서가 안 보일 만큼 얽혔으면 **Mikado Method**: 직접 떼어 보다 깨지는 지점을 전제조건으로 기록하고 되돌려 green으로 복귀, 잎부터 실행한다. 그래프가 곧 작업 계획이 된다.
- 구현 자체를 교체할 때만 **Branch by Abstraction**. 단순 파일 분리에는 과하다.
- codemod(jscodeshift는 타입 무지, ts-morph는 타입 기반)는 같은 패턴이 수십 곳 반복될 때만. 이 규모에서는 IDE rename/move + tsc 에러 추적이 싼 경우가 많다.
- 커버리지 얇은 경계는 characterization test로 실제 동작을 먼저 고정한다. 버그로 보여도 일단 고정하고, 수정은 별도 동작 변경으로 분리한다.

### Tauri 경계 — 도구가 못 보는 곳

- invoke 문자열 ↔ `generate_handler!` 등록 ↔ `#[tauri::command]` 함수는 knip도 rustc `dead_code` lint도 연결을 검증하지 못한다. 등록된 커맨드는 사용 중으로 취급된다.
- 자체 경계 검사(`scripts/quality.mjs`의 `checkBoundaries`)에 세 집합의 차집합 검사를 추가하는 것이 dead code 탐지의 마지막 조각이다. 이벤트 이름(emit/listen)도 같은 구조다.
- Rust 모듈 분리 시 `pub`으로 전부 열지 말고 private → `pub(super)` → `pub(crate)` 최소 공개를 유지해야 `dead_code` lint가 동작한다. 미사용 의존성은 cargo-machete(빠르지만 오탐 있음) 일상 게이트 + cargo-udeps 교차 확인.

## 리팩터링 작업 규칙 제안

기존 작업 규칙(AGENTS.md, adr-correct/adr-quality/adr-ui-regression/adr-release-handoff 스킬, `scripts/quality.mjs` 경계 검사와 ratchet)을 전제로, 리팩터링 국면에 필요한 규칙만 추가 제안한다. adr-correct 순서대로 **결정적 장치 먼저, 산문 규칙은 마지막**이다.

### 결정적 장치로 강제할 것 (산문으로 쓰지 말 것)

1. **knip 게이트**: configuration hint 0을 CI 조건으로. 미사용 파일/export baseline을 커밋하고, baseline 증가 시 실패, 개선 시 prune 강제.
2. **파일 크기 ratchet 확장**: 파일별 줄 수 baseline + 신규 파일 최종 상한 + prune 강제. 기존 timer ratchet과 같은 패턴으로 `quality.mjs`에 추가하고, `quality-check.mjs`에 실패/통과 케이스를 넣는다(adr-correct 4단계).
3. **Tauri 경계 차집합 검사**: invoke 문자열, `generate_handler!`, command 함수 세 집합 대조를 `checkBoundaries`에 추가.
4. **계층 경계 검사 확장**: 도메인 계층 추출(2단계) 이후, `domain/`의 React·Tauri import 금지를 기존 `checkBoundaries` 규칙으로 강제한다. 이미 domain→UI 금지 규칙이 있어 확장만 하면 된다.
5. **커버리지 하한**: 도메인 계층부터. `coverage.include`를 src 전체로 잡은 뒤에 건다.

### 작업 절차 규칙 (산문 최소)

6. **Two hats**: 커밋 단위로 동작 변경과 구조 변경을 분리한다 (Fowler). 이동 커밋에 버그 수정을 섞지 않는다. 섞고 싶어지는 순간이 커밋을 나눌 신호다.
7. **테스트 먼저, 별도 커밋**: characterization test 추가는 리팩터링 커밋과 분리해 먼저 넣는다 (Google eng-practices). 리팩터링 커밋에서 테스트 diff는 import 경로 같은 기계적 수정만 허용한다. assertion을 바꿔야 통과하면 동작이 바뀐 것이므로 멈추고 분리한다.
8. **크기 기준은 diff 종류로**: 수동 편집은 Google 기준 100줄 적정·1,000줄 과다를 스스로 검토 가능한 크기의 기준으로 쓴다. 단, 파일 삭제·순수 이동·신뢰하는 자동 도구(codemod, knip --fix)의 변경은 크게 허용된다. 겁먹고 적게 하지 않아도 되는 근거는 이 예외다. 수동 편집이 섞이면 예외는 사라진다.
9. **단계마다 green 증거**: 각 단계 전후로 `npm run verify -- quick <area>`와 해당 범위(frontend/ui/rust)를 돌리고, PR 본문에 명령·커밋·미검증 항목을 남긴다(기존 adr-quality·adr-release-handoff 규칙 그대로). UI를 건드린 단계는 데스크톱+좁은 너비 스크린샷 확인(adr-ui-regression).
10. **임상 로직은 가장 보수적으로, 그러나 멈추지 않는다**: evalChecklist·adrUpdate 등 임상 규칙 파일은 characterization test와 커버리지 하한을 갖춘 뒤에만 분리하고, 분리와 로직 수정을 절대 섞지 않는다. 대신 그 준비가 끝나면 단계 전체를 끝까지 간다. 절반만 쪼개고 re-export를 남긴 채 방치하는 것이 가장 나쁘다(Parallel Change의 contract 누락).
11. **되돌리기 기준을 먼저 정한다**: 단계 시작 전에 "어떤 신호가 나오면 되돌리는가"(테스트 실패 양상, 스크린샷 차이, 성능 저하)를 적어둔다. Mikado의 되돌리기는 실패가 아니라 학습이다.
12. **문서 동시 갱신**: 경계·구조가 바뀌면 위키와 이 문서를 같은 PR에서 갱신한다(기존 AGENTS.md 규칙).

## 마이그레이션 단계 (각 단계 독립 배포 가능)

| 단계 | 내용 | 규모 감각 | 리스크 |
|---|---|---|---|
| 0 | 안전망: characterization test 보강, knip 도입(hint 0 달성, baseline 커밋), 커버리지 include 설정, Tauri 경계 차집합 검사. hint 0 달성이 진입점 문제로 길어질 수 있음 | 소~중 | 낮음 |
| 1 | 확신 높은 dead code 삭제(교집합 조건) + 기계적 분리: RightPanel 섹션, Modals 작은 패널, 테스트 파일 주제별 분리. Parallel Change 방식 | 소~중 | 낮음 |
| 2 | 도메인 계층 추출: evalChecklist·adrUpdate·chatActions를 domain/으로, 경계 규칙 CI 강제. 진입 조건: 해당 영역 characterization test와 커버리지 하한이 먼저 갖춰질 것(작업 규칙 10) | 중 | 중간 (임상 로직) |
| 3 | 플랫폼 계층 분리: tauriBridge 도메인별 모듈 + 목 인터페이스 | 중 | 낮음 |
| 4 | 상태 스토어 도입: settingsStore부터 시작해 caseStore, chatStore, evidenceStore 순으로 이전, props 축소. UI 상태는 전역 스토어 제외 | 중~대 | 중간 (상태 수명) |
| 5 | 컴포넌트 전면 분해: 모달 레지스트리, A4 섹션, ChatPane 분리, lazy 로딩 | 중~대 | 중간 (캐럿·IME) |
| 6 | 워크플로 상태 기계화: useAiWorkflow 파이프라인 재구성 | 대 | 높음 (비동기 순서) |
| 7 | CSS 모듈화 + 디자인 토큰, React Compiler 도입 | 중 | 중간 (시각 회귀) |
| 8 | Rust 모듈 분리 + 프로바이더 역량표, 마스킹 엔진 단일화 판단 | 중~대 | 중간 |

원칙은 단계 안에서도 한 번에 하나, 동작 변경과 구조 변경 분리, 각 단계마다 기존 테스트 무수정 통과를 증거로 삼는 것이다. 전면 재작성은 하지 않는다. strangler fig 방식으로 경계를 하나씩 옮긴다.

## 방법론 근거 (1차 소스)

- 컴포넌트 분리 기준은 줄 수가 아니라 책임과 상태 위치다. React 공식 순서는 props → children composition → Context이며, 깊이 넘긴다고 Context에 넣을 이유는 아니다 ([react.dev](https://react.dev/learn/passing-data-deeply-with-context)).
- Abramov의 Move State Down / Lift Content Up은 성능 전에 props 배관을 줄이는 구조 기법이다 ([overreacted.io](https://overreacted.io/before-you-memo/)).
- Kent C. Dodds는 실제 통증이 생겼을 때 나누고, 성급한 분할이 prop drilling을 만든다고 경고한다 ([kentcdodds.com](https://kentcdodds.com/blog/when-to-break-up-a-component-into-multiple-components)). 모달 열림 같은 UI 상태를 전역 스토어에 넣지 말라는 것도 같은 맥락이다 ([kentcdodds.com](https://kentcdodds.com/blog/application-state-management-with-react)). 위 스토어 설계에서 모달 열림을 전역 스토어에서 제외한 이유다.
- Redux 공식 문서 스스로 "모든 앱에 필요하지 않다"고 한다 ([redux.js.org](https://redux.js.org/faq/general)). Zustand를 후보로 둔 근거다.
- 훅 분리는 목적 단위, 순수 함수는 `use` 접두사 없이, lifecycle 훅은 안티패턴이다 ([react.dev](https://react.dev/learn/reusing-logic-with-custom-hooks)).
- `useReducer`는 전이가 얽힌 덩어리만, 섞어 쓰라는 게 공식 권고다 ([react.dev](https://react.dev/learn/extracting-state-logic-into-a-reducer)).
- 테스트는 사용자 관점으로, 리팩토링 중 테스트 무수정이 동작 보존의 증거다 (Testing Library, Feathers의 characterization test).
- Fowler의 strangler fig: seam을 찾아 한 조각씩 교체하고, 임시 공존 코드에는 제거 시점을 정한다 ([martinfowler.com](https://martinfowler.com/bliki/StranglerFigApplication.html)).
- 파일 크기의 공식 정량 기준은 없다. ESLint `max-lines` 문서조차 객관적 최대치가 없다고 명시한다. 숫자는 경보선으로만 쓴다.
- 모달은 공통 껍데기 + 모달별 파일 + 열림 상태는 트리거 가까이에. Radix Dialog의 compound 구조가 참고 모델, W3C APG가 계약 체크리스트다.

## 확인 못 한 것

- 현재 main 테스트가 실제로 통과하는지
- `Modals` 입력 상태가 실제 앱에서 유지되는지 실행 확인
- 테스트 파일 분리 시 전역 상태 의존이 있는지 전수 확인
- 리렌더 성능과 번들 크기 실측
- 순환 의존 존재 여부 (미측정. 0단계 knip 도입 시 함께 측정된다)
- React Compiler 도입 시 기존 코드의 규칙 위반 규모

## 추가 조사 후보

- React Compiler 도입 여부와 위반 규모 측정. props·리렌더 논의와 직결된다.
- knip으로 죽은 코드 규모 측정. 분리 범위를 줄이는 가장 값싼 첫 수다.
- Zustand vs Context+reducer를 이 코드베이스 상태 형태에 대입한 비교.
- Stryker mutation testing을 임상 로직에만 적용했을 때의 비용·효과.


---

# 전체 우선순위와 다음 작업 지시

## 순서

1. **H13 1단계**: 구조화 식별값 정확 치환. 오탐이 거의 없고, 병록번호·생년월일·주소·연락처 구멍을 한 번에 줄일 수 있다.
2. **H13 2단계**: 라벨 패턴과 구분자 패턴 확장. Rust와 TS 양쪽에 같은 케이스를 넣고 패리티 테스트를 추가한다.
3. **H21 표시 보정**: 배너와 채팅 팝오버에 실제 전송 강도를 표시한다. 작고 독립적인 변경이라 H13과 병행해도 충돌 가능성이 낮다.
4. **H16 리팩토링**: 0단계 안전망(특성화 테스트, knip, 커버리지)부터 시작해 기계적 분리 → 도메인/플랫폼 계층 → 상태 스토어 → 컴포넌트 분해 → 상태 기계화 순으로 단계별 진행한다. 각 단계는 독립 배포 가능하고, 어느 단계에서 멈춰도 이득이 남는다.

## 다음 작업 프롬프트에 넣을 문장

> main `72ac938` 기준으로 H13, H21, H16을 순서대로 처리하되, 각 항목은 Phase 0에서 합성 입력과 코드 근거로 가설을 먼저 검증한 뒤 수정하라. H13은 구조화 식별값(regNo, meta 생년월일·주소·연락처·보고자 값, 정규화된 환자 이름)을 수집해 확인창 여부와 관계없이 항상 마스킹 경로에 전달하는 것부터 시작하고, 이어서 주소 라벨, 생년월일·병록번호 라벨 변형, 보호자 라벨, 영문 이름 변형, 주민등록번호 구분자, 전화 국가번호·괄호 지역번호 패턴을 Rust `phi.rs`와 TS `phiMask.ts` 양쪽에 동일하게 추가하라. 라벨 없는 날짜와 라벨 없는 주소는 자동 마스킹하지 말고, 오탐 위험이 큰 후보는 확인창 표시로 분리하라. TS와 Rust 마스킹 결과의 패리티 테스트를 추가하라.
>
> H21은 선택지를 제한하지 말고 실제 전송 강도를 표시하라. `resolveWorkBannerConfig`에 Gemini 3 Pro medium→high 보정을 추가하고, 채팅 팝오버의 medium 설명에 해당 모델에서는 높음으로 전송된다는 조건부 문구를 넣어라. auto+review 경로와 fallback 착지 경우도 확인하고, TS 보정과 Rust 매핑이 어긋나지 않도록 동기화 테스트를 확장하라. 실제 모델 목록에서 Gemini 모델명이 접두사 검사를 통과하는 형태인지도 확인하라. H13 논의는 `maskPhiForCloud`가 켜져 있다는 전제이며, 이미지 차단 가드(`allowCloudImages`)를 우회하지 마라.
>
> H16 리팩토링은 문서의 목표 아키텍처(기능 기준 폴더, 도메인/플랫폼 계층, 도메인별 상태 스토어, 모달 레지스트리, 워크플로 상태 기계, CSS 모듈화, Rust 프로바이더별 모듈)를 향해 0단계 안전망부터 단계별로 진행하라. 파일 축소·분리·dead code 제거는 문서의 기법 섹션(knip 사다리, 커버리지 교집합, 줄 수 ratchet, Parallel Change/Mikado 선택 기준, Tauri 경계 차집합 검사)을 따르고, 리팩터링 작업 규칙 제안 12개를 작업 전제로 삼아라. 단계 안에서는 한 번에 하나씩, 동작 변경과 구조 변경을 섞지 말고, 기존 테스트 무수정 통과를 동작 보존의 증거로 삼아라. 전면 재작성은 하지 말고 strangler fig 방식으로 경계를 하나씩 옮겨라. 상태 스토어 도입 시 모달 입력 상태 수명 같은 현재 동작을 특성화 테스트로 먼저 고정하라. LICENSE는 건드리지 마라.
