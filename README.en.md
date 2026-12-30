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

You can skip the literature search during review. The app compares lab values, doses, and quotes written by AI against the source and flags discrepancies for confirmation without deleting or hiding them. Values already entered by the reviewer are not overwritten by different AI values. If the AI's item scores or the table's drug action contradict its WHO-UMC grade, the app asks the AI once more for that grade only, accepts an answer that is not higher, and keeps the first answer in the pair detail. For long records it asks using only the original paragraphs the AI quoted, and if the review opinion still names the first grade, the AI corrects those sentences. If you import a MedDRA file, the app also checks reactions against its standard terms and shows original / Korean LLT name (code) / English LLT name tables with hospital-entry copy actions in chat and review.

When a line has several timestamps, the timeline checks which one belongs to each event in its sentence or clause. The source view recognizes dates at the start of a new block and times at the start of nursing notes.

If the AI omits its opinion, the app keeps any existing text, leaves an empty field blank, and alerts you. If the AI gives a case-level WHO-UMC grade without grades for individual drug–reaction pairs, the summary retains that grade. Individual evaluations may differ. Automatically generated conditions reflect the displayed grade. For a Probable grade, a single row explains both outcomes of a rechallenge.

When no manual marks are saved, the WHO-UMC checklist shows AI Korean item evidence only for the unique drug–reaction pair matching the current table, while manual marks and locked items take precedence. In the KAERS completeness audit, a suspected drug counts as complete only when both its dose and indication are filled in.

## Useful links

- [AI connections and updates](docs/guides/adr-note.en.md#setup) · [Korean drug API setup (Korean)](docs/guides/data-go-kr-api-guide.md)
- [Review, proofreading, chat and MedDRA](docs/guides/adr-note.en.md#review) · [Storage and privacy](docs/guides/adr-note.en.md#privacy)
- [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/Coinyak/adr-note/issues) · [Development wiki](docs/development-wiki/index.md) · [Contributing](CONTRIBUTING.md)

MedDRA users need a valid license and must import their own terminology file. [Sources and licensing](docs/guides/adr-note.en.md#notices)
