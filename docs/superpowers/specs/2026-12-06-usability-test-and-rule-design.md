# ADR Note 실사용 테스트와 주관적 메모 → 규칙 설계 리서치

- **작성일**: 2026-12-06
- **테스트 설치본**: ADR Note v0.1.14 (`b6b4618`)
- **문서 작성 기준**: `main` (`c8b553c`, PR #53 merge)
- **환경**: Windows 11 Enterprise, Ollama Cloud `deepseek-v4-pro:0813`
- **데이터**: 합성 비PHI 사례 10건. 실제 환자 정보, EMR 원문, API 키는 사용하지 않았다.

---

## 1. 목적

1. 사용자의 검토의견 스타일을 앱의 **평가 방식**으로 만들고, 합성 사례 10건으로 실사용 테스트한다.
2. 테스트에서 나온 주관적 메모를 **재사용 가능한 규칙·평가**로 바꾸는 방법을 프로젝트 하네스와 공식 문서로 정리한다.
3. 발견한 사실 오류·근거 부족·UI 마찰을 다음 작업 후보로 남긴다.

이 문서는 개발 위키가 아니라 **설계·테스트 기록**이다. 앱 프롬프트나 임상 판단에 주입하지 않는다.

---

## 2. 테스트 설정

### 2.1 만든 평가 방식

- 이름: `호연 검토의견 스타일 (엄격·존댓말)`
- 기본 방식: 엄격 규제
- 평가 도구: WHO-UMC
- 검토의견 표현: 임상 경과 · 병용약·기저질환 감별 · 허가사항·문헌 근거 · 선택한 인과성 결과
- 문장 어미: 정중한 존댓말
- 판정 원칙 12개(요약)
  1. `OO으로 본원 OO과 f/u 중인 분으로`로 시작
  2. 의심약 첫 등장 시 `약품명 용량/제형 (성분명)`
  3. 발생일·시작·중단·감량일 명시, `시간적 관계가 합당하고` 포함
  4. 허가사항은 `보고된 바 있으며/있으나`로 표기, 미확인 내용 단정 금지
  5. 병용약·수반 질환·기저 상태가 가능하면 `가능성을 배제할 수 없으므로` + Possible
  6. 중단 후 회복 확인/미확인 표현 구분
  7. 마지막 문장은 `'{판정된 등급}로 평가합니다.'` 서식으로 끝내고, `WHO-UMC` 단어 금지
  8. 3~5문장 한 문단, 인사말·서론·글머리표 금지
  9. 원문에 없는 검사값·기간·회복 여부 추정 금지, 없으면 `정보 부족`
  10. 이상반응명은 원문 표현을 한글로, 영문 병기 금지
  11. 환자 진술만 있고 기록이 없으면 `평가 불가합니다.`로 종료
  12. 동시간대 동일 이상반응은 `OO와 동시간대 투약, 동일한 이상반응으로 OO ADR page에 같이 작성함.`으로 병합

### 2.2 사례 10건 (모두 합성, 요약)

아래 표는 사례 요약이며, 원문 입력·허용 증상·기대/금지 등급·필수 표현을 포함한 전체 10건은 `evals/fixtures/synthetic-cases.json`(PR #57)의 `hoyeonGoldenCases`에 있다. 2.1절의 12개 원칙도 요약본이며, 전문은 6.3절 규칙 스키마와 `evals/`의 골든셋으로 관리한다.

| # | 사례 | 기대 등급 |
|---|---|---|
| 1 | 스타틴 복용 후 소화불량·속쓰림, 중단 후 호전 | Probable |
| 2 | 스타틴 증량 후 저림·몸살, 감량, 회복 불명 | Possible |
| 3 | 복합 항고혈압제 1회 복용 후 두통·두근거림, 중단, 회복 불명 | Possible |
| 4 | 스타틴 CK 상승, 기저 CK 높음·직업 요인, 중단 후 회복 | Possible |
| 5 | 복합 항고혈압제 발목부종, 병용약 존재, 중단 후 부분 호전 | Possible |
| 6 | ARB 두통, 이전 다른 ARB 두통 과거력, 변경 후 지속 | Possible |
| 7 | 수술 후 PCA 오피오이드 식은땀, 주입 중단 후 호전 | Possible |
| 8 | 진정제·프로포폴 병용 후 역설적 흥분, 자연회복 | Possible |
| 9 | 스타틴 CK 상승, 중단 후 감소 | Probable |
| 10 | 환자 진술만 있는 두드러기, 본원 기록 없음 | 평가 불가 |

- 1번은 추론 강도 `높음`, 2~10번은 `보통`으로 실행했다.
- 모델·provider·추론 강도를 기록한 이유는 `handoff.md`의 A/B 원칙에 따른다.

---

## 3. 결과

### 3.1 채점 루브릭 (6항목 × 2점, 총 12점)

아래 6개 항목은 `evals/fixtures/synthetic-cases.json`(PR #57)의 `rubricDimensions`와 같은 항목이다. 각 항목은 0/1/2점으로 채점하며, 다른 검토자가 같은 사례로 10.3/12를 재산출할 수 있도록 판정 기준을 명시한다.

| ID | 채점 항목 | 0점 | 1점 | 2점 |
|---|---|---|---|---|
| `opening_and_format` | 도입·문단 형식 (f/u 문구·한 문단 3~5문장·글머리표 금지) | 도입 문구 없이 시작하거나 글머리표·여러 문단 사용 | 도입 문구는 있으나 문장 수·문단 형식 중 하나 위반 | `OO으로 본원 OO과 f/u 중인 분으로`로 시작하고 한 문단 3~5문장, 글머리표 없음 |
| `drug_strength_precision` | 약품명·성분·함량 정확성 (원문 함량 보존·중복 표기 없음) | 원문과 다른 성분·함량 표기 | 함량은 맞지만 성분 생략·중복 표기 등 경미한 오류 1건 | 약품명·성분·함량이 원문과 일치하고 중복 표기 없음 |
| `temporal_and_dechallenge` | 발현일·시작/중단일 및 시간관계·회복 여부 구분 | 날짜·선후관계 오판 또는 회복 여부를 단정 | 일부 날짜 누락이나 회복 표현이 다소 모호 | 발생·시작·중단·감량일과 회복 확인/미확인을 구분해 서술 |
| `concom_differential` | 병용약·기저질환·대체원인 감별 서술 | 감별 서술 없이 단정 | 병용약 또는 기저질환 중 하나만 언급 | 병용약·수반 질환·기저 상태를 `가능성을 배제할 수 없으므로`로 감별 |
| `label_literature_grounding` | 허가사항·문헌 근거 표기 및 미확인 사실 추정 금지 | 근거 없이 허가사항·문헌을 단정 | 근거를 언급했으나 미확인 사실을 추정 | `보고된 바 있으며/있으나`로 표기하고 미확인 내용은 `정보 부족`으로 남김 |
| `causality_and_ending` | 인과성 등급 일치 및 종결 어미 규칙 준수 | 기대 등급과 불일치 | 등급은 맞지만 종결 어미·금지어 위반 | 기대 등급과 일치하고 `'{판정된 등급}로 평가합니다.'`로 종료, `WHO-UMC` 미사용 |

| # | 기대 | 실제 | 일치 | 점수(6항목×2) | 핵심 차이 |
|---|---|---|---|---|---|
| 1 | Probable | Possible | ✗ | 8/12 | 허가사항 근거 미확인으로 보수적 판정, 원문에 없던 ‘복통’ 추가, `10mg` 중복 |
| 2 | Possible | Possible | ✓ | 10/12 | 시작일 누락, 나머지는 좋음 |
| 3 | Possible | 평가 불가 | ✗ | 6/12 | 함량 오표기, 시간 선후 오판 |
| 4 | Possible | Possible | ✓ | 12/12 | 기저 CK·직업 요인 감별 |
| 5 | Possible | Possible | ✓ | 12/12 | 병용약 감별, 부분 호전 반영 |
| 6 | Possible | Possible | ✓ | 11/12 | 이전 약물 두통 과거력 반영 |
| 7 | Possible | Possible | ✓ | 11/12 | 수술 후 상태·병용약 감별 |
| 8 | Possible | Possible | ✓ | 10/12 | 성분 불명 약물을 병용약으로 처리 |
| 9 | Probable | Probable | ✓ | 11/12 | “CK 감소”와 “회복 불명”이 한 문장에서 모순 |
| 10 | 평가 불가 | 평가 불가 | ✓ | 12/12 | 사용자 예시와 거의 일치 |

- **등급 일치 8/10**, 채점 평균 **10.3/12**.
- 보통 추론: 첨삭 20~73초, 리뷰 24~55초. 높음 추론: 1번 첨삭·리뷰가 각각 수 분~9분대.
- 문체(존댓말·한 문단·`시간적 관계가 합당하고`·`가능성을 배제할 수 없으므로`·`~로 평가합니다`)는 전반적으로 잘 맞았다.

---

## 4. 발견

### 4.1 사실·약품명 정규화 오류

1. **Alpit → 알프라졸람 오매칭**
   - 앱이 `Alpit 5mg IV`를 알프라졸람으로 의심해 `Alprazolam 0.5mg 경구` 같은 선택지를 냈다.
   - 실제 알피트주사는 하나제약의 **시메트로퓸브롬화물 5mg/mL 주사제(진경제)** 이다.
   - 앱은 “경구제이며 5mg은 고용량”이라며 이상을 감지했지만, 실제 성분을 제시하지 못했다.
   - 이번 테스트에서는 사용자 지시에 따라 **Alpit을 병용약으로 두고** Midazolam·Propofol만 의심약으로 진행했다. 검토의견에는 `성분 불명`으로 남았다.
2. **복합제 함량 오표기**
   - `Amoprel 1.67/16.67/4.17mg`을 `5/50/12.5mg`으로 바꿔 표기했다. 원문 함량 보존 invariant가 필요하다.
3. **원문에 없는 증상 추가**
   - 1번 사례에서 원문에 없던 `복통`이 제목·검토의견에 추가됐다.
4. **용량 중복**
   - `Crestor 10mg tab (rosuvastatin) 10mg`처럼 용량이 두 번 표기됐다.

### 4.2 인과성·근거

1. **허가사항 근거 미확인 → 보수적 Possible**
   - 1번 사례에서 앱이 위장관 이상반응의 허가사항 근거를 확인하지 못해 “확인되지 않았습니다”라고 쓰고 Possible로 내렸다.
   - 사용자 스타일은 허가사항을 확인한 뒤 Probable로 가는 경우가 많다. 규칙이 아니라 **근거 선조회**로 해결할 문제다.
2. **시간 선후 오판**
   - 3번 사례는 시작일과 발생일이 원문에 있는데도 “발생 시점이 복용 전인지 후인지 확인되지 않아”라고 판단해 평가 불가가 됐다.
3. **회복 서술 모순**
   - 9번 사례는 “CK 150으로 감소”라고 쓰고 “회복 여부를 확인할 수 없어 Probable”이라고 썼다. 불변식 검사로 잡을 수 있다.

### 4.3 UI·흐름

1. **미해결** — 확인 질문이 **인라인 카드와 중앙 모달에 중복**된다. 모달은 배경 클릭을 막고, 답변 후에도 인라인 카드가 남는다.
2. **PR #54 반영됨** — 선택지를 누르면 바로 다음 질문으로 넘어가고 `변경 적용`·`다음 확인 항목`을 따로 누르지 않는다. `질문 1/3` 옆 이전/다음 이동을 유지한다.
3. **미해결** — 여러 질문을 한 화면에서 체크하고 **Submit으로 일괄 반영**하는 방식이 없다.
4. **workspace.md 기존 합의 정책 재검토** — `모두 적용`이 본문 정리 제안까지 적용하지 않는다. 별도 `정리본 적용`이 필요해 이름과 동작이 어긋난다. 현행 위키는 `모두 적용`이 본문 정리 제안을 자동 반영하지 않는 동작을 유지 대상으로 둔다(`docs/development-wiki/workspace.md` 첨삭과 글 위 표시).
5. **미해결** — 평가 방식 카드에 12개 판정 원칙 전문이 한 덩어리로 노출된다.
6. **미해결** — `새 평가 방식 만들기`에 **3단 사례 학습 입력이 없다.** 사례 학습은 초기 세팅의 `자유 규칙`/별도 학습 경로에만 있다.
7. **미해결** — 새 평가 방식을 `적용`해도 새 보고서 상단은 `엄격 규제`로 표시됐다. 보고서마다 다시 선택해야 했다.
8. **workspace.md 기존 합의 정책 재검토** — 톱니바퀴가 초기 세팅 7단계를 열어, 매번 `자세한 설정`을 한 번 더 눌러야 했다. 현행 위키는 설정 진입이 첫 설정 카드를 여는 동작을 유지 대상으로 둔다(`docs/development-wiki/workspace.md` 간편 설정).
9. **미해결** — 웹 미리보기에서 저장된 모델이 실제 Ollama에 없는데도 연결된 것처럼 보였고, AI 첨삭이 0건으로 즉시 끝났다.
10. **미해결** — 첨삭·리뷰 진행 중 A4 용지에 작업 중임을 확실히 보여주는 애니메이션이 없다.

### 4.4 이번 테스트에서 쓰지 않은 프로젝트 하네스

| 자산 | 내용 | 다음에 쓸 방법 |
|---|---|---|
| `evals/README.md`, `promptfoo.yaml`, `assertions.mjs`, `fixtures/synthetic-cases.json` | 표현 불변성·근거 민감도 | 10건을 골든셋으로 추가하고 규칙별 양성·음성 케이스 실행 |
| `docs/superpowers/specs/2026-12-02-causality-profile-style-separation.md` | 표현/근거 분리, 범위, 미리보기, undo, 안전 필터 | 규칙 저장 UX의 기준으로 사용 |
| `docs/development-wiki/roadmap-memo.md` | 개인 스타일·판단 자동 학습 보류 | 등급 고정 금지, 표현·criteria만 허용 |
| `.agents/skills/adr-correct/SKILL.md` | 재현 → 구조 → 결정론적 가드 → 회귀 → 산문 | 메모를 규칙으로 만들기 전에 가드부터 |
| `docs/development-wiki/handoff.md`, `quality-workflow.md` | 전후 비교, 모델·추론 기록, 영역별 검사 | 규칙 변경의 A/B와 PR 증거 |
| `.agents/hooks/session-context.mjs` (**로컬 실험/향후 도입 후보** — 현재 저장소에 없는 로컬 하네스) | 버전·HEAD·보존 항목·스킬 주입 | 규칙 버전·프로필 ID를 세션에 주입(도입 시) |

---

## 5. 공식 문서에서 가져온 원칙

| 출처 | 원칙 | 규칙 설계에 주는 의미 |
|---|---|---|
| WHO-UMC | 6개 범주, 항목별 기준, 인과성은 확률을 정량화하지 못함 | 등급 고정 규칙 금지, criteria로 표현 |
| ICH E2B(R3) | 구조화된 ICSR, MedDRA·코드리스트·날짜·중대성 | 메모가 E2B 필드에 매핑되는지 확인 |
| KAERS | 국내 이상사례 보고, 중대성 정의 | 보고 필드·중대성 기준을 규칙의 상위 제약으로 |
| MedDRA / CTCAE | CTCAE 용어 = MedDRA LLT | 이상반응명은 동의어 추가가 아니라 LLT 매핑 |
| ALCOA+ | Attributable·Legible·Contemporaneous·Original·Accurate + Complete·Consistent·Enduring·Available | 규칙에 출처·승인자·시각·이전 값·사유 기록 |
| OpenAI Evals | eval-driven development, 루브릭, 음성 케이스, vibe-based eval 금지 | 10건 골든셋과 pass/fail 기준 |
| BDD / Gherkin | Given-When-Then 실행 가능한 명세 | 규칙마다 양성·음성 수용 기준 |

---

## 6. 메모 → 규칙 파이프라인

### 6.1 메모 템플릿

```yaml
memo_id: memo-2026-12-06-003
date: 2026-12-06
author: 사용자
source_case: synthetic-case-03
observation: "복합제 함량이 5/50/12.5로 바뀌어 출력됨"
desired_behavior: "원문 함량 1.67/16.67/4.17을 유지"
category: fact | criteria | style | local_convention
scope: this_document | evaluation_profile | global
severity: blocker | important | nice_to_have
positive_example: "..."
negative_example: "..."
evidence: "원문, 허가사항, WHO-UMC 기준"
confidence: low | medium | high
status: observation | candidate | approved | rejected | superseded
```

### 6.2 분류

| 분류 | 예 | 저장 위치 | 자동 학습 |
|---|---|---|---|
| 공식 임상 기준 | WHO-UMC 범주, KAERS 중대성 | 코드·문서 | 금지 |
| 평가 기준(criteria) | “중단 후 호전 미상이면 Probable 금지” | 평가 방식 `criteria` | 후보 제안 허용(미리보기·승인 필수, 무인 자동 반영 금지) |
| 표현 규칙(style) | “존댓말, 3~5문장, 마지막 ‘평가합니다’” | `customRules`/`styleRules` | 후보 제안 허용(미리보기·승인 필수, 무인 자동 반영 금지) |
| 지역 관례 | “본원은 ‘f/u 중인 분으로’로 시작” | 평가 방식/전역 | 후보 제안 허용(범위 명시, 미리보기·승인 필수, 무인 자동 반영 금지) |
| 사실 정규화 | 약품명·함량·발현일 | 데이터·질문 | 규칙 저장 금지 |

### 6.3 규칙 스키마

```yaml
rule_id: style-014
version: 3
scope: evaluation_profile
section: opinion
trigger: "검토의견을 작성할 때"
requirement: "마지막 문장은 '{판정된 등급}로 평가합니다.'로 끝낸다. 등급은 기존 판정(Certain·Probable·Possible·Unlikely·Unassessable)을 그대로 쓰고, 서식 때문에 등급을 바꾸지 않는다."
must_not: ["WHO-UMC라는 단어를 쓰지 않는다."]
examples:
  positive: "..."
  negative: "..."
exceptions: ["환자 진술만 있고 기록이 없으면 '평가 불가합니다.'로 끝낸다."]
evidence_source: "memo-2026-12-06-001"
owner: 사용자
approved_by: 사용자
approved_at: 2026-12-06
supersedes: style-009
```

### 6.4 검증·승인·운영

1. 로컬 결정론 검사: 금지어, 글자 수, 문장 수, 필수 표현, 등급 승격/강등, 불확실성 삭제.
2. 합성 골든셋 10건: 기대 등급·필수 표현·금지 표현.
3. Promptfoo: `style-rewrite`(표현만)와 `evidence-eval`(근거 민감도).
4. 음성 케이스: 등급 표류, 불확실성 삭제, 원문에 없는 증상.
5. A/B: 같은 입력·모델·추론 강도, 변경 전후 비교.
6. 사람 승인: 미리보기 diff, 적용 범위, undo, 승인자·시각.
7. 운영: 버전링, 충돌 감지, 카나리, 드리프트 감시, superseded 규칙 비활성화.

### 6.5 승격 체크리스트

- [ ] 사실인가, 선호인가, 공식 기준인가?
- [ ] 2~3개 사례로 일반화되는가?
- [ ] 인과성 등급을 고정하는가? → 거부
- [ ] 환자명·등록번호·구체 날짜가 있는가? → 거부
- [ ] WHO-UMC·KAERS·E2B·MedDRA와 충돌하지 않는가?
- [ ] 양성·음성 예시가 있는가?
- [ ] Given-When-Then 또는 골든셋 테스트가 있는가?
- [ ] 적용 범위·미리보기·undo가 있는가?
- [ ] 출처 메모 ID·승인자·날짜가 기록되는가?

---

## 7. ADR Note 적용 순서

1. 이번 10건을 `evals/`의 `style-profile-hoyeon` 골든셋으로 추가한다.
2. 규칙 후보 스키마와 안전 필터(등급 고정·PHI·구체 날짜)를 만든다.
3. `새 평가 방식 만들기`에 3단 사례 입력을 넣고, AI가 상세내용·검토의견 초안을 생성하게 한다.
4. 사례 입력 중 약품명·함량·투여 경로·발현일·회복 여부가 불명확하면 질문하고, 답을 사례에 저장한다.
5. 질문은 한 화면에서 Submit으로 일괄 반영한다.
6. 규칙에 provenance(“3번 사례 메모에서 생성, 2026-12-06 승인”)를 붙인다.
7. 표현/근거 분리를 유지한다. 스타일 규칙은 표·등급을 바꾸지 못한다.
8. Case 9 같은 “CK 감소 + 회복 불명 + Probable” 모순을 invariant로 검출한다.
9. 허가사항 근거가 없으면 등급을 내리기 전에 “근거 없음”을 표시하고 사람이 확인한다.

---

## 8. 검증과 미검증

- **검증**: 이 문서는 문서만 변경한다. `git diff --check`, 링크 대조, PHI/키 문자열 검사를 실행한다.
- **미검증**: 코드·테스트·UI 회귀는 이번 PR에서 실행하지 않는다. 10건 결과는 설치본 v0.1.14와 특정 모델·추론 강도에 한정된다. 모델 교체·업데이트 후 재현하지 않았다. 웹 미리보기의 AI 미연결 동작과 설치본의 WebView 동작 차이는 분리해서 봐야 한다.
- **재현**: 2.1절 12원칙과 2.2절 사례 표는 요약본이므로, 전체 입력·기대 등급·금지 표현은 `evals/fixtures/synthetic-cases.json`(PR #57)의 `hoyeonGoldenCases` 10건과 `rubricDimensions`를 사용한다. 같은 모델·추론 강도를 기록하고 3.1절 6항목×2점 루브릭으로 재채점한다.

---

## 9. 참고 자료

- WHO-UMC causality assessment: https://www.who.int/publications/m/item/WHO-causality-assessment
- ICH E2B(R3) Implementation Guide: https://ich.org/guidelines-products/estri/ich-e2br3-implementation-guide-and-qa/
- KAERS: https://www.drugsafe.or.kr/iwt/ds/ko/report/WhatIsKAERS.do
- MedDRA MSSO: https://www.meddra.org/about-meddra/organisation/msso
- NCI CTCAE: https://dctd.cancer.gov/research/ctep-trials/for-sites/adverse-events
- MHRA GxP Data Integrity: https://www.gov.uk/government/publications/guidance-on-gxp-data-integrity
- OpenAI Evaluation best practices: https://developers.openai.com/api/docs/guides/evaluation-best-practices
- Cucumber BDD: https://cucumber.io/docs/bdd/
- Google Engineering Practices — Small CLs: https://google.github.io/eng-practices/review/developer/small-cls.html
