# Expanded PDF anomaly evaluation - 15 December 2026

Live provider run using generated medical-report PDFs and fixed developer-authored labels. This is a development regression evaluation, not independent clinical validation or a real-world fraud benchmark.

**62/64 attempts completed (96.875%).** Every labeled positive on completed attempts was detected, with no false positives. A scan duplicate-positive case failed during analysis, so scan duplicate detection across all attempted positives is **5/6 (83.33%)**, even though recall on completed attempts is 100%. The other failure is a text negative-control case blocked during historical extraction. Neither failure is discarded or counted as a correct detection.

- Model: `deepseek-v4.1-flash`; provider host: `opencode.ai`.
- Recorded at: `2026-12-14T18:06:20.972784+00:00`.
- Source suite: `medical-reports-v3-expanded-20261215` ([gold labels](medical-reports-v3.json)).
- 32 additional cases: 20 transformed prior scenarios and 12 new scenarios. There are 43 current PDFs, 29 historical PDFs, and four reference PDFs per variant (152 files total).
- Each case is attempted from searchable PDF and image-only scan PDF: 64 attempts. These variants and the transformed templates are correlated, not independent observations.
- Both current and historical fields are extracted from PDF; gold fields and labels are used only for scoring. Reference policies are indexed from PDF before retrieval and inference.
- Duplicate and data findings use rules after model extraction. Diagnosis/procedure findings use the model with retrieved policy evidence. Authored coverage policies are not clinical practice standards.
- Two cases have unknown clinical labels; they are excluded from clinical precision/recall rather than treated as clean controls.
- Scope: Python worker upload, OCR, extraction, reference preparation, retrieval, and analysis routes. Go/PostgreSQL persistence and browser interactions are not exercised by this run.
- Source-suite SHA-256: `1afbb6f24746dbc7af7137bdfd172417d3998ee742e34a38577485583a0c04d1`.
- Prepared manifest SHA-256: `b6e436ee3ed431b183a8ee19da46da6ecf44868cddbfd2df4edd4a9273b8940e`.
- Git revision: `1ba983464ff1e93ae254bb733048a92118dc988d`; tracked worktree dirty: `True`.

## Completion and extraction

| PDF variant | Attempts | Completed | Errors | Populated current-field exact match | History-field exact match | Relevant source retrieved / attempt | Median latency |
| ----------- | -------: | --------: | -----: | ----------------------------------: | ------------------------: | ----------------------------------: | -------------: |
| text        |       32 |        31 |      1 |                             100.00% |                    96.55% |                              96.88% |         21.44s |
| scan        |       32 |        31 |      1 |                             100.00% |                   100.00% |                              96.88% |         36.02s |

## Detection

Positive detection includes every attempted labeled positive in its denominator. Precision, recall, and F1 below apply to completed attempts only; failed attempts are reported separately.

| Variant | Anomaly family                         | Detected / attempted positives | False positives | Missed completed positives | Failed labeled attempts | Precision |  Recall |      F1 |
| ------- | -------------------------------------- | -----------------------------: | --------------: | -------------------------: | ----------------------: | --------: | ------: | ------: |
| text    | Duplicate claims / bills               |                            6/6 |               0 |                          0 |                       1 |   100.00% | 100.00% | 100.00% |
| text    | Diagnosis / procedure policy conflicts |                            5/5 |               0 |                          0 |                       1 |   100.00% | 100.00% | 100.00% |
| text    | Data / submission-pattern anomalies    |                          11/11 |               0 |                          0 |                       1 |   100.00% | 100.00% | 100.00% |
| scan    | Duplicate claims / bills               |                            5/6 |               0 |                          0 |                       1 |   100.00% | 100.00% | 100.00% |
| scan    | Diagnosis / procedure policy conflicts |                            5/5 |               0 |                          0 |                       1 |   100.00% | 100.00% | 100.00% |
| scan    | Data / submission-pattern anomalies    |                          11/11 |               0 |                          0 |                       1 |   100.00% | 100.00% | 100.00% |

## Deviations

A failed or unattempted extraction field stays in the accuracy denominator. A false field-match flag on such a document means no validated extraction was returned; it does not mean that every individual field was observed with an incorrect value.

- `text` / `expanded-exact-outlier-threshold-control`: Failed in history_extraction; history_extraction: worker HTTP 502, model_response_invalid; history_field_matches document 5: document_type, patient_name, participant_id, invoice_number, provider, service_date, registration_date, diagnosis, procedure, total_amount, currency, item_amounts.
- `scan` / `expanded-replayed-document-without-billing`: Failed in analysis; analysis: worker HTTP 502, model_http_error.

## OCR and evidence

The expected reference source was retrieved in all 31 completed cases of each variant. The per-attempt retrieval figure above includes the failed attempts in its denominator and should not be interpreted as observed BM25 retrieval failures.

- **text:** observed OCR word error rate N/A; 10 accepted model evidence quotes; 0.9688 exact authored rule-code match per attempt; provider errors: `{'model_response_invalid': 1}`.
- **scan:** observed OCR word error rate 0.00%; 10 accepted model evidence quotes; 0.9688 exact authored rule-code match per attempt; provider errors: `{'model_http_error': 1}`.

OCR word errors cover observed current/history transcripts, including layout and footer text; reference OCR and failed pages are outside this WER measurement. Verified quote matching does not replace independent semantic or clinical review. Endpoint token usage records only the last inference in an endpoint, so total OCR-plus-extraction token cost is incomplete.

## Reproduction and artifacts

```powershell
uv run --locked python -m scripts.prepare_pdf_cases --suite benchmarks/medical-reports-v3.json --output data/pdf-medical-reports/v3
uv run --locked python -m scripts.benchmark_pdf --live --dataset data/pdf-medical-reports/v3/manifest.json --variant both --concurrency 2
```

Existing output directories and reports are preserved. Choose a fresh output directory/report path to rerun.

- [Case-to-PDF index](../data/pdf-medical-reports/v3/README.md)
- [Prepared manifest](../data/pdf-medical-reports/v3/manifest.json)
- [Raw live evaluation report](../data/benchmarks/pdf-medical-reports-v3-live-20261215.json)

The generated PDFs and raw report are ignored by Git; prepare the source suite to recreate PDF inputs. No automatic retries, model substitutions, post-inference label changes, or manual field corrections were used in this run.

Validation: 15 PDF benchmark tests passed; full Python quality checks passed (Ruff, formatting, Mypy for Linux and Windows, 182 tests, 96.69% service coverage). Repository configuration checks also passed.
