# PR #17 Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PR #17의 저장 마이그레이션, 리뷰 경합, 좁은 병용약 표와 규칙 모달 접근성 결함을 회귀 검증과 함께 수정한다.

**Architecture:** 기존 React 상태와 저장 형식을 유지한다. 리뷰와 평가 방식 재계산은 공유 작업 generation으로 최신 요청만 반영하고, 리뷰는 문서·평가·evidence 스냅샷을 최종 반영 직전과 functional updater 안에서 다시 확인한다. 병용약 표는 기존 가로 스크롤 표 결정을 유지하며 실제 열 내용에 맞는 최소 폭을 지정한다.

**Tech Stack:** React 19, TypeScript, Vitest, Testing Library, CSS container query, Chrome 실제 DOM 검증

**Spec:** `docs/development-wiki/workspace.md`

## Global Constraints

- 합성 데이터만 사용하고 기존 문서·설정·프로필을 보존한다.
- `academic`은 새로 선택하거나 저장하지 않으며 legacy 값만 `clinical`로 정규화한다.
- 새 방식 저장과 수정 저장은 현재 설정을 바꾸지 않고 `적용`만 현재 설정에 반영한다.
- 병용의약품은 좁은 문서에서도 가로 스크롤 가능한 표로 유지한다.
- 배율은 70~200%이며 현재 세션에만 둔다.
- 각 결함은 실패하는 재현을 먼저 확인하고 최소 수정 후 전체 Vitest를 실행한다.

## Review Focus

- 최상위 `strict`와 legacy `academic` 프로필이 공존할 때 현재 방식과 나머지 저장값이 유지되는지 Task 1에서 확인한다.
- 리뷰 중 수동 평가 변경이 늦은 결과에 덮어쓰이지 않는지 Task 2에서 확인한다.
- 리뷰→평가 방식 변경과 평가 방식 변경→리뷰의 양방향 완료 순서를 Task 2에서 확인한다.
- 820px와 긴 한글·영문 혼합 비고의 셀 폭·행 높이·가로 스크롤을 Task 3의 실제 Chrome 검증으로 확인한다.
- 빠른 규칙 모달 닫기 버튼의 accessible name을 Task 4에서 확인한다.

---

### Task 1: Legacy 프로필 마이그레이션에서 현재 strict 보존

**Files:**
- Modify: `src/utils/reportConfig.ts`
- Test: `src/__tests__/reportConfig.test.ts`, `src/__tests__/workspace.test.tsx`

**Interfaces:**
- Consumes: `normalizeStoredEvaluationSettings(policyValue, configValue, fallback)`
- Produces: 현재 policy는 최상위 값만 따르고 `migratedLegacyAcademic`은 최상위 또는 프로필의 legacy 값을 나타낸다.

- [ ] **Step 1: 실패 테스트 작성.** 최상위 `strict`와 `academic` 프로필을 넣고 반환·저장 policy가 `strict`인지, 프로필만 `clinical`로 바뀌는지 단위·통합 테스트로 고정한다.
- [ ] **Step 2: RED 확인.** `node ./node_modules/vitest/vitest.mjs run src/__tests__/reportConfig.test.ts src/__tests__/workspace.test.tsx -t "strict|academic"`에서 새 단언이 기대대로 실패해야 한다.
- [ ] **Step 3: 최소 수정.** 반환 policy를 `migratedPolicyAcademic ? 'clinical' : normalizedPolicy(policyValue)`로 계산한다.
- [ ] **Step 4: GREEN 확인.** 같은 명령과 전체 `node ./node_modules/vitest/vitest.mjs run --silent`를 실행한다.
- [ ] **Step 5: Commit.** `fix: preserve strict during profile migration`

### Task 2: 리뷰 스냅샷과 공유 작업 generation 보호

**Files:**
- Modify: `src/App.tsx`
- Test: `src/__tests__/workspace.test.tsx`

**Interfaces:**
- Consumes: 기존 `runReview`, `handleChangePolicy`, `handleApplyEvaluationConfig`, `updateCaseById`
- Produces: 공유 generation과 `evalSummary` 스냅샷 guard. 저장 형식이나 공개 컴포넌트 props는 바꾸지 않는다.

- [ ] **Step 1: 실패 테스트 작성.** 지연된 리뷰 중 `WHO-UMC 수동 등급`을 바꾸면 수동 값이 남고 변경 안내가 표시되는 테스트를 추가한다. 리뷰 후 평가 방식 변경, 평가 방식 변경 후 리뷰의 두 경합에서 마지막으로 시작한 작업만 반영되는 테스트도 추가한다.
- [ ] **Step 2: RED 확인.** 새 테스트만 실행해 기존 코드에서 각각 수동 값 소실 또는 오래된 작업 반영이 나타나는지 확인한다.
- [ ] **Step 3: 최소 수정.** 세 진입점이 공유 generation을 증가시키고 검사하게 한다. `runReview`는 시작 `evalSummary`를 저장하고 최종 사전 검사와 functional updater에서 문서·평가·evidence·generation을 다시 비교한다. 변경 감지 문구에 평가 변경을 포함한다.
- [ ] **Step 4: GREEN 확인.** 새 테스트와 전체 `node ./node_modules/vitest/vitest.mjs run --silent`를 실행한다.
- [ ] **Step 5: Commit.** `fix: preserve latest review and evaluation changes`

### Task 3: 820px 병용약 표 열 폭 복구

**Files:**
- Modify: `src/styles/app.css`, 필요한 최소 범위의 `src/components/A4Workspace.tsx`
- Test: 820×1000 Chrome 실제 DOM 재현, 전체 Vitest

**Interfaces:**
- Consumes: `.drug-table-container`, `.drug-table`, `.concom-table`, 기존 `.tbl-scroll`
- Produces: 병용약 `비고`의 읽을 수 있는 최소 열 폭과 그에 맞는 표 최소 폭. 카드 레이아웃 전환이나 저장 형식 변경은 없다.

- [ ] **Step 1: 실패 재현 고정.** 820×1000 Chrome에서 합성 예시 첫 병용약 행의 `비고` textarea와 셀 폭, 행 높이, container의 `clientWidth/scrollWidth`를 측정한다. textarea가 40px 미만이고 행 높이가 150px를 넘는 현재 결과를 기록한다.
- [ ] **Step 2: 최소 수정.** container query 안의 상충하는 카드·표 선언을 정리하고 `concom-table`과 `비고` 열에 실제 내용이 읽히는 최소 폭을 지정한다. 표와 가로 스크롤은 유지한다.
- [ ] **Step 3: GREEN 확인.** 같은 문서·뷰포트·배율에서 textarea 폭 120px 이상, 행 높이 감소, 마지막 필드 접근과 가로 스크롤을 확인한다. 70/100/150/200%에서도 표 이탈이나 입력 잘림을 관찰한다.
- [ ] **Step 4: 회귀 확인.** 전체 `node ./node_modules/vitest/vitest.mjs run --silent`, TypeScript, Vite build를 실행한다.
- [ ] **Step 5: Commit.** `fix: keep concomitant notes readable at narrow widths`

### Task 4: 빠른 규칙 모달 닫기 accessible name

**Files:**
- Modify: `src/components/Modals.tsx`
- Test: `src/__tests__/workspace.test.tsx`

**Interfaces:**
- Consumes: 기존 `closeModal`
- Produces: `설정 닫기`라는 accessible name. 클릭 동작은 같다.

- [ ] **Step 1: 실패 테스트 작성.** 빠른 규칙 모달에서 `getByRole('button', { name: '설정 닫기' })`로 닫고 다시 열 때 draft 초기화가 유지되는지 검사한다.
- [ ] **Step 2: RED 확인.** 해당 테스트가 기존 `✕` 이름 때문에 실패하는지 확인한다.
- [ ] **Step 3: 최소 수정.** 닫기 버튼에 `aria-label="설정 닫기"`를 추가한다.
- [ ] **Step 4: GREEN 확인.** 해당 테스트와 전체 `node ./node_modules/vitest/vitest.mjs run --silent`를 실행한다.
- [ ] **Step 5: 문서와 최종 검증.** `docs/development-wiki/workspace.md`에 새 guard와 실제 확인 환경·미검증 항목을 반영하고 `git diff --check`, TypeScript, Vite build를 실행한다.
- [ ] **Step 6: Commit.** `fix: label quick rule dialog close button`
