---
name: adr-correct
description: >-
  Use this skill when the same ADR Note mistake or defect repeats, when deciding
  whether it needs a code change, a deterministic guardrail, a regression test,
  or a natural-language rule in AGENTS.md.
---

# ADR Note `correct` Feedback Loop

When the same mistake or defect repeats, harden the path in this order. Do not start by adding prose to `AGENTS.md`.

1. **Reproduce with synthetic data.** Write the smallest failing test or browser scenario that shows the wrong result. Confirm it fails on the current code.
2. **Improve the structure or API first.** Make the wrong action impossible or awkward at the call site (for example, route scheduling through `src/utils/timing.ts`, or require an explicit storage action).
3. **Add deterministic enforcement.** Use the narrowest layer that can block the recurrence:
   - a type or public API change;
   - an ESLint rule in `eslint.config.mjs`;
   - a rule in `scripts/quality.mjs` (`checkBoundaries`, `checkTimers`, `checkComments`, or `checkSkillSync`);
   - a ratchet baseline only when the existing code cannot be cleaned inside this change. Record the current ceiling and lower it whenever violations decrease.
4. **Prove the guardrail.** Add a case to `scripts/quality-check.mjs` that fails on the past defect and a case that passes on the allowed pattern. Run `node --test scripts/quality-check.mjs`.
5. **Keep the regression test.** The test must fail on the old behavior, not just pass on the new one. Run the relevant `npm run verify -- quick <area>` and `npm run verify -- frontend`.
6. **Leave prose last.** Add a minimal line to `AGENTS.md` only for judgment calls that no type, lint rule, guardrail, or test can express. Link this skill instead of restating it.

Never hide a repeated failure with an inline suppression comment, a loosened assertion, or a new natural-language rule before the deterministic layers have been tried.
