<p align="center">
  <img src="public/mascot/icon.svg" width="76" alt="ADR Note icon" />
</p>

<h1 align="center">ADR Note</h1>

<p align="center">
  A desktop workspace for clinical pharmacists to <strong>write, correct, and review adverse drug reaction (ADR) reports</strong> (macOS · Windows)
</p>

<p align="center">
  <strong>English</strong> | <a href="README.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/Coinyak/adr-note/actions/workflows/ci-release.yml"><img src="https://github.com/Coinyak/adr-note/actions/workflows/ci-release.yml/badge.svg" alt="CI &amp; Cross-Platform Release status" /></a>
  <a href="https://github.com/Coinyak/adr-note/commits/main"><img src="https://img.shields.io/github/last-commit/Coinyak/adr-note/main" alt="Last commit" /></a>
  <a href="https://github.com/Coinyak/adr-note/releases"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey" alt="Supported platforms: macOS, Windows" /></a>
</p>

<p align="center">
  <code>Tauri v2</code> · <code>React</code> · <code>TypeScript</code> · <code>Rust</code> · <code>SQLite</code>
</p>

> ⚠️ **Clinical disclaimer** — ADR Note is not a medical device and not a clinical decision-support tool. It only assists with drug information and ADR report writing. Final clinical judgment and KAERS submission responsibility rest with the pharmacist or clinician. Do not use it on its own for direct patient care.

> **Screenshot coming soon.** The first screenshot will be taken with synthetic data only and placed here. Real patient records are never used in screenshots.

## What is ADR Note

A desktop app that helps clinical pharmacists write ADR reports, correct them, and review them: draft from charts (① Write), move straight to ② Review with `리뷰 →` to calculate causality against official criteria with a literature audit, and use the `[ 리뷰 ]`/`[ 교정 ]` chrome tabs at the top of the right analysis panel to correct spelling and clinical phrasing.

- **2-step A4 workspace**: `① 쓰기` → `② 리뷰` direct flow, direct typing, Hangul IME-safe ruby replacement and restore, drag-to-chat quoting
- **Chat context and rule transparency**: selected A4 text, the last AI change and undo target, drugs and conditions mentioned in the conversation, and current document/table state are supplied as structured context. Recent turns use a sliding window with a deterministic summary, are sent as native multi-turn messages where the provider supports them (or serialized at the CLI boundary), and cloud PHI masking applies to every turn when cloud auto-masking is enabled (default). The composer keeps only a one-line context summary without manual local-lookup chips; when a clinical analysis question also touches blanks, dates, or MedDRA, local lookup results are attached automatically as context, and every 8-digit MedDRA code in a response is post-verified against local SQLite. Short follow-up messages in a thread with prior conversation are not classified as small talk. The review panel lists applied rules and rules that could not be applied, with reasons. Clinical-fact preservation and safety rules always take precedence over style rules.
- **Review · correction flow**: switch between the chrome-style `[ 리뷰 ]`/`[ 교정 ]` tabs in the right analysis panel header. Opening the `교정` tab never calls AI: it immediately shows banned abbreviations, standard medical terms, MedDRA terms, and exception words, and only `교정 실행` (`다시 교정`) runs AI correction. Confirmation questions no longer block review with a popup; unanswered questions, evaluation-perspective differences, and missing detail elements appear as quiet `가정 · 예외` chips at the top of the verification summary with a one-click `답변 반영 · 다시 리뷰` action. The KAERS 8-tab modal shows a one-line pre-copy warning when suspect-drug attribution is unresolved, SAE is unconfirmed, or V5 fatal errors remain.
- **Detail H.1 distillation**: on the first review, a raw EMR detail is distilled into the six ICH E2B(R3) H.1 elements and applied directly with `rawEmr`/`originalDetail` locked, a restore checkpoint, and an undo entry. `원문 복원` in the `3. 상세내용` header restores the original at any time; `다시 리뷰` and user-written prose are never overwritten and only surface a cleanup suggestion in the `교정` tab.
- **Correction suggestions**: per-candidate confirmation questions for ambiguous suspect drugs and a review step that holds back table suggestions when evidence conflicts
- **KAERS / ICH E2B(R3) official forms**: 7 core tables, split date entry, numeric `dose | frequency | interval`, official option values, local SQLite MedDRA index search · synonym mapping · chat/review `MedDRA standard terms` comparison tables (original · Korean LLT name (8-digit code) · English LLT name with row/list/table copy icons) and user `llt.asc` import
- **Deterministic Rust clinical & safety core**: WHO-UMC · Korean algorithm v2.0 · Naranjo · CTCAE v6.0 / SAE calculation (objective severity guards such as ANC `< 500/uL` and prolonged hospitalization, per-event pair-wise causality consistency), KOPS · ISMP banned-abbreviation warnings
- **Live literature lookup and citation audit**: Korea Pharmaceutical Information Center · MFDS · FDA DailyMed lookups and LiverTox hepatotoxicity references, PMID/DOI audit via PubMed / Crossref / OpenAlex (`fabricated` / `mismatch` detection)
- **Multi-LLM connections**: subscription CLI bridges (ChatGPT · Claude · Google Antigravity (`agy`, image attachments supported) · legacy Gemini), official API keys (OpenAI · Anthropic · Google Gemini · OpenRouter · Custom OpenAI-Compatible), Ollama local/cloud. Models added manually in settings are preserved even when the live server list omits them. API keys are protected by OS Keychain / Windows DPAPI, PHI is masked automatically before cloud transfer, and image attachments go through a pre-send confirmation and black-box redaction modal. While work is running, the A4 banner shows the actual provider, model, and reasoning effort; a fallback or retry updates only that task's banner.
- **Neutral governance and lossless long-EMR workspace**: Tier 1 official criteria remain supreme while `RuleCompiler` applies one priority hierarchy (`caseRules > evaluation profile > writing settings > common rules > app fallback`) with seven-axis conflict detection and slot compilation. Raw EMR text is preserved losslessly in SQLite tables `emr_sources`, `emr_spans`, `emr_span_annotations`, `emr_spans_fts` (trigram), and `emr_curation_state`; when `rawEmr` exists or preserved `originalDetail` is available in the proofreading/review steps, a single top-center toggle `[⇄ 원문 보기]`/`[⇄ 보고서로 돌아가기]` switches without any 3D rotation using a selectable transition motion (default `카드 덱 스윕 & 착지` card-deck sweep and settle, `종이 넘김 와이프` page wipe, `양방향 패럴랙스 슬라이드` bidirectional parallax slide, `수직 리프트 & 착지` vertical lift and settle, or `책등 소프트 힌지` soft spine hinge, configured in Settings → Detailed settings → Screen · UI/UX) to the `원문 · AI 반영 현황` back face with reflected, needs-review, and excluded spans, natural-language reasons, search, and filters. Origin items are square and tightly spaced, and excluded items use a calm rose tone. Tables keep only a small `원문` link that switches to and highlights the matching span, and only a selected needs-review/excluded item reveals a single auxiliary toggle. Cases up to 8K chars use a fast path, while EMRs over 12K are decomposed into chunk Map → Step A clinical extraction/reasoning (V1–V3 plus at most one targeted repair) → Step B official literature and local rules → Step C RuleCompiler opinion synthesis → V4–V6 verification. Chat and review can on-demand re-pull folded spans, and a per-case memory-only pseudonym session keeps tokens consistent across passes. Reviews collect PHI transfer approval once for every decomposed stage and fallback, and both long and short paths render a concise verification card (1–2 natural-language summary lines plus one-level details) only when there is something to check, using neutral `conservative rule calculation` and `AI clinical judgment` labels and a quiet `evaluation perspective note` when there are no actual errors. Pair evaluations snap AI-filled Korean v2.0 and Naranjo item checklists to the official score whitelist, preserve locked items, recompute totals, block only objective contradictions, and show per-item reasons in collapsible lists. Re-pull results appear as `원문에서 추가로 확인한 내용 N건` links that flip the A4 sheet to the matching origin span. Settings show quiet inline notices for same-list conflicts, rules shadowed by higher slots, and unmeetable extreme length plus mandatory-section combinations; V6 matches licensing-document mentions against the target adverse event or drug in pre-fetched literature quotes and verifies MedDRA LLT `currency=Y` only when a local dictionary is loaded. WHO-UMC `Conditional`/`Unassessable`, official zero-point Korean/Naranjo sums, and `dataSufficiency` are reported separately; manual item locks are respected, and free LLM reasoning is compared after the fact against rule calculations through comparison cards and What-If sensitivity.
- **Local storage and work rules**: `.adr-note/` + SQLite storage, free-form rules · LLM Wiki

### What it does not do

- ADR Note does not replace patient care or prescribing decisions. Causality grades are assistive calculations; the user makes the final judgment.
- It is not a hospital-wide ADR management system. It is an assistive tool for evaluating individual cases.
- It does not bundle the MedDRA term file (`llt.asc`). Users with a valid license import it themselves.

### Current status

Pre-1.0 (0.x). Under SemVer 0.y.z, the API and data format may change between releases. Back up your workspace folder (`.adr-note/`) before upgrading. See [CHANGELOG.md](CHANGELOG.md) for changes.

## Download · Install

Installers are available on [GitHub Releases](https://github.com/Coinyak/adr-note/releases). File names vary by release, so this document does not list them — check the Assets of the latest release there.

| OS | Installer | Requirements |
| --- | --- | --- |
| Windows 10 / 11 (x64) | NSIS `.exe` or MSI | WebView2 is included in offline-installer mode |
| macOS 13.1+ (Apple Silicon) | `.dmg` | Not provided with every release. Check the Releases page. |

### Windows install

1. Download and run the installer (`.exe` or `.msi`) from the newest `personal-v` release on [Releases](https://github.com/Coinyak/adr-note/releases). The updater skips `preview-v` builds.
2. If "Windows protected your PC" appears, choose **More info → Run anyway**. Personal builds have no publisher certificate, so this warning is expected; update files are verified with a Tauri update signature.
3. Auto-update is optional. Connect a GitHub token in **Settings → Detailed settings → Updates** to check for new `personal-v*` releases; everything else works without it.

### macOS install

1. Download the `.dmg` from [Releases](https://github.com/Coinyak/adr-note/releases) and run it.
2. If macOS blocks the app because it is not notarized, right-click the app in Finder and choose **Open**.

## Quick start

1. On first launch, a setup card appears. You can open the document list and editor without connecting any AI.
2. **① Write** — write the report title and body. Patient info, tables, and opinions appear from **② Review** onward.
3. Press `리뷰 →` to run **② Review** immediately without a question modal. Check causality, severity, and literature results, then apply the opinion. Re-running `다시 리뷰` compares previous and current pair grades, severity, opinion, model, and rules side by side.
4. Open the `[ 교정 ]` tab in the right analysis panel to check banned abbreviations, standard terms, and MedDRA first; run `교정 실행`/`다시 교정` only when you want AI spelling and phrasing suggestions, then apply them inline. The original draft and body are preserved until you apply a change.
5. Automatic checkpoints are saved before AI body rewrites, draft application, and full reviews. Restore one from **Pre-edit restore points** or use `원문 복원` in the `3. 상세내용` header.

Data is stored locally. The default workspace is `Documents/ADR_Workspace/.adr-note/`; an existing `.adr-note` workspace takes priority. Back up by copying that folder.

## Usage

Ask the AI assistant to assess a correction/review clarification question from the current report, for example `판단 좀 해줘`, `이 질문은 네가 판단해줘`, `이 질문 어떻게 답해야 해?`, or `지침을 보고 판단해줘`. The request is not stored as an answer; it runs one read-only assessment using the current report's evidence. Enter confirmed content separately, such as `담당의가 평가함`. A clinical or current-patient instruction in general chat, such as `앞으로 합성약 A 복용 시간을 기록해줘` or `이 환자의 발진 사진도 앞으로 기록해줘`, is not saved as a common writing rule. Only an explicit all-report style request, such as `앞으로 모든 보고서는 존댓말로 해줘`, is saved globally. A report-only rule is promoted globally only with an all-report scope such as `앞으로 모든 보고서에도 그렇게 해줘`; `이 환자에게는 앞으로도 그렇게 해줘` or a negated all-report scope such as `모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘`, `모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘`, or `이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.` does not promote it; scope, reference, and verb must appear in the same clause; when one message combines a current-patient instruction with a new all-report rule, current-patient clauses are removed while same-scope sentences and connective continuations are kept together: `이 환자에게만 합성약 B 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.` saves only `앞으로 모든 보고서는 존댓말로 작성해줘.` regardless of clause order, whereas `앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.` and `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.` keep both instructions, while `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.` keeps only the text before the connective because the continuation is limited to the current patient and this request; a standalone one-time style request such as `이번에만 존댓말로 써줘.` or `이번 요청에만 존댓말로 써줘.` is not saved as a common rule, and when the same message also contains `앞으로 모든 보고서는 존댓말로 작성해줘.`, only that all-report clause is saved; a new exclusion rule for all reports, such as `앞으로 모든 보고서에서 환자 이름은 제외해줘`, is saved as a new global rule. If you answer `병용약 B 없음` and B is later added to the table, the alternative-cause question reopens; if you answered that B was taken but excluded as the cause, or that B and the rash are unrelated (`병용약 B와 발진은 관련 없음`), an unrelated concomitant addition keeps the answer complete even when the structured option value is `none`. A new adverse-event row without an SAE selection shows `SAE 미확인` in the review summary.

In both chat and review, local MedDRA results show **original · Korean LLT name (8-digit code) · English LLT name** together in the same row even for a single result. The first column quotes the entered term/phrase (including a directly queried 8-digit code) or the review evidence text verbatim, preserving severity modifiers, abbreviations, negation, and suspected wording. Korean and English records for the same LLT code are paired using dictionary spellings; when only one language database is installed, the missing column shows `한글명 미등록` or `영문명 미등록`. Multiple codes that cannot be distinguished by Korean name alone are never merged or auto-confirmed: they are compared and selected side by side, with mismatch, needs-check, and spelling-correction candidates distinguished. Parent PT and extra information stay in collapsible `상세` details. The row copy icon copies only `Korean LLT name (code)` whenever a Korean name and 8-digit code are displayed on the row (including saved Korean name+code on disconnected `확인 필요` rows; disabled with a reason when either is missing); the toolbar list and table icons copy confirmed rows only, either one value per line or as tab-separated `group · target drug (if applicable) · Korean name (code) · English LLT name` columns, reporting how many unconfirmed or Korean-missing rows were excluded. The original column is never included in any copy value. Row copy buttons do not separately check dictionary registration or confirmed status (disabled only when Korean name or code is missing, such as English-only DBs or unregistered codes), while bulk copy (list/table) includes only confirmed rows that pass local dictionary registration, official Korean spelling, and current-source evidence matching—excluding same-name duplicate codes, English-only DBs, unregistered codes, negated phrases, partial model quotes, and stale confirmations after source edits. Editing a suspect or concomitant drug indication clears its previous code. Simple terms, clear lists, and direct 8-digit codes use the local lookup directly; clinical notes that need context (`Assessment & Plan`, `Reflux esophagitis, minimal`, `Chronic superficial gastritis CLO Negative`) send the full original text, request, and segment IDs to one low-effort model interpretation for concept, role, modifier, negation/uncertainty, evidence-span, and query judgment, then ignore model numbers and verify every code and hierarchy against the local DB. The model can express exclude/defer decisions, excluded items never return as candidates, and failure/cancel leaves only needs-check rows preserving each original. EMR section headers such as `Past History` or `과거력` are filtered out of term extraction, and `당뇨` prioritizes `Diabetes mellitus` while still offering `Glycosuria` as an alternative candidate. After a MedDRA lookup, follow-ups in the same conversation—including bare terms (`가려움증`), particle questions (`오심은?`), lookup directives (`구역 찾아봐`), 8-digit code checks (`가려움 (10023084) 이거는?`, `우리 자료에 10023084 있지 않아?`), and bare re-check requests (`확인해봐`)—are verified directly against the local database, while comparative or hierarchy questions inject verified local DB results and parent PT codes into the LLM prompt. `고마워`, `네`, `본문 요약해줘`, `앞으로 모든 보고서는 존댓말로 해줘`, and `이전 답변 다시 보여줘` stay on their normal chat or rule paths without a MedDRA search, while an explicit request such as `구역 메드라 코드, 오심 메드라 코드 알려줘` searches both terms regardless of the prior conversation. A new conversation, another report, an edited previous message, or a topic change does not inherit the prior lookup. `왜 조회가 안 되지?` distinguishes no search term, a searched zero-result query, a missing local index, and a result based on the actual execution record.

The chat input has no manual `로컬 조회` (local lookup) chips and shows only a one-line `AI에 전달할 맥락: …` summary. When a clinical question or analysis request is mixed in, such as `발현일이 투여 종료 후인데 인과성 확인해줘`, blank, date, and MedDRA lookup results are attached automatically as context so the model answers naturally; pure blank/date/MedDRA lookup requests are still answered locally, while combined date/blank and MedDRA requests either merge local results or attach existing local results as context for the remaining judgment request. Questions that ask for both MedDRA and literature use both local results and official literature evidence. When a report-only rule and a body request arrive together, such as `이번 보고서만 간결하게 쓰고 초안 만들어줘`, the rule is saved and the remaining draft/proofreading/question request is executed. Every 8-digit MedDRA code (`10xxxxxx`) in an AI response is post-verified against local SQLite, and unverified codes are noted below the response. Read-only questions also receive the saved confirmed evaluation summary and up to three core check items. A4 date inputs preserve Korean partial dates such as `6월`, `2025년 6월`, or `2025년 6월 초/중순/말` and reject impossible dates such as `2월 31일`.

The review `MedDRA 표준 용어` panel groups **diagnosis, history, suspect-drug indication, concomitant-drug indication, and adverse reaction** and applies the same original/Korean/English LLT tables and copy icons to every group. It checks the current diagnosis field, each drug's `indication`, and adverse reaction rows together with unstructured evidence in the body, raw EMR, and original detail (for both short and long reviews), without promoting negation, family history, suspected wording, or test results into confirmed diagnoses or current adverse reactions. Indications show the explicitly named target drug, and the same LLT code stays separate when its original text, target drug, or role differs. Newly found diagnosis, history, and indication rows are display/copy targets and are not connected to the existing apply-to-ADR-table action. Tab switches and copy use only local dictionary lookups (no AI), and editing originals, diagnoses, or indications, deleting or reordering drug rows, re-reviewing, and saving/reopening do not leave stale codes.

The core flow is **Write → Review**, with correction available on demand in the `교정` tab of ② Review. With a synthetic example:

1. **Write**: write a synthetic note, e.g. "Rash appeared after taking synthetic drug A."
2. **Review**: press `리뷰 →` and WHO-UMC · Korean · Naranjo · CTCAE grades are calculated per pair (suspect drug × adverse event), with literature evidence and PMID/DOI audit shown together. On the first review, a raw EMR detail is distilled into the six H.1 elements.
3. **Correction**: when needed, press `교정 실행` in the `교정` tab so the AI asks confirmation questions such as "Is synthetic drug A the suspect drug?" and proposes inline edits. Opening the tab itself never calls AI.

Detailed behavior and conditions to preserve are in the [development wiki](docs/development-wiki/index.md), under [current behavior and conditions](docs/development-wiki/workspace.md).

## Privacy · Data

- **Local storage**: reports and settings are stored only in local SQLite (`.adr-note/`). No external database is used.
- **API keys**: protected in OS Keychain (macOS) / Windows DPAPI. They are never moved to plain-text files.
- **Masking before cloud transfer**: before sending to a cloud provider, patient/reporter names, resident/foreigner registration numbers, medical record numbers, labeled birth dates, phone numbers, and emails are replaced locally with pseudonym tokens and restored in the response. Structured registration numbers, birth dates, addresses, phone numbers, and reporter values entered in the case are masked separately from manual extra words. Attached or overlapping registration numbers are masked longest-first, an empty address label does not consume the next line, a building/unit tail after an already-masked address is masked too while the following dose field is preserved, address words such as 전화국로, Telegraph Road, and 휴대리 are not treated as phone labels, long addresses and second address lines are masked through their final unit, and full-width digits restore as written; when two address labels share a line, the scanner keeps looking after phone, dose, and note fields and masks every label from one non-overlapping snapshot; consecutive address/residence labels after an empty value and compound labels such as 배송주소 use the same label-and-next-field boundary rule so each value is replaced once while labels, separators, and doses stay intact; arbitrary Hangul glued to the value is masked rather than kept as a label, while long compound labels after / , ; | and separators before CRLF stay intact; existing mask tokens or prompt delimiters are never rewritten; matching administration dates, doses, and literature identifiers are preserved. A pre-send confirmation modal lets you review the actual recipient and what will be masked. When pre-send confirmation is enabled, a local Ollama failure that switches to an external provider asks first; retries to the same recipient and model reuse that approval, while a different model asks again.
- **What leaves the machine**: only requests to an AI provider you chose (after masking), literature lookups using drug and adverse-event names only (public sources such as labels and PubMed), and the optional GitHub update check. Patient-identifying information is not sent in literature lookups.
- **Usage statistics**: no usage statistics (telemetry) are collected.

## AI connections

- **Google Antigravity CLI (`agy`)**:
  - Windows PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`
  - macOS / Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
  - After installing, run `agy` in a terminal to sign in with your Google account, then click **Connect** for **Google Antigravity CLI** in the app's **chat bottom model menu → Manage models…** (or **Settings → Detailed settings → AI · Models**) to load installation status and available models.
- **Legacy `gemini` CLI note**: OAuth login for the legacy `gemini` CLI with a personal Google account is no longer supported. Use **Antigravity CLI (`agy`)** for personal Google subscriptions and the **Google Gemini API** for API-key access.
- **Other AI providers**: ChatGPT (`codex`) · Claude (`claude`) subscription CLIs, **Ollama local** (fully offline · no PHI masking) / Ollama Cloud, and official API keys (OpenAI · Anthropic · Google Gemini · OpenRouter · in-house OpenAI-compatible APIs).

## Development

Node.js 22 and Rust stable. Install dependencies from the lockfile at the repository root.

```bash
npm ci
npm run verify -- frontend
npm run verify -- rust
npm run tauri dev
```

On Windows, `npm run verify -- rust` applies the standard runner setup. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute and release.

## Troubleshooting

- **Windows shows a "PC protected" warning** — personal builds have no publisher certificate. Choose **More info → Run anyway**.
- **macOS will not open the app** — an unnotarized installer may be blocked by Gatekeeper. Right-click in Finder → **Open**.
- **Update check fails** — check that a GitHub token is connected in **Settings → Detailed settings → Updates**. Reconnect it if it expired.
- **AI connection fails** — check the provider status in **Settings → Detailed settings → AI · Models**. Legacy `gemini` CLI login is no longer supported; use Antigravity CLI (`agy`) or the Google Gemini API.
- **Want to roll back** — restore the `.adr-note/` folder you backed up before upgrading. Database migrations are not rolled back, so rolling back without a backup may be difficult.

## Changelog · Releases

- [CHANGELOG.md](CHANGELOG.md) — human-readable, per-version change records.
- [GitHub Releases](https://github.com/Coinyak/adr-note/releases) — installers and release notes.

## Roadmap · Known limitations

- Pre-1.0: data format and features may change. Back up before upgrading.
- macOS installers may not be provided with every release.
- The full Windows Rust test suite can be hard to run locally due to the execution environment. See [CHANGELOG.md](CHANGELOG.md) and the [verification history](docs/development-wiki/verification-history.md).
- Deferred ideas and future candidates are in the [external idea review and deferred memo](docs/development-wiki/roadmap-memo.md).

## Contributing · Support · License

- How to contribute: see [CONTRIBUTING.md](CONTRIBUTING.md). This is a solo project, so please discuss external contributions in Issues first.
- Need help? Open an [Issue](https://github.com/Coinyak/adr-note/issues).
- **License undecided** — there is no LICENSE file yet. This section and the repository root will be updated together once a license is chosen.

## Sources and notices

- **Clinical criteria · forms**: WHO-UMC, Korean algorithm v2.0, Naranjo, NCI CTCAE v6.0, KAERS / ICH E2B(R3), KOPS · ISMP
- **External lookup sources**: Korea Pharmaceutical Information Center (`health.kr`), Ministry of Food and Drug Safety, FDA DailyMed, NIH LiverTox, PubMed / Crossref / OpenAlex. Lookups may be limited by changes in external sites' policies or structure.
- **MedDRA**: the MedDRA term file (`llt.asc`) is not included in this repository; users with a valid license import it themselves.
- **Clinical disclaimer**: this app assists clinical pharmacists with ADR report writing. Final clinical judgment and KAERS submission responsibility rest with the user.
