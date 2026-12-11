# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Medical Claim Verifiers (Primary):** Human reviewers (_verifikator klaim medis_) inspecting multi-document medical claim submissions (claim forms, receipts/itemized bills, and medical summaries) to verify completeness, cross-document consistency, historical duplicates, and diagnosis–procedure alignment, then recording a review outcome and audit note.
- **Knowledge Base Administrators:** Designated admins who upload, maintain, and retire approved clinical guidelines and claim policies used to ground reference retrieval and AI-assisted clinical checks.

## Product Purpose

Sentinel is an AI-assisted medical claim anomaly detection and verification support system (developed for the LTKA _Tugas Akhir_ targeting Huawei Cloud). It turns multi-document claim uploads (PDFs, text, and scanned images) into structured claim data, compares fields across documents and submission history, flags review indicators across three anomaly families, and surfaces a heuristic review priority with verbatim supporting evidence so verifiers can prioritize examination efficiently.

Success means verifiers can triage high-priority claims first, inspect and correct extracted fields without friction, verify every flagged indicator directly against quoted source text and retrieved guidelines, and record traceable human decisions.

## Positioning

Sentinel separates deterministic administrative/historical verification from reference-grounded AI review and enforces strict evidence traceability on both:

- Every AI-flagged diagnosis–procedure mismatch must be backed by verbatim quotations validated against the supplied claim documents and indexed reference chunks; unverifiable outputs are rejected rather than silently accepted.
- **Anomali ≠ Fraud:** Scores represent heuristic review priority (0–100), never a calibrated fraud probability, clinical diagnosis, or proof of wrongdoing. Final judgment remains exclusively with authorized human verifiers.

## Operating Context

- **Multi-document claim workflow:** Each claim bundles 1–10 documents (typically `claim_form` / _formulir dan identitas_, `receipt` / _kuitansi dan rincian biaya_, and `medical_summary` / _resume medis_) in PDF, TXT, MD, PNG, or JPG format (up to 10 MB and 20 PDF pages per file, 55,000 characters extracted text).
- **End-to-end verification stages:** Document ingestion & OCR extraction → human review/correction of structured fields → automated cross-document, historical, and RAG clinical checks → prioritized triage & evidence inspection → human decision (`needs_review` / `reviewed`) and audit note.
- **Three target anomaly families:**
  1. Duplicate claims or bills (matching invoice/provider, participant/date/amount/currency, or substantial document replay against submission history).
  2. Diagnosis and procedure inconsistencies (reference-grounded mismatches flagged with quotes from both claim documents and uploaded policies/guidelines).
  3. Data or submission-pattern anomalies (cross-document mismatches in identity, name spelling, dates, amounts, or currency; service predating registration; line-item sum mismatches; historical amount outliers).
- **Cloud target:** Designed for deployment on Huawei Cloud (with local Docker Compose for development and CI verification).

## Capabilities and Constraints

- **Confirmed capabilities:**
  - Document extraction (text PDFs/TXT/MD plus Vision OCR for scanned PDFs/images when enabled), deterministic rule evaluation, BM25 knowledge-base retrieval, verbatim-quote-validated clinical RAG, claim history persistence in PostgreSQL, and append-only reviewer notes.
  - No chat or conversational Q&A assistant features; AI assistance is scoped strictly to structured extraction, OCR, and evidence-backed anomaly review.
  - Must operate cleanly in both **live AI mode** (configured model/OCR provider) and an explicit **rules-only demo mode** (`DEMO_MODE=true`) without misrepresenting rules-only results as completed AI analysis.
- **Language commitment:**
  - English UI, code, prompts, errors, and documentation (per `CONTRIBUTING.md`).
  - Bilingual (English and Bahasa Indonesia) support for uploaded claim documents and reference guidelines, preserving uploaded source text, currencies (3-letter ISO codes such as `IDR`, `USD`, `XXX`), clinical coding systems (e.g., ICD-9-CM, ICD-10), and verbatim evidence quotations without fabricating missing values or converting currencies.
- **Security & data boundaries:**
  - Model provider credentials remain strictly server-side; browser clients communicate exclusively with the Go API and never receive API keys.
  - Uploaded documents, references, and model outputs are treated as untrusted data and rendered safely without executing embedded instructions or markup.
  - Planned role separation (`verifier` vs. `admin`) and authenticated reviewer identity on audit notes (currently unimplemented in the local prototype; tracked in `plan.md` Phase 3).
- **Explicitly undecided product/deployment decisions:**
  - Huawei Cloud compute target: CCE (Kubernetes) vs. ECS (Docker Compose).
  - OCR & LLM provider mix on Huawei Cloud: Huawei Cloud OCR API vs. Vision-LLM OCR (or both), and Huawei Cloud ModelArts/MaaS vs. external OpenAI-compatible provider.
  - Authentication implementation: built-in JWT/session authentication in the Go API vs. external gateway/IAM delegation.

## Brand Commitments

- **Product name:** Sentinel (do not rename).
- **Existing brand mark:** `frontend/public/sentinel.png` (mirrored at `docs/sentinel.png`).
- **Voice and editorial posture:** Precise, calm, transparent, and non-accusatory. Always frame outputs as review signals and heuristic priorities—never claim fraud detection certainty, clinical correctness, or calibrated probabilities.

## Evidence on Hand

- **Brand & demo assets:** `frontend/public/sentinel.png`, `docs/sentinel.png`, and `frontend/public/demo.json` (synthetic multi-document fixture).
- **Versioned synthetic & policy benchmark suites:** `benchmarks/anomalies-v1.json`, `benchmarks/duplicate-controls-v1.json`, `benchmarks/claims-v1.json`, `benchmarks/cms-policy-v1.json`, and `benchmarks/policy-claims-v1.json`.
- **Supported public/deidentified evaluation data adapters:** CMS Medicare DE-SynPUF inpatient sample (`scripts/prepare_cms.py`), MIMIC-IV Clinical Database Demo v2.2 (`scripts/prepare_mimic.py`), CMS National Coverage Determinations & PubMedQA PQA-L (`scripts/prepare_evidence.py`, `scripts/prepare_policy_claims.py`), ClinOCR-Bench (`scripts/benchmark_clinocr.py`), and Synthea (`scripts/prepare_synthea.py`).
- **Explicit evidence absences (must not be fabricated):**
  - No real patient PHI or original private hospital claim scans are stored or permitted in demos, screenshots, or Git.
  - No independent expert-labeled claim fraud benchmark, calibrated fraud probabilities, customer testimonials, or production BPJS adjudication accuracy claims exist.

## Product Principles

1. **Signals, never verdicts:** Every score, badge, and explanation helps a human verifier decide where to look first without ever substituting for human judgment or implying proven fraud.
2. **Traceable evidence over opaque outputs:** Every anomaly finding must point directly to verbatim source quotations and document/page provenance, rejecting unverifiable model claims.
3. **Preserve source truth verbatim:** Never invent missing fields, rewrite currencies or clinical codes, or hide extraction and AI availability failures behind false "clean" results.
4. **Clarity and speed for operational triage:** Verifiers work across multiple dense documents per claim; workflows must minimize manual friction (such as raw JSON editing) while keeping cross-document discrepancies and priority order immediately legible.
5. **Honest boundaries in every mode:** Live AI mode, rules-only demo mode, incomplete reviews, and unvalidated synthetic data must always be labeled unmistakably.

## Accessibility & Inclusion

- Target **WCAG 2.1 AA** compliance across the web workspace: full keyboard navigation for forms, tabs, modals, and triage controls; sufficient color contrast for all priority/severity indicators (never relying on color alone to convey risk or status); properly associated form labels and validation messages; and polite/assertive ARIA live regions for async extraction, analysis, and error feedback.
