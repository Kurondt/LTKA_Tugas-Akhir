# Contributing to Sentinel

Sentinel is an AI-assisted medical claim review platform. Contributions should make its behavior easier to verify and preserve the distinction between anomaly indicators and proven fraud.

## First contribution

- Search [existing issues](https://github.com/Kurondt/LTKA_Tugas-Akhir/issues) and [pull requests](https://github.com/Kurondt/LTKA_Tugas-Akhir/pulls) before starting overlapping work.
- For a bug, include the commit, environment, minimal reproduction, expected behavior, and actual behavior. Use synthetic documents and remove credentials and personal information from logs and screenshots.
- For a feature, describe the user problem and proposed behavior. Discuss changes to persistence, public API contracts, or clinical scoring before implementing a large change.
- For a vulnerability, follow [SECURITY.md](SECURITY.md). Keep exploit details out of public issues.

## Development setup

Install Python 3.11+, uv, Go 1.26.12+, Node.js 24, and PostgreSQL or Docker Compose. Fork the repository and create a branch for one focused change. See [Getting started](README.md#getting-started) for provider configuration and starting the complete stack with Compose.

From the repository root:

```powershell
uv sync --locked
npm.cmd --prefix frontend ci
uv run pre-commit install
```

Use `.env.example` to configure your development environment. Keep provider keys on the Python server and out of Git. Automated tests mock provider requests; live AI checks are optional and use your own credentials.

## Running services during development

After configuring `.env`, start PostgreSQL with `docker compose up -d postgres`, or create a database and role in an existing PostgreSQL installation and update `DATABASE_URL`. The example URL uses port 5433. Never use a database containing real claims for development checks.

Run each service in a separate terminal, starting from the repository root:

```powershell
# Terminal 1: Python AI service
uv run uvicorn ai_service.main:app --reload --host 127.0.0.1 --port 8001
```

```powershell
# Terminal 2: Go API
go -C backend run ./cmd/server
```

```powershell
# Terminal 3: React development server
npm.cmd --prefix frontend run dev
```

Open **http://127.0.0.1:5173**. Vite proxies `/api` to Go on port 8080. Worker endpoint documentation is at **http://127.0.0.1:8001/docs**. Go reads `.env` from the repository root when started from `backend/`; Python uses the same file. Keep `AI_SERVICE_URL`, the Vite proxy, and service ports consistent when changing them.

## Architecture and code conventions

- Go owns the public HTTP API, GORM models, and PostgreSQL persistence.
- Python owns stateless AI/OCR, retrieval, rules, and provider calls under `ai_service/`.
- React calls the Go API. Do not expose model credentials in frontend code or build variables.
- Use English in code, comments, prompts, errors, UI text, and documentation. Preserve uploaded source text and evidence quotations verbatim.
- Preserve currencies and clinical coding systems. Synthetic mutations are administrative test labels, not verified fraud or clinical judgments.
- Keep changes focused. Validate external inputs and test observable behavior rather than reproducing implementation details in tests.

## Required checks

Apply safe formatting and lint fixes, then run the native checks:

```powershell
uv run python -m scripts.quality --fix
uv run python -m scripts.quality
```

Scopes can run separately as `python`, `go`, `frontend`, or `config`. Use scopes relevant to a documentation-only change; run all scopes for changes across services. The runner covers Ruff, Mypy, gofmt, go vet, Staticcheck, ESLint, Stylelint, Prettier, TypeScript, unit tests, coverage, and the frontend build. The following checks also run in CI.

| Area                          | Lint and static analysis                          | Formatter                    | Tests and verification                                                 |
| ----------------------------- | ------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------- |
| Python AI service and scripts | Ruff, Mypy                                        | Ruff                         | Pytest, pytest-cov, provider HTTP mocks, OCR and RAG contracts         |
| Go API                        | go vet, pinned Staticcheck                        | gofmt                        | Go unit tests, PostgreSQL integration tests, coverage                  |
| React / TypeScript            | ESLint with type information, TypeScript compiler | Prettier                     | Vitest, React Testing Library, V8 coverage                             |
| CSS                           | Stylelint standard rules                          | Stylelint fixes and Prettier | Frontend build and component tests                                     |
| JSON, YAML, Markdown, HTML    | JSON parsing through Prettier; yamllint for YAML  | Prettier                     | Configuration format checks in CI                                      |
| Dockerfiles and containers    | Hadolint in CI                                    | Dockerfile conventions       | Compose validation, image builds, frontend/API HTTP smoke checks in CI |

Python coverage must remain at least 90%. Frontend thresholds are 85% lines and statements, 75% functions, and 70% branches. Reports are generated at `coverage.xml`, `backend/coverage.out`, and `frontend/coverage/`. Coverage measures exercised code, not clinical accuracy.

Staticcheck is pinned to v0.8.2. The Go toolchain minimum follows `backend/go.mod` and is also used by CI and the backend image build. Run only this linter with `uv run python -m scripts.quality staticcheck`.

Frontend type checks and builds use the TypeScript 7 compiler from the `@typescript/native` npm alias. The `typescript` alias points to Microsoft's TypeScript 6 compatibility package, which supplies the compiler API required by typed ESLint rules. Keep both aliases until the linting toolchain supports the TypeScript 7 API; `npm ci` must pass without bypassing peer dependency checks.

GitHub Actions checks Python 3.11 and 3.12, Go with PostgreSQL integration tests and the race detector, the combined service smoke check, frontend tests and build, and configuration formatting. Container jobs run Hadolint, Compose validation, image builds, and routed frontend/API HTTP checks. Coverage reports are uploaded as workflow artifacts.

For persistence or service integration changes, configure an isolated PostgreSQL test database:

```powershell
$env:TEST_DATABASE_URL='postgres://your_test_user:your_test_password@127.0.0.1:5433/sentinel_test?sslmode=disable'
uv run python -m scripts.quality go
go -C backend test -race ./... -count=1
uv run python -m scripts.smoke_stack
```

Without `TEST_DATABASE_URL`, database tests are skipped. The process smoke check adds synthetic records and does not delete them. Never run these commands against a database containing real claims. The Go race detector requires a compatible C compiler on Windows.

For dataset preparation changes, prepare the fixtures and run:

```powershell
uv run python -m scripts.verify_synthea
uv run python -m scripts.prepare_cms --download --limit 40
uv run python -m scripts.verify_dataset
```

For container changes, validate and build the stack with Docker; CI also runs Hadolint and routed frontend/API HTTP checks. State any checks you could not run instead of reporting them as passed.

## Live AI benchmark

Run the versioned synthetic extraction and RAG evaluation with an explicitly configured provider:

```powershell
uv run --locked python -m scripts.benchmark_ai --live --concurrency 2
```

This consumes provider quota. `DEMO_MODE` must be false. The default suite, `benchmarks/claims-v1.json`, contains four mismatches, six consistent cases, and two insufficient-evidence cases with authored labels and fictional policies. Labels never enter model messages. Do not tune prompts against the reported cases and present the same cases as an independent test set. New clinical claims require a separate, appropriately reviewed dataset.

The ignored report at `data/benchmarks/latest.json` records the suite hash, code revision, dirty-worktree status, model, extraction field matches, retrieval recall@5, detection precision/recall/F1, insufficient-evidence findings, errors, latency, and provider-reported tokens. API or evidence-validation failures reduce completion and strict accuracy; they are never counted as clean claims. Accepted quotation counts follow validation and do not establish clinical correctness or raw citation precision. This text benchmark does not measure OCR accuracy.

Use `--repeats 2` to assess variation; repeated cases are not independent samples. Provide both `--input-usd-per-million` and `--output-usd-per-million` only when a base list-price estimate is useful. Without rates or complete token usage, cost remains null. Estimates exclude subscription charges, cache discounts, and time/region multipliers, and do not represent an OpenCode Go invoice. Reports exclude keys, raw source text, model responses, and provider error bodies.

For extraction, administrative checks, and OCR on public CMS-derived fixtures:

```powershell
uv run --locked python -m scripts.benchmark_dataset --live --split test --limit 8 --output data/benchmarks/cms-text.json
uv run --locked python -m scripts.benchmark_dataset --live --split test --limit 4 --format png --output data/benchmarks/cms-png.json
```

`jpeg` and `pdf` formats also exercise image ingestion and raster PDF OCR. The benchmark enables vision only in its process; the configured model must support images. It calls the same document reader and model extractor used for uploads, then evaluates administrative rules on extracted fields. Expected fields and mutation labels never enter model messages. Keep all variants of a beneficiary within one partition. Partitioning does not make generated documents representative of real scans or provide clinician-reviewed labels.

Reports record dataset/source checksums, source metadata, code revision, model, format, partition, errors, field exact-match rate, exact administrative rule-set accuracy per attempt, OCR word error rate (whitespace normalized only), latency, and observed tokens. In `cms-evaluation-v2`, failed and unattempted fields remain in extraction denominators, and populated-field accuracy is separate from empty-field matches. Missing-field hallucination rates use observed predictions only; an error is never counted as successful abstention. OCR metrics cover successfully transcribed pages. Preserve earlier reports: their extraction denominator differs after failures. The benchmark makes no clinical, fraud, or BPJS accuracy claim. CMS payment fields must not be reinterpreted as billed charges, ICD-9-CM must not be relabeled ICD-10, and missing source descriptions must remain missing. Source data is public-use CMS material and is not relicensed as Sentinel code. The downloader rejects changed upstream checksums until the new artifact has been reviewed.

## Claim anomaly evaluation

For PDF input evaluation, run `uv run --locked python -m scripts.prepare_pdf_cases`, then `uv run --locked python -m scripts.benchmark_pdf --live --variant both --concurrency 2`. The prepared manifest and PDF bytes are verified before provider calls. Paths must stay inside the dataset, hashes must match, and scan variants must contain images with no extractable text. The renderer uses neutral filenames, with no anomaly label or case rationale in the PDF content. Fixture fields and fictional source policies are unchanged from the authored contract. Both input formats share cases and must not be pooled as independent observations.

All current reports, historical reports, and references are uploaded as PDF. Never replace a failed historical extraction with gold fields or a failed reference upload with gold text. PDF reports use `pdf-anomalies-v1`: current and historical exact field matches have separate denominators, failed/unattempted fields count as incorrect, and reference preparation failures are retained separately. Detection metrics remain separate by anomaly family and rule/model/combined origin. A successful PDF upload is not proof of correct extraction or anomaly detection. Existing reports are immutable. API keys, internal tokens, raw source text, rejected field values, and upstream bodies must not enter reports.

`tests/test_pdf_benchmark.py` runs all 20 PDF cases through production worker routes with controlled provider responses, including image-only PDF OCR payloads, history extraction, reference indexing, negative controls, and failure paths. This verifies pipeline behavior without claiming model accuracy; live tests require `--live` and an image-capable provider. The Python 3.12 CI job also prepares and uploads the reproducible `pdf-medical-report-fixtures` artifact. PDFium rendering in the worker is serialized across threads, with resources closed before awaiting model I/O, following its [thread-safety requirements](https://pypdfium2-team.github.io/pypdfium2/python_api.html#incompatibility-with-threading).

The project scope is duplicate claims or bills, diagnosis and procedure inconsistencies, and data or submission-pattern anomalies. Evaluate the claim detector against these three families. Reference-assistant QA, source retrieval, and OCR metrics help explain failures but do not establish anomaly-detection performance.

A claim-level evaluation case needs current claim documents, the history available before submission, applicable references, expected anomaly types, and label provenance. Keep labels outside extraction and analysis requests. A baseline with no injected administrative changes is not automatically a clinically valid claim. Likewise, a policy exclusion alone does not establish a diagnosis/procedure mismatch or fraudulent intent.

Use both positive cases and negative controls: unrelated claims and legitimate resubmissions for duplicate checks; supported and unsupported mismatch cases for RAG; consistent documents, acceptable billing differences, and comparable history for data checks. Include insufficient-information cases. Evaluate the actual `/internal/analyze` route, and report whether inputs are reviewed structured fields or raw documents passing through extraction/OCR. Keep source patients and related submissions together when partitioning data.

Report per-family precision, recall, F1, false positives, case counts, completion, and unavailable checks. Keep errors in per-attempt coverage and strict correctness denominators. Report extraction rejection separately from a detected date anomaly; blocking an uncertain extraction is a safeguard, not evidence of detection recall. Do not collapse all three families into a single accuracy figure, treat no findings as proof of validity, or use biomedical QA accuracy as the project's primary result. Compare rule findings, model findings, and combined reports without attributing rule-only successes to the model. Review-priority scores are heuristic; reviewer agreement and prioritization quality require separate labels.

`uv run --locked python -m scripts.benchmark_anomalies --live --input-mode both --concurrency 2` runs the 20-case `benchmarks/anomalies-v1.json` suite through the AI worker routes. `reviewed` uses authored structured fields, while `raw` calls the upload/extraction route for each document before analysis. Text is the default; raster formats additionally exercise OCR. Prior history is supplied as reviewed structured records, not extracted again. Every case gets its own app/model client to isolate usage in concurrent runs. No expected labels, rationales, or scenario IDs are sent as model instructions. Review-mode fields are an explicit controlled input, not measured extraction predictions. The benchmark does not test Go/PostgreSQL persistence or the UI.

Reports separate the two input modes and findings by rule/model/combined origin. Confusion matrices, precision/recall/F1, and false-positive rates cover completed, labeled cases only. `detected_positives_per_positive_attempt` includes failed positive cases in its denominator; `correct_per_labeled_attempt` includes all labeled failures. These strict metrics prevent a failed extraction from inflating apparent detection coverage. In metrics version `claim-anomalies-v2`, any family can have a `null` label: unknown ground truth must not be treated as an anomaly-free record or automatically as insufficient clinical evidence. `unknown_label_attempts`, `unknown_label_completed`, and `findings_on_unknown_labels` replace the older insufficient-evidence field names. Findings on unknown labels cannot be called false positives. Missing-data warnings are recorded but do not enumerate every unavailable check. Exact rule-code agreement uses only cases with explicit rule labels, with the labeled denominator recorded. Raw extraction counts failed/unattempted fields as incorrect; reviewed mode has no extraction score. Quotes are validated by the application, not independently judged for entailment.

The CLI requires `--live`, rejects demo mode and missing model configuration, limits concurrency to three, and refuses to overwrite earlier reports. Defaults use timestamped ignored report paths. Reports retain suite SHA-256, code revision, dirty-worktree status, model/configuration, usage, and sanitized outcome records; they omit input documents, full responses, evidence quotes, and secrets. A nonzero exit after completion means at least one case errored; the report is still retained. Run `uv run --locked pytest tests/test_benchmark_anomalies.py` for offline contract tests; these run in existing CI without API keys. Freeze the suite and code before live evaluation, retain failures, and version changes rather than tuning labels after inspecting test results. The scenarios share fictional policies and are not patient-independent clinical observations or a held-out clinical test set.

A unified independently labeled claim benchmark across all three families remains pending. Keep that gap explicit rather than substituting public QA, synthetic functional outcomes, or transcription labels for expert claim judgments.

`scripts.prepare_mimic --download --patients 8` prepares source-pinned open MIMIC-IV Demo v2.2 tables under `data/mimic/`, retaining the README and ODbL notice. It joins diagnosis/procedure codes to same-version terminology and selects one eligible admission per patient deterministically. Source tables are real; record extracts and negative controls are authored transformations, and replay/identity/date changes are controlled mutations. There are no source expert anomaly labels. The admission day is a registration proxy, not a claim eligibility date; procedure chart day becomes service day. Missing financial/provider/name fields remain absent. Do not merge shifted absolute calendars across patients or apply the 2026 CMS snapshot to MIMIC dates. Source patient IDs determine partitions, and distinct-history fixtures stay within a partition. Use `--split test --limit 12` for a deterministic prefix containing two selected test patients and all six variants each; correlated variants and repeated modes are not independent clinical observations.

`scripts.prepare_policy_claims` builds a separate suite from `benchmarks/policy-claims-v1.json` and checksum-pinned CMS source pages. Its five conflict, two supported, and one unknown scenario labels are authored policy-review expectations, not judgments on real MIMIC patients. Keep reports separate by suite and label origin. Policy coverage and clinical appropriateness must remain distinct in model explanations. Independent expert claim labels and representative natural duplicate/resubmission outcomes remain pending.

`scripts.benchmark_anomalies --format png --input-mode raw` renders source text to images and uses the production image ingestion, OCR, extraction, and analysis routes. JPEG and raster PDF are also supported. OCR metrics cover observed transcripts; failed requests remain errors. Do not describe these as original hospital scans or compare only successful pages without their completion counts. In these requests, usage reflects only the final model inference retained by the worker, so it does not fully measure OCR-plus-extraction tokens. A matching transcript fallback in duplicate detection requires participant/date agreement and at least 80 characters of identical text after whitespace normalization; it does not perform fuzzy duplicate matching or prove fraudulent intent.

An extraction guard also checks unambiguous English `Currency: ABC` source labels against the returned three-letter code, including `XXX` for no source currency. A mismatch or conflicting labels returns an extraction error, rather than turning model-induced currency differences into claim anomaly findings. It neither converts currency nor silently repairs the model result. Genuine source-currency differences across separate documents still reach the consistency check. Keep the original MIMIC baseline reports that exposed this failure; regression tests for the guard do not retroactively improve those recorded metrics or establish clinical accuracy.

For duplicate-rule development, `benchmarks/duplicate-controls-v1.json` supplies eight positive review indicators and eight nonmatching controls. Every case is marked development; other anomaly families remain unknown. Synthetic suites may leave an entire family unlabeled, but every labeled family must contain both positive and negative controls. Legitimate corrected submissions and reattachments can remain positive historical-match indicators; do not interpret their labels as duplicate payment or fraud. Known disjoint provider/invoice identifiers exclude weaker nominal-amount and transcript matches, but a matching invoice/provider pair still flags corrections. This can miss reissued bills with new identifiers; report the tradeoff rather than claiming calibrated duplicate detection.

AI worker errors include a fixed `code`. The anomaly benchmark retains only recognized codes and reports `errors_by_code`, without upstream bodies, extracted values, or document text. Preserve failures and their denominators. Use a development partition for diagnosis; if an old report stored only HTTP status, do not infer the original cause from a later successful run. Keep the original held-out report and label contract unchanged. There is no automatic extraction retry or silent field repair.

## External evidence and OCR evaluation

Use `scripts.prepare_evidence pubmedqa --download` and `scripts.prepare_evidence cms --download` to build pinned source collections. Source notices and downloaded material stay under ignored `data/`; do not redistribute underlying abstracts as Sentinel code. PubMedQA's upstream MIT notice is retained, while publisher rights may still apply to abstracts. The upstream official 500-item test membership is checked against its published labels. Only abstract contexts reach the model; conclusions, gold labels, and annotator predictions are excluded. The remaining 500 questions form the development partition. Public benchmark contamination in a pretrained model cannot be ruled out.

`scripts.benchmark_evidence <pubmedqa|cms> --live --limit 30` runs the actual `/internal/chat` route. Selection is a deterministic, label-balanced prefix of hash-sorted IDs. The retrieval collection includes all prepared references. Use `--split development` for PubMedQA debugging, and freeze code and prompts before the test run. Use `--mode gold-only --output data/benchmarks/pubmedqa-gold-only.json` for the source-restricted comparison; the same BM25 retriever still selects up to five chunks. This is not the official full PubMedQA leaderboard protocol. Reports include per-attempt accuracy, completed-case accuracy, macro F1, class support/confusion, descriptive Wilson intervals, gold-source retrieval/citation rates, errors, latency, and usage. Wrong answers and request/verification failures remain visible. Gold IDs identify source abstracts or policy pages, not expert-annotated evidence spans; a matching quote need not entail the answer.

Evidence metrics version `evidence-evaluation-v2` separates retrieval observation coverage from gold-source recall among observed responses. A worker/provider error leaves retrieval unobserved because the route returns no reference list. Such errors still reduce per-attempt answer accuracy and source availability. When correcting report arithmetic, preserve the original report and predictions; write a separate scored copy with the original file hash, scoring revision, and metrics version. Do not repeat model calls to replace unfavorable results.

CMS policy cases in `benchmarks/cms-policy-v1.json` are developer-authored reading checks with source-page references, not clinician labels or claim adjudications. The pinned manual snapshot is issued May 28, 2026. Individual NCD effective dates and jurisdiction still apply. Do not use it to retroactively adjudicate the 2008–2010 synthetic records. Exported source-page text is available for explicit knowledge-base upload; preparing a benchmark does not silently change the application's reference collection.

`scripts.benchmark_clinocr --download --live --limit 12` downloads the checksum-pinned 119 MB ClinOCR-Bench v1.0 archive and evaluates the production document reader. The upstream 328 evaluation items exclude example transcriptions; no example or gold transcript enters OCR input. Selection balances normal, handwriting, poor, rotated, tables, and mixed artifacts. Upstream template-aware roles do not constitute a new template-disjoint split. WER preserves case/punctuation and normalizes whitespace only; table reading order and formatting can increase it above 1. WER covers completed items, and failures remain visible. Numeric-token recall is a lexical multiset metric over all attempts, not clinical field correctness. Report per-subset counts and avoid conclusions from one or two scans per subset. Source forms are synthetic with author-reported human-audited transcripts, not genuine hospital scans. The upstream MIT notice is retained in the archive.

Original hospital scans and independent expert assessment of Sentinel claim findings still require appropriately authorized data and qualified reviewers. For example, [MedDocBench's real-form release](https://huggingface.co/datasets/Owenhku/meddocbench-full) requires author-reviewed access and has research/nonredistribution conditions; it is not downloaded or sent to a provider by these commands. Do not substitute model-generated judgments for expert labels. Before collecting claim labels, freeze predictions, record reviewer qualifications and applicable policy dates, obtain independent blinded reviews and adjudicate disagreements, and keep patient/claim groups separate across development and test sets. Any external review or gated-data evaluation must be reported as pending until it actually occurs.

## GitHub workflows and dependency updates

The issue chooser provides setup, bug, and feature forms. Use synthetic reproductions and follow the security reporting link for vulnerabilities. The pull request template captures behavior changes, compatibility implications, and verification results.

Workflow actions are pinned to commit SHAs. Validate workflow syntax after editing `.github/workflows/`:

```powershell
go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 -shellcheck= -pyflakes=
```

CI runs actionlint with the available runner tooling. The Security workflow audits locked Python dependencies (including development tools), npm dependencies, reachable Go vulnerabilities, and all three shipped container images on relevant pull requests, pushes to `main`, weekly, and on manual dispatch. Python/Go audits fail on reported vulnerabilities; npm and Trivy fail on high/critical findings. Container scans include vulnerabilities with available fixes and omit unfixed findings from the blocking gate. Scan results reflect the advisory databases at execution time. Reproduce the source dependency scans with:

```powershell
go -C backend run golang.org/x/vuln/cmd/govulncheck@v1.10.0 ./...
npm --prefix frontend audit --audit-level=high
uv export --locked --all-groups --no-emit-project --no-hashes --output-file tmp/requirements-audit.txt
uvx --from pip-audit==2.10.1 pip-audit --requirement tmp/requirements-audit.txt --no-deps --disable-pip
```

Dependabot proposes weekly updates for GitHub Actions, Python/uv, Go modules, npm, Dockerfiles, and Compose images. Review and test dependency pull requests before merging. Runtime line changes and PostgreSQL major upgrades require coordinated manifest, CI, image, or data-migration changes; they are excluded from automatic image update proposals.

## Pull requests

- Keep one coherent change per pull request and link the related issue when available.
- Describe the problem, resulting behavior, and verification performed. Include sanitized UI screenshots when relevant.
- Add regression coverage for meaningful behavior changes and update documentation, environment examples, and API consumers affected by a contract change.
- Explain database migration and compatibility implications when changing persisted data.
- Preserve existing third-party license notices. Exclude secrets, real medical records, downloaded datasets, generated reports, dependency directories, and build artifacts.
- Wait for review and required CI results before merging.

## License

By submitting a contribution, you agree that your original contribution can be distributed under Sentinel's [AGPL-3.0-only license](LICENSE). Only submit material you have the right to contribute. Identify third-party material and retain its original license and attribution.
