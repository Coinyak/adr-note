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

## Promptfoo 실모델 수동 검증
실제 LLM 응답까지 점검하려면 환경 변수로 API 키를 넘겨 실행합니다(CI 자동 실행 대상 아님).

```powershell
$env:OPENAI_API_KEY="sk-..."
# 선택: $env:ADR_EVAL_PROVIDER="openai:gpt-4o-mini"
npx promptfoo@latest eval -c evals/promptfoo.yaml
```
