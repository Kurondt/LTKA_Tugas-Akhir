<div align="center">

<img src="frontend/public/sentinel.png" width="240" alt="Sentinel logo" />

# Sentinel

**AI-assisted medical claim anomaly detection with traceable evidence.**

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)
[![Checks](https://github.com/Kurondt/LTKA_Tugas-Akhir/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kurondt/LTKA_Tugas-Akhir/actions/workflows/checks.yml)
[![Go](https://img.shields.io/badge/Go-1.26%2B-00ADD8?logo=go&logoColor=white)](backend/go.mod)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](pyproject.toml)

[Features](#features) | [Review workflow](#review-workflow) | [How AI review works](#how-ai-review-works) | [Getting started](#getting-started) | [Evaluation](#evaluation) | [Contributing](CONTRIBUTING.md) | [Security](SECURITY.md)

</div>

Sentinel detects anomalies across medical claim documents and submission history so reviewers can prioritize examination. It extracts claim fields, compares documents and previous submissions, and uses reference-grounded AI to flag diagnosis and procedure inconsistencies. Reports present a review priority, anomaly indicators, and supporting evidence; the final assessment belongs to the reviewer.

The project targets three anomaly families:

| Anomaly family                          | Current detection behavior                                                                                                                                                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate claims or bills               | Compare invoice/provider or participant/date/amount/currency against history. Also flag an identical substantial document transcript with matching participant and service date, without requiring a fabricated amount. Matches may be legitimate resubmissions. |
| Diagnosis and procedure inconsistencies | Use RAG to flag mismatches supported by quotations from both claim documents and relevant references. Missing evidence prevents a supported finding; it does not establish consistency.                                                                          |
| Data or submission-pattern anomalies    | Compare identity, dates, amounts, and currencies across documents; check date order and line item totals; flag amounts above a heuristic threshold relative to comparable history.                                                                               |

OCR and reference retrieval support these checks. The central output is a claim anomaly report with review priority and reasons. An anomaly is not proof of fraud, and the priority score is not a calibrated fraud probability.

Duplicate matching ignores unusable punctuation-only identifiers. Known, conflicting provider or invoice identifiers across the two claims exclude the weaker amount/transcript match, including when another document omits those identifiers. A shared invoice at the same provider can still identify a corrected resubmission. Different invoices can also represent reissued duplicate bills, so this exclusion trades sensitivity for fewer nominal-amount matches; it does not establish that either claim is valid. Fuzzy matching and workflow-based approval of legitimate resubmissions remain unvalidated.

## Features

| Feature               | What it provides                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Document extraction   | Structured claim fields from PDFs, with vision OCR for scanned pages when enabled.                                       |
| Administrative checks | Cross-document identity, service date, currency, billing total, and line item consistency checks.                        |
| Historical comparison | Duplicate indicators and unusually high amounts compared with claims sharing the same diagnosis, provider, and currency. |
| AI-assisted review    | Diagnosis and procedure findings grounded in claim documents and uploaded guidelines or policies.                        |
| Knowledge base        | Reference indexing with filename and page metadata for retrieval and citation review.                                    |
| Review history        | Saved claim reports, reference snapshots, model details, warnings, and appended reviewer notes.                          |

## Review workflow

1. **Add references.** Upload relevant clinical guidelines or claim policies to **Knowledge base** and select **Index references**. **View content** opens the stored PDF and its indexed text. Older text-only references need to be uploaded again to enable PDF preview.
2. **Create a claim.** Open **Claim review** and choose **New claim**. Upload the documents belonging to one claim.
3. **Extract and check fields.** Select **Extract documents**, then review the structured data. Correct names, dates, diagnosis and procedure fields, amounts, and currency before continuing.
4. **Analyze the claim.** Select **Analyze claim** to run administrative checks, compare claim history, and request reference-grounded AI findings.
5. **Inspect the evidence.** Review the priority, findings, warnings, and quoted sources. Save reviewer notes with the report.

Before the first claim, the workspace shows an introduction and an **Upload first claim** button. Saved claims appear in a table in the main workspace, with search, sorting, priority and review-status filters, and numbered pagination. The sidebar contains workspace navigation. Use **Back to claims**, **Claim review**, or the Sentinel logo to return to the claim home. Results open only when you select a claim or finish a new analysis. Review-note drafts are retained while navigating. **Delete claim** removes the selected claim after confirmation. **Delete all claims** requires typing `DELETE` and includes claims outside the current filters and pagination. Deletion also removes attached PDFs and reviewer notes; shared references remain. Existing reports retain their saved evidence snapshots.

When `AUTH_ENABLED=true`, verifiers access their own claims and admins access all claims. The same policy protects PDF previews, reviews, claim chat, and history retrieval. Unowned records from before authentication are admin-only. Each staged upload can be used only by its uploader. Claim PDF endpoints use opaque file IDs and verify the claim/file relationship. Reference PDF endpoints also use opaque IDs; filename-based PDF URLs are rejected. The reference library remains shared between signed-in users. With authentication disabled, the app remains a shared workspace without user isolation.

Action results and validation errors appear as dismissible toasts without moving the page. Success and information toasts close after 5 seconds; errors close after 8 seconds. White toast cards use a colored left border and smooth entrance and exit animations. Timers pause while a toast is hovered or focused. Requests do not show a processing toast. Analysis warnings remain attached to the saved report.

The indexed reference table displays ten files per page and filters across the full collection. Numbered page buttons show the current page; select an ellipsis to enter a whole page number within the displayed range. This display pagination does not restrict RAG retrieval. Admins can use **Delete all** and type `DELETE` in the confirmation dialog to remove all indexed references and their stored PDFs, including files outside the current page or filter. Saved claim reports retain their reference snapshots.

### Supported documents

Sentinel accepts searchable and scanned PDFs for both claims and knowledge-base references. Other upload formats are rejected. Scanned pages require an image-capable model and vision OCR enabled.

| Limit           | Value                      |
| --------------- | -------------------------- |
| Files per claim | 10                         |
| File size       | 10 MB per file             |
| PDF length      | 20 pages per file          |
| Extracted text  | 55,000 characters per file |

Document types are `claim_form`, `receipt`, `medical_summary`, and `other`. Dates use `YYYY-MM-DD`; amounts use numeric values with a three-letter currency code. Source currencies and clinical coding systems are preserved.

## How AI review works

Sentinel combines explicit rules with retrieval-augmented generation (RAG). Rules check administrative consistency and claim history. The model reviews diagnosis and procedure relationships using the current claim and references retrieved from the knowledge base.

```mermaid
flowchart LR
    Documents[Claim documents] --> Extraction[Text extraction or vision OCR]
    Extraction --> Fields[Structured fields and reviewer corrections]
    Fields --> Rules[Administrative and history checks]
    References[Guidelines and policies] --> Retrieval[BM25 reference retrieval]
    Fields --> Retrieval
    Fields --> AI[Model review]
    Retrieval --> AI
    AI --> Validation[Source and quotation validation]
    Rules --> Report[Claim report and reviewer notes]
    Validation --> Report
```

References are split into overlapping chunks at paragraph, sentence, or word boundaries and ranked with BM25. Retrieval balances candidates across clinical documents and limits the model context to eight reference chunks and 12,000 reference characters. Retrieved text retains its filename and page metadata. Model findings must contain verbatim evidence from claim documents and retrieved references; unknown source IDs and unsupported quotations are rejected. Reference IDs are unique and cannot use reserved document IDs. Clinical responses exceeding ten findings, truncated model responses, and claim/reference contexts above 120,000 characters fail explicitly. No source text is silently truncated to fit the budget. These checks validate source quotations, not the medical interpretation of those quotations.

Reports distinguish supported findings, no supported findings, and insufficient evidence for individual clinical documents. Identity, date, duplicate, and billing steps also distinguish unavailable comparisons from checks with no indicators. Missing comparison data does not generate a green checked status; older reports without recorded verification metadata show **Not recorded**. An empty findings list does not establish clinical validity. The main analysis mode requires a configured model and relevant references. Provider failures or unverifiable findings return errors rather than saving a rules-only result as completed AI analysis. Sentinel intentionally excludes conversational chat UI features; AI assistance is scoped strictly to structured extraction, OCR, and evidence-backed anomaly review.

### Review priorities

Findings contribute to a score from 0 to 100. Each unique check contributes once: low severity adds 10, medium adds 20, and high adds 45, with the total capped at 100.

| Score  | Priority |
| ------ | -------- |
| 0-19   | Low      |
| 20-59  | Medium   |
| 60-100 | High     |

**Scores indicate heuristic review priority, not fraud probability.** A zero score does not establish a valid claim. Supporting quotations allow evidence inspection; they do not establish clinical correctness. Reviewers make the final assessment.

## Getting started

With Docker and Compose installed, create the environment file from the repository root:

```powershell
Copy-Item .env.example .env
```

Set an OpenAI-compatible model provider in `.env`:

```dotenv
LLM_API_KEY=your_provider_key
LLM_BASE_URL=https://api.openai.com/v1
LLM_MODEL=your_provider_model_id
VISION_ENABLED=false
LLM_JSON_MODE=true
DEMO_MODE=false
```

Start the application:

```powershell
docker compose up --build
```

Open **http://127.0.0.1:3000**. The sidebar shows AI service availability and configuration status, refreshed every minute while the app is visible and when you return to the window. These checks do not call the model or consume inference quota; model access is checked during extraction and analysis.

Use an image-capable model and set `VISION_ENABLED=true` for scanned PDFs. If the provider does not support `response_format=json_object`, set `LLM_JSON_MODE=false`; response schema validation still applies. Apply environment changes with `docker compose up -d`.

### PDF submission

Upload current claim documents as PDFs and index PDF references in the knowledge base. Original claim PDFs are retained by the default file storage volume; `STORAGE_DRIVER=obs` selects object storage. Reviewer corrections apply to extracted fields; original filenames and source transcripts remain read-only in the editor. There is no CSV importer, prepared-dataset API, manual blank-document creation, or JSON/demo fixture loader in the application. Scanned pages are OCR-processed within their PDF container.

PDF uploads process up to three files concurrently. Scanned pages also use bounded parallel OCR, while the worker caps concurrent model requests at `PROCESSING_CONCURRENCY` across requests. The default is `3`; set it to `1` for providers that require serial requests. Results retain file and page order, and a failed batch cancels remaining asynchronous work. Searchable pages use their embedded text without OCR. Extraction still requires model inference, so provider response time affects latency. Apply configuration changes by recreating the AI service.

### Server deployment

Use `compose.production.yaml` with the base Compose file to publish Sentinel through HTTPS. Set `SITE_ADDRESS` to your public domain or IP and supply `LLM_API_KEY`, `LLM_MODEL`, a unique `POSTGRES_PASSWORD`, `INTERNAL_API_TOKEN`, `BOOTSTRAP_ADMIN_USERNAME`, and a strong `BOOTSTRAP_ADMIN_PASSWORD` in a server-only environment file with mode `0600`.

```sh
docker compose --env-file /path/to/server.env -f compose.yaml -f compose.production.yaml config --quiet
docker compose --env-file /path/to/server.env -f compose.yaml -f compose.production.yaml up --build --detach --wait
```

The production override requires authentication, secure session cookies, and AI inference; it publishes only Caddy on TCP ports 80 and 443. PostgreSQL, the Go API, and the frontend remain on the container network. Keep those two public ports reachable for certificate issuance and HTTP-to-HTTPS redirects. Caddy uses the Let's Encrypt `shortlived` profile, which supports public IP certificates, and renews them automatically. Retain its certificate volumes as well as PostgreSQL and uploaded-PDF volumes. Services restart with Docker after a host reboot; service logs rotate automatically. Do not expose the application directly over HTTP or copy provider keys into frontend assets.

For the included systemd unit, check out the application at `/opt/sentinel/app` and keep the private environment file at `/opt/sentinel/.env`. Build the images first using the command above with that environment path, then install the unit:

```sh
sudo install -m 0644 deploy/sentinel.service /etc/systemd/system/sentinel.service
sudo systemctl daemon-reload
sudo systemctl enable --now sentinel.service
sudo systemctl status sentinel.service
```

The repository contains configuration templates only. Keep real API keys, passwords, SSH keys, certificate private keys, database volumes, and login files outside Git. Environment variants and private-key files are ignored; `.env.example` remains a public template.

## Evaluation

The primary evaluation target is anomaly detection on claims and their submission history. Track each of the three anomaly families separately; biomedical question-answering accuracy and OCR transcription quality are supporting measurements.

| Target                                  | Existing validation                                                                                                             | Remaining evidence gap                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Duplicate claims or bills               | Historical-match fixtures plus controlled replay/distinct-history tests derived from real MIMIC records; supporting rule tests. | No independent claim-level duplicate benchmark yet measures precision and recall on real resubmissions and unrelated claims.                           |
| Diagnosis and procedure inconsistencies | Fictional regression fixtures and separate claim-shaped conflict scenarios against official CMS NCD pages.                      | No independent expert-labeled claim mismatch evaluation yet; real MIMIC code pairs and biomedical QA labels do not fill this gap.                      |
| Data and submission-pattern anomalies   | Controlled MIMIC identity/date changes, CMS-derived administrative fixtures, and rule tests for billing/history outliers.       | Original hospital scans and representative natural historical anomalies remain unvalidated. Mutations describe controlled changes, not verified fraud. |

Measure precision, recall, F1, and false positives for each anomaly family. Report extraction failures, unavailable checks, and rejected model evidence separately. An extraction error that blocks a claim is not a successfully detected anomaly. Correctly transcribed text or an answered reference question is not evidence that the claim detector works. See [CONTRIBUTING.md](CONTRIBUTING.md#claim-anomaly-evaluation) for the claim-level evaluation contract.

### PDF medical report evaluation

Prepare medical reports, historical reports, and reference policies as actual PDF files:

```powershell
uv run --locked python -m scripts.prepare_pdf_cases
uv run --locked python -m scripts.benchmark_pdf --live --variant both --concurrency 2
```

The prepared dataset is under `data/pdf-medical-reports/v2/`. `text/reports/` contains searchable PDFs; `scan/reports/` contains image-only PDFs without a hidden text layer. Each variant also has a `references/` directory. The 88 PDFs cover 20 authored scenarios: 24 current reports, 16 historical reports, and four references per variant. `manifest.json` maps cases to files, SHA-256 checksums, expected fields, transcripts, and labels. Generated data stays outside Git and is reproducible from the versioned source suite. Existing datasets and evaluation reports are never overwritten; use `--output` to prepare a new directory or report.

Version 2 uses a medical document layout with facility letterhead, patient identification, encounter details, clinical summary, billing fields, and page numbering. Medical reports and billing statements have distinct titles. PDF pages use ordinary record presentation without mock-data banners; synthetic provenance remains explicit in the manifest and source suite. No clinician signature, vital signs, or absent source fields are fabricated. The authored source is [`benchmarks/medical-reports-v2.json`](benchmarks/medical-reports-v2.json); earlier version 1 datasets remain readable. Identities and clinical vocabulary differ from version 1, so its model accuracy results do not apply to version 2. The coverage policies are evaluation criteria, not validated medical standards or expert labels.

The expanded development suite in [`benchmarks/medical-reports-v3.json`](benchmarks/medical-reports-v3.json) adds 32 cases: 20 transformed scenarios and 12 new scenarios covering complete three-document bundles, combined anomalies, currency conflicts, invoice formatting, document replay without billing amounts, and exact outlier thresholds. It produces 152 PDFs: 43 current reports, 29 historical reports, and four references in each of the two PDF variants. Labels are fixed before inference; two clinical cases remain explicitly unlabeled because their reference does not establish a determination. Template variants are correlated regression cases, not an independent clinical test set.

```powershell
uv run --locked python -m scripts.prepare_pdf_cases --suite benchmarks/medical-reports-v3.json --output data/pdf-medical-reports/v3
uv run --locked python -m scripts.benchmark_pdf --live --dataset data/pdf-medical-reports/v3/manifest.json --variant both --concurrency 2
```

The [15 December 2026 live evaluation](benchmarks/pdf-medical-reports-v3-results-20261215.md) records 62 completed attempts out of 64, with two model/provider errors retained in the results. It reports per-family detection, false positives, extraction, retrieval, and failed attempts separately.

For manual upload checks, index the four files in `text/references/`, then use `text/reports/report-018.pdf` for a diagnosis/procedure coverage conflict, or upload `report-022.pdf` and `report-023.pdf` together for an identity conflict. Submit `report-005.pdf` twice as separate claims to exercise duplicate history. Equivalent image-only files are under `scan/`. Existing application history can introduce additional findings.

The renderer uses [ReportLab tables and flowables](https://docs.reportlab.com/reportlab/userguide/ch7_tables/). [WeasyPrint](https://doc.courtbouillon.org/weasyprint/stable/first_steps.html) is an alternative for HTML/CSS templates; [OpenEMR](https://community.open-emr.org/t/how-to-print-clinical-notes/23155) can print encounter notes from an EHR workflow. Neither is required by Sentinel. Public template structure can be studied through the [Royal Children's Hospital medical report format](https://www.rch.org.au/uploadedFiles/Main/Content/vfpms/medical-report-format.pdf); no institution's branding, signature, or report content is copied.

For broader document variation, the [John Snow Labs PDF de-identification dataset](https://github.com/JohnSnowLabs/pdf-deid-dataset) provides generated medical-style PDFs with different layouts and noise levels; its PHI labels are not labels for Sentinel's three anomaly families. It is a candidate source, not bundled or evaluated here. For real records, [MIMIC-IV-Note](https://physionet.org/content/mimic-iv-note/2.2/) provides deidentified clinical text with credentialed access, required training, and a data use agreement, rather than original hospital PDFs. The open [MIMIC-IV demo](https://physionet.org/content/mimic-iv-demo/2.2/) contains 100 patients and excludes free-text notes. Converting those tables into PDFs would create derived documents, not original scans.

| Anomaly family                              | Positive scenarios per PDF variant | Negative controls | Unknown labels |
| ------------------------------------------- | ---------------------------------- | ----------------- | -------------- |
| Duplicate claims or bills                   | 3                                  | 17                | 0              |
| Diagnosis/procedure reference conflicts     | 3                                  | 16                | 1              |
| Data inconsistencies or submission patterns | 7                                  | 13                | 0              |

The benchmark uploads PDF bytes to the production AI-worker routes. References pass through `/internal/knowledge/prepare`; current and historical reports pass through `/internal/extract`; only the resulting model-extracted fields and indexed reference chunks enter `/internal/analyze`. Gold fields, transcripts, and labels are used only for scoring. Historical fields are extracted again, rather than supplied as reviewed JSON. Text and scan results stay separate. Extraction and history failures block analysis and remain in strict per-attempt denominators. OCR quality covers observed report transcripts; token usage retains only the last inference per endpoint and is not total OCR cost.

Vision is enabled only for the benchmark's scan process; the configured model must support image inputs. For scan uploads in the application, set `VISION_ENABLED=true` and restart the AI worker. The existing text/JSON benchmark remains available for component comparisons. The PDF benchmark covers ingestion, OCR, extraction, reference indexing, retrieval, and all three anomaly families through the AI worker; it does not exercise browser or Go/PostgreSQL persistence.

These are synthetic medical-report layouts with authored coverage policies from `benchmarks/medical-reports-v2.json`. They are functional evaluation fixtures, not original hospital records, expert clinical labels, or verified fraud. Clean raster PDFs do not represent the full range of hospital scan quality. CI tests all 20 scenarios in both variants with a simulated provider and publishes the `pdf-medical-report-fixtures` artifact without consuming model API quota.

The December 12, 2026 live run with DeepSeek V4.1 Flash completed 20/20 searchable-PDF cases and 19/20 scan cases. Detection agreed with all known labels on completed cases. The scan case combining all three families failed during model analysis with `model_http_error`; it remains an unsuccessful attempt and was not retried or removed. Strict positive detection counts were:

| PDF input  | Duplicate | Diagnosis/procedure | Data anomalies |
| ---------- | --------- | ------------------- | -------------- |
| Searchable | 3/3       | 3/3                 | 7/7            |
| Scan       | 2/3       | 2/3                 | 6/7            |

Each variant matched 287/288 current extraction fields and 192/192 historical fields. The current-field mismatch was a patient name in the name-normalization control; reviewer field verification remains necessary. The report is `data/benchmarks/pdf-medical-reports-v2-rag-20261212.json`. These are development-fixture results, not estimates of accuracy on real medical records.

### Unified claim anomaly benchmark

The versioned `benchmarks/anomalies-v1.json` suite contains 20 authored synthetic scenarios and 24 current documents. Each case includes references, prior structured claims where needed, and separate expected labels for all three anomaly families. One case combines all three; another leaves clinical appropriateness unknown. Labels identify review indicators, including potential legitimate resubmissions, rather than fraudulent intent.

```powershell
uv run --locked python -m scripts.benchmark_anomalies --live --input-mode both --concurrency 2
```

This consumes provider quota and calls the production AI worker routes. `reviewed` sends structured fields to `/internal/analyze`; `raw` uploads source text or generated document pages to `/internal/extract` before analysis. Both supply prior claims as reviewed structured history. The modes share cases and are reported separately. Text is the default; raster formats additionally exercise OCR. This benchmark does not exercise Go/PostgreSQL persistence or the browser interface.

Reports distinguish rule, model, and combined findings, with per-family confusion matrices, precision/recall/F1, false positives, strict per-attempt results, extraction matches, errors by phase, priority scores, latency, and observed token usage. A date extraction rejection stays an error. Unknown labels are excluded from binary scoring; an unmodified real record is not assumed anomaly-free. The default output uses a timestamp under `data/benchmarks/`; `--output` selects another new file, and existing reports cannot be overwritten. These are small functional evaluations, not independent clinical validation. CI tests the benchmark with a simulated provider and never consumes API quota.

### Duplicate controls and extraction diagnostics

The separate `benchmarks/duplicate-controls-v1.json` suite contains 16 authored development scenarios: eight historical-match indicators and eight nonmatching controls. It covers different providers/invoices despite equal amounts, missing identifiers, different dates/currencies, normalized identifiers, replayed text, and legitimate resubmissions. Its labels concern review indicators; legitimate resubmissions are not fraud-positive labels. Clinical and data-family labels are unknown and excluded from scoring.

```powershell
uv run --locked python -m scripts.benchmark_anomalies --live --suite benchmarks/duplicate-controls-v1.json --input-mode raw --concurrency 2
```

AI worker errors expose a fixed machine-readable `code` alongside the existing review message. Reports retain that code per endpoint request and aggregate `errors_by_code`: schema rejection, date verification, currency verification, provider HTTP failure, timeout, connection failure, or unreadable response. They do not retain upstream response bodies, rejected field values, or input text. These diagnostics identify future failure categories without treating failed extraction as a detected anomaly.

The first raw duplicate-control run with DeepSeek v4.1 Flash completed 16/16 scenarios: eight expected indicators and eight expected nonmatches, with no duplicate false positives or misses under the authored label contract. Extraction matched 189/192 fields (98.44%); detector agreement therefore does not mean perfect extraction. Detection here comes from historical rules after model extraction; the clinical model supplied no findings. The report records revision `cc2d4fc`; this small development suite is not an independent real-claim accuracy estimate.

The first diagnostic run on the six MIMIC development variants completed 6/6 with 96/96 exact field matches. This single-patient development result did not reproduce the three extraction failures in the earlier test-partition baseline. Their original causes remain unconfirmed because the older report retained HTTP status only. The baseline remains unchanged; this diagnostic run is not a replacement test score or evidence of clinical accuracy.

### Official policy scenarios

`uv run --locked python -m scripts.prepare_policy_claims --download` prepares separate claim-shaped scenarios against official CMS National Coverage Determination PDF snapshots. These are authored coverage conflicts, not expert clinical or fraud labels. Use the PDF benchmark for the complete current-document, historical-document, and reference-upload pipeline.

### Focused diagnosis and procedure benchmark

Sentinel includes a versioned benchmark for model extraction and reference-grounded diagnosis and procedure review. Its 12 authored synthetic cases cover four mismatches, six consistent claims, and two cases with insufficient evidence. Expected labels are kept separate from model inputs.

With a model provider configured and `DEMO_MODE=false`, run:

```powershell
uv run --locked python -m scripts.benchmark_ai --live --repeats 2 --concurrency 2
```

The command consumes provider quota and writes a report to `data/benchmarks/latest.json`. Reports include extraction field accuracy, retrieval recall@5, detection precision/recall/F1, errors, evidence-validation failures, latency, and provider-reported token usage. Each report records the model, code revision, and benchmark checksum. Optional cost estimates use supplied base token rates and do not represent actual subscription charges.

The cases use fictional policies. Results measure performance on these synthetic fixtures; they do not establish clinical correctness, BPJS claim accuracy, or OCR accuracy. Repeated cases help assess variation but are not independent samples. See [Live AI benchmark](CONTRIBUTING.md#live-ai-benchmark) for configuration and interpretation.

### Supporting evidence-reading and OCR benchmarks

Sentinel also evaluates its internal evidence-reading and BM25 retrieval pipeline against external benchmarks. These tests diagnose supporting components and do not substitute for the three claim-anomaly evaluations above:

| Source                                                                                                                             | Labels and scope                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [PubMedQA PQA-L](https://pubmedqa.github.io/)                                                                                      | 1,000 expert-annotated biomedical questions; the official 500-item test set is preserved. Tests yes/no/maybe answers against abstracts, with conclusions and gold answers excluded from model input. |
| [CMS National Coverage Determinations](https://www.cms.gov/regulations-and-guidance/guidance/manuals/downloads/ncd103c1_part1.pdf) | Official US Medicare policy snapshot with 12 developer-authored policy-reading questions. These are not independently expert-labeled claims.                                                         |
| [ClinOCR-Bench](https://github.com/ClinOCR-Bench/ClinOCR-Bench)                                                                    | 328 evaluation images with author-reported human-audited transcripts across six scan-artifact subsets. Documents are synthetic, realistic-looking forms rather than original hospital records.       |

Prepare and run a sample with the configured model:

```powershell
uv run --locked python -m scripts.prepare_evidence pubmedqa --download
uv run --locked python -m scripts.benchmark_evidence pubmedqa --live --limit 30
uv run --locked python -m scripts.prepare_evidence cms --download
uv run --locked python -m scripts.benchmark_evidence cms --live --limit 12
uv run --locked python -m scripts.benchmark_clinocr --download --live --limit 12
```

Evidence evaluation exercises the internal evidence-reading route and BM25 retrieval pipeline used for RAG grounding. `--mode gold-only` provides a comparison with the source collection restricted to the expected abstract or policy pages. Reports separate answer accuracy, macro F1, retrieval, citations, failures, and latency; citation membership checks do not establish semantic entailment. OCR reports strict word error rates by artifact and lexical numeric-token recall. These public benchmarks do not establish clinical safety or individual claim eligibility. Dataset and code hashes, source versions, and evaluation partitions are retained in reports. See [CONTRIBUTING.md](CONTRIBUTING.md#external-evidence-and-ocr-evaluation) for interpretation.

The CMS preparation command also exports nine source pages to `data/clinical-sources/reference-pages/`. Upload relevant files through **Knowledge base** to use those official policy excerpts in the app. Each file identifies its original PDF page, URL, snapshot, and checksum. This is a US Medicare snapshot, not an automatically updated policy feed or an Indonesian claims policy; historical claims require the policy version effective on their service date.

Extraction verifies explicit English `Service date` and `Registration date` labels containing ISO dates, and `Currency` labels containing a single three-letter code. Missing, conflicting, or altered extracted dates and changed/conflicting currencies raise reviewable extraction errors. In particular, a model-altered currency is blocked before it can create a false cross-document currency finding. These checks do not repair model outputs, infer ambiguous narrative values, or guarantee OCR correctness. CMS extraction reports distinguish populated fields from empty fields and include failed/unattempted fields in accuracy denominators.

## Architecture

| Component            | Responsibility                                                                    |
| -------------------- | --------------------------------------------------------------------------------- |
| React + TypeScript 7 | Claim editor, review reports, and knowledge base.                                 |
| Go + GORM            | Application HTTP API, claim history, reference persistence, and reviewer notes.   |
| Python + FastAPI     | Model API integration, extraction, OCR, BM25 retrieval, and rule evaluation.      |
| PostgreSQL           | Claims, extracted text, structured reports, reference chunks, and review records. |

The frontend communicates with the Go API. Go manages persistence and calls the Python AI service for processing. Provider credentials remain on the server. Reports retain findings, reference snapshots, model ID, timestamps, and warnings. Original claim PDFs are retained in the default file storage volume or configured object storage and can be previewed alongside the report.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code conventions, tests, and pull request guidance. Vulnerability reporting and data-handling boundaries are described in [SECURITY.md](SECURITY.md).

## License

Sentinel's original code and documentation are licensed under **AGPL-3.0-only**. See [LICENSE](LICENSE) for the full terms. Third-party material retains its original licenses and notices.
