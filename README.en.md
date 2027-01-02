<p align="center"><img src="public/mascot/icon.svg" width="72" alt="" /></p>
<h1 align="center">ADR Note</h1>
<p align="center">A Windows and macOS app for clinical pharmacists who write and review adverse drug reaction reports.</p>
<p align="center"><a href="https://github.com/Coinyak/adr-note/releases"><strong>Download</strong></a> · <a href="docs/guides/adr-note.en.md">User guide</a> · <a href="README.md">한국어</a></p>

## Install

Choose one installer from the latest `personal-v` release on [Releases](https://github.com/Coinyak/adr-note/releases). `preview-v` pre-releases are excluded from automatic updates.

| System | Installer |
| --- | --- |
| Windows 10 or 11, x64 | Either `.exe` or `.msi`. Both include WebView2. |
| macOS 13.1 or later, Apple Silicon | Choose a release that includes a `.dmg`. |

Before updating, back up your entire `.adr-note/` folder. The default location is `Documents/ADR_Workspace/.adr-note/`.

## Write your first report

1. Enter a title and clinical history in **Write**. You can open and edit documents before connecting an AI provider.
2. Select **리뷰 →** (Review). Check suspected drugs, reactions, causality assessments and references against the original record.
3. To revise the wording, select **교정 → 교정 실행** (Run proofreading) in the right panel. KOPS·ISMP forbidden abbreviation warnings and replacements appear only in the **교정** (Proofread) tab. Apply individual suggestions or use a restore point to undo changes.

If a saved Ollama model only supports decision requests, select a chat model in **모델 관리** (Manage models) before retrying the review.

> **Patient privacy** · Reports are stored locally. When you use external AI, the selected provider receives masked content. Check the destination and look for remaining identifiers before sending.
>
> ADR Note is neither a medical device nor a clinical decision support system. The pharmacist or clinician is responsible for clinical judgment and KAERS submission.

## Ask questions and change writing rules

General questions omit the current report body and tables by default. Refer to the report in your message or choose **현재 보고서 참고** to include it for one question. **질문** keeps documents and rules unchanged. Advice and explanations stay in chat even in **실행** mode.

When you ask a follow-up such as “How many days later did symptoms start?”, the AI can ask the app for dates. The app checks the current tables, calculates the interval and labels the lookup in the reply.

You can combine a writing rule and a question. In **실행**, the confirmation card separates the proposed shared rule from the follow-up request. Approval saves the rule and continues the request once. With an imported MedDRA dictionary, consecutive simple lists use the same copyable LLT table.

## How AI review works

![AI extracts facts and drafts an opinion together for records up to 8,000 characters and in separate steps for longer records. The app assesses causality for each drug–reaction pair. The pharmacist checks the record and makes the final judgment.](docs/guides/review-flow.en.svg)

You can skip the literature search during review. Reviews never inject past case examples (`pathBCases`) into the prompt, and structured presentation rules (tone, brevity, tool-name hiding) stay scoped to output generation without narrowing long-EMR extraction scope; free-form review instructions are passed verbatim to both Step A and Step C. Applied drafts and pharmacist-written narratives (including prose with a single header/date line) are preserved across the first review and reopen cycles. Korean v2.0 Q2 (reduction or discontinuation), Naranjo Q3 (discontinuation/specific antagonist), and Naranjo Q8 (dose reaction) are evaluated independently so a negative clarification answer never silently erases independent evidence (e.g., antagonist response or dose-increase aggravation). When an answer potentially conflicts with a positive AI item score, the app surfaces a `척도 확인` notice in the pair summary and verification panel with one-click inline resolution buttons inside the causality modal (apply answer or keep independent evidence, locking the chosen state while preserving raw AI snapshots and syncing same-score reasons). Causality-affecting clarification answers and modal checklist edits trigger immediate deterministic recalculation and saving without extra AI calls. The app compares lab values, doses, and quotes written by AI against the source and flags discrepancies for confirmation without deleting or hiding them. Values already entered by the reviewer are not overwritten by different AI values. If the AI's item scores or the table's drug action contradict its WHO-UMC grade, the app asks the AI once more for that grade only, accepts an answer that is not higher, and keeps the first answer in the pair detail. For long records it asks using only the original paragraphs the AI quoted, and if the review opinion still names the first grade, automatic updates are restricted to sentences where only the clear WHO-UMC grade token (and its Korean particle `으로`/`로`) changes while preserving original superscripts, subscripts, unit symbols, and punctuation byte-for-byte. If clinical facts or reasoning change, a grade is shared with another scale, bilingual labels conflict, or the opinion is user-edited, blank, quoted, negated, or conditional, the app leaves it untouched and adds a confirmation warning instead. If you import a MedDRA file, the app also checks reactions against its standard terms and shows original / Korean LLT name (code) / English LLT name tables with hospital-entry copy actions in chat and review.

During review, the AI is asked to extract height, weight, ward, and evidence of medication use. It is asked to leave unknown start dates of home medications and unknown end dates after re-exposure blank. Check the recorded rechallenge outcome and indication against the source.

When a line has several timestamps, the timeline checks which one belongs to each event in its sentence or clause. The source view recognizes dates at the start of a new block and times at the start of nursing notes.

After an AI review, a WHO-UMC, Korean or Naranjo grade that neither the AI nor you assigned is not filled with the app's own calculation; it shows as `등급 미확인` (grade not determined).

If the AI omits its opinion in a short review, the app does not run an extra auto-recovery call; it keeps any existing text, leaves an empty field blank, and alerts you (long-EMR Step C retry, format-error retry, WHO grade recheck, and opinion-fix calls remain unchanged). The **Sync opinion grades to table** button and AI `opinionFix` use a conservative structural allowlist to apply minimal span-based edits only to standalone, unambiguously attributed conclusion sentences (independent line/sentence with explicit scale anchor, at most one mention per scale, empty/short-intro/exact `[drug] [connector] [term]` prefix, pure separator/parallel bridge between scales, terminal conclusion ending, and pure grade parentheses only). It separates Korean scale version tags (`한국형 v2.0`, `한국형 2.0`, etc.) from two-digit scores (`10–19`) and updates bilingual WHO labels atomically on both sides. Non-grade parentheses (including source labels, clinical notes, and mixed grade+rationale parentheses), free-form text after commas or semicolons, indented or multi-line statements attached to a preceding non-terminal line or colon header, source-bound sentences, pre-existing bilingual conflicts, past-and-present mixed sentences, quoted/conditional/negated/free-form rationale clauses, shared-scale labels, grade-only scale mentions without scores, out-of-range scores without items, and **incomplete/uncomputed scales** are left untouched as confirm-only (`직접 확인 필요`). The app does not claim to parse all natural-language tense, hypothetical, or clinical nuance, and ambiguous sentences remain for manual review (this scope may evolve with future evidence and user decisions). It applies only the displayed targets (distinguished by source offsets) and independently re-parses the result to verify byte preservation outside edited spans, explicit presence of the target grade/score, preservation of untouched scales, absence of new conflicts, and idempotency—keeping the original text intact if verification fails. WHO-UMC, Korean v2.0, and Naranjo are parsed and verified independently in a single pass. Only actually changed conflicts are marked applied (`적용됨`), and the button is hidden with a notice when no auto-fixable conflicts remain. Long-EMR extraction normalizes drug action, outcome, seriousness, and rechallenge values using the same shared KAERS option normalizer as short reviews, avoiding spurious grade rechecks caused by wording variants. If the AI gives a case-level WHO-UMC grade without grades for individual drug–reaction pairs, the summary retains that grade. Individual evaluations may differ. Automatically generated conditions reflect the displayed grade. For a Probable grade, a single row explains both outcomes of a rechallenge.

When no manual marks are saved, the WHO-UMC checklist shows AI Korean item evidence only for the unique drug–reaction pair matching the current table, while manual marks and locked items take precedence. On Korean v2.0 and Naranjo checklists, unanswered items are distinguished from valid `0` scores and out-of-range values (`미산정`), showing `미응답` and `미완성 (N/M문항)`. The causality modal displays one target's items and total alongside its explicit edit target (`drug — reaction` or case scope when tied or without pairs), showing a small inline switch button only when case locks and pair values coexist. Memo edits and resets (`WHO-UMC`, `Korean`, `Naranjo`, `CTCAE · SAE`) apply only to the active tab and explicit target—preserving other pairs, scales, case locks, and manual CTCAE/SAE notes—and keep the active edit target pinned after reset. Only valid scores count toward representative pair selection. Adding a note keeps an incomplete assessment incomplete, even when just one unanswered item was saved. Legacy pairs with only a total show unanswered rows and retain the original total when you edit or reset notes. In the KAERS completeness audit, a suspected drug counts as complete only when both its dose and indication are filled in.

After you edit a drug–reaction pair in the Korean or Naranjo checklist, the editor stays on that pair even if the representative changes. If the pair disappears or becomes ambiguous, editing and reset stop. Reopen the checklist to select the current target.

## Useful links

- [AI connections and updates](docs/guides/adr-note.en.md#setup) · [Korean drug API setup (Korean)](docs/guides/data-go-kr-api-guide.md)
- [Review, proofreading, chat and MedDRA](docs/guides/adr-note.en.md#review) · [Storage and privacy](docs/guides/adr-note.en.md#privacy)
- [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/Coinyak/adr-note/issues) · [Development wiki](docs/development-wiki/index.md) · [Contributing](CONTRIBUTING.md)

MedDRA users need a valid license and must import their own terminology file. [Sources and licensing](docs/guides/adr-note.en.md#notices)
