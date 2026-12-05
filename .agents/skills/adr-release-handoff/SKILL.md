---
name: adr-release-handoff
description: >-
  Use this skill when preparing an ADR Note PR, addressing CodeRabbit/Copilot
  review feedback, verifying Windows EXE/MSI installers or upgrades, updating
  the development wiki, or writing session handoff notes.
---

# ADR Note Release, Desktop Verification & PR Handoff

## 1. PR Creation & Review Discipline

- Follow [.github/pull_request_template.md](../../../.github/pull_request_template.md):
  1. `## 변경 목적과 기대 결과` — state user input/action → expected result in one clear sentence; cite user request or wiki decision for any removed behavior or changed default.
  2. `## 함께 확인한 기존 동작` — list related unchanged flows verified on the same code path.
  3. `## 검증 결과와 남은 항목` — list exact commands, commit SHA, OS/environment, CI links, and any unverified areas (synthetic data only).
- Run `npm run verify -- all` (or the scopes the change touches) plus `node --test scripts/quality-check.mjs` before opening or updating the PR.
- Check PR state and automated review comments via GitHub CLI (`gh pr view`, `gh pr checks`, `gh api`).
- Verify every CodeRabbit/Copilot comment against the actual code; never mark review complete based only on an acknowledgement message. Re-run `npm run verify -- all` (or the affected scopes) after applying review fixes.

## 2. Windows Installer & Upgrade Verification

Consult [docs/development-wiki/desktop-verification.md](../../../docs/development-wiki/desktop-verification.md) whenever touching execution, storage, external CLI, installer, or updater paths:

- Identify the exact artifact under test:
  ```powershell
  Get-FileHash -LiteralPath '<installer-path>' -Algorithm SHA256
  ```
- Trace the four stages in order: **Install → First Window → Target Feature → Re-launch**.
- Preserve existing downloaded installer folders in workspace root (`windows-preview-*`, `windows-release-*`).
- Know CI coverage boundaries:
  - `.github/workflows/ci-release.yml`: Linux `test-and-lint`, cross-platform `build-installers`, and `windows-installed-app` (EXE/MSI fresh install + 0.1.0 upgrade smoke tests via `.github/adr-windows-smoke.mjs` & `.github/adr-windows-official-runtime.mjs`).
  - `.github/workflows/personal-release-selfhosted.yml`: builds & publishes signed Windows EXE/MSI without running install/first-launch smoke tests — manual verification or explicit `Windows 설치본 미검증` handoff is required.

## 3. Development Wiki & Handoff Updates

- If a user decision changes expected behavior, update the relevant row in [docs/development-wiki/workspace.md](../../../docs/development-wiki/workspace.md) alongside the tests.
- Keep `docs/development-wiki/` strictly about development records (never inject into app prompts or clinical judgment, and never include PHI/EMR/API keys).
- For multi-session handoffs, record the 4-item summary from [docs/development-wiki/handoff.md](../../../docs/development-wiki/handoff.md):
  - 기준 커밋 또는 PR
  - 확정한 동작과 확인할 코드
  - 실행한 검증과 결과
  - 미검증 항목과 재현 방법
