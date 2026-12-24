---
name: adr-quality
description: Verify ADR Note changes to writing, proofreading, review, chat, settings, clinical calculations, and persistence, or prepare verification evidence for an ADR Note pull request.
---

1. Instead of reading all of [current behavior](../../../docs/development-wiki/workspace.md), run `npm run verify -- context <area> [keyword...]` first to see the behavior to keep and the target tests for that area. Keywords narrow large areas such as `review`; check the titles listed as left out before moving on. Record the user action, expected outcome, and one existing behavior sharing the same path.
2. Follow the [verification guide](../../../docs/development-wiki/quality-workflow.md), including its [change-to-test mapping](../../../docs/development-wiki/quality-workflow.md#변경-영역별-테스트). Run the feature's quick check before and after a change with `npm run verify -- quick <area>`. For a defect, prove the added test fails on the original behavior.
3. Run `npm run verify -- frontend`, `npm run verify -- ui`, and `npm run verify -- rust` as the change requires. For save, native CLI, installer, and updater behavior, follow [installed app verification](../../../docs/development-wiki/desktop-verification.md). On Windows, run the same commands from PowerShell or Git Bash; add `%LOCALAPPDATA%\Programs\nodejs` and `%USERPROFILE%\.cargo\bin` to PATH if they are missing.
4. Run `node --test scripts/quality-check.mjs` whenever a guardrail, skill, or `CLAUDE.md` pointer changes.
5. Before finishing, confirm `git status --short --branch` shows no unintended deletion or change to preserved local files (`windows-preview-*`, `windows-release-*`, `build-before-command.json`, `.adr-note/`), and confirm no existing feature, default, output field, or storage schema changed without an explicit request or wiki decision. Do not weaken or delete test assertions to make a check pass. Confirm no PHI, raw EMR text, real screenshots, or API keys are in code, tests, wiki, or PR text.
6. Use synthetic cases and isolated profiles. Record the commit, command, environment, results, and unverified behavior. Confirm the latest PR commit's required checks before merging.
