<div align="center">

<img src="frontend/public/sentinel.png" width="240" alt="Sentinel logo" />

# Sentinel

**AI-assisted medical claim review with traceable evidence.**

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE)
[![Checks](https://github.com/Kurondt/LTKA_Tugas-Akhir/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/Kurondt/LTKA_Tugas-Akhir/actions/workflows/checks.yml)
[![Go](https://img.shields.io/badge/Go-1.26%2B-00ADD8?logo=go&logoColor=white)](backend/go.mod)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](pyproject.toml)

[Features](#features) | [Review workflow](#review-workflow) | [How AI review works](#how-ai-review-works) | [Getting started](#getting-started) | [Evaluation](#evaluation) | [Contributing](CONTRIBUTING.md) | [Security](SECURITY.md)

</div>

Sentinel helps reviewers examine medical claims by bringing document extraction, administrative checks, reference-grounded AI analysis, and reviewer notes into one workspace. It highlights inconsistencies and connects findings to supporting document text so reviewers can inspect the evidence before making a decision.

## Features

| Feature               | What it provides                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Document extraction   | Structured claim fields from text documents and PDFs, with vision OCR for scanned PDFs and images when enabled.          |
| Administrative checks | Cross-document identity, service date, currency, billing total, and line item consistency checks.                        |
| Historical comparison | Duplicate indicators and unusually high amounts compared with claims sharing the same diagnosis, provider, and currency. |
| AI-assisted review    | Diagnosis and procedure findings grounded in claim documents and uploaded guidelines or policies.                        |
| Knowledge base        | Reference indexing with filename and page metadata for retrieval and citation review.                                    |
| Reference assistant   | Questions answered using selected claim documents and indexed references, with supporting quotations.                    |
| Review history        | Saved claim reports, reference snapshots, model details, warnings, and appended reviewer notes.                          |

## Review workflow

1. **Add references.** Upload relevant clinical guidelines or claim policies to **Knowledge base** and select **Index references**.
2. **Create a claim.** Open **Claim review** and choose **New claim**. Upload the documents belonging to one claim.
3. **Extract and check fields.** Select **Extract documents**, then review the structured data. Correct names, dates, diagnosis and procedure fields, amounts, and currency before continuing.
4. **Analyze the claim.** Select **Analyze claim** to run administrative checks, compare claim history, and request reference-grounded AI findings.
5. **Inspect the evidence.** Review the priority, findings, warnings, and quoted sources. Save reviewer notes with the report.
6. **Ask follow-up questions.** Use **Reference assistant** to explore the selected claim and supporting references.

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

The main analysis mode requires a configured model and relevant references. Provider failures or unverifiable findings return errors rather than saving a rules-only result as completed AI analysis. The reference assistant also checks that cited quotations exist in its supplied sources.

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

Sentinel also supports prepared Synthea cases. With Python 3.11+ and uv installed, run:

```powershell
uv run python -m scripts.prepare_synthea --download --limit 20
```

This prepares 80 cases from the checksum-pinned Synthea sample: baseline, identity mismatch, amount mismatch, and date-order variants. In **New claim**, select **Load Synthea dataset**, choose a case, review its fields, and select **Analyze claim**.

Synthea documents are generated from synthetic encounter records. Source costs remain in USD, and clinical codes retain their original system. Variant labels describe injected administrative changes, not verified fraud or medical appropriateness.

## Evaluation

Sentinel includes a versioned benchmark for model extraction and reference-grounded diagnosis and procedure review. Its 12 authored synthetic cases cover four mismatches, six consistent claims, and two cases with insufficient evidence. Expected labels are kept separate from model inputs.

With a model provider configured and `DEMO_MODE=false`, run:

```powershell
uv run --locked python -m scripts.benchmark_ai --live --repeats 2 --concurrency 2
```

The command consumes provider quota and writes a report to `data/benchmarks/latest.json`. Reports include extraction field accuracy, retrieval recall@5, detection precision/recall/F1, errors, evidence-validation failures, latency, and provider-reported token usage. Each report records the model, code revision, and benchmark checksum. Optional cost estimates use supplied base token rates and do not represent actual subscription charges.

The cases use fictional policies. Results measure performance on these synthetic fixtures; they do not establish clinical correctness, BPJS claim accuracy, or OCR accuracy. Repeated cases help assess variation but are not independent samples. See [Live AI benchmark](CONTRIBUTING.md#live-ai-benchmark) for configuration and interpretation.

## Architecture

| Component            | Responsibility                                                                    |
| -------------------- | --------------------------------------------------------------------------------- |
| React + TypeScript 7 | Claim editor, review reports, knowledge base, and reference assistant.            |
| Go + GORM            | Application HTTP API, claim history, reference persistence, and reviewer notes.   |
| Python + FastAPI     | Model API integration, extraction, OCR, BM25 retrieval, and rule evaluation.      |
| PostgreSQL           | Claims, extracted text, structured reports, reference chunks, and review records. |

The frontend communicates with the Go API. Go manages persistence and calls the Python AI service for processing. Provider credentials remain on the server. Reports retain findings, reference snapshots, model ID, timestamps, and warnings; original uploaded files are not persisted by the application.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, code conventions, tests, and pull request guidance. Vulnerability reporting and data-handling boundaries are described in [SECURITY.md](SECURITY.md).

## License

Sentinel's original code and documentation are licensed under **AGPL-3.0-only**. See [LICENSE](LICENSE) for the full terms. Third-party material retains its original licenses and notices.
