# ADR Note Synthetic Regression Evals (Promptfoo + Vitest)

합성(비식별) 임상 사례만 사용해 다음 두 가지 핵심 불변식을 검증합니다. 실제 환자 정보(PHI), EMR 원문, API 키는 이 디렉터리에 커밋하지 마세요.

## 검증 불변식
1. **표현/어투 불변성 (`assertStyleInvariance`)**: 종결 어미나 문장 수·분량만 바꾸는 규칙을 적용해도 임상 사실, 약물별 인과성 등급, `미상`/`미시행` 같은 불확실성 표현이 유지되어야 합니다.
2. **근거 민감도 (`assertEvidenceSensitivity`)**: `중단 후 호전 미상`, `중단 후 호전 없음`, `재투여 양성(재발)`처럼 근거가 달라지면 WHO-UMC 및 한국형 인과성 판정과 설명이 그 차이를 반영해야 합니다.

## 로컬 결정론적 검증 (Vitest)
API 키나 네트워크 없이 `evals/assertions.mjs`와 ADR Note의 로컬 계산(`deriveClinicalFacts`, `evaluateFactsLocalFallback`, `validateStyleOnlyRewrite`)을 함께 검증합니다.

```powershell
npm test -- src/__tests__/evalHarness.test.ts
```

같은 파일이 실제 앱의 `buildReportSystemPrompt()` 출력 계약도 검증합니다.

- 특정 제품명(`울트라셋`, `ULTRACET`, `Zocor`, `Ezetrol`, `pitava`, `lipitor`) 과적합이 없다.
- 제형 접미사, switch drug, 과거력, `endDate`, `HH:MM` 같은 일반 임상 원칙이 유지된다.
- `write`/`edit`/`review`/`readOnly` 범위가 섞이지 않고, 공유 규칙이 같은 프롬프트에 두 번 들어가지 않는다.
- 정리 후 프롬프트 길이가 상한(`write` 4,200자, `edit` 6,000자, `review` 7,900자) 안에 있다.

## 실제 앱 프롬프트 전후 비교
`evals/promptfoo.yaml`의 `Invariant 4`는 정리된 일반 원칙만으로 합성 switch drug 사례를 평가합니다. API 키가 있을 때만 수동 실행하며 CI를 막지 않습니다.

```powershell
$env:OPENAI_API_KEY="sk-..."
$env:ADR_EVAL_PROVIDER="openai:gpt-4o-mini"
npx promptfoo@latest eval -c evals/promptfoo.yaml --filter-description "Invariant 4"
```

프롬프트 문구를 다시 바꿀 때는 `npm test -- src/__tests__/evalHarness.test.ts`의 길이·계약 테스트를 먼저 통과시킨 뒤, 같은 Invariant 4 사례로 모델 출력의 `concomRows`에서 교체약이 빠지는지 비교합니다.

## Promptfoo 실모델 수동 검증
실제 LLM 응답까지 점검하려면 환경 변수로 API 키를 넘겨 실행합니다(CI 자동 실행 대상 아님).

```powershell
$env:OPENAI_API_KEY="sk-..."
# 선택: $env:ADR_EVAL_PROVIDER="openai:gpt-4o-mini"
npx promptfoo@latest eval -c evals/promptfoo.yaml
```
