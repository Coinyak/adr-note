# ADR Note user guide

[Home](../../README.en.md) · [한국어](adr-note.md)

<a id="setup"></a>

## Installation and connections

Installers are available on [GitHub Releases](https://github.com/Coinyak/adr-note/releases). File names vary by release, so this document does not list them — check the Assets of the latest `personal-v` release there. `preview-v` pre-releases are excluded from automatic updates.

| OS | Installer | Requirements |
| --- | --- | --- |
| Windows 10 / 11 (x64) | NSIS `.exe` or MSI | WebView2 is included in offline-installer mode |
| macOS 13.1+ (Apple Silicon) | `.dmg` | Not provided with every release. Check the Releases page. |

### Windows install

1. Download the installer (`.exe` or `.msi`) from the latest `personal-v` release on [Releases](https://github.com/Coinyak/adr-note/releases) and run it. `preview-v` pre-releases are excluded from automatic updates.
2. If "Windows protected your PC" appears, choose **More info → Run anyway**. Personal builds have no publisher certificate, so this warning is expected; update files are verified with a Tauri update signature.
3. Auto-update is optional.
Connect a GitHub token in **Settings → Detailed settings → Updates** to check for new `personal-v*` releases; everything else works without it.

### macOS install

1. Download the `.dmg` from [Releases](https://github.com/Coinyak/adr-note/releases) and run it.
2. If macOS blocks the app because it is not notarized, right-click the app in Finder and choose **Open**.

### AI connections

- **Google Antigravity CLI (`agy`)**:
  - Windows PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`
  - macOS / Linux: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
  - After installing, run `agy` in a terminal to sign in with your Google account, then click **Connect** for **Google Antigravity CLI** in the app's **chat bottom model menu → Manage models…** (or **Settings → Detailed settings → AI · Models**) to load installation status and available models.
- **Legacy `gemini` CLI note**: OAuth login for the legacy `gemini` CLI with a personal Google account is no longer supported.
Use **Antigravity CLI (`agy`)** for personal Google subscriptions and the **Google Gemini API** for API-key access.
- **Other AI providers**: ChatGPT (`codex`) · Claude (`claude`) subscription CLIs, **Ollama local** (fully offline · no PHI masking) / Ollama Cloud, and official API keys (OpenAI · Anthropic · Google Gemini · OpenRouter · in-house OpenAI-compatible APIs).

[Configure the MFDS API (Korean)](data-go-kr-api-guide.md)

<a id="review"></a>

## First report and repeat reviews

1. On first launch, a setup card appears. You can open the document list and editor without connecting any AI.
2. **① Write** — write the report title and body. Patient info, tables, and opinions appear from **② Review** onward.
3. Press `리뷰 →` to run **② Review** immediately without a question modal.
Check causality, severity, and literature results, then apply the opinion.
Re-running `다시 리뷰` compares previous and current pair grades, severity, opinion, model, and rules side by side.
4. Open the `[ 교정 ]` tab in the right analysis panel to check banned abbreviations, standard terms, and MedDRA first; run `교정 실행`/`다시 교정` only when you want AI spelling and phrasing suggestions, then apply them inline.
The original draft and body are preserved until you apply a change.
5. Automatic checkpoints are saved before AI body rewrites, draft application, and full reviews.
Restore one from **Pre-edit restore points** or use `원문 복원` in the `3. 상세내용` header.

### Clarifications and document rules

Ask the AI assistant to assess a correction/review clarification question from the current report, for example `판단 좀 해줘`, `이 질문은 네가 판단해줘`, `이 질문 어떻게 답해야 해?`, or `지침을 보고 판단해줘`. The request is not stored as an answer; it runs one read-only assessment using the current report's evidence.
Enter confirmed content separately, such as `담당의가 평가함`. A clinical or current-patient instruction in general chat, such as `앞으로 혈압약 복용 시간을 기록해줘` or `이 환자의 발진 사진도 앞으로 기록해줘`, is not saved as a common writing rule.
An explicit all-report style request such as `앞으로 모든 보고서는 존댓말로 해줘` first shows a chat confirmation card with the change target, scope, and content, and is saved globally only once when you approve it with save. A question ending in a question mark, such as `앞으로 모든 보고서에 존댓말을 적용하면 어떤 장단점이 있어?`, or a refusal such as `아직 저장하지 마` goes straight to the AI without a card. A question that mentions `모든 보고서` without a question mark may bring up the card; choose `저장하지 않고 답변받기` (answer without saving). Requests about the current report, such as `식약처 가이드라인 기준으로 평가해줘` or `존댓말로 고쳐줘`, are handled directly and are not saved as rules. A report-only rule (`이번 보고서만 …`) applies immediately, and `규칙 취소하고 답변받기` (undo the rule and answer) in the reply reverses it. A pending confirmation can be cancelled and is never auto-saved on document switch or restart.
A report-only rule is promoted globally only with an all-report scope such as `앞으로 모든 보고서에도 그렇게 해줘`; `이 환자에게는 앞으로도 그렇게 해줘` or a negated all-report scope such as `모든 보고서에는 적용하지 말고 이 환자에게만 그렇게 해줘`, `모든 보고서에는 똑같이 적용하지 말고 이 환자에게만 그렇게 해줘`, or `이 환자에게만 그렇게 해줘. 모든 보고서에 적용하라는 뜻은 아니야.` does not promote it; scope, reference, and verb must appear in the same clause; when one message combines a current-patient instruction with a new all-report rule, current-patient clauses are removed while same-scope sentences and connective continuations are kept together: `이 환자에게만 위장약 복용 여부를 기록해줘. 앞으로 모든 보고서는 존댓말로 작성해줘.` saves only `앞으로 모든 보고서는 존댓말로 작성해줘.` regardless of clause order, whereas `앞으로 모든 보고서는 존댓말로 작성해줘. 앞으로 모든 보고서에서 환자 이름은 제외해줘.` and `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 등록번호도 제외해줘.` keep both instructions, while `앞으로 모든 보고서에서 환자 이름은 쓰지 말고 이 환자의 발진 사진은 이번에만 첨부해줘.` keeps only the text before the connective because the continuation is limited to the current patient and this request; a standalone one-time style request such as `이번에만 존댓말로 써줘.` or `이번 요청에만 존댓말로 써줘.` is not saved as a common rule, and when the same message also contains `앞으로 모든 보고서는 존댓말로 작성해줘.`, only that all-report clause is saved; a new exclusion rule for all reports, such as `앞으로 모든 보고서에서 환자 이름은 제외해줘`, is saved as a new global rule.
If you answer `병용약 B 없음` and B is later added to the table, the alternative-cause question reopens; if you answered that B was taken but excluded as the cause, or that B and the rash are unrelated (`병용약 B와 발진은 관련 없음`), an unrelated concomitant addition keeps the answer complete even when the structured option value is `none`. A new adverse-event row without an SAE selection shows `SAE 미확인` in the review summary.

### MedDRA

In chat and review, every MedDRA result is shown as an **Original · Korean LLT name (8-digit code) · English LLT name** comparison table regardless of result count. The original keeps the entered term, phrase, explicit code, or review evidence verbatim; Korean and English records for the same LLT code are paired from the local dictionary, and a single-language database shows `한글명 미등록`/`영문명 미등록` (Korean/English name not loaded). Multiple codes with the same Korean name are never merged or auto-confirmed; compare and select them, with the parent PT and extra notes inside the collapsed `상세` (Details) row.

A row's copy icon copies only `Korean LLT name (code)` (disabled when no official Korean name exists). The list and table icons at the top copy confirmed rows as one-per-line values or as a tab/newline table of `구분 · 대상 약물(해당 시) · 한글명 (코드) · 영문 LLT명` (category, target drug when present, Korean name (code), English LLT), and report the number of excluded unconfirmed or Korean-name-missing rows. The original column is never included in any copied value.

Simple terms, clear lists, and explicit 8-digit codes are resolved directly from the local dictionary. Clinical context input containing section headers such as `Assessment & Plan`, qualifiers such as `Reflux esophagitis, minimal`, or test results such as `Chronic superficial gastritis CLO Negative` sends the full original, request, and segment IDs through one low-effort AI interpretation call; the app then validates the spanId, literal quote, local DB code, and official name. Numeric codes written by the model are ignored, and omitted items, quote mismatches, failures, or cancellations leave only `확인 필요` (needs check) rows per original. Lookups never modify the report body or tables.

The review panel's `MedDRA 표준 용어` (MedDRA standard terms) card groups **diagnosis · history · suspect-drug indication · concomitant-drug indication · adverse reaction** with the same table and copy UI. Each term takes one line with its original text, Korean LLT name (code), and confirmation status; click the line, or `모두 펼치기` (expand all), to see the comparison table with the English LLT name and the copy and `표에 적용` (apply to table) buttons. Terms marked `확인 필요` (needs check), `일치 없음` (no match), or `선택 필요` (choice needed) stay highlighted while collapsed. The icons that copy all confirmed terms sit next to each group title. Tab switches and copy actions never call AI, and editing the original, diagnosis, or indication, deleting or reordering drug rows, re-reviewing, or reopening after save does not retain stale codes.

EMR section headers such as `Past History` or `과거력` are filtered from search terms, and `당뇨` prioritizes `Diabetes mellitus` while still offering `Glycosuria` as a candidate. After a lookup, follow-up terms (`가려움증`), particle questions (`오심은?`), directives (`구역 찾아봐`), 8-digit code checks (`가려움 (10023084) 이거는?`, `우리 자료에 10023084 있지 않아?`), and re-check requests (`확인해봐`) in the same conversation are verified directly against the local DB; comparative or hierarchy questions inject verified DB results and parent PT codes into the prompt. `고마워`, `네`, `본문 요약해줘`, `앞으로 모든 보고서는 존댓말로 해줘`, and `이전 답변 다시 보여줘` stay on their normal chat/rule paths without a MedDRA search, while an explicit request such as `구역 메드라 코드, 오심 메드라 코드 알려줘` searches both terms regardless of the prior conversation. A new conversation, another report, an edited previous message, or a topic change does not inherit the prior lookup. `왜 조회가 안 되지?` distinguishes no search term, a searched zero-result query, a missing local index, and a result from the actual execution record.

### Chat and reference lookups

The composer previews the request. General questions omit the current document title, body, tables and raw EMR retrieval. Mention the current report or use **현재 보고서 참고** for one question. Earlier messages remain in the same conversation.

For follow-ups the AI can request a single batch of lookups covering suspect or concomitant drugs, reactions, diagnosis, narrative, opinion, dates, blank fields, writing rules and dictionary terms. The app can show results directly. If an explanation is needed, it sends the results through the same privacy checks and labels the sources in the reply. These lookups cannot open another report, fetch raw EMR text or change saved rules.

Use **실행으로 전환** to change rules. The draft stays in the composer until you send it. The confirmation card separates a shared rule from **저장 후 이어서 처리**, the request that runs once after approval.

Ask for a recorded date, the days between reaction onset and the start of a suspect drug, or a consistency check between the table and the narrative. The app calculates an interval only for two unambiguous calendar dates. Ask about blank fields and active rules together to get both results.

For simple MedDRA lookups, enter a list and put ‘메드라좀’ on the next line. After a lookup you can ask about another term or switch topics.
When a clinical question or analysis request is mixed in, such as `발현일이 투여 종료 후인데 인과성 확인해줘`, blank, date, and MedDRA lookup results are attached automatically as context so the model answers naturally; pure blank/date/MedDRA lookup requests are still answered locally.
Questions that ask for both MedDRA and literature use both local results and official literature evidence.
When a report-only rule and a body request arrive together, such as `이번 보고서만 간결하게 쓰고 초안 만들어줘`, the rule is saved and the remaining draft/proofreading/question request is executed.
Every 8-digit MedDRA code (`10xxxxxx`) in an AI response is post-verified against local SQLite, and unverified codes are noted below the response.
Read-only questions also receive the saved confirmed evaluation summary and up to three core check items.
A4 date inputs preserve Korean partial dates such as `6월`, `2025년 6월`, or `2025년 6월 초/중순/말` and reject impossible dates such as `2월 31일`.

Detailed behavior and conditions to preserve are in the [development wiki](../../docs/development-wiki/index.md), under [current behavior and conditions](../../docs/development-wiki/workspace.md).

<a id="privacy"></a>

## Storage and privacy

Data is stored locally.
The default workspace is `Documents/ADR_Workspace/.adr-note/`; an existing `.adr-note` workspace takes priority.
Back up by copying that folder.

- **Local storage**: reports and settings are stored only in local SQLite (`.adr-note/`). No external database is used.
- **API keys**: protected in OS Keychain (macOS) / Windows DPAPI. They are never moved to plain-text files.
- **Masking before cloud transfer**: before sending to a cloud provider, patient/reporter names, resident/foreigner registration numbers, medical record numbers, labeled birth dates, phone numbers, and emails are replaced locally with pseudonym tokens and restored in the response.
Structured registration numbers, birth dates, addresses, phone numbers, and reporter values entered in the case are masked separately from manual extra words.
Attached or overlapping registration numbers are masked longest-first, an empty address label does not consume the next line, a building/unit tail after an already-masked address is masked too while the following dose field is preserved, address words such as 전화국로, Telegraph Road, and 휴대리 are not treated as phone labels, long addresses and second address lines are masked through their final unit, and full-width digits restore as written; when two address labels share a line, the scanner keeps looking after phone, dose, and note fields and masks every label from one non-overlapping snapshot; consecutive address/residence labels after an empty value and compound labels such as 배송주소 use the same label-and-next-field boundary rule so each value is replaced once while labels, separators, and doses stay intact; arbitrary Hangul glued to the value is masked rather than kept as a label, while long compound labels after / , ; | and separators before CRLF stay intact; existing mask tokens or prompt delimiters are never rewritten; matching administration dates, doses, and literature identifiers are preserved.
A pre-send confirmation modal lets you review the actual recipient and what will be masked.
When pre-send confirmation is enabled, a local Ollama failure that switches to an external provider asks first; retries to the same recipient and model reuse that approval, while a different model asks again.
- **What leaves the machine**: only requests to an AI provider you chose (after masking), literature lookups using drug and adverse-event names only (public sources such as labels and PubMed), and the optional GitHub update check.
Patient-identifying information is not sent in literature lookups.
- **Usage statistics**: no usage statistics (telemetry) are collected.

## Troubleshooting

- **Windows shows a "PC protected" warning** — personal builds have no publisher certificate. Choose **More info → Run anyway**.
- **macOS will not open the app** — an unnotarized installer may be blocked by Gatekeeper. Right-click in Finder → **Open**.
- **Update check fails** — check that a GitHub token is connected in **Settings → Detailed settings → Updates**. Reconnect it if it expired.
- **AI connection fails** — check the provider status in **Settings → Detailed settings → AI · Models**. Legacy `gemini` CLI login is no longer supported; use Antigravity CLI (`agy`) or the Google Gemini API.
- **Want to roll back** — restore the `.adr-note/` folder you backed up before upgrading.
Database migrations are not rolled back, so rolling back without a backup may be difficult.

## Feature details

### 2-step A4 workspace

`① 쓰기` → `② 리뷰` direct flow, direct typing, Hangul IME-safe ruby replacement and restore, drag-to-chat quoting

### Chat context and rule transparency

selected A4 text, the last AI change and undo target, drugs and conditions mentioned in the conversation, and current document/table state are supplied as structured context.
Recent turns use a sliding window with a deterministic summary, are sent as native multi-turn messages where the provider supports them (or serialized at the CLI boundary), and cloud PHI masking applies to every turn when cloud auto-masking is enabled (default). The composer keeps only a one-line context summary without manual local-lookup chips; when a clinical analysis question also touches blanks, dates, or MedDRA, local lookup results are attached automatically as context, and every 8-digit MedDRA code in a response is post-verified against local SQLite.
Short follow-up messages in a thread with prior conversation are not classified as small talk.
When a citation mixes historical or negated context with a supporting current span, the current row is kept and the auxiliary citation is separated as a warning; rows supported only by historical/negated spans or a current span sharing only a modifier are not promoted. For drug rows mixing inactive citations with current ones, each current citation must match the drug name on token boundaries including Korean particles and formulation suffixes and satisfy strength/formulation conditions, so `합성약 A` cannot rely on `합성약 AB` or a different formulation or strength. Adverse-reaction terms carrying a grade suffix (Grade 3, G3, or parenthesized form) are judged separately for symptom and grade support; when the current citation has no grade evidence, the past grade is not promoted and the candidate is held, and modifiers such as 'day 3' or 'elevated' alone do not establish the symptom. Blocking a WHO-UMC upgrade preserves valid Korean and Naranjo items, while only items contradicting confirmed answers or structured facts are replaced and recalculated, keeping locked, unknown, and unrecognized items; if all AI-authored items are excluded, the rule result is not labeled as AI-sourced.
When a review returns a lab value or strength that differs from the original in a table row, opinion, or detail proposal, the app flags it for confirmation without deleting or hiding it. Values you entered yourself are not replaced by different AI values. Doses are flagged when the source does not contain them and no multiple of a source dose produces them, when they are off by ten or use the wrong unit, or when they belong to another drug named right next to the dose. A multiplied amount, such as `3900 mg` for `650 mg, 2 tablets 3 times a day`, is kept with its calculation (`650mg × 6`), so please check the count and which date the dose belongs to yourself. Reference criteria such as CTCAE thresholds are separated from patient observations while preserving comparison direction, unit, and value; equivalent units such as µL/mm³ and ug/µg are accepted, and comparators before and after units and source-absent formulation or strength markers are checked. Dates are checked against the dates written in the source and the intervals between them. A date that cannot be found, or an interval that does not match, is kept with a note, so please check it yourself; a table cell where you already entered a date keeps your date. The action taken with a drug is shown as the AI read it from the source. Proposals containing values that differ from the source are left out of bulk apply and stay on their card with the reason; applying one from its card or from chat applies it with a warning. Bulk apply reports final applied/partial/held/not-applied counts, and the app lists differing values again before you copy to KAERS. Re-review compares target, content, and evidence instead of only a fixed summary, so the same pending or rejected candidate is not repeated while a new candidate appears once.
Settings and the review panel list the rules to deliver with the next request and the rules that will not be delivered, with structured reasons (disabled, out of scope, outranked, conflicting, safety restriction, or unmeetable combination) and targets. The app does not judge whether the AI followed a rule; it shows the current sentence and character counts of the assessment so you can check. Rules that force scores, grades, measurements, doses, or weight regardless of evidence or fill blanks are blocked; even if the model follows them, values absent from the source or existing table are flagged for confirmation. Reference criteria such as CTCAE thresholds and ULN are distinguished from patient observations while preserving comparison direction, units, and values. Per-drug attribution and daily totals are accepted only with a clearly linked dose and frequency for the same drug and round; symptom counts, other-drug frequencies, as-needed dosing, stopped dosing, and ambiguous intervals are not calculated. Score summaries without item evidence are not auto-confirmed, English `points` style instructions and prohibition/preservation rules are allowed, and disabling CTCAE removes CTCAE severity wording from local opinions. Each evaluation criterion or rule is delivered once per request, detail layout and opinion layout are compiled as separate slots, and only selected evaluation tools appear in tables, opinions, and completion messages while internal calculation is retained.
Clinical-fact preservation and safety rules always take precedence over style rules.

### Review · correction flow

switch between the chrome-style `[ 리뷰 ]`/`[ 교정 ]`/`[ KAERS ]` tabs in the right analysis panel header.
Opening the `교정` tab never calls AI: it immediately shows banned abbreviations, standard medical terms, MedDRA terms, and exception words, and only `교정 실행` (`다시 교정`) runs AI correction.
Confirmation questions no longer block review with a popup; unanswered questions and missing detail elements appear as quiet `가정 · 예외` chips at the top of the verification summary with a one-click `답변 반영 · 다시 리뷰` action.
The `KAERS` tab shows report completeness and the items to fix, and copies the content in the order of the eight KAERS entry tabs. The number of missing required items appears beside the tab name, and a one-line pre-copy warning appears when suspect-drug attribution is unresolved, SAE is unconfirmed, a WHO-UMC grade still needs checking, or V5 fatal errors remain.

### Detail H.1 distillation

on the first review, a raw EMR detail is distilled into the six ICH E2B(R3) H.1 elements and applied directly with `rawEmr`/`originalDetail` locked, a restore checkpoint, and an undo entry. `원문 복원` in the `3. 상세내용` header restores the original at any time; `다시 리뷰` and user-written prose are never overwritten and only surface a cleanup suggestion in the `교정` tab.

### Correction suggestions

per-candidate confirmation questions for ambiguous suspect drugs and a review step that holds back table suggestions when evidence conflicts

### KAERS / ICH E2B(R3) official forms

7 core tables, split date entry, numeric `dose | frequency | interval`, official option values, local SQLite MedDRA index search (including exact 8-digit code lookup) · synonym mapping · review standard-terms panel (diagnosis, history, indications, adverse reactions) with original/Korean/English LLT tables and copy actions, and user `llt.asc` import

### Deterministic Rust clinical & safety core

WHO-UMC · Korean algorithm v2.0 · Naranjo · CTCAE v6.0 / SAE calculation (an ANC `< 500/uL` seriousness guard for neutrophil events, per-event pair-wise causality consistency), KOPS · ISMP banned-abbreviation warnings

### Live literature lookup and citation audit

Korea Pharmaceutical Information Center · MFDS · FDA DailyMed lookups and LiverTox hepatotoxicity references, PMID/DOI audit via PubMed / Crossref / OpenAlex (`fabricated` / `mismatch` detection)

### Multi-LLM connections

subscription CLI bridges (ChatGPT · Claude · Google Antigravity (`agy`, image attachments supported) · legacy Gemini), official API keys (OpenAI · Anthropic · Google Gemini · OpenRouter · Custom OpenAI-Compatible), Ollama local/cloud.
Models added manually in settings are preserved even when the live server list omits them.
API keys are protected by OS Keychain / Windows DPAPI, PHI is masked automatically before cloud transfer, and image attachments go through a pre-send confirmation and black-box redaction modal.
While work is running, the A4 banner shows the actual provider, model, and reasoning effort; a fallback or retry updates only that task's banner.

### Neutral governance and lossless long-EMR workspace

Tier 1 official criteria remain supreme while `RuleCompiler` applies one priority hierarchy (`caseRules > evaluation profile > writing settings > common rules > app fallback`) with seven-axis conflict detection and slot compilation.
Raw EMR text is preserved losslessly in SQLite tables `emr_sources`, `emr_spans`, `emr_span_annotations`, `emr_spans_fts` (trigram), and `emr_curation_state`; when `rawEmr` exists or preserved `originalDetail` is available in the proofreading/review steps, a single top-center toggle `[⇄ 원문 보기]`/`[⇄ 보고서로 돌아가기]` switches without any 3D rotation using a selectable transition motion (default `카드 덱 스윕 & 착지` card-deck sweep and settle, `종이 넘김 와이프` page wipe, `양방향 패럴랙스 슬라이드` bidirectional parallax slide, `수직 리프트 & 착지` vertical lift and settle, or `책등 소프트 힌지` soft spine hinge, configured in Settings → Detailed settings → Screen · UI/UX) to the `원문 · AI 반영 현황` back face with reflected, needs-review, and excluded spans, natural-language reasons, search, and filters.
Origin items are square and tightly spaced, and excluded items use a calm rose tone. Only items you exclude yourself with `보고서에서 제외` are listed as excluded, and they are not sent to AI during a review, whatever the length of the record. Drugs and symptoms recorded only in that passage are not considered in the AI review, so check passages with concomitant drugs or medical history before excluding them. If the same passage is still in the report body, it is left out of what is sent and the body itself stays as it is. Changes to spacing or line breaks do not matter. If you reword a sentence of the passage, the app does not guess and the sentence is sent; the origin view and the review result tell you it is still in the body so you can delete it. Drugs and reactions already in the tables are kept. Exclusions do not apply to proofreading or chat. An exclusion is kept when you edit other parts of the record; editing the excluded passage itself includes it again. The app's own rule calculation always reads the whole report body.
Tables keep only a small `원문` link that switches to and highlights the matching span, and selecting an item in the origin view reveals one button, `보고서에서 제외` (exclude) or `보고서에 포함` (include).
[The review diagram](review-flow.en.svg) shows how the length of the original EMR determines the workflow. Up to 8,000 characters, AI extracts clinical facts and drafts the opinion together. For longer records, the app first extracts and checks facts against the source (V1–V3, flagging differences only), retrieves literature and applies local rules, then drafts and checks the opinion (V4–V6). Above 12,000 characters, it first summarizes each section before extracting facts.
Chat and review look up related passages of the original record when needed; excluded items are left out of reviews but can be found when you ask in chat. A per-case memory-only pseudonym session keeps tokens consistent across passes.
Reviews collect PHI transfer approval once for every decomposed stage and fallback, and both long and short paths render a concise verification card (1–2 natural-language summary lines plus one-level details) only when there is something to check, and a difference between the rule calculation and the AI judgment alone raises no notice.
The app never changes or removes the AI's WHO-UMC grade or Korean v2.0 / Naranjo item scores. Only items you locked, and items that your answer to a confirmation question determines, take precedence. A score outside the official scale is shown as given and that scale's total reads `미산정` (not computed). Values the app calculates because the AI gave none are labelled `규칙 계산` (rule calculation). Per-item reasons are shown in collapsible lists.
Re-pull results appear as `원문에서 추가로 확인한 내용 N건` links that flip the A4 sheet to the matching origin span.
Settings show quiet inline notices for same-list conflicts, rules shadowed by higher slots, and unmeetable extreme length plus mandatory-section combinations; V6 matches licensing-document mentions against the target adverse event or drug in pre-fetched literature quotes and verifies MedDRA LLT `currency=Y` only when a local dictionary is loaded.
WHO-UMC `Conditional`/`Unassessable`, official zero-point Korean/Naranjo sums, and `dataSufficiency` are reported separately; manual item locks are respected, and free LLM reasoning is kept as written; the rule calculation is shown for comparison only inside a pair evaluation.
Open a pair evaluation to compare the WHO-UMC grades from `AI 판단` (AI judgment) and `규칙 계산` (rule calculation) side by side and choose one. The `등급 확인` (check grade) mark is at most one line per pair and appears only for: `Possible` or higher when the record shows the reaction began before the first dose; `Probable`/`Certain` when the suspect drug was continued, the course after stopping is unknown, or your own answer contradicts the grade. The grade itself is not changed. Your choice stays through later reviews until you press `자동 판정으로` (back to automatic). If it differs from the grade in the assessment text, the app tells you but does not edit the text. When pairs have different grades, the highest pair is used as the representative grade and the app names that pair.

### Local storage and work rules

`.adr-note/` + SQLite storage, free-form rules · LLM Wiki

## Development

Node.js 22 and Rust stable. Install dependencies from the lockfile at the repository root.

```bash
npm ci
npm run verify -- frontend
npm run verify -- rust
npm run tauri dev
```

On Windows, `npm run verify -- rust` applies the standard runner setup. See [CONTRIBUTING.md](../../CONTRIBUTING.md) for how to contribute and release.

## Changelog · Releases

- [CHANGELOG.md](../../CHANGELOG.md) — human-readable, per-version change records.
- [GitHub Releases](https://github.com/Coinyak/adr-note/releases) — installers and release notes.

## Roadmap · Known limitations

- Pre-1.0: data format and features may change. Back up before upgrading.
- macOS installers may not be provided with every release.
- The full Windows Rust test suite can be hard to run locally due to the execution environment.
See [CHANGELOG.md](../../CHANGELOG.md) and the [verification history](../../docs/development-wiki/verification-history.md).
- Deferred ideas and future candidates are in the [external idea review and deferred memo](../../docs/development-wiki/roadmap-memo.md).

<a id="notices"></a>

## Contributions and license

- How to contribute: see [CONTRIBUTING.md](../../CONTRIBUTING.md). This is a solo project, so please discuss external contributions in Issues first.
- Need help? Open an [Issue](https://github.com/Coinyak/adr-note/issues).
- **License undecided** — there is no LICENSE file yet. This section and the repository root will be updated together once a license is chosen.

## Sources and notices

- **Clinical criteria · forms**: WHO-UMC, Korean algorithm v2.0, Naranjo, NCI CTCAE v6.0, KAERS / ICH E2B(R3), KOPS · ISMP
- **External lookup sources**: Korea Pharmaceutical Information Center (`health.kr`), Ministry of Food and Drug Safety, FDA DailyMed, NIH LiverTox, PubMed / Crossref / OpenAlex.
Lookups may be limited by changes in external sites' policies or structure.
- **MedDRA**: the MedDRA term file (`llt.asc`) is not included in this repository; users with a valid license import it themselves.
- **Clinical disclaimer**: this app assists clinical pharmacists with ADR report writing.
Final clinical judgment and KAERS submission responsibility rest with the user.
