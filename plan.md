# Project Plan: Sentinel — AI Medical Claim Anomaly Detection on Huawei Cloud

This plan maps the **Persiapan Tugas Akhir · Tahap 1** proposal (_Sistem Deteksi Anomali dan Indikasi Fraud pada Dokumen Klaim Medis Berbasis AI di Huawei Cloud_) against what has already been implemented in this repository.

## Project Context

- **Course:** Layanan Tersambung dan Komputasi Awan (LTKA)
- **Target Cloud Platform:** Huawei Cloud
- **Team:**
  - Muhammad Aditya Rahmadeni (13523028)
  - Muhammad Jibril Ibrahim (13523085)
  - Nayaka Ghana Subrata (13523090)
- **Core Principle:** **Anomali ≠ Fraud.** Sentinel is a decision-support tool that extracts structured fields and highlights risk indicators with traceable evidence; final verification decisions always remain with human verifiers.

---

## 1. Current Baseline vs. Proposal Objectives

The repository already provides a working, well-tested local full-stack prototype (**Sentinel**) consisting of a React/TypeScript 7 frontend, a Go/GORM HTTP API, a Python/FastAPI stateless AI worker, PostgreSQL persistence, CI/security workflows, and multiple evaluation harnesses.

| Proposal Requirement                        | Current Status in Repository                                                                                                                                                                                                                                                                              | Remaining Gaps                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Obj 1 — Ekstraksi (OCR & Structured)**    | **Partial (~75%):** Text PDF/TXT/MD parsing ([`documents.py`](ai_service/documents.py)), Vision-LLM OCR for PNG/JPG/scanned PDFs ([`provider.py`](ai_service/provider.py)), date/currency evidence guards ([`extraction.py`](ai_service/extraction.py)), machine-readable error codes.                    | No Huawei Cloud OCR integration; explicit date/currency evidence guards only recognize English labels (not Indonesian labels such as `Tanggal Layanan` or `Mata Uang`); incomplete cumulative token accounting across OCR + extraction calls; original uploaded files are not persisted.                                                               |
| **Obj 2 — Pencocokan (Cross-Doc & RAG)**    | **Partial (~80%):** Cross-document rules for identity, name, service date, total amount, currency, and line-item totals ([`rules.py`](ai_service/rules.py)); BM25 retrieval + verbatim-quote-validated clinical RAG ([`retrieval.py`](ai_service/retrieval.py), [`provider.py`](ai_service/provider.py)). | Exact normalized matching only (does not distinguish minor name spelling typos from unrelated names); lexical-only BM25 struggles with ICD/Indonesian clinical synonyms; Go loads all claims and all reference chunks into memory on every analysis ([`server.go`](backend/internal/api/server.go)).                                                   |
| **Obj 3 — Deteksi (Duplicates & Patterns)** | **Partial (~75%):** Historical duplicate matching (invoice + provider, participant + date + amount + currency, ≥80-char transcript replay with conflicting-key exclusions), chronological `date_order`, and `amount_outlier` (> 3× median of ≥ 5 peers) in [`rules.py`](ai_service/rules.py).             | No workflow distinction for previously approved legitimate resubmissions; no database-side candidate pre-filtering for historical scale; no Indonesian/BPJS-style multi-document synthetic suite covering all three anomaly families end-to-end.                                                                                                       |
| **Obj 4 — Penyajian (Score & Verifier UX)** | **Partial (~65%):** Heuristic 0–100 `risk_score`, priority tiers (`low`/`medium`/`high`), verbatim evidence quotes, `Anomali ≠ Fraud` disclaimers, reviewer notes (`needs_review`/`reviewed`), and Reference assistant ([`App.tsx`](frontend/src/App.tsx)).                                               | Verifiers must edit a raw JSON `<textarea>` to correct extracted fields ([`App.tsx`](frontend/src/App.tsx)); `GET /api/claims` only sorts by `created_at DESC` with no priority sorting, status/category filters, or pagination ([`server.go`](backend/internal/api/server.go)); no original document viewer; no reference delete/management endpoint. |
| **Huawei Cloud Deployment (LTKA Core)**     | **Not Started (0%):** Local Docker Compose only ([`compose.yaml`](compose.yaml)), bound to `127.0.0.1`, no authentication or audit identity ([`SECURITY.md`](SECURITY.md)), no cloud object storage, no cloud observability.                                                                              | Full Huawei Cloud architecture and deployment (VPC, ELB, CCE or ECS, SWR, RDS for PostgreSQL, OBS, Huawei Cloud OCR / ModelArts, Cloud Eye / LTS), Infrastructure as Code, HTTPS + verifier authentication, and cloud load/reliability testing.                                                                                                        |

---

## 2. Target Architecture on Huawei Cloud

```mermaid
flowchart LR
    User["Verifikator (Browser)"] -->|HTTPS| ELB["Huawei Cloud ELB + TLS"]
    ELB --> FE["Frontend (Nginx / React) on CCE or ECS"]
    FE -->|/api| API["Go API Service (Auth + Persistence)"]
    API -->|Private VPC| RDS["Huawei Cloud RDS for PostgreSQL"]
    API -->|Encrypted Uploads| OBS["Huawei Cloud OBS (Claim Scans & References)"]
    API -->|Internal Token| AI["Python FastAPI AI Worker"]
    AI -->|OCR Provider| HOCR["Huawei Cloud OCR / Vision VLM"]
    AI -->|LLM Inference| LLM["ModelArts MaaS / OpenAI-Compatible Provider"]
    FE -.-> ObsLog["Cloud Eye + LTS (Metrics & Logs)"]
    API -.-> ObsLog
    AI -.-> ObsLog
```

---

## 3. Phased Implementation Plan

### Phase 1 — Verifier Workflow, Prioritization & UX Hardening

_Goal: Close the product and usability gaps for Slide 2 (Alur Verifikasi) and Objective 4 (Penyajian & Prioritas Pemeriksaan)._

1. **Prioritized Triage Queue (Backend + Frontend)**
   - Extend `GET /api/claims` in [`backend/internal/api/server.go`](backend/internal/api/server.go) to support sorting (`priority_desc`, `score_desc`, `created_desc`), filtering (`priority`, `review_status`, `search`), and pagination (`limit`, `offset`).
   - Add triage controls (priority sort, filter chips for `unreviewed` / `needs_review` / `reviewed`, search bar, and review-status indicators) in [`frontend/src/App.tsx`](frontend/src/App.tsx).
2. **Structured Field Editor (Replace Raw JSON Editing)**
   - Replace the raw JSON `<textarea>` in [`frontend/src/App.tsx`](frontend/src/App.tsx) with a per-document structured form editor covering `document_type`, `patient_name`, `participant_id`, `invoice_number`, `provider`, `service_date`, `registration_date`, `diagnosis`, `procedure`, `total_amount`, `currency`, `item_amounts`, and collapsible raw text inspection.
   - Retain raw JSON behind an optional **Advanced JSON** toggle for debugging and benchmark fixture testing.
3. **Knowledge Base & Resubmission Lifecycle**
   - Add `DELETE /api/knowledge/{filename}` so verifiers can remove or replace outdated clinical guidelines and policies.
   - Surface reviewer decision status on claim list rows and allow marking a flagged duplicate as an acknowledged legitimate resubmission with justification notes.
4. **Verification**
   - Add Go unit/PostgreSQL tests in [`backend/internal/api/server_test.go`](backend/internal/api/server_test.go) and Vitest/RTL tests in [`frontend/src/App.test.tsx`](frontend/src/App.test.tsx).
   - Run `uv run python -m scripts.quality`.

---

### Phase 2 — Detection Quality, Scalability & Indonesian Claim Support

_Goal: Strengthen Objectives 1, 2, and 3 and remove scaling bottlenecks before cloud deployment._

1. **Database-Side Candidate Filtering & Retrieval Scaling**
   - Refactor [`backend/internal/api/server.go`](backend/internal/api/server.go) and [`backend/internal/api/models.go`](backend/internal/api/models.go) to index key lookup fields (`participant_id`, `invoice_number`, `provider`, `diagnosis`) in PostgreSQL so Go sends only candidate historical claims to `/internal/analyze`, instead of serializing the entire `claims` table per request.
   - Move initial reference pre-filtering into PostgreSQL (`tsvector` full-text search or `pgvector` hybrid retrieval) so large guideline libraries do not require transferring every chunk over HTTP on each request.
2. **Detection Refinements (Aligned with Slide 3 Patterns)**
   - **Fuzzy name similarity indicator:** In [`ai_service/rules.py`](ai_service/rules.py), compute normalized similarity for `inconsistent_patient_name` to help verifiers distinguish minor spelling typos (e.g., `Ahmad Fauzi` vs. `Achmad Fauzi`) from completely different identities without auto-dismissing anomalies.
   - **Bilingual extraction guards:** Extend [`ai_service/extraction.py`](ai_service/extraction.py) and [`ai_service/documents.py`](ai_service/documents.py) to support explicit Indonesian field labels (`Tanggal Layanan`, `Tanggal Pendaftaran`, `Mata Uang`) alongside English labels.
   - **Cumulative OCR + extraction token accounting:** Track total token usage across multi-page OCR and extraction calls in [`ai_service/provider.py`](ai_service/provider.py) and report per-page OCR warnings cleanly.
3. **Pluggable OCR Provider Interface**
   - Introduce an `OCRProvider` abstraction in [`ai_service/documents.py`](ai_service/documents.py) / [`ai_service/provider.py`](ai_service/provider.py) supporting both existing Vision-LLM OCR and **Huawei Cloud OCR** (General Text / Smart Document Parsing) controlled via environment configuration (`OCR_PROVIDER=vision_llm|huawei_ocr`).
4. **Verification**
   - Expand [`tests/test_rules.py`](tests/test_rules.py), [`tests/test_extraction_evidence.py`](tests/test_extraction_evidence.py), and [`tests/test_api.py`](tests/test_api.py); maintain ≥ 90% Python coverage.

---

### Phase 3 — Security, Verifier Auth & Cloud Object Storage (OBS)

_Goal: Address the production security boundaries documented in [`SECURITY.md`](SECURITY.md)._

1. **Verifier Authentication & Audit Trail**
   - Add verifier authentication (JWT/session cookies or OIDC gateway integration) in the Go API to protect all `/api/*` endpoints except `/api/health`.
   - Store `reviewer_id` and `reviewer_name` on `Review` records in [`backend/internal/api/models.go`](backend/internal/api/models.go) and enforce role-based access (`verifier` vs. `admin` for knowledge base management).
2. **Internal Service Protection & Ingress Hardening**
   - Enforce a shared-secret header (`X-Internal-Token`) between the Go API ([`backend/internal/api/worker.go`](backend/internal/api/worker.go)) and the Python AI worker ([`ai_service/main.py`](ai_service/main.py)).
   - Configure rate limiting, strict CORS, and security headers in [`frontend/nginx.conf`](frontend/nginx.conf).
3. **Huawei Cloud OBS Document Storage**
   - Add a `Storage` interface in Go with `noop/local` (default for local dev/CI) and **Huawei Cloud OBS** (S3-compatible) implementations so original uploaded claim scans/PDFs are stored encrypted in a private OBS bucket and viewable inside the Claim Results screen via authenticated backend download/preview endpoints.

---

### Phase 4 — Huawei Cloud Deployment, IaC & Observability (LTKA Cloud Deliverable)

_Goal: Deploy Sentinel live on Huawei Cloud with reproducible infrastructure and cloud-native monitoring._

1. **Container Registry & Delivery Pipeline**
   - Build and publish `frontend`, `backend`, and `ai_service` container images to **Huawei Cloud SWR** via a GitHub Actions release/deploy workflow.
2. **Infrastructure as Code (`infra/`)**
   - Provision **VPC** with public subnet (ELB) and private subnets (application workloads and database), with Security Groups restricting public access to HTTPS (443) only.
   - Provision **Huawei Cloud RDS for PostgreSQL** (TLS enabled, automated backups) and a private **OBS** bucket (server-side encryption enabled).
   - Deploy application workloads on **Huawei Cloud CCE** (Kubernetes manifests with readiness/liveness probes and HPA) or **ECS + Docker Compose** behind **ELB with HTTPS**.
   - Inject runtime secrets securely (Kubernetes Secrets / Huawei Cloud DEW) with zero credentials committed to Git.
3. **Observability & Cloud Operations**
   - Emit structured JSON logs from Go and Python (excluding PII, raw document text, and credentials) to **Huawei Cloud LTS** (Log Tank Service).
   - Monitor request latency, 5xx rates, AI worker timeouts, and RDS CPU/storage in **Huawei Cloud Eye** with alerting rules.

---

### Phase 5 — End-to-End Evaluation, Load Testing & Tugas Akhir Deliverables

_Goal: Produce rigorous empirical evidence and final LTKA deliverables._

1. **End-to-End Anomaly & OCR Evaluation**
   - Build an Indonesian synthetic multi-document claim evaluation suite (Formulir, Kuitansi, Resume Medis rendered as scanned PNG/PDF + Indonesian clinical/policy excerpts) covering all three anomaly families and negative controls.
   - Run and record live evaluations across:
     - `benchmarks/anomalies-v1.json` (`reviewed` and `raw`, text and raster OCR)
     - `benchmarks/duplicate-controls-v1.json`
     - `data/mimic/anomalies.json` and `data/clinical-sources/claim-anomalies.json`
     - `scripts.benchmark_clinocr` (comparing Vision-LLM OCR vs. Huawei Cloud OCR if both are configured)
   - Report per-family Precision, Recall, F1, false positives, extraction error codes, OCR WER, latency, and token/service cost separately while preserving the `Anomali ≠ Fraud` framing and evidence limitations.
2. **Cloud Performance, Reliability & Cost Analysis**
   - Run load/concurrency tests against the live Huawei Cloud deployment (concurrent uploads, triage queue queries, and graceful degradation when the AI provider is slow or unavailable).
   - Document estimated monthly Huawei Cloud costs and scaling behavior.
3. **Final Report & Demo Package**
   - Compile architecture diagrams, API/schema documentation, evaluation results, and an end-to-end demo scenario (upload multi-document claim → OCR & field correction → anomaly report with verbatim citations → verifier decision & note → reference assistant follow-up).

---

## 4. Suggested Task Division (3 Members)

| Track                          | Primary Ownership                                                                                                      | Target Phases                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| **Cloud, Security & Backend**  | Go API, PostgreSQL indexing, Auth & audit trail, OBS storage, Huawei Cloud VPC/RDS/CCE-or-ECS/ELB/SWR/LTS/Cloud Eye    | Phases 1 (API), 2 (DB), 3, 4  |
| **AI, OCR & Evaluation**       | Huawei Cloud OCR adapter, bilingual extraction guards, fuzzy rules, retrieval improvements, live benchmarks & metrics  | Phases 2 (AI/OCR), 5 (Eval)   |
| **Frontend, UX & Integration** | Structured field editor, prioritized triage queue, document preview, knowledge base UI, auth UI, demo & report visuals | Phases 1 (UI), 3 (Auth UI), 5 |

---

## 5. Open Decisions Before Starting Phase 1

1. **Huawei Cloud compute target:** Use **CCE (Kubernetes) + RDS + OBS + ELB**, or a leaner **ECS (Docker Compose) + RDS + OBS + ELB** footprint depending on cloud credit/quota limits?
2. **OCR & LLM providers on Huawei Cloud:** Integrate **Huawei Cloud OCR** alongside Vision-LLM OCR for comparison, or use only one? Will LLM inference run on **Huawei Cloud ModelArts / MaaS** or an external OpenAI-compatible API?
3. **UI & documentation language:** Keep the UI in English (per [`CONTRIBUTING.md`](CONTRIBUTING.md)) while adding Indonesian claim-label extraction and Indonesian synthetic demo cases, or add Bahasa Indonesia UI localization (i18n)?
4. **Authentication approach:** Implement self-contained verifier login + JWT/session auth directly in the Go API, or delegate authentication to an external gateway/IAM layer?
