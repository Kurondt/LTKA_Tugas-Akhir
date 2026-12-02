"""Measure live extraction, optional OCR, and administrative checks on prepared CMS claims."""

import argparse
import asyncio
import hashlib
import io
import json
import math
import re
import statistics
import subprocess
import textwrap
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel, Field

from ai_service.config import ROOT, Settings
from ai_service.documents import read_pages
from ai_service.models import Document
from ai_service.provider import ExtractionEvidenceError, ModelClient, ModelError
from ai_service.rules import check_rules
from scripts.verify_dataset import EXPECTED_CHECKS


class Labels(BaseModel):
    variant: Literal["baseline", "identity_mismatch", "amount_mismatch", "date_order"]
    split: Literal["development", "test"]
    beneficiary_id: str
    label_type: Literal["synthetic_injection"]
    clinical_correctness_verified: Literal[False]


class Case(BaseModel):
    id: str
    documents: list[Document] = Field(min_length=1, max_length=10)
    benchmark: Labels


class Dataset(BaseModel):
    manifest: dict[str, Any]
    cases: list[Case] = Field(min_length=1)


def select_cases(dataset: Dataset, split: str, limit: int) -> list[Case]:
    ids = set()
    partitions: dict[str, str] = {}
    for case in dataset.cases:
        if case.id in ids:
            raise ValueError("Case IDs must be unique.")
        ids.add(case.id)
        patient, partition = case.benchmark.beneficiary_id, case.benchmark.split
        if patient in partitions and partitions[patient] != partition:
            raise ValueError("A beneficiary crosses the development/test boundary.")
        partitions[patient] = partition
    groups = {
        variant: [
            c
            for c in dataset.cases
            if c.benchmark.split == split and c.benchmark.variant == variant
        ]
        for variant in EXPECTED_CHECKS
    }
    # Round robin includes each variant before taking a second example of one kind.
    selected = [
        group[i]
        for i in range(max(map(len, groups.values())))
        for group in groups.values()
        if i < len(group)
    ]
    if not selected:
        raise ValueError("No cases in the selected partition; prepare more beneficiaries.")
    return selected[:limit]


def render_document(text: str, format_name: str) -> bytes:
    if format_name == "text":
        return text.encode("utf-8")
    # Raster fixtures exercise the same image/PDF ingestion used by uploaded claims.
    lines = [part for line in text.splitlines() for part in textwrap.wrap(line, width=95) or [""]]
    image = Image.new("RGB", (1600, 80 + 32 * len(lines)), "white")
    draw = ImageDraw.Draw(image)
    draw.multiline_text(
        (35, 35), "\n".join(lines), font=ImageFont.load_default(size=23), fill="black", spacing=9
    )
    output = io.BytesIO()
    image.save(output, format={"png": "PNG", "jpeg": "JPEG", "pdf": "PDF"}[format_name])
    return output.getvalue()


def word_errors(expected: str, actual: str) -> tuple[int, int]:
    gold = re.findall(r"\S+", expected)
    predicted = re.findall(r"\S+", actual)
    previous = list(range(len(predicted) + 1))
    for i, word in enumerate(gold, 1):
        current = [i]
        for j, candidate in enumerate(predicted, 1):
            current.append(
                min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (word != candidate))
            )
        previous = current
    return previous[-1], len(gold)


async def evaluate(case: Case, settings: Settings, format_name: str) -> dict:
    expected_fields = [
        d.model_dump(mode="json", exclude={"raw_text", "filename"}) for d in case.documents
    ]
    model = ModelClient(settings)
    row: dict[str, Any] = {
        "id": case.id,
        "variant": case.benchmark.variant,
        "status": "error",
        "expected_rule_codes": sorted(EXPECTED_CHECKS[case.benchmark.variant]),
        "actual_rule_codes": [],
        "correct_rules": False,
        "fields": sum(len(fields) for fields in expected_fields),
        "matched_fields": 0,
        "field_matches": {},
        "populated_fields": 0,
        "matched_populated_fields": 0,
        "missing_fields": 0,
        "hallucinated_missing_fields": 0,
        "observed_missing_fields": 0,
        "word_errors": 0,
        "source_words": 0,
        "calls": [],
    }
    started = time.perf_counter()

    def record_usage(phase: str) -> None:
        usage = model.last_usage or {}
        row["calls"].append(
            {
                "phase": phase,
                **{
                    key: value if type(value := usage.get(key)) is int and value >= 0 else None
                    for key in ("prompt_tokens", "completion_tokens")
                },
            }
        )

    row["populated_fields"] = sum(
        v is not None and v != [] for fields in expected_fields for v in fields.values()
    )
    row["missing_fields"] = row["fields"] - row["populated_fields"]
    extracted = []
    try:
        for source, expected in zip(case.documents, expected_fields, strict=True):
            extension = "txt" if format_name == "text" else format_name
            filename = Path(source.filename).stem + "." + extension
            try:
                pages = await read_pages(
                    filename, render_document(source.raw_text, format_name), model
                )
            finally:
                if format_name != "text":
                    record_usage("ocr")
            text = "\n".join(pages)
            errors, words = word_errors(source.raw_text, text)
            row["word_errors"] += errors
            row["source_words"] += words
            try:
                document = await model.extract(filename, text)
            finally:
                record_usage("extraction")
            actual = document.model_dump(mode="json")
            matches = {field: actual[field] == value for field, value in expected.items()}
            row["field_matches"][source.filename] = matches
            row["matched_fields"] += sum(matches.values())
            row["matched_populated_fields"] += sum(
                matches[field]
                for field, value in expected.items()
                if value is not None and value != []
            )
            row["hallucinated_missing_fields"] += sum(
                not matches[field]
                for field, value in expected.items()
                if value is None or value == []
            )
            row["observed_missing_fields"] += sum(
                value is None or value == [] for value in expected.values()
            )
            extracted.append(document)
        actual_codes = {finding.code for finding in check_rules(extracted, [])}
        row.update(
            status="completed",
            actual_rule_codes=sorted(actual_codes),
            correct_rules=actual_codes == EXPECTED_CHECKS[case.benchmark.variant],
        )
    except ExtractionEvidenceError:
        row["error"] = "extraction_source_mismatch"
    except (ModelError, ValueError):
        row["error"] = "ocr_extraction_or_schema_error"
    finally:
        row["latency_seconds"] = time.perf_counter() - started
    return row


def summarize(rows: list[dict], format_name: str) -> dict:
    calls = [call for row in rows for call in row["calls"]]
    measured = [
        call
        for call in calls
        if all(call[k] is not None for k in ("prompt_tokens", "completion_tokens"))
    ]
    latency = sorted(row["latency_seconds"] for row in rows)
    fields = sum(row["fields"] for row in rows)
    words = sum(row["source_words"] for row in rows)
    populated = sum(row["populated_fields"] for row in rows)
    missing = sum(row["missing_fields"] for row in rows)
    observed_missing = sum(row["observed_missing_fields"] for row in rows)
    return {
        "cases": len(rows),
        "completed": sum(row["status"] == "completed" for row in rows),
        "errors": sum(row["status"] != "completed" for row in rows),
        "exact_rule_set_accuracy_per_attempt": sum(row["correct_rules"] for row in rows)
        / len(rows),
        "field_exact_match": sum(row["matched_fields"] for row in rows) / fields
        if fields
        else None,
        "evaluated_fields": fields,
        "populated_field_exact_match": sum(row["matched_populated_fields"] for row in rows)
        / populated
        if populated
        else None,
        "populated_fields": populated,
        "hallucinated_missing_fields": sum(row["hallucinated_missing_fields"] for row in rows),
        "missing_fields": missing,
        "observed_missing_fields": observed_missing,
        "hallucination_rate_on_observed_missing_fields": sum(
            row["hallucinated_missing_fields"] for row in rows
        )
        / observed_missing
        if observed_missing
        else None,
        "ocr_word_error_rate": sum(row["word_errors"] for row in rows) / words
        if words and format_name != "text"
        else None,
        "ocr_source_words": words if format_name != "text" else 0,
        "latency_seconds": {
            "p50": statistics.median(latency),
            "p95": latency[math.ceil(len(latency) * 0.95) - 1],
        },
        "usage": {
            "calls": len(calls),
            "calls_with_usage": len(measured),
            **{
                key: sum(call[key] or 0 for call in calls)
                for key in ("prompt_tokens", "completion_tokens")
            },
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Authorize provider quota consumption.")
    parser.add_argument("--dataset", type=Path, default=ROOT / "data/cms/cases.json")
    parser.add_argument("--output", type=Path, default=ROOT / "data/benchmarks/cms-latest.json")
    parser.add_argument("--split", choices=["development", "test"], default="test")
    parser.add_argument("--format", choices=["text", "png", "jpeg", "pdf"], default="text")
    parser.add_argument("--limit", type=int, default=4)
    args = parser.parse_args()
    if not args.live:
        parser.error(
            "Pass --live to authorize provider calls. Offline tests never call a provider."
        )
    if not 1 <= args.limit <= 40:
        parser.error("--limit must be between 1 and 40.")
    try:
        raw = args.dataset.read_bytes()
        dataset = Dataset.model_validate_json(raw)
        cases = select_cases(dataset, args.split, args.limit)
    except (OSError, ValueError) as exc:
        parser.error(f"Cannot load the prepared CMS dataset: {exc}")
    settings = Settings()
    if not settings.ai_ready or settings.demo_mode:
        parser.error("Configure a model API key/model and set DEMO_MODE=false.")
    if args.format != "text":
        settings = settings.model_copy(update={"vision_enabled": True})

    async def run() -> list[dict]:
        rows = []
        for case in cases:
            row = await evaluate(case, settings, args.format)
            rows.append(row)
            print(f"{case.id}: {row['status']}", flush=True)
        return rows

    rows = asyncio.run(run())
    report = {
        "metrics_version": "cms-evaluation-v2",
        "generated_at": datetime.now(UTC).isoformat(),
        "git_revision": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
        "tracked_worktree_dirty": bool(
            subprocess.check_output(
                ["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT
            )
        ),
        "dataset_sha256": hashlib.sha256(raw).hexdigest(),
        "source_manifest": dataset.manifest,
        "split": args.split,
        "format": args.format,
        "model": settings.llm_model,
        "provider_host": urlsplit(settings.llm_base_url).hostname,
        "scope": "Synthetic CMS-derived document extraction, administrative checks, and optional raster OCR. No clinical/RAG/fraud accuracy measurement. Variants are correlated; test partitions are patient-disjoint, not clinician-validated. Raster pages are generated, not original medical scans. Field matching is strict; failed and unattempted fields remain in extraction denominators. Populated fields are reported separately from empty fields. Hallucinated missing fields count observed nonempty predictions only; errors and unattempted fields are not counted as successful abstentions. OCR WER ignores whitespace only and covers successfully transcribed pages.",
        "metrics": summarize(rows, args.format),
        "results": rows,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "metrics": report["metrics"]}, indent=2))
    if report["metrics"]["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
