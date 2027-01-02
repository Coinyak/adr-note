# ADR Note Synthetic Regression Evals (Promptfoo + Vitest)

합성(비식별) 임상 사례만 사용해 다음 두 가지 핵심 불변식을 검증합니다. 실제 환자 정보(PHI), EMR 원문, API 키는 이 디렉터리에 커밋하지 마세요.

## 모델이 판단하는 글

- 실제 약과 실제 용량을 쓰고 환자와 경과는 지어냅니다. 실제 사람·병원·기록의 글은 쓰지 않습니다.
- 정답을 알려 주는 말(합성·예시·시험 같은 표시, 원인·등급·중대성을 정답의 말로 적은 문장, 사례의 핵심을 드러내는 이름)을 넣지 않고 기록될 만한 사실만 적습니다.
- 비교하는 모든 쪽에 한 번 찾아 저장한 같은 약 정보를 줍니다.
- MedDRA 코드는 사전 후보에서 고르며 모델이 지어 쓰지 않습니다. MedDRA 파일과 긴 발췌는 저장소에 넣지 않습니다.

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

## 실제 답변 재실행 (`evals/replay/`)
앱에서 쓰는 모델(`deepseek-v4.1-flash:1214`)이 합성 사례에 실제로 답한 66개를 AI 호출 없이 앱의 리뷰 경로로 다시 처리합니다. 원문은 40건(중대성 26건을 두 프롬프트로, 용량 14건)입니다. `npm test`와 CI에서 항상 돌며, 가드를 바꾼 PR이 아래를 어기면 병합 전에 실패합니다.

- 원문과 대조해 맞다고 확인한 답변을 보류하거나 이상반응 행을 잃지 않는다.
- 평가자가 표에만 적은 용량을 인용한 답변은 그대로 두고, 다른 약의 용량·배수로 바꾼 답변은 되돌린다.
- 일부러 넣은 틀린 날짜·검사값·용량을 잡는 수가 줄지 않는다.
- `scores.json`의 답변 4개에서 원문과 맞는 중단 후 호전 점수(한국형 2번·Naranjo 3번)를 앱이 바꾸지 않는다. 다른 문항의 점수가 맞는지는 확인하지 않았다.

```powershell
npx vitest run src/__tests__/realAnswerReplay.test.ts
```

`answers.json`은 한 줄에 답변 하나입니다. 새 답변은 `live.eval.ts`가 저장한 원본에서 의견·상세내용·표 행만 옮기고, 원문과 대조해 맞는지 확인한 뒤 넣습니다. 틀린 답변은 넣지 않습니다. 통과시키려고 답변을 지우거나 기준 수를 낮추지 않습니다.

통과가 안전을 뜻하지는 않습니다. 한 모델의 짧은 원문뿐이고, 표가 채워진 사례는 7건입니다. 긴 원문의 표 값 보존은 `numericTableRows.test.ts`가 따로 확인합니다. 약 이름을 표와 다르게 줄여 쓴 문장에서 다른 약의 용량으로 바뀐 것은 대부분 잡지 못합니다(21건 중 6건).

## 맞는 답을 앱이 망치지 않는지 (`evals/no-harm/`)
앱에서 쓰는 모델이 합성 차트 30개에 실제로 답한 내용을 짧은 원문과 긴 원문 경로로 다시 처리합니다. AI 호출은 없고 `npm test`와 CI에서 항상 돕니다. 아래를 어기면 실패합니다.

- AI가 맞게 답한 표의 칸과 WHO-UMC 등급을 앱이 비우거나 틀리게 바꾸지 않는다.
- 검토의견을 통째로 비우지 않는다.
- 맞는 날짜를 원문에 없다고 알리지 않는다.

`charts.json`은 차트와 기대값, `replies.json`은 모델의 답, `score.ts`는 채점, `src/__tests__/noHarm.test.ts`는 실행입니다. AI가 틀리게 답한 칸은 검사하지 않으므로 답을 고치거나 뺄 필요가 없습니다. AI의 값을 바꾸는 규칙을 더하려면 그 규칙이 막을 차트를 먼저 넣고, 규칙이 없을 때 AI가 실제로 틀리는지 확인합니다. 통과시키려고 차트를 빼거나 기대값을 앱의 결과에 맞추지 않습니다.

통과가 안전을 뜻하지는 않습니다. 한 모델이 차트마다 한 번씩 답한 결과이고, `30`과 `31`은 `05`와 `13`의 두 번째 답입니다. 01~22번의 긴 원문 의견은 규칙 등급을 미리 보여 주던 이전 프롬프트로 받은 것이라, 이 파일로 새 프롬프트의 정답률을 셀 수는 없습니다.

## 중대성 누락·과잉 평가 (`evals/seriousness/`)
AI가 중대한 사건을 놓치는 비율과 중대하지 않은 사건을 올리는 비율을 **따로** 잽니다. 앱의 실제 리뷰 프롬프트·파서·표 반영·규칙 계산을 그대로 거치고 AI 호출만 바꿔 끼웁니다.

- `cases.json`: 합성 사례 26건과 정답 28행(중대 14, 비중대 14). 정답 근거는 ICH E2A 기준이며 `reviewedBy`가 비어 있으면 임상 검토 전 초안입니다.
- `harness.ts`·`score.ts`: 실행과 채점. `src/__tests__/seriousnessEval.test.ts`가 AI 호출 없이 검증합니다.
- `live.eval.ts`: 실제 모델 측정. CI와 `npm test`에서는 실행하지 않습니다.

모델 명령은 표준 입력으로 `systemPrompt`·`userPrompt`·`reasoningEffort`를 담은 JSON을 받아 답변만 출력해야 합니다. `ollama.mjs`는 로그인한 로컬 Ollama로 클라우드 모델을 앱과 같은 요청 형식으로 부릅니다. 로컬 모델은 앱이 문맥 길이를 따로 보내므로 지원하지 않습니다. 추론 강도는 앱이 `auto`일 때 리뷰에 쓰는 `medium`입니다. `ADR_EVAL_MAX_CALLS`를 넘기면 멈추고, 받은 답변은 `.artifacts/evals/seriousness/replies/`에 저장해 프롬프트가 같으면 다시 부르지 않습니다. 프롬프트가 같은 다른 커밋을 비교할 때는 같은 `ADR_EVAL_STORE`를 지정합니다. `ADR_EVAL_CASES`로 일부만 재면 결과 파일 이름에 `-partial`이 붙습니다.

```powershell
$env:ADR_EVAL_COMMAND='["node","evals/seriousness/ollama.mjs"]'
$env:ADR_EVAL_MODEL="model-name"
$env:ADR_EVAL_VARIANTS="short,long"
$env:ADR_EVAL_MAX_CALLS="78"
npx vitest run --config evals/vitest.config.ts
```

결과를 읽을 때는 95% 구간을 함께 봅니다. 14행에서 한 번도 놓치지 않아도 실제 누락률은 20%를 넘을 수 있습니다. 이 평가는 안전성 증명이 아니라 두 버전을 비교하고 나빠진 것을 찾는 용도입니다.
