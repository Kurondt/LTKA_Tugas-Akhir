"""Evaluate Sentinel's actual reference-assistant route against external answer labels."""

import argparse
import hashlib
import json
import math
import re
import statistics
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi.testclient import TestClient
from pydantic import BaseModel, Field, model_validator

from ai_service.config import ROOT, Settings
from ai_service.main import create_app

LABELS = ("yes", "no", "maybe")
METRICS_VERSION = "evidence-evaluation-v2"
QUESTION_PREFIX = "For this evidence-reading task, start your answer with exactly Yes, No, or Maybe, then explain briefly with citations. Use Maybe if the supplied evidence does not establish a yes/no answer. Research question: "


class Case(BaseModel):
    id: str
    question: str = Field(min_length=3, max_length=1700)
    expected_answer: Literal["yes", "no", "maybe"]
    split: Literal["test", "development"]
    gold_reference_ids: list[str] = Field(min_length=1)
    source_url: str


class Reference(BaseModel):
    id: str
    filename: str
    page: int = Field(ge=1)
    text: str = Field(min_length=1)


class Suite(BaseModel):
    manifest: dict[str, Any]
    cases: list[Case] = Field(min_length=1)
    references: list[Reference] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_sources(self):
        ids = {r.id for r in self.references}
        if len(ids) != len(self.references) or len({c.id for c in self.cases}) != len(self.cases):
            raise ValueError("Reference and case IDs must be unique.")
        if any(not set(c.gold_reference_ids) <= ids for c in self.cases):
            raise ValueError("A case refers to unknown evidence.")
        return self


def select_cases(suite: Suite, split: str, limit: int) -> list[Case]:
    groups = [
        sorted(
            (c for c in suite.cases if c.split == split and c.expected_answer == label),
            key=lambda c: hashlib.sha256(c.id.encode()).hexdigest(),
        )
        for label in LABELS
    ]
    selected = [
        group[i] for i in range(max(map(len, groups))) for group in groups if i < len(group)
    ]
    if not selected:
        raise ValueError("No cases in the selected partition.")
    return selected[:limit]


def evaluate(case: Case, suite: Suite, client: TestClient, mode: str) -> dict:
    chunks = [
        r.model_dump()
        for r in suite.references
        if mode == "retrieved" or r.id in case.gold_reference_ids
    ]
    started = time.perf_counter()
    response = client.post(
        "/internal/chat", json={"question": QUESTION_PREFIX + case.question, "chunks": chunks}
    )
    row: dict[str, Any] = {
        "id": case.id,
        "expected_answer": case.expected_answer,
        "predicted_answer": None,
        "status": "error",
        "gold_source_retrieved": None,
        "gold_source_cited": False,
        "verified_citations": 0,
        "latency_seconds": time.perf_counter() - started,
    }
    if response.status_code != 200:
        row["error"] = "worker_or_provider_error"
        return row
    data = response.json()
    retrieved = {r["id"] for r in data.get("references", [])}
    gold = set(case.gold_reference_ids)
    row["gold_source_retrieved"] = bool(retrieved & gold)
    row["retrieved_reference_ids"] = sorted(retrieved)
    citations = data.get("citations", [])
    # The production route has already validated source IDs and verbatim quotation membership.
    row["verified_citations"] = len(citations)
    row["gold_source_cited"] = any(c["source"] in gold for c in citations)
    match = re.match(r"^\s*(yes|no|maybe)\b", data.get("answer", ""), re.IGNORECASE)
    if not match or not citations:
        row["error"] = "missing_verdict_or_verified_evidence"
        return row
    row.update(status="completed", predicted_answer=match.group(1).lower())
    return row


def summarize(rows: list[dict]) -> dict:
    total = len(rows)
    completed = [r for r in rows if r["status"] == "completed"]
    retrieval_observed = [r for r in rows if "retrieved_reference_ids" in r]
    gold_retrieved = sum(bool(r["gold_source_retrieved"]) for r in retrieval_observed)
    correct = sum(r["predicted_answer"] == r["expected_answer"] for r in rows)
    confusion = {label: {prediction: 0 for prediction in (*LABELS, "error")} for label in LABELS}
    for row in rows:
        confusion[row["expected_answer"]][row["predicted_answer"] or "error"] += 1
    per_class = {}
    for label in LABELS:
        tp = confusion[label][label]
        fp = sum(confusion[other][label] for other in LABELS if other != label)
        fn = sum(confusion[label].values()) - tp
        support = sum(confusion[label].values())
        per_class[label] = {
            "support": support,
            "precision": tp / (tp + fp) if tp + fp else None,
            "recall": tp / support if support else None,
            "f1": 2 * tp / (2 * tp + fp + fn) if support else None,
        }
    accuracy = correct / total
    z = 1.96
    center = (accuracy + z * z / (2 * total)) / (1 + z * z / total)
    half = (
        z
        * math.sqrt(accuracy * (1 - accuracy) / total + z * z / (4 * total * total))
        / (1 + z * z / total)
    )
    latency = sorted(r["latency_seconds"] for r in rows)
    return {
        "cases": total,
        "completed": len(completed),
        "errors": total - len(completed),
        "answer_accuracy_per_attempt": accuracy,
        "accuracy_on_completed": correct / len(completed) if completed else None,
        "accuracy_wilson_95": [max(0, center - half), min(1, center + half)],
        "macro_f1": statistics.mean(m["f1"] for m in per_class.values() if m["f1"] is not None),
        "per_class": per_class,
        "confusion": confusion,
        "retrieval_observed_cases": len(retrieval_observed),
        "retrieval_unobserved_cases": total - len(retrieval_observed),
        "gold_source_retrieved_at_5": (
            gold_retrieved / len(retrieval_observed) if retrieval_observed else None
        ),
        "gold_source_available_per_attempt": gold_retrieved / total,
        "gold_source_cited_per_attempt": sum(r["gold_source_cited"] for r in rows) / total,
        "verified_citations": sum(r["verified_citations"] for r in rows),
        "latency_seconds": {
            "p50": statistics.median(latency),
            "p95": latency[math.ceil(total * 0.95) - 1],
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", choices=["pubmedqa", "cms"])
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--split", choices=["development", "test"], default="test")
    parser.add_argument("--mode", choices=["retrieved", "gold-only"], default="retrieved")
    parser.add_argument("--limit", type=int, default=30)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not args.live:
        parser.error("Pass --live to authorize provider quota consumption.")
    if not 1 <= args.limit <= 500:
        parser.error("--limit must be between 1 and 500.")
    path = ROOT / "data/evidence" / f"{args.source}.json"
    try:
        raw = path.read_bytes()
        suite = Suite.model_validate_json(raw)
        cases = select_cases(suite, args.split, args.limit)
    except (OSError, ValueError) as exc:
        parser.error(f"Cannot load evidence benchmark: {exc}")
    settings = Settings()
    if not settings.ai_ready or settings.demo_mode:
        parser.error("Configure a model and API key with DEMO_MODE=false.")
    app = create_app(settings)
    rows = []
    with TestClient(app) as client:
        for case in cases:
            # Clear usage before requests that might return before calling the model.
            app.state.model.last_usage = None
            row = evaluate(case, suite, client, args.mode)
            usage = app.state.model.last_usage or {}
            row["usage"] = {
                key: value if type(value := usage.get(key)) is int and value >= 0 else None
                for key in ("prompt_tokens", "completion_tokens")
            }
            rows.append(row)
            print(f"{case.id}: {row['status']}", flush=True)
    report = {
        "metrics_version": METRICS_VERSION,
        "generated_at": datetime.now(UTC).isoformat(),
        "git_revision": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
        "tracked_worktree_dirty": bool(
            subprocess.check_output(
                ["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT
            )
        ),
        "suite_sha256": hashlib.sha256(raw).hexdigest(),
        "manifest": suite.manifest,
        "model": settings.llm_model,
        "provider_host": urlsplit(settings.llm_base_url).hostname,
        "split": args.split,
        "mode": args.mode,
        "selection": "Deterministic label-balanced prefix of hash-sorted IDs. Corpus includes all prepared references. Not an official full-dataset leaderboard score.",
        "limitations": "Tests the actual /internal/chat route and BM25 retriever. Gold-only mode restricts available references but still uses that route's retriever. Source-ID and verbatim quote checks do not establish semantic entailment. Gold reference IDs mark an abstract or policy page, not expert evidence spans. Wilson intervals are descriptive for this selected sample; benchmark contamination, label ambiguity, and correlated questions remain possible. No clinical validation of claim adjudication, fraud detection, or hospital scan extraction is implied.",
        "metrics": summarize(rows),
        "results": rows,
    }
    output = args.output or ROOT / "data/benchmarks" / f"{args.source}-{args.mode}.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(output), "metrics": report["metrics"]}, indent=2))
    if report["metrics"]["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
