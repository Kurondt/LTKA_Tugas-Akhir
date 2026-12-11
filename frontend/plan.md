# Frontend Plan: Sentinel Reviewer Workspace

This plan breaks down the **frontend-only** work derived from [`plan.md`](../plan.md) and the **Persiapan Tugas Akhir · Tahap 1** proposal. It separates work that can be built **immediately against the existing Go API** from work that integrates with upcoming backend/cloud endpoints.

---

## 1. Current Frontend Baseline & Constraints

### Existing Files

| File                                                   | Current Role                                                                                                                             | Key Technical Debt / Gaps                                                                                                                                  |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`src/App.tsx`](src/App.tsx)                           | 805-line monolith containing layout, health banner, claim queue, new-claim form, claim detail report, knowledge base, and chat assistant | Too large to extend safely; forces verifiers to edit raw JSON for extracted fields; no queue sorting/filtering; no cross-document comparison view.         |
| [`src/api.ts`](src/api.ts)                             | Zod v4 response schemas (`claimSchema`, `documentSchema`, `healthSchema`, etc.) and `fetch` / `FormData` helpers                         | Missing query-string builder for triage filters, auth/401 handling, delete-reference helper, and optional attachment preview endpoints.                    |
| [`src/style.css`](src/style.css)                       | 811-line custom stylesheet (teal/slate theme, fixed sidebar, responsive breakpoints at `<=1050px`, `<=760px`, `>=1500px`)                | Needs structured styles for tabs, multi-column field grids, triage toolbar, cross-document diff table, modals/drawers, and login layout.                   |
| [`src/App.test.tsx`](src/App.test.tsx) / `api.test.ts` | Vitest + React Testing Library integration tests mocking `fetch`                                                                         | Must be expanded per module to keep V8 coverage above thresholds.                                                                                          |
| [`nginx.conf`](nginx.conf)                             | Serves Vite bundle and proxies `/api/` to `http://api:8080` (`101m` upload cap, `360s` proxy timeout)                                    | Missing HTTP security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) and static asset cache headers for cloud deployment. |

### Non-Negotiable Frontend Rules (from [`CONTRIBUTING.md`](../CONTRIBUTING.md) & [`vite.config.ts`](vite.config.ts))

- **Zero provider credentials in browser code or Vite env vars** — all calls go through `/api/*`.
- **Untrusted text safety** — render document text, model explanations, and citations as plain React text (never `dangerouslySetInnerHTML`), preserving quotes verbatim.
- **Honest risk framing** — keep heuristic priority framing and the `Anomali ≠ Fraud` disclaimer visible on every claim queue and report.
- **Tooling & quality gates** — React 19, TypeScript 7 (`@typescript/native`) + TS 6 ESLint compatibility, typed ESLint, Stylelint standard rules, Prettier, and Vitest V8 coverage thresholds (**≥ 85% lines/statements, ≥ 75% functions, ≥ 70% branches**).

---

## 2. Target Frontend Architecture

Refactor the monolithic `App.tsx` into feature-oriented modules before adding new capabilities:

```text
frontend/src/
├── main.tsx
├── App.tsx                          # Top-level shell, view routing, workspace state
├── api/
│   ├── schemas.ts                   # Zod schemas & inferred TypeScript types
│   ├── client.ts                    # fetch wrapper, error parsing, query params, 401 handler
│   └── client.test.ts
├── components/
│   ├── Layout.tsx                   # Sidebar, Topbar, service status pill, verifier badge
│   ├── StatusBanner.tsx             # Global notice / error / loading announcements
│   ├── EvidenceSource.tsx           # Verbatim quotation card with document/page label
│   ├── ReferenceList.tsx            # Retrieved reference chunk accordion/list
│   ├── FileDropzone.tsx             # Drag-and-drop multi-file uploader with client-side validation
│   └── EmptyState.tsx
├── features/
│   ├── claims/
│   │   ├── ClaimQueue.tsx           # KPI cards, triage toolbar (sort/filter/search), claim rows
│   │   ├── NewClaimFlow.tsx         # Step 1 Upload & Extract → Step 2 Review Fields → Step 3 Analyze
│   │   ├── DocumentFormEditor.tsx   # Per-document structured form + item_amounts + Advanced JSON toggle
│   │   ├── DocumentComparison.tsx   # Side-by-side cross-document field consistency matrix
│   │   ├── ClaimReport.tsx          # Risk score, 3-family breakdown, findings, warnings, reviews
│   │   ├── DocumentPreviewModal.tsx # (Phase 3) Original PDF/image preview via authenticated API
│   │   └── *.test.tsx
│   ├── knowledge/
│   │   ├── KnowledgeBaseView.tsx    # Upload references, search/filter indexed docs, delete action
│   │   └── KnowledgeBaseView.test.tsx
│   ├── assistant/
│   │   ├── AssistantView.tsx        # Claim selector, starter prompts, session Q&A log, verified citations
│   │   └── AssistantView.test.tsx
│   └── auth/
│       ├── LoginView.tsx            # (Phase 3) Verifier sign-in screen
│       └── LoginView.test.tsx
└── styles/                          # Or clearly sectioned src/style.css (Stylelint compliant)
```

---

## 3. Phased Frontend Execution Plan

### Stage F0 — Structural Refactor (No Backend Changes Needed)

_Goal: Split `App.tsx` cleanly while keeping 100% behavioral parity and all existing tests passing._

1. Split `src/api.ts` into `src/api/schemas.ts` and `src/api/client.ts` (re-export from `src/api.ts` if needed for smooth migration).
2. Extract `Layout`, `EvidenceSource`, `ReferenceList`, `EmptyState`, `ClaimQueue`, `NewClaimFlow`, `ClaimReport`, `KnowledgeBaseView`, and `AssistantView` from `App.tsx`.
3. Add URL hash or clean view state sync so switching views (`claims`, `knowledge`, `assistant`) and opening a claim report feel predictable.
4. **Exit check:** Existing [`App.test.tsx`](src/App.test.tsx) and [`api.test.ts`](src/api.test.ts) pass untouched with coverage ≥ thresholds.

---

### Stage F1 — Structured Document Editor & Upload UX (No Backend Changes Needed)

_Goal: Directly fulfill Slide 2 & Objective 1/4 by eliminating raw JSON editing for human verifiers using today's `/api/extract` and `/api/claims` endpoints._

1. **Multi-File Upload & Validation (`FileDropzone.tsx`)**
   - Upgrade raw `<input type="file">` to a drag-and-drop zone with a visible selected-file list (filename, size, detected format, remove button).
   - Validate limits up front (1–10 files, ≤ 10 MB each, allowed extensions `.pdf`, `.txt`, `.md`, `.png`, `.jpg`, `.jpeg`) and show clear inline errors.
   - Surface structured extraction failures clearly (e.g., date/currency verification errors or vision-OCR disabled notices) so verifiers know whether to retry, switch to manual correction, or upload a clearer scan.
2. **Per-Document Structured Form Editor (`DocumentFormEditor.tsx`)**
   - Display extracted (or dataset-loaded) documents as switchable **document tabs/cards** with a document-type badge (`claim_form`, `receipt`, `medical_summary`, `other`) and a completeness badge (showing whether `claim_form`, `receipt`, and `medical_summary` are all present).
   - Provide typed inputs for every field in `documentSchema`:
     - Identity & Provider: `filename`, `document_type`, `patient_name`, `participant_id`, `provider`, `invoice_number`
     - Dates: `service_date`, `registration_date` (HTML date input / `YYYY-MM-DD` validation, with instant inline warning if `service_date < registration_date`)
     - Clinical: `diagnosis`, `procedure`
     - Billing: `currency` (3-letter ISO code selector/input, preserving `IDR`, `USD`, `XXX`, etc.), `total_amount`, and an interactive `item_amounts` editor (add/edit/remove line items with live sum comparison against `total_amount`)
     - Source Transcript: collapsible read-only `raw_text` viewer so verifiers can verify OCR output against extracted fields side-by-side
   - Allow adding a blank manual document card or removing a document (enforcing 1–10 documents).
   - Keep a collapsible **Advanced JSON** mode synced bidirectionally with form state so power users and benchmark demos still work seamlessly.
3. **Dataset & Synthetic Loaders**
   - Keep **Load synthetic example** and **Load prepared dataset** actions, populating the structured form editor automatically and displaying dataset provenance banners clearly.

---

### Stage F2 — Prioritized Triage Queue & Cross-Document Report View

_Goal: Directly fulfill the core problem statement ("agar verifikator dapat memprioritaskan pemeriksaan") and Slide 2/3/5 presentation goals._

1. **Triage Controls & Queue (`ClaimQueue.tsx`)**
   - **Immediate (works with current `GET /api/claims`):**
     - Sort dropdown: **Highest risk score first** (default triage view), **Newest first**, **Oldest first**.
     - Filter controls: Priority (`All`, `High`, `Medium`, `Low`) and Anomaly family (`Duplication`, `Diagnosis & procedure`, `Data & pattern`).
     - Search input matching claim title or finding titles.
     - Expanded KPI metric strip: Total claims, High priority (≥ 60), Medium priority (20–59), References indexed.
     - Show compact anomaly-family chips and indicator count on each claim row.
   - **Backend-ready upgrade (when Go API adds query parameters from `plan.md` Phase 1):**
     - Pass `sort`, `priority`, `review_status`, `search`, `limit`, `offset` to `GET /api/claims`.
     - Display latest reviewer status badge (`Unreviewed`, `Needs review`, `Reviewed`) on every queue row and add pagination controls.
2. **Cross-Document Consistency Matrix (`DocumentComparison.tsx`)**
   - Inside `ClaimReport.tsx`, render a comparison table with rows for key claim fields (`Patient name`, `Participant ID`, `Provider`, `Invoice #`, `Service date`, `Registration date`, `Diagnosis`, `Procedure`, `Total amount`, `Currency`) and one column per document in the claim.
   - Visually highlight cells where values differ across documents so verifiers can spot discrepancies at a glance without expanding raw JSON.
3. **Enhanced Anomaly Report & Reviewer Audit Panel (`ClaimReport.tsx`)**
   - Group or tag findings across the three proposal families:
     1. **Duplikasi klaim atau tagihan** (`Duplication`)
     2. **Ketidakselarasan diagnosis dan tindakan** (`Diagnosis and procedure`)
     3. **Anomali data atau pola pengajuan** (`Document consistency`, `Chronology`, `Billing`, `Submission patterns`)
   - Clearly label finding origin (`Rule check` vs. `Model review + references`) and display clickable/expandable verbatim evidence quotes linked to their document filename or reference page.
   - Display model metadata (`analysis_mode`, `model`, `ai_status`) and completeness warnings distinctly from anomaly findings.
   - Improve the Reviewer Notes form with clear decision labels (`Further review needed`, `Review completed`, and future `Acknowledged resubmission` once backend supports it) and print-friendly report styling (`@media print`).

---

### Stage F3 — Knowledge Base & Reference Assistant Enhancements

_Goal: Make reference management and evidence Q&A practical for daily verifier workflows._

1. **Knowledge Base (`KnowledgeBaseView.tsx`)**
   - Upgrade upload area to `FileDropzone` (PDF/TXT/MD, max 10 files / 10 MB / 20 pages).
   - Add client-side search/filter across indexed reference filenames and display total files, pages, and chunks.
   - Add a **Delete reference** button with confirmation dialog, wired to `DELETE /api/knowledge/{filename}` (can be conditionally enabled once the backend endpoint is live).
2. **Reference Assistant (`AssistantView.tsx`)**
   - Add one-click contextual starter prompts when a claim is selected (e.g., _"Check whether the documented diagnosis and procedure align with uploaded guidelines."_).
   - Maintain a scrollable **session Q&A history** (most recent conversation turns during the current session) instead of overwriting the previous answer on each question.
   - Clearly distinguish verified quotation cards from fallback unverified-citation notices, and allow jumping from a citation badge directly to the matching reference chunk below.

---

### Stage F4 — Security, Verifier Auth, Document Preview & Cloud Ingress (Depends on `plan.md` Phases 3–4)

_Goal: Integrate with the Phase 3 backend security & Huawei Cloud OBS storage features._

1. **Verifier Authentication (`LoginView.tsx` + `api/client.ts`)**
   - Add login screen (`POST /api/auth/login`), logout (`POST /api/auth/logout`), and session probe (`GET /api/auth/me`).
   - Intercept `401 Unauthorized` responses centrally in `api/client.ts` to prompt re-authentication without losing error clarity.
   - Show signed-in verifier name and role in `Layout.tsx`, and render `reviewer_name` on each entry in the claim's review audit log.
   - Gate admin-only actions (such as deleting Knowledge Base references) based on user role.
2. **Original Uploaded Document Preview (`DocumentPreviewModal.tsx`)**
   - When the Go API exposes authenticated OBS-backed attachment URLs (e.g., `GET /api/claims/{id}/files/{filename}`), add a **View original scan** button on each document in `ClaimReport` and `DocumentComparison` to open an inline PDF/image viewer modal alongside extracted fields.
3. **Production Nginx Hardening (`frontend/nginx.conf`)**
   - Add security headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`).
   - Add immutable caching for hashed Vite assets (`/assets/`) and `no-cache` for `index.html`.

---

### Stage F5 — Accessibility, Responsive Polish & Optional Localization (i18n)

1. **Accessibility & Responsive QA**
   - Verify full keyboard navigation (document tabs, modal focus trap, triage filters, form labels, `aria-live` status updates).
   - Verify layouts at desktop (`1440px`), laptop (`1024px`), tablet (`768px`), and mobile (`390px`), especially the new `DocumentFormEditor` grid and `DocumentComparison` horizontal scroll container.
2. **Optional Bahasa Indonesia Localization (Pending Team Decision)**
   - If the team decides to support Bahasa Indonesia UI for the LTKA presentation (Open Decision #3 in [`plan.md`](../plan.md)), introduce a lightweight typed dictionary (`src/i18n/en.ts`, `src/i18n/id.ts`) with a topbar language toggle (`EN | ID`). Keep extracted document text, medical codes, and evidence quotations verbatim regardless of UI language.

---

## 4. Backend API Contract Alignment

This table clarifies what the frontend can build **today** vs. what requires backend coordination from [`plan.md`](../plan.md):

| Frontend Feature                         | API Endpoint                              | Availability                                       | Frontend Strategy                                                                                         |
| ---------------------------------------- | ----------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Structured document form & OCR upload    | `POST /api/extract`, `POST /api/claims`   | **Ready now**                                      | Build immediately in Stage F1 against current `documentSchema`.                                           |
| Triage queue sorting, filters & search   | `GET /api/claims`                         | **Ready now** (client-side); Phase 1 (server-side) | Ship client-side sorting/filtering in Stage F2, then switch to server query params when Go API adds them. |
| Cross-document comparison matrix         | `GET /api/claims/{id}`                    | **Ready now**                                      | Pure frontend computation on `claim.documents`.                                                           |
| Reference Assistant session history      | `POST /api/chat`, `GET /api/claims/{id}`  | **Ready now**                                      | Pure frontend state over existing endpoint.                                                               |
| Delete knowledge base reference          | `DELETE /api/knowledge/{filename}`        | **Plan Ph 1**                                      | Define client method & UI; enable once backend route is merged.                                           |
| Review status on claim queue rows        | `GET /api/claims` (`latest_review` field) | **Plan Ph 1**                                      | Add optional field to `claimSummarySchema` so UI degrades gracefully before rollout.                      |
| Verifier login & reviewer audit identity | `/api/auth/*`, `Review.reviewer_name`     | **Plan Ph 3**                                      | Build behind optional auth mode / mockable in Vitest until backend auth lands.                            |
| Original scan / PDF preview (OBS)        | `GET /api/claims/{id}/files/{filename}`   | **Plan Ph 3**                                      | Show preview trigger only when attachment metadata is present on the claim.                               |

---

## 5. Verification & Quality Plan

Run these checks after every stage before merging:

```powershell
# Frontend lint, CSS lint, typecheck, formatting, unit tests + coverage, production build
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run lint:css
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix frontend run format:check
npm.cmd --prefix frontend run test:coverage
npm.cmd --prefix frontend run build

# Repository-wide frontend quality gate
uv run python -m scripts.quality frontend
```

### Key Test Coverage Priorities

1. **Form ↔ JSON bidirectional sync** (`DocumentFormEditor.test.tsx`): editing fields, adding/removing `item_amounts`, switching document tabs, validating `YYYY-MM-DD` dates and 3-letter ISO currency codes, and toggling Advanced JSON.
2. **Triage queue behavior** (`ClaimQueue.test.tsx`): sorting by risk score vs. date, filtering by priority and anomaly family, searching by title, and empty-filter state.
3. **Cross-document matrix & report rendering** (`ClaimReport.test.tsx`): highlighting conflicting values across documents, verifying untrusted HTML/script strings render safely as text, displaying rule vs. model origin badges, and submitting reviewer notes.
4. **Upload & API error handling** (`FileDropzone.test.tsx`, `client.test.ts`): rejecting >10 files or >10 MB client-side, surfacing backend extraction/validation errors cleanly, and handling `401` responses once auth is introduced.
5. **Coverage thresholds:** Maintain **≥ 85% lines/statements**, **≥ 75% functions**, and **≥ 70% branches** across all new modules.
