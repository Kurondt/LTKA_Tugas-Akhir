"""Evaluate PDF uploads, including PDF history and PDF references, against three anomaly families."""

import argparse
import hashlib
import json
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi.testclient import TestClient

from ai_service.config import ROOT, Settings
from ai_service.main import create_app
from ai_service.provider import ModelErrorCode
from scripts.benchmark_anomalies import RULE_CODES, Case, ratio, summarize
from scripts.benchmark_helpers import word_errors
from scripts.pdf_fixtures import PDFArtifact, PDFDataset, Variant, load_dataset, read_pdf


def request(client, app, calls: list[dict], phase: str, path: str, **kwargs):
    app.state.model.last_usage = None
    response = client.post(path, **kwargs)
    usage = app.state.model.last_usage or {}
    error_code = response.json().get("code") if response.is_error else None
    calls.append(
        {
            "phase": phase,
            "http_status": response.status_code,
            "error_code": error_code if error_code in set(ModelErrorCode) else None,
            **{
                k: v if type(v := usage.get(k)) is int and v >= 0 else None
                for k in ("prompt_tokens", "completion_tokens")
            },
        }
    )
    return response


def upload(root: Path, artifact: PDFArtifact, variant: Variant):
    file = getattr(artifact, variant)
    return ("files", (Path(file.path).name, read_pdf(root, artifact, variant), "application/pdf"))


def prepare_references(dataset: PDFDataset, root: Path, variant: Variant, settings: Settings):
    app = create_app(settings)
    calls: list[dict] = []
    with TestClient(app, headers={"X-Internal-Token": settings.internal_api_token}) as client:
        chunks = []
        references = list(dataset.references.values())
        for start in range(0, len(references), 10):
            response = request(
                client,
                app,
                calls,
                "reference_preparation",
                "/internal/knowledge/prepare",
                files=[upload(root, a, variant) for a in references[start : start + 10]],
            )
            if response.status_code != 200:
                return [], {"status": "error", "calls": calls}
            chunks.extend(response.json()["chunks"])
    return chunks, {"status": "completed", "calls": calls, "chunks": len(chunks)}


def evaluate(
    case: Case,
    dataset: PDFDataset,
    root: Path,
    variant: Variant,
    settings: Settings,
    chunks: list[dict],
) -> dict:
    inputs = dataset.cases[case.id]
    fields = [d.model_dump(mode="json", exclude={"filename", "raw_text"}) for d in case.documents]
    historical_fields = [
        d.model_dump(mode="json", exclude={"filename", "raw_text"})
        for h in case.history
        for d in h.documents
    ]
    row: dict[str, Any] = {
        "id": case.id,
        "input_mode": "raw_pdf",
        "pdf_variant": variant,
        "expected": case.expected.model_dump(),
        "expected_rule_codes": case.expected_rule_codes,
        "status": "error",
        "error_phase": None,
        "findings": [],
        "calls": [],
        "field_matches": [{k: False for k in f} for f in fields],
        "history_field_matches": [{k: False for k in f} for f in historical_fields],
        "populated_fields": sum(v is not None and v != [] for f in fields for v in f.values()),
        "matched_populated_fields": 0,
        "ocr_word_errors": 0,
        "ocr_source_words": 0,
    }
    started = time.perf_counter()
    app = create_app(settings)
    try:
        if not chunks:
            row["error_phase"] = "reference_preparation"
            return row
        with TestClient(app, headers={"X-Internal-Token": settings.internal_api_token}) as client:

            def extract(artifact, expected, phase, matches, index):
                response = request(
                    client,
                    app,
                    row["calls"],
                    phase,
                    "/internal/extract",
                    files=[upload(root, artifact, variant)],
                )
                row["calls"][-1]["pdf_sha256"] = getattr(artifact, variant).sha256
                if response.status_code != 200:
                    row["error_phase"] = phase
                    return None
                document = response.json()["documents"][0]
                matches[index] = {k: document[k] == v for k, v in expected.items()}
                if phase == "extraction":
                    row["matched_populated_fields"] += sum(
                        document[k] == v for k, v in expected.items() if v is not None and v != []
                    )
                if variant == "scan":
                    errors, words = word_errors(artifact.transcript, document["raw_text"])
                    row["ocr_word_errors"] += errors
                    row["ocr_source_words"] += words
                return document

            documents = []
            for index, artifact in enumerate(inputs.documents):
                document = extract(
                    artifact, fields[index], "extraction", row["field_matches"], index
                )
                if document is None:
                    return row
                documents.append(document)
            history, offset = [], 0
            for previous in case.history:
                historical = []
                for artifact in inputs.history[previous.id]:
                    document = extract(
                        artifact,
                        historical_fields[offset],
                        "history_extraction",
                        row["history_field_matches"],
                        offset,
                    )
                    if document is None:
                        return row
                    historical.append(document)
                    offset += 1
                history.append(
                    {"id": previous.id, "title": "Historical claim", "documents": historical}
                )
            response = request(
                client,
                app,
                row["calls"],
                "analysis",
                "/internal/analyze",
                json={
                    "claim": {"title": "Evaluation claim", "documents": documents, "use_ai": True},
                    "history": history,
                    "chunks": chunks,
                },
            )
            if response.status_code != 200:
                row["error_phase"] = "analysis"
                return row
            data = response.json()
            findings = data["findings"]
            if data["ai_status"] != "completed" or any(
                f["code"] not in RULE_CODES | {"clinical_mismatch"} for f in findings
            ):
                row["error_phase"] = "incomplete_or_unscorable_analysis"
                return row
            gold_files = {
                Path(getattr(dataset.references[r], variant).path).name
                for r in case.relevant_reference_ids
            }
            row.update(
                status="completed",
                findings=[{k: f[k] for k in ("code", "origin", "severity")} for f in findings],
                risk_score=data["risk_score"],
                priority=data["priority"],
                warning_count=len(data["warnings"]),
                missing_data_warning=any(w.startswith("Missing data:") for w in data["warnings"]),
                gold_source_retrieved=bool(
                    gold_files & {r["filename"] for r in data["references"]}
                ),
                accepted_model_quotes=sum(
                    len(f["evidence"]) for f in findings if f["origin"] == "model"
                ),
            )
    finally:
        row["latency_seconds"] = time.perf_counter() - started
    return row


def pdf_metrics(rows: list[dict]) -> dict:
    metrics = summarize(rows)
    for phase in ("history_extraction", "reference_preparation"):
        metrics["errors_by_phase"][phase] = sum(r["error_phase"] == phase for r in rows)
    fields = [v for r in rows for doc in r["history_field_matches"] for v in doc.values()]
    metrics["history_extraction"] = {
        "fields": len(fields),
        "exact_match": ratio(sum(fields), len(fields)),
    }
    return metrics


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    parser.add_argument(
        "--dataset", type=Path, default=ROOT / "data/pdf-medical-reports/v2/manifest.json"
    )
    parser.add_argument("--variant", choices=["text", "scan", "both"], default="both")
    parser.add_argument("--concurrency", type=int, choices=range(1, 4), default=2)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not args.live:
        parser.error("Pass --live to authorize model API and OCR quota consumption.")
    output = (
        args.output or ROOT / "data/benchmarks" / f"pdf-{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}.json"
    )
    if output.exists():
        parser.error("Output already exists; preserve earlier reports.")
    try:
        dataset = load_dataset(args.dataset)
    except (OSError, ValueError) as exc:
        parser.error(f"Invalid PDF dataset: {exc}")
    settings = Settings()
    if not settings.ai_ready or settings.demo_mode:
        parser.error("Configure a model and API key with DEMO_MODE=false.")
    variants: list[Variant] = ["text", "scan"] if args.variant == "both" else [args.variant]
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    dirty = bool(
        subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT)
    )
    results: list[dict] = []
    preparations: dict[str, dict] = {}
    for variant in variants:
        configured = settings.model_copy(update={"vision_enabled": variant == "scan"})
        chunks, preparations[variant] = prepare_references(
            dataset, args.dataset.parent, variant, configured
        )

        def one(case, variant=variant, configured=configured, chunks=chunks):
            row = evaluate(case, dataset, args.dataset.parent, variant, configured, chunks)
            print(f"{variant} {case.id}: {row['status']}", flush=True)
            return row

        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            results.extend(pool.map(one, dataset.suite.cases))
    metrics = {v: pdf_metrics([r for r in results if r["pdf_variant"] == v]) for v in variants}
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "git_revision": revision,
        "tracked_worktree_dirty": dirty,
        "metrics_version": "pdf-anomalies-v1",
        "dataset_version": dataset.version,
        "dataset_sha256": hashlib.sha256(args.dataset.read_bytes()).hexdigest(),
        "source_suite_sha256": dataset.source_suite_sha256,
        "label_origin": dataset.suite.label_origin,
        "model": settings.llm_model,
        "provider_host": urlsplit(settings.llm_base_url).hostname,
        "reference_preparation": preparations,
        "metrics_by_pdf_variant": metrics,
        "results": results,
        "configuration": {
            "concurrency": args.concurrency,
            "timeout_seconds": settings.llm_timeout,
            "json_mode": settings.llm_json_mode,
        },
        "limitations": dataset.limitations
        + " Uses AI-worker routes, not Go/PostgreSQL/browser persistence. Reference indexing is measured separately and reused within each PDF variant. History fields are extracted from PDF, never replaced with gold fields. All failed and unattempted current/history fields remain in denominators. OCR WER covers observed current/history transcripts only, not reference OCR or failed pages. Endpoint usage retains the last inference, so OCR-plus-extraction token cost is incomplete. Modes share cases; rule detections are not attributed to the clinical model. No automatic retries or label changes.",
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2)
    print(json.dumps({"output": str(output), "metrics": metrics}, indent=2))
    if any(r["status"] == "error" for r in results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
