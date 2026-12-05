---
name: adr-verify
description: >-
  Use this skill when verifying ADR Note changes before or after editing code,
  selecting regression tests for a modified area, or running CI-equivalent
  frontend, browser, and Rust/Tauri checks from the repository root.
---

# ADR Note Verification Runbook

Run the standard helper from the repository root on any supported agent or shell. It uses local Node.js directly, so it works the same in Claude Code, Codex, Antigravity, Cursor, PowerShell, and Git Bash on Windows.

## Commands

```bash
# Fast loop during frontend edits
npm run verify -- quick writing

# Guardrail and skill-sync unit tests
node --test scripts/quality-check.mjs

# Frontend verification (version check + boundaries + lint + Vitest + build)
npm run verify -- frontend

# Browser verification with synthetic data and retained artifacts
npm run verify -- ui

# Rust/Tauri verification (cargo test + clippy -D warnings)
npm run verify -- rust

# Complete CI-equivalent verification (frontend + browser + rust)
npm run verify -- all
```

`npm run verify -- help` lists the quick areas. Browser screenshots and traces are written under `.artifacts/browser/`, which is ignored by Git.

## Change-to-Test & Regression Mapping

Before editing, check the corresponding row in [docs/development-wiki/workspace.md](../../../docs/development-wiki/workspace.md) and confirm the baseline behavior with the relevant test(s):

| Modified Files | Primary Tests | Key Invariants to Check |
| --- | --- | --- |
| `src/App.tsx`, `src/components/A4Workspace.tsx`, `src/components/RightPanel.tsx`, `src/components/ChatPane.tsx`, `src/styles/app.css` | `workspace.test.tsx` | 1단계 쓰기 원문 vs 2·3단계 첨삭본 분리, 제안 적용 전 원문 보존, 리뷰의 본문 무변경, '의견 반영' 배지 미표시, 좁은 폭 줄바꿈 |
| `src/components/OnboardingWizard.tsx`, `src/components/Modals.tsx` | `workspace.test.tsx` | AI 연결 여부와 무관하게 '설정'이 간편 설정 카드를 열기, 타임라인 동시 사건/회복됨 초록 구분 |
| `src/components/PatientInfoSets.tsx` | `workspace.test.tsx` | 세트 선택 시 접힌 오른쪽 패널 열기, 기존 입력값 보존, 등록번호 입력 가능 |
| `src/utils/adrUpdate.ts`, `src/constants/kaers.ts` | `adrUpdate.test.ts`, `confirmProposals.test.ts` | 날짜 `YYYY-MM` 허용, `YYYY-MM-DD` 자리표시 빈칸 정규화, KAERS 옵션 정규화, 분리/증상 묶기 수동 적용 |
| `src/utils/evalChecklist.ts`, `src/components/PairEvalDetail.tsx` | `evalChecklist.test.ts`, `pairEval.test.ts` | 4개 공식 판정 카드 단일 대표값, 의심약–이상반응 쌍별 개별 등급 유지, 혼합 사례 중대 보고 표시 |
| `src/utils/chatActions.ts`, `src/utils/chatPrompt.ts` | `chatActions.test.ts`, `workspace.test.tsx` | 선택 카드 3옵션 순서 및 확정 전 호출 0건, 읽기 전용 조회 호출 0건, 메시지 편집 분기 및 이전 작업 취소 |
| `src/utils/ruleEngine.ts` | `ruleEngine.test.ts` | 로컬 규칙 평가 및 한국형/WHO-UMC/Naranjo/CTCAE 계산 |
| `src/services/tauriBridge.ts`, `src/utils/llmModels.ts` | `llmFallback.test.ts`, `llmModels.test.ts` | 429/5xx 제공자 폴백, 400/401 및 사용자 중단 시 재시도 중지 |
| `src/components/AppUpdate.tsx` | `appUpdate.test.tsx` | 업데이트 전 문서·설정 저장, 저장 실패/AI 작업 중 설치 보류 |
| `src-tauri/src/**` | `cargo test`, `cargo clippy` | HTTP 연결 제한 10초, 스트리밍 진행 이벤트, 문헌 라벨 성분 매칭; 데스크톱 경계 변경 시 `adr-release-handoff` 스킬도 확인 |

## Pre-Completion Diff Checklist

1. Confirm `git status --short --branch` shows no unintended deletion or modification of preserved local files (`windows-preview-*`, `windows-release-*`, `build-before-command.json`, `.adr-note/`).
2. Confirm no existing feature, button, output field, default value, or storage schema was removed or altered without an explicit user request or wiki decision.
3. Confirm no existing test assertions were weakened or deleted to make tests pass.
4. Confirm zero real patient info (PHI), raw EMR text, real case screenshots, or API keys appear in code, tests, wiki, or PR descriptions.
5. Clearly separate **verified** (command + commit + OS/environment) from **unverified** (e.g., WebView2 / live AI / installed EXE·MSI) in the final report.
