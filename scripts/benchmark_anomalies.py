"""Evaluate all three anomaly families through the production AI worker routes."""

import argparse
import hashlib
import json
import math
import statistics
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from pydantic import BaseModel, ConfigDict, Field, model_validator

from ai_service.config import ROOT, Settings
from ai_service.main import create_app
from ai_service.models import Document
from scripts.benchmark_ai import Reference

FAMILIES = ("duplicate", "clinical", "data")
DATA_CODES = {
    "inconsistent_participant_id",
    "inconsistent_patient_name",
    "inconsistent_service_date",
    "inconsistent_total_amount",
    "inconsistent_currency",
    "date_order",
    "amount_sum",
    "amount_outlier",
}
RULE_CODES = DATA_CODES | {"possible_duplicate"}


class Expected(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    duplicate: bool
    clinical: bool | None
    data: bool


class History(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    title: str
    documents: list[Document] = Field(min_length=1, max_length=10)


class Case(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    rationale: str
    documents: list[Document] = Field(min_length=1, max_length=10)
    history: list[History] = Field(default_factory=list)
    expected: Expected
    expected_rule_codes: list[str]
    relevant_reference_ids: list[str] = Field(min_length=1)


class Suite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str
    label_origin: Literal["developer_authored_synthetic"]
    scope: str
    references: list[Reference] = Field(min_length=1)
    cases: list[Case] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_contract(self):
        ids = {r.id for r in self.references}
        if len(ids) != len(self.references) or len({c.id for c in self.cases}) != len(self.cases):
            raise ValueError("Case and reference IDs must be unique.")
        for case in self.cases:
            codes = set(case.expected_rule_codes)
            if not set(case.relevant_reference_ids) <= ids or not codes <= RULE_CODES:
                raise ValueError("Unknown reference or rule label.")
            if case.expected.duplicate != (
                "possible_duplicate" in codes
            ) or case.expected.data != bool(codes & DATA_CODES):
                raise ValueError("Family labels disagree with authored rule labels.")
            if len({d.filename for d in case.documents}) != len(case.documents):
                raise ValueError("Current document filenames must be unique.")
            if len({h.id for h in case.history}) != len(case.history):
                raise ValueError("Historical claim IDs must be unique within a case.")
            if any(not d.raw_text.strip() for d in case.documents):
                raise ValueError("Each current document needs source text.")
        for family in FAMILIES:
            if not {True, False} <= {getattr(c.expected, family) for c in self.cases}:
                raise ValueError("Each family needs positive and negative controls.")
        return self


def evaluate(case: Case, suite: Suite, settings: Settings, mode: str) -> dict:
    # One app/model per case isolates usage even when cases run concurrently.
    app = create_app(settings)
    started = time.perf_counter()
    fields = [d.model_dump(mode="json", exclude={"filename", "raw_text"}) for d in case.documents]
    row: dict[str, Any] = {
        "id": case.id,
        "input_mode": mode,
        "expected": case.expected.model_dump(),
        "expected_rule_codes": sorted(case.expected_rule_codes),
        "status": "error",
        "error_phase": None,
        "findings": [],
        "calls": [],
        "field_matches": [{k: False for k in f} for f in fields] if mode == "raw" else [],
        "populated_fields": sum(v is not None and v != [] for f in fields for v in f.values())
        if mode == "raw"
        else 0,
        "matched_populated_fields": 0,
    }
    with TestClient(app) as client:

        def request(phase, path, **kwargs):
            app.state.model.last_usage = None
            response = client.post(path, **kwargs)
            usage = app.state.model.last_usage or {}
            row["calls"].append(
                {
                    "phase": phase,
                    "http_status": response.status_code,
                    **{
                        k: v if type(v := usage.get(k)) is int and v >= 0 else None
                        for k in ("prompt_tokens", "completion_tokens")
                    },
                }
            )
            return response

        try:
            documents = []
            if mode == "raw":
                for index, source in enumerate(case.documents):
                    response = request(
                        "extraction",
                        "/internal/extract",
                        files=[
                            ("files", (source.filename, source.raw_text.encode(), "text/plain"))
                        ],
                    )
                    if response.status_code != 200:
                        row["error_phase"] = "extraction"
                        return row
                    document = response.json()["documents"][0]
                    documents.append(document)
                    row["field_matches"][index] = {
                        k: document[k] == v for k, v in fields[index].items()
                    }
                    row["matched_populated_fields"] += sum(
                        document[k] == v
                        for k, v in fields[index].items()
                        if v is not None and v != []
                    )
            else:
                documents = [d.model_dump(mode="json") for d in case.documents]
            response = request(
                "analysis",
                "/internal/analyze",
                json={
                    "claim": {
                        "title": "Synthetic evaluation claim",
                        "documents": documents,
                        "use_ai": True,
                    },
                    "history": [h.model_dump(mode="json") for h in case.history],
                    "chunks": [r.model_dump() for r in suite.references],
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
            row.update(
                status="completed",
                findings=[{k: f[k] for k in ("code", "origin", "severity")} for f in findings],
                risk_score=data["risk_score"],
                priority=data["priority"],
                warning_count=len(data["warnings"]),
                missing_data_warning=any(w.startswith("Missing data:") for w in data["warnings"]),
                retrieved_reference_ids=[r["id"] for r in data["references"]],
                gold_source_retrieved=bool(
                    set(case.relevant_reference_ids) & {r["id"] for r in data["references"]}
                ),
                accepted_model_quotes=sum(
                    len(f["evidence"]) for f in findings if f["origin"] == "model"
                ),
            )
        finally:
            row["latency_seconds"] = time.perf_counter() - started
    return row


def ratio(numerator: int, denominator: int) -> float | None:
    return numerator / denominator if denominator else None


def predicted(row: dict, family: str, origin: str) -> bool:
    codes = {f["code"] for f in row["findings"] if origin == "combined" or f["origin"] == origin}
    return bool(
        codes
        & (
            DATA_CODES
            if family == "data"
            else {"possible_duplicate" if family == "duplicate" else "clinical_mismatch"}
        )
    )


def detection(rows: list[dict], family: str, origin: str) -> dict:
    labeled = [r for r in rows if r["expected"][family] is not None]
    completed = [r for r in labeled if r["status"] == "completed"]
    tp = sum(r["expected"][family] and predicted(r, family, origin) for r in completed)
    fp = sum(not r["expected"][family] and predicted(r, family, origin) for r in completed)
    fn = sum(r["expected"][family] and not predicted(r, family, origin) for r in completed)
    tn = len(completed) - tp - fp - fn
    unknown = [r for r in rows if r["expected"][family] is None]
    observed_unknown = [r for r in unknown if r["status"] == "completed"]
    return {
        "labeled_attempts": len(labeled),
        "completed_labeled": len(completed),
        "errors_on_labeled": len(labeled) - len(completed),
        "positive_attempts": sum(r["expected"][family] is True for r in labeled),
        "negative_attempts": sum(r["expected"][family] is False for r in labeled),
        "true_positive": tp,
        "false_positive": fp,
        "false_negative": fn,
        "true_negative": tn,
        "precision_on_completed": ratio(tp, tp + fp),
        "recall_on_completed": ratio(tp, tp + fn),
        "f1_on_completed": ratio(2 * tp, 2 * tp + fp + fn),
        "false_positive_rate_on_completed": ratio(fp, fp + tn),
        "detected_positives_per_positive_attempt": ratio(
            tp, sum(r["expected"][family] is True for r in labeled)
        ),
        "correct_per_labeled_attempt": ratio(tp + tn, len(labeled)),
        "insufficient_evidence_attempts": len(unknown),
        "insufficient_evidence_completed": len(observed_unknown),
        "findings_on_insufficient_evidence": sum(
            predicted(r, family, origin) for r in observed_unknown
        ),
    }


def summarize(rows: list[dict]) -> dict:
    completed = [r for r in rows if r["status"] == "completed"]
    latency = sorted(r["latency_seconds"] for r in rows)
    fields = [v for r in rows for doc in r["field_matches"] for v in doc.values()]
    calls = [c for r in rows for c in r["calls"]]
    return {
        "attempts": len(rows),
        "completed": len(completed),
        "errors": len(rows) - len(completed),
        "errors_by_phase": {
            phase: sum(r["error_phase"] == phase for r in rows)
            for phase in ("extraction", "analysis", "incomplete_or_unscorable_analysis")
        },
        "detection": {
            origin: {family: detection(rows, family, origin) for family in FAMILIES}
            for origin in ("combined", "rule", "model")
        },
        "exact_rule_codes_per_attempt": ratio(
            sum(
                {f["code"] for f in r["findings"] if f["origin"] == "rule"}
                == set(r["expected_rule_codes"])
                for r in completed
            ),
            len(rows),
        ),
        "extraction": {
            "fields": len(fields),
            "exact_match": ratio(sum(fields), len(fields)),
            "populated_field_exact_match": ratio(
                sum(r["matched_populated_fields"] for r in rows),
                sum(r["populated_fields"] for r in rows),
            ),
        },
        "completed_with_missing_data_warnings": sum(r["missing_data_warning"] for r in completed),
        "gold_source_available_per_attempt": ratio(
            sum(r["gold_source_retrieved"] for r in completed), len(rows)
        ),
        "accepted_model_quotes": sum(r["accepted_model_quotes"] for r in completed),
        "latency_seconds": {
            "p50": statistics.median(latency),
            "p95": latency[math.ceil(len(latency) * 0.95) - 1],
        },
        "usage": {
            "endpoint_requests": len(calls),
            "requests_with_usage": sum(
                c["prompt_tokens"] is not None and c["completion_tokens"] is not None for c in calls
            ),
            "observed_prompt_tokens": sum(c["prompt_tokens"] or 0 for c in calls),
            "observed_completion_tokens": sum(c["completion_tokens"] or 0 for c in calls),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--suite", type=Path, default=ROOT / "benchmarks/anomalies-v1.json")
    parser.add_argument("--input-mode", choices=["raw", "reviewed", "both"], default="both")
    parser.add_argument("--concurrency", type=int, choices=range(1, 4), default=1)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not args.live:
        parser.error("Pass --live to authorize provider quota consumption.")
    output = (
        args.output
        or ROOT / "data/benchmarks" / f"anomalies-{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}.json"
    )
    if output.exists():
        parser.error("Output already exists; preserve earlier reports and choose another path.")
    try:
        raw = args.suite.read_bytes()
        suite = Suite.model_validate_json(raw)
    except (OSError, ValueError) as exc:
        parser.error(f"Cannot load anomaly suite: {exc}")
    settings = Settings()
    if not settings.ai_ready or settings.demo_mode:
        parser.error("Configure a model and API key with DEMO_MODE=false.")
    modes = ["reviewed", "raw"] if args.input_mode == "both" else [args.input_mode]
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    dirty = bool(
        subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT)
    )

    def one(job):
        case, mode = job
        row = evaluate(case, suite, settings, mode)
        print(f"{case.id} {mode}: {row['status']}", flush=True)
        return row

    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        rows = list(pool.map(one, [(case, mode) for mode in modes for case in suite.cases]))
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "git_revision": revision,
        "tracked_worktree_dirty": dirty,
        "suite_version": suite.version,
        "suite_sha256": hashlib.sha256(raw).hexdigest(),
        "scope": suite.scope,
        "label_origin": suite.label_origin,
        "metrics_version": "claim-anomalies-v1",
        "model": settings.llm_model,
        "provider_host": urlsplit(settings.llm_base_url).hostname,
        "configuration": {
            "json_mode": settings.llm_json_mode,
            "timeout_seconds": settings.llm_timeout,
            "concurrency": args.concurrency,
        },
        "limitations": "Authored synthetic functional cases, not independent expert labels or fraud judgments. Reviewed mode uses authored structured fields; raw mode uploads text before analysis. History is reviewed structured data supplied as available before submission. Uses real AI-worker /internal/extract and /internal/analyze, not Go/PostgreSQL/UI persistence or OCR. Modes share cases and are not independent samples. Completed-case confusion matrices exclude errors; strict per-attempt metrics retain them. Source/quote membership is not semantic validation; missing-data warnings do not enumerate all unavailable checks. No clinical accuracy or calibrated risk claim.",
        "metrics_by_input_mode": {
            mode: summarize([r for r in rows if r["input_mode"] == mode]) for mode in modes
        },
        "results": rows,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2)
    print(json.dumps({"output": str(output), "metrics": report["metrics_by_input_mode"]}, indent=2))
    if any(r["status"] == "error" for r in rows):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
