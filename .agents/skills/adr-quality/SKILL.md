---
name: adr-quality
description: Verify ADR Note changes to writing, proofreading, review, chat, settings, clinical calculations, and persistence, or prepare verification evidence for an ADR Note pull request.
---

1. Read the relevant row of [current behavior](../../../docs/development-wiki/workspace.md). Record the user action, expected outcome, and one existing behavior sharing the same path.
2. Follow the [verification guide](../../../docs/development-wiki/quality-workflow.md). Run the feature's quick check before and after a change with `npm run verify -- quick <area>`. For a defect, prove the added test fails on the original behavior.
3. Run `npm run verify -- frontend`, `npm run verify -- ui`, and `npm run verify -- rust` as the change requires. For save, native CLI, installer, and updater behavior, follow [installed app verification](../../../docs/development-wiki/desktop-verification.md).
4. Run `node --test scripts/quality-check.mjs` whenever a guardrail, skill, or `CLAUDE.md` pointer changes.
5. Use synthetic cases and isolated profiles. Record the commit, command, environment, results, and unverified behavior. Confirm the latest PR commit's required checks before merging.
