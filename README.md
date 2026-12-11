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
| Document extraction   | Structured claim fields from text documents and PDFs, with vision OCR for scanned PDFs and images when enabled.          |
| Administrative checks | Cross-document identity, service date, currency, billing total, and line item consistency checks.                        |
| Historical comparison | Duplicate indicators and unusually high amounts compared with claims sharing the same diagnosis, provider, and currency. |
| AI-assisted review    | Diagnosis and procedure findings grounded in claim documents and uploaded guidelines or policies.                        |
| Knowledge base        | Reference indexing with filename and page metadata for retrieval and citation review.                                    |
| Review history        | Saved claim reports, reference snapshots, model details, warnings, and appended reviewer notes.                          |

## Review workflow

1. **Add references.** Upload relevant clinical guidelines or claim policies to **Knowledge base** and select **Index references**.
2. **Create a claim.** Open **Claim review** and choose **New claim**. Upload the documents belonging to one claim.
3. **Extract and check fields.** Select **Extract documents**, then review the structured data. Correct names, dates, diagnosis and procedure fields, amounts, and currency before continuing.
4. **Analyze the claim.** Select **Analyze claim** to run administrative checks, compare claim history, and request reference-grounded AI findings.
5. **Inspect the evidence.** Review the priority, findings, warnings, and quoted sources. Save reviewer notes with the report.

### Supported documents

Sentinel accepts text PDFs, UTF-8 TXT/MD, PNG, and JPG. Scanned documents require an image-capable model and vision OCR enabled.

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

References are split into overlapping chunks and ranked with BM25. Retrieved text retains its filename and page metadata. Model findings must contain verbatim evidence from claim documents and retrieved references; unknown source IDs and unsupported quotations are rejected.

The main analysis mode requires a configured model and relevant references. Provider failures or unverifiable findings return errors rather than saving a rules-only result as completed AI analysis. Sentinel intentionally excludes conversational chat UI features; AI assistance is scoped strictly to structured extraction, OCR, and evidence-backed anomaly review.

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

Open **http://127.0.0.1:3000** and select **Test AI connection** to verify the configured model with an inference request.

Use an image-capable model and set `VISION_ENABLED=true` for scanned PDFs and images. If the provider does not support `response_format=json_object`, set `LLM_JSON_MODE=false`; response schema validation still applies. Apply environment changes with `docker compose up -d`.

### Synthetic examples

Select **New claim > Load synthetic example** to populate a claim with generated documents. For an explicit rules-only demonstration without model access, set `DEMO_MODE=true`. AI findings still require a configured model and relevant references.

Sentinel supports the public [CMS Medicare DE-SynPUF inpatient sample](https://www.cms.gov/data-research/statistics-trends-and-reports/medicare-claims-synthetic-public-use-files/cms-2008-2010-data-entrepreneurs-synthetic-public-use-file-de-synpuf/de10-sample-1). With Python 3.11+ and uv installed, run:

```powershell
uv run --locked python -m scripts.prepare_cms --download --limit 40
uv run --locked python -m scripts.verify_dataset
```

This downloads a checksum-pinned public archive with 66,773 synthetic inpatient rows from 2008–2010 and prepares 160 cases from 40 distinct beneficiaries: baseline, identity mismatch, amount mismatch, and date-order variants. In **New claim**, select **Load prepared dataset**, choose a case, review its fields, and select **Analyze claim**. `DATASET_PATH` selects the prepared file; the default is `data/cms/cases.json` in Compose.

Documents are derived fixtures, not original medical records. USD and ICD-9-CM codes, including leading zeros, are preserved. The amount represents `CLM_PMT_AMT` (claim payment), not billed charges; missing names, procedures, and invoice originals are not invented. Labels describe injected administrative changes, not verified fraud or medical appropriateness. CMS documents the data's intended use and limitations in its [user manual](https://www.cms.gov/research-statistics-data-and-systems/downloadable-public-use-files/synpufs/downloads/synpuf_dug.pdf). The importer records source URLs, checksum, provenance, and patient-disjoint development/test partitions. Downloaded data and reports are excluded from Git.

The Synthea encounter adapter remains available with `uv run --locked python -m scripts.prepare_synthea --download --limit 20`. Set `DATASET_PATH` to its `cases.json` to use that source instead.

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

The prepared dataset is under `data/pdf-medical-reports/v1/`. `text/reports/` contains searchable PDFs; `scan/reports/` contains image-only PDFs without a hidden text layer. Each variant also has a `references/` directory. The 88 PDFs cover 20 authored scenarios: 24 current reports, 16 historical reports, and four references per variant. `manifest.json` maps cases to files, SHA-256 checksums, expected fields, transcripts, and labels. Generated data stays outside Git and is reproducible from the versioned source suite. Existing datasets and evaluation reports are never overwritten; use `--output` to prepare a new directory or report.

| Anomaly family                              | Positive scenarios per PDF variant | Negative controls | Unknown labels |
| ------------------------------------------- | ---------------------------------- | ----------------- | -------------- |
| Duplicate claims or bills                   | 3                                  | 17                | 0              |
| Diagnosis/procedure reference conflicts     | 3                                  | 16                | 1              |
| Data inconsistencies or submission patterns | 7                                  | 13                | 0              |

The benchmark uploads PDF bytes to the production AI-worker routes. References pass through `/internal/knowledge/prepare`; current and historical reports pass through `/internal/extract`; only the resulting model-extracted fields and indexed reference chunks enter `/internal/analyze`. Gold fields, transcripts, and labels are used only for scoring. Historical fields are extracted again, rather than supplied as reviewed JSON. Text and scan results stay separate. Extraction and history failures block analysis and remain in strict per-attempt denominators. OCR quality covers observed report transcripts; token usage retains only the last inference per endpoint and is not total OCR cost.

Vision is enabled only for the benchmark's scan process; the configured model must support image inputs. For scan uploads in the application, set `VISION_ENABLED=true` and restart the AI worker. The existing text/JSON benchmark remains available for component comparisons. The PDF benchmark covers ingestion, OCR, extraction, reference indexing, retrieval, and all three anomaly families through the AI worker; it does not exercise browser or Go/PostgreSQL persistence.

These are explicitly synthetic medical-report layouts using fictional conditions and reference policies from `benchmarks/anomalies-v1.json`. They are functional evaluation fixtures, not original hospital records, expert clinical labels, or verified fraud. Clean raster PDFs do not represent the full range of hospital scan quality. CI tests all 20 scenarios in both variants with a simulated provider and publishes the `pdf-medical-report-fixtures` artifact without consuming model API quota.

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
uv run --locked python -m scripts.benchmark_anomalies --live --suite data/mimic/anomalies.json --split development --input-mode raw --concurrency 2
```

AI worker errors expose a fixed machine-readable `code` alongside the existing review message. Reports retain that code per endpoint request and aggregate `errors_by_code`: schema rejection, date verification, currency verification, provider HTTP failure, timeout, connection failure, or unreadable response. They do not retain upstream response bodies, rejected field values, or input text. These diagnostics identify future failure categories without treating failed extraction as a detected anomaly.

The first raw duplicate-control run with DeepSeek v4.1 Flash completed 16/16 scenarios: eight expected indicators and eight expected nonmatches, with no duplicate false positives or misses under the authored label contract. Extraction matched 189/192 fields (98.44%); detector agreement therefore does not mean perfect extraction. Detection here comes from historical rules after model extraction; the clinical model supplied no findings. The report records revision `cc2d4fc`; this small development suite is not an independent real-claim accuracy estimate.

The first diagnostic run on the six MIMIC development variants completed 6/6 with 96/96 exact field matches. This single-patient development result did not reproduce the three extraction failures in the earlier test-partition baseline. Their original causes remain unconfirmed because the older report retained HTTP status only. The baseline remains unchanged; this diagnostic run is not a replacement test score or evidence of clinical accuracy.

### Real hospital records and official policy scenarios

The open [MIMIC-IV Clinical Database Demo v2.2](https://physionet.org/content/mimic-iv-demo/2.2/) contains deidentified records from 100 real hospital patients, without free-text notes. Sentinel downloads only the required admission, diagnosis, procedure, and terminology tables with pinned SHA-256 checksums. The adapter preserves ICD versions, leading zeros, and shifted source dates. It creates derived structured extracts, not original claim forms or scans. Missing patient names, invoice numbers, financial amounts, and billing providers remain absent; `XXX` denotes no source currency.

```powershell
uv run --locked python -m scripts.prepare_mimic --download --patients 8
uv run --locked python -m scripts.benchmark_anomalies --live --suite data/mimic/anomalies.json --split test --limit 12 --input-mode both --concurrency 2
```

Preparation produces six variants per selected patient: unmodified, matching-document control, replay into fixture history, distinct-history control, participant-ID conflict, and date-order mutation. Only controlled administrative indicators receive labels. Original-record anomaly status and diagnosis/procedure appropriateness remain unknown. History is constructed evaluation context, not observed claim submission history. Patient groups and distinct-history controls remain within their assigned partition. The registration field maps to hospital admission day solely for chronological checks; shifted dates are not calendar dates for policy adjudication.

Contains information from MIMIC-IV Clinical Database Demo v2.2, made available under the [Open Database License v1.0](https://physionet.org/content/mimic-iv-demo/view-license/2.2/). Source: Johnson et al. (2023), PhysioNet, [DOI: 10.13026/dp1f-ex47](https://doi.org/10.13026/dp1f-ex47). Source and derived databases retain ODbL separately from Sentinel's AGPL code. Notices stay with ignored downloaded data; the published adapter provides the derivation method. Credentialed/full MIMIC data is not downloaded by these commands.

For diagnosis/procedure reference conflicts, the separate policy suite uses actual CMS NCD pages and eight authored claim-shaped scenarios:

```powershell
uv run --locked python -m scripts.prepare_policy_claims --download
uv run --locked python -m scripts.benchmark_anomalies --live --suite data/clinical-sources/claim-anomalies.json --input-mode both --concurrency 2
```

These labels mean conflict with the supplied US Medicare policy snapshot, not expert clinical inappropriateness or adjudicated real claims. The model explains explicit policy exclusions as coverage concerns; code dictionaries alone are insufficient to establish a clinical mismatch. This suite is evaluated separately from real MIMIC records, whose clinical labels remain unknown. Neither source supplies verified fraud labels for all three anomaly families.

Use `--format png`, `--format jpeg`, or `--format pdf` with raw mode to test generated document pages through OCR, extraction, and anomaly analysis. Vision is enabled for that benchmark process only. These pages are rendered from source extracts and are not original hospital scans. Reports retain OCR word error rate on observed transcripts plus downstream errors. Endpoint token usage records the last inference per request, so image OCR plus extraction usage is incomplete and must not be interpreted as total cost.

The [CMS CERT public-use dataset](https://data.cms.gov/provider-compliance/fee-for-service-error-rate-improper-payment/medicare-fee-for-service-comprehensive-error-rate-testing) is another relevant real-claim source with independent payment review decisions. Its public fields do not supply complete diagnosis context, patient identity, and original documents for all three checks. Direct catalog/data access returned HTTP 403 during this integration, so CERT records are not ingested or reported as evaluated. Improper-payment decisions must not be relabeled as fraud or diagnosis/procedure mismatch labels.

### Focused diagnosis and procedure benchmark

Sentinel includes a versioned benchmark for model extraction and reference-grounded diagnosis and procedure review. Its 12 authored synthetic cases cover four mismatches, six consistent claims, and two cases with insufficient evidence. Expected labels are kept separate from model inputs.

With a model provider configured and `DEMO_MODE=false`, run:

```powershell
uv run --locked python -m scripts.benchmark_ai --live --repeats 2 --concurrency 2
```

The command consumes provider quota and writes a report to `data/benchmarks/latest.json`. Reports include extraction field accuracy, retrieval recall@5, detection precision/recall/F1, errors, evidence-validation failures, latency, and provider-reported token usage. Each report records the model, code revision, and benchmark checksum. Optional cost estimates use supplied base token rates and do not represent actual subscription charges.

The cases use fictional policies. Results measure performance on these synthetic fixtures; they do not establish clinical correctness, BPJS claim accuracy, or OCR accuracy. Repeated cases help assess variation but are not independent samples. See [Live AI benchmark](CONTRIBUTING.md#live-ai-benchmark) for configuration and interpretation.

### Data anomaly and extraction benchmark

To measure AI extraction and administrative consistency on the CMS-derived test partition, run:

```powershell
uv run --locked python -m scripts.benchmark_dataset --live --limit 8
```

Use `--format png`, `--format jpeg`, or `--format pdf` to also measure OCR on generated raster pages with an image-capable model. This enables vision for that benchmark process only. Reports include exact field matches, administrative rule-set accuracy, errors, OCR word error rate where applicable, latency, and tokens. These tests do not measure clinical/RAG accuracy or performance on original hospital scans. Results are saved to `data/benchmarks/cms-latest.json`; choose a separate `--output` file for each format.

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

The frontend communicates with the Go API. Go manages persistence and calls the Python AI service for processing. Provider credentials remain on the server. Reports retain findings, reference snapshots, model ID, timestamps, and warnings; original uploaded files are not persisted by the application.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code conventions, tests, and pull request guidance. Vulnerability reporting and data-handling boundaries are described in [SECURITY.md](SECURITY.md).

## License

Sentinel's original code and documentation are licensed under **AGPL-3.0-only**. See [LICENSE](LICENSE) for the full terms. Third-party material retains its original licenses and notices.
