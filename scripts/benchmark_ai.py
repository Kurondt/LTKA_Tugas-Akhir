"""Evaluate live extraction and RAG on versioned synthetic labels, never clinical accuracy."""

import argparse
import asyncio
import hashlib
import json
import math
import statistics
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from ai_service.config import ROOT, Settings
from ai_service.models import Document
from ai_service.provider import ModelClient, ModelError
from ai_service.retrieval import retrieve


class Case(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1)
    document: Document
    expected_fields: dict[str, Any] = Field(min_length=1)
    expected_anomaly: bool | None
    relevant_reference_ids: list[str] = Field(min_length=1)


class Reference(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    filename: str
    page: int = Field(ge=1)
    text: str = Field(min_length=5)


class Suite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str
    scope: str
    references: list[Reference] = Field(min_length=1)
    cases: list[Case] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_labels(self):
        ids = {reference.id for reference in self.references}
        if len(ids) != len(self.references) or len({c.id for c in self.cases}) != len(self.cases):
            raise ValueError("Reference IDs and case IDs must be unique.")
        for case in self.cases:
            if not set(case.relevant_reference_ids) <= ids:
                raise ValueError("A case labels an unknown reference.")
            if not set(case.expected_fields) <= set(Document.model_fields) - {
                "raw_text",
                "filename",
            }:
                raise ValueError("Expected fields must name supported extracted claim fields.")
        return self


def summarize(rows: list[dict], input_rate: float | None, output_rate: float | None) -> dict:
    completed = [row for row in rows if row["status"] == "completed"]
    labeled = [row for row in completed if row["expected_anomaly"] is not None]
    tp = sum(row["expected_anomaly"] and row["predicted_anomaly"] for row in labeled)
    fp = sum(not row["expected_anomaly"] and row["predicted_anomaly"] for row in labeled)
    fn = sum(row["expected_anomaly"] and not row["predicted_anomaly"] for row in labeled)
    tn = len(labeled) - tp - fp - fn

    def ratio(numerator, denominator):
        return numerator / denominator if denominator else None

    calls = [call for row in rows for call in row["calls"]]
    measured = [
        call
        for call in calls
        if call["prompt_tokens"] is not None and call["completion_tokens"] is not None
    ]
    prompt = sum(call["prompt_tokens"] or 0 for call in calls)
    completion = sum(call["completion_tokens"] or 0 for call in calls)
    estimated_cost = None
    if (
        len(measured) == len(calls)
        and bool(calls)
        and input_rate is not None
        and output_rate is not None
    ):
        estimated_cost = (prompt * input_rate + completion * output_rate) / 1_000_000
    latency = sorted(row["latency_seconds"] for row in rows)
    field_count = sum(len(row["field_matches"]) for row in rows)
    abstention = [row for row in completed if row["expected_anomaly"] is None]
    return {
        "cases": len(rows),
        "completed": len(completed),
        "errors": len(rows) - len(completed),
        "completion_rate": ratio(len(completed), len(rows)),
        "detection": {
            "evaluated_binary_cases": len(labeled),
            "true_positive": tp,
            "false_positive": fp,
            "false_negative": fn,
            "true_negative": tn,
            "precision": ratio(tp, tp + fp),
            "recall": ratio(tp, tp + fn),
            "f1": ratio(2 * tp, 2 * tp + fp + fn),
            "accuracy_on_completed_cases": ratio(tp + tn, len(labeled)),
            "correct_binary_cases_per_attempt": ratio(
                tp + tn, sum(row["expected_anomaly"] is not None for row in rows)
            ),
            "insufficient_evidence_cases": len(abstention),
            "unsupported_finding_rate": ratio(
                sum(row["predicted_anomaly"] for row in abstention), len(abstention)
            ),
        },
        "extraction": {
            "fields": field_count,
            "exact_match_accuracy": ratio(
                sum(sum(row["field_matches"].values()) for row in rows), field_count
            ),
        },
        "retrieval": {"recall_at_5": statistics.mean(row["retrieval_recall"] for row in rows)},
        "evidence": {
            "accepted_quotes": sum(row["evidence_count"] for row in rows),
            "verification_failure_cases": sum(row["verification_failed"] for row in rows),
            "note": "Counts follow source/quote validation; they do not measure raw citation precision or entailment.",
        },
        "latency_seconds": {
            "p50": statistics.median(latency),
            "p95": latency[math.ceil(len(latency) * 0.95) - 1],
            "total_case_time": sum(latency),
        },
        "usage": {
            "calls": len(calls),
            "calls_with_usage": len(measured),
            "observed_prompt_tokens": prompt,
            "observed_completion_tokens": completion,
        },
        "cost": {
            "estimated_list_price_usd": estimated_cost,
            "input_usd_per_million": input_rate,
            "output_usd_per_million": output_rate,
            "note": "Optional base list-price estimate only. Subscription charges, allowances, cache discounts, time/region multipliers, and actual billing are not measured. Missing usage leaves the estimate null.",
        },
    }


async def evaluate(case: Case, references: list[dict], settings: Settings, repeat: int) -> dict:
    client = ModelClient(settings)
    started = time.perf_counter()
    row: dict[str, Any] = {
        "id": case.id,
        "repeat": repeat,
        "expected_anomaly": case.expected_anomaly,
        "status": "error",
        "predicted_anomaly": None,
        "field_matches": dict.fromkeys(case.expected_fields, False),
        "retrieval_recall": 0.0,
        "evidence_count": 0,
        "verification_failed": False,
        "calls": [],
    }

    async def call(phase, operation):
        before = time.perf_counter()
        try:
            return await operation
        finally:
            usage = client.last_usage or {}
            numeric = {}
            for name in ("prompt_tokens", "completion_tokens"):
                value = usage.get(name)
                numeric[name] = value if type(value) is int and value >= 0 else None
            row["calls"].append(
                {"phase": phase, "latency_seconds": time.perf_counter() - before, **numeric}
            )

    try:
        # Only source text reaches extraction; labels never enter model messages.
        document = await call(
            "extraction", client.extract(case.document.filename, case.document.raw_text)
        )
        actual = document.model_dump(mode="json")
        row["field_matches"] = {
            field: actual[field] == expected for field, expected in case.expected_fields.items()
        }
        refs = retrieve(" ".join([document.diagnosis or "", document.procedure or ""]), references)
        gold = set(case.relevant_reference_ids)
        row["retrieval_recall"] = len(gold & {r["id"] for r in refs}) / len(gold)
        row["retrieved_reference_ids"] = [r["id"] for r in refs]
        if not refs:
            row["error"] = "no_relevant_references"
            return row
        findings, warnings = await call("analysis", client.medical_findings([document], refs))
        row["verification_failed"] = bool(warnings)
        if warnings:
            row["error"] = "unverifiable_model_findings"
            return row
        row.update(
            status="completed",
            predicted_anomaly=bool(findings),
            evidence_count=sum(len(f.evidence) for f in findings),
        )
    except ModelError:
        # Do not persist exception text, prompts, source data, keys, or upstream bodies.
        row["error"] = "model_request_or_schema_error"
    finally:
        row["latency_seconds"] = time.perf_counter() - started
    return row


async def run_suite(suite: Suite, settings: Settings, repeats: int, concurrency: int) -> list[dict]:
    semaphore = asyncio.Semaphore(concurrency)

    async def one(case, repeat):
        async with semaphore:
            row = await evaluate(case, [r.model_dump() for r in suite.references], settings, repeat)
            print(f"{case.id} repeat={repeat}: {row['status']}", flush=True)
            return row

    return await asyncio.gather(
        *(one(case, repeat) for repeat in range(1, repeats + 1) for case in suite.cases)
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--live", action="store_true", help="Authorize calls that consume provider quota."
    )
    parser.add_argument("--suite", type=Path, default=ROOT / "benchmarks/claims-v1.json")
    parser.add_argument("--output", type=Path, default=ROOT / "data/benchmarks/latest.json")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--concurrency", type=int, default=1)
    parser.add_argument("--input-usd-per-million", type=float)
    parser.add_argument("--output-usd-per-million", type=float)
    args = parser.parse_args()
    if not args.live:
        parser.error(
            "Pass --live to explicitly authorize provider usage. Unit tests never call a provider."
        )
    if not 1 <= args.repeats <= 5 or not 1 <= args.concurrency <= 3:
        parser.error("Use 1-5 repeats and 1-3 concurrent cases.")
    rates = [args.input_usd_per_million, args.output_usd_per_million]
    if (rates[0] is None) != (rates[1] is None) or any(
        r is not None and (not math.isfinite(r) or r < 0) for r in rates
    ):
        parser.error("Provide both nonnegative, finite list-price rates, or neither.")
    try:
        raw = args.suite.read_bytes()
        suite = Suite.model_validate_json(raw)
    except (OSError, ValidationError) as exc:
        parser.error(f"Cannot load benchmark suite: {exc}")
    settings = Settings()
    if not settings.ai_ready or settings.demo_mode:
        parser.error("Configure a model API key/model and set DEMO_MODE=false.")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    dirty = bool(
        subprocess.check_output(
            ["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT, text=True
        ).strip()
    )
    started = time.perf_counter()
    rows = asyncio.run(run_suite(suite, settings, args.repeats, args.concurrency))
    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "git_revision": revision,
        "tracked_worktree_dirty": dirty,
        "suite_version": suite.version,
        "suite_sha256": hashlib.sha256(raw).hexdigest(),
        "scope": suite.scope,
        "limitations": "Small synthetic functional evaluation with authored labels; not independent clinical/BPJS validation. Labels and source text are separate. Insufficient-evidence cases are excluded from binary detection metrics. Errors remain visible and reduce completion/strict accuracy. Repeated cases are not independent samples. OCR is not evaluated by this text benchmark.",
        "model": settings.llm_model,
        "provider_host": urlsplit(settings.llm_base_url).hostname,
        "configuration": {
            "json_mode": settings.llm_json_mode,
            "timeout_seconds": settings.llm_timeout,
            "retrieval_limit": 5,
        },
        "repeats": args.repeats,
        "concurrency": args.concurrency,
        "wall_seconds": time.perf_counter() - started,
        "metrics": summarize(rows, *rates),
        "results": rows,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "metrics": report["metrics"]}, indent=2))
    if report["metrics"]["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
