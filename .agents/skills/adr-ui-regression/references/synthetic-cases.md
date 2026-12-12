# Standard Synthetic Test Cases (Zero PHI)

All entries below are fictional synthetic data for regression testing ADR Note. Never replace them with real patient records.

## Case 1 — Proofreading & Table Proposal Regression (`① 쓰기` → `② 첨삭`)

Use when changing proofreading prompts, inline suggestions, table proposals, or step transitions.

- **Synthetic body text** (contains spacing typo + suspect drug + concomitant drug + ADR):
  ```text
  62세 남성(가상환자A, 기저 고혈압)이 2026-08-10 가상항생제A정 500mg PO 1일 2회 복용을 시작함.
  병용약으로 가상혈압약B정 5mg PO 1일 1회 유지 중이었음.
  2026-08-12 전신 발진 및 가려움증이 발생하여 가상항생제A정 투여중지 후 항히스타민제 처치로 회복됨.
  추적보고상 재발은 없었음.
  ```
- **Coverage note**: the Playwright web fallback in `tests/browser/workspace.spec.ts` returns inline text edits only. Table proposal display and `모두 적용` are covered by `src/__tests__/workspace.writing.test.tsx`; confirm them in the installed app when the table-proposal UI changes. Do not treat a browser pass as table-proposal coverage.
- **Checks**:
  1. In `① 쓰기`, document stays in compact blank form (`blank-mode`, `hide-meta`, `hide-opinion`).
  2. In `② 첨삭`, the spacing suggestion (`추적보고` → `추적 보고`) appears without modifying body text until applied. Table proposals (suspect/concom/ADR) need the unit/installed-app path above.
  3. Clicking body text enters direct edit instead of immediately applying the suggestion; clicking the suggestion apply button applies it; undo restores original text.
  4. With a synthetic table-proposal response in the unit or installed-app path, clicking `모두 적용` populates the tables; returning to `① 쓰기` still shows `쓰기 원문`.

## Case 2 — Multi-Drug / Multi-ADR Pairwise Causality & Mixed Seriousness (`③ 리뷰`)

Use when changing `RightPanel`, `PairEvalDetail`, `evalChecklist`, or `adrUpdate`.

- **Synthetic structure**:
  - **Suspect drugs (2)**: `가상항암제X주 100mg IV` (2026-07-01~2026-07-01), `가상진통제Y주 50mg IV` (2026-07-01~2026-07-02)
  - **ADR rows (2)**:
    - `발진` — `비중대`, `회복됨`, 2026-07-01
    - `저혈압` — `중대 (의학적으로 중요)`, `회복됨`, 2026-07-02
  - **Required initial pair linkage** (`evalSummary.pairEvals`): without this, `buildPairEvalsForCase` cannot identify either pair and both rows render as `미평가`.
    ```json
    [
      { "id": "pair-x-rash", "drug": "가상항암제X주 100mg IV", "term": "발진", "who": "가능함", "kor": "가능함", "naranjo": "5", "ctcae": "", "sae": "", "outcome": "회복됨" },
      { "id": "pair-y-hypotension", "drug": "가상진통제Y주 50mg IV", "term": "저혈압", "who": "가능성 낮음", "kor": "가능성 낮음", "naranjo": "2", "ctcae": "3", "sae": "중대", "outcome": "회복됨" }
    ]
    ```
- **Checks**:
  1. Four official evaluation cards show **one** representative value each (no multi-event list inside the top cards).
  2. `의심약–이상반응 쌍별 평가` list and ADR table expandable `인과성` rows show individual pairwise grades without merging distinct events.
  3. Mixed non-serious + serious events mark the overall report as serious while keeping CTCAE ungraded unless separately evidenced.
  4. `'의견 반영'` badge and AI/rule mismatch alert banner do **not** appear.

## Case 3 — Long Korean/English Wrapping & Narrow Pane Layout

Use when changing `app.css`, `A4Workspace`, `RightPanel`, or `ChatPane`.

- **Synthetic long inputs**:
  - Drug name: `가상복합서방정 1000mg/50mg (SyntheticExtendedReleaseCompound · PO · 원내처방코드확인용긴약물명)`
  - Indication / Note: `본태성 고혈압 및 제2형 당뇨병 동반 환자의 장기 외래 유지요법 (저혈압 발현 시 일시 보류 후 재평가 예정)`
  - KAERS option: `재투여함 - 재발 안됨`, `중대 (의학적으로 중요)`
  - WHO-UMC rationale: 4+ lines of mixed Korean/English rationale text.
- **Checks**:
  1. Open both left chat pane and right analysis pane, resize chat pane wider, verify no right-edge clipping in ADR / suspect / concomitant tables.
  2. Concomitant drugs table remains horizontally scrollable table even at narrow width.
  3. WHO-UMC rationale textarea displays and edits multiple lines cleanly.

## Case 4 — Chat Choice Card, Read-Only Queries & Message Edit Branching

Use when changing `chatActions.ts`, `ChatPane.tsx`, or chat routing in `App.tsx`.

- **Prompts**:
  1. Ambiguous request: `이거 정리해줘` → single choice card (`채팅에서 세 줄로 요약`, `현재 보고서의 본문 초안 제안`, `직접 입력`), 0 model calls before pressing send; switching options preserves typed custom input.
  2. Read-only rules query: `현재 작성 규칙이 뭐야?` → lists active rules only, 0 AI calls, document/rules unchanged.
  3. Read-only blanks query: `이 보고서에서 빈칸만 알려줘` → reports missing fields and `YYYY-MM-DD` placeholders, 0 AI calls, table unchanged.
  4. Edit & resend an earlier user message → creates a branched conversation up to prior turn while preserving original conversation and already-applied document edits.
