---
name: adr-ui-regression
description: >-
  Use this skill when visually or interactively verifying ADR Note UI,
  proofreading, review, chat, or layout changes with Playwright and synthetic
  non-PHI clinical cases.
---

# ADR Note UI & Synthetic Regression Verification

Use synthetic data only — never enter real patient information, real EMR records, or API keys. Standard reusable cases live in [references/synthetic-cases.md](./references/synthetic-cases.md); the repository browser tests also build their cases from synthetic text.

## Workflow

1. **Confirm baseline before editing** (or verify after editing) by reading the relevant rows of [docs/development-wiki/workspace.md](../../../docs/development-wiki/workspace.md) with `npm run verify -- context <area> [keyword...]`, and [docs/development-wiki/handoff.md](../../../docs/development-wiki/handoff.md).
2. **Run the standard browser check** from the repository root:
   ```bash
   npm run verify -- ui
   ```
   Playwright starts Vite on `127.0.0.1:1421`, runs the synthetic flows, and writes screenshots and traces under `.artifacts/browser/` (ignored by Git).
3. **Inspect the artifacts** for the core flows in [workflow-states.md](../../../docs/development-wiki/workflow-states.md): writing, proofreading, review, settings, the narrow workspace, linked notes, and the timeline. Check both desktop width and the narrow workspace width with the left chat pane and right analysis pane open.
4. **For an ad-hoc check**, start `npm run dev`, open `http://localhost:1420`, and use a synthetic case. Do not capture or commit real patient screens.
5. **Report clearly** what was verified in browser (`localhost:1420`/`1421` web mode) versus what still requires a Tauri WebView2 or installed desktop build (native CLI execution, SQLite persistence, updater).
