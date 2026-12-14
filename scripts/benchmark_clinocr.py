"""Evaluate public human-audited clinical OCR transcriptions through Sentinel's reader."""

import argparse
import asyncio
import hashlib
import io
import json
import math
import re
import statistics
import subprocess
import time
import zipfile
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from PIL import Image
from pydantic import BaseModel, TypeAdapter

from ai_service.config import ROOT, Settings
from ai_service.documents import MAX_BYTES, read_pages
from ai_service.provider import ModelClient, ModelError
from scripts.benchmark_helpers import word_errors
from scripts.public_sources import pinned_download

SOURCE_URL = (
    "https://github.com/ClinOCR-Bench/ClinOCR-Bench/releases/download/v1.0/ClinOCR-Bench-v1.0.zip"
)
SOURCE_SHA = "ce1d231138050abf7f458ba5e6bd75c6ee2f3832b72f22296843da4c5ba45457"
SUBSETS = ("normal", "handwriting", "poor", "rotated", "tables", "mixed")


class Scan(BaseModel):
    doc_id: str
    subset: str
    template: int
    sample: int
    image: str
    ground_truth: str


def load_scans(archive: zipfile.ZipFile, limit: int) -> list[Scan]:
    lookup = "ClinOCR-Bench/oneshot_lookup.json"
    if archive.getinfo(lookup).file_size > 1024 * 1024:
        raise ValueError("OCR lookup exceeds its size limit.")
    scans = TypeAdapter(list[Scan]).validate_json(archive.read(lookup))
    if len({s.doc_id for s in scans}) != len(scans) or any(s.subset not in SUBSETS for s in scans):
        raise ValueError("Duplicate IDs or unknown OCR subsets.")
    groups = [
        sorted(
            (s for s in scans if s.subset == subset),
            key=lambda s: hashlib.sha256(s.doc_id.encode()).hexdigest(),
        )
        for subset in SUBSETS
    ]
    return [group[i] for i in range(max(map(len, groups))) for group in groups if i < len(group)][
        :limit
    ]


def member(archive: zipfile.ZipFile, name: str, max_bytes: int) -> bytes:
    # Read only named members; never extract an upstream archive to the filesystem.
    if name.startswith("/") or ".." in Path(name).parts or "\\" in name:
        raise ValueError("Unsafe archive member path.")
    info = archive.getinfo("ClinOCR-Bench/" + name)
    if info.file_size > max_bytes:
        raise ValueError("OCR member exceeds its size limit.")
    return archive.read(info)


def numeric_tokens(text: str) -> Counter:
    return Counter(re.findall(r"\b\d+(?:[./:\-]\d+)*%?", text))


async def evaluate(scan: Scan, archive: zipfile.ZipFile, settings: Settings) -> dict:
    gold_raw = member(archive, scan.ground_truth, 100000)
    gold = gold_raw.decode("utf-8-sig")
    image = member(archive, scan.image, MAX_BYTES)
    model = ModelClient(settings)
    started = time.perf_counter()
    row: dict[str, Any] = {
        "id": scan.doc_id,
        "subset": scan.subset,
        "template": scan.template,
        "status": "error",
        "source_words": len(gold.split()),
        "word_errors": None,
        "numeric_tokens": sum(numeric_tokens(gold).values()),
        "matched_numeric_tokens": 0,
        "image_sha256": hashlib.sha256(image).hexdigest(),
        "ground_truth_sha256": hashlib.sha256(gold_raw).hexdigest(),
    }
    try:
        with Image.open(io.BytesIO(image)) as source:
            output = io.BytesIO()
            source.convert("RGB").save(output, format="PDF", resolution=144)
        text = "\n".join(await read_pages("scan.pdf", output.getvalue(), model))
        errors, _ = word_errors(gold, text)
        row.update(
            status="completed",
            word_errors=errors,
            matched_numeric_tokens=sum((numeric_tokens(gold) & numeric_tokens(text)).values()),
        )
    except (ModelError, ValueError):
        row["error"] = "ocr_or_ingestion_error"
    finally:
        row["latency_seconds"] = time.perf_counter() - started
        usage = model.last_usage or {}
        row["usage"] = {
            key: value if type(value := usage.get(key)) is int and value >= 0 else None
            for key in ("prompt_tokens", "completion_tokens")
        }
    return row


def summarize(rows: list[dict]) -> dict:
    completed = [r for r in rows if r["status"] == "completed"]
    words = sum(r["source_words"] for r in completed)
    latency = sorted(r["latency_seconds"] for r in rows)
    per_subset = {}
    for subset in SUBSETS:
        group = [r for r in rows if r["subset"] == subset]
        successful = [r for r in group if r["status"] == "completed"]
        source_words = sum(r["source_words"] for r in successful)
        per_subset[subset] = {
            "cases": len(group),
            "completed": len(successful),
            "word_error_rate": sum(r["word_errors"] for r in successful) / source_words
            if source_words
            else None,
        }
    numbers = sum(r["numeric_tokens"] for r in rows)
    return {
        "cases": len(rows),
        "completed": len(completed),
        "errors": len(rows) - len(completed),
        "word_error_rate_on_completed": sum(r["word_errors"] for r in completed) / words
        if words
        else None,
        "macro_word_error_rate_on_completed": statistics.mean(
            r["word_errors"] / r["source_words"] for r in completed if r["source_words"]
        )
        if words
        else None,
        "numeric_token_recall_per_attempt": sum(r["matched_numeric_tokens"] for r in rows) / numbers
        if numbers
        else None,
        "per_subset": per_subset,
        "latency_seconds": {
            "p50": statistics.median(latency),
            "p95": latency[math.ceil(len(rows) * 0.95) - 1],
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--live", action="store_true")
    parser.add_argument("--limit", type=int, default=12)
    parser.add_argument("--output", type=Path, default=ROOT / "data/benchmarks/clinocr.json")
    args = parser.parse_args()
    if not args.live:
        parser.error("Pass --live to authorize provider usage.")
    if not 1 <= args.limit <= 328:
        parser.error("--limit must be between 1 and 328.")
    settings = Settings()
    if not settings.ai_ready or settings.demo_mode:
        parser.error("Configure a model and API key with DEMO_MODE=false.")
    settings = settings.model_copy(update={"vision_enabled": True})
    path = ROOT / "data/clinocr/sample.zip"
    try:
        pinned_download(SOURCE_URL, path, SOURCE_SHA, 150 * 1024 * 1024, args.download)
    except (OSError, ValueError) as exc:
        parser.error(f"Cannot load ClinOCR-Bench: {exc}")

    async def run() -> list[dict]:
        rows = []
        with zipfile.ZipFile(path) as archive:
            for scan in load_scans(archive, args.limit):
                row = await evaluate(scan, archive, settings)
                rows.append(row)
                print(f"{scan.doc_id}: {row['status']}", flush=True)
        return rows

    rows = asyncio.run(run())
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "git_revision": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
        "tracked_worktree_dirty": bool(
            subprocess.check_output(
                ["git", "status", "--porcelain", "--untracked-files=no"], cwd=ROOT
            )
        ),
        "source_url": SOURCE_URL,
        "source_sha256": SOURCE_SHA,
        "model": settings.llm_model,
        "provider_host": urlsplit(settings.llm_base_url).hostname,
        "partition": "Upstream evaluation entries in oneshot_lookup.json; exemplars are excluded and never sent. Deterministic hash order, balanced across six subsets. Template-aware upstream roles, not a new template-disjoint split.",
        "limitations": "ClinOCR-Bench v1.0 has synthetic realistic-looking documents with author-reported human-audited transcriptions, not original hospital records. Zero-shot OCR uses Sentinel's actual reader without example transcriptions. Strict WER normalizes whitespace only and is affected by table/reading order and formatting; it can exceed 1. Failed attempts are excluded from WER but remain errors and reduce numeric recall. Numeric token recall is a lexical multiset measure, not field alignment, correct units, dates, or clinical safety. This does not validate diagnosis/procedure extraction or claim decisions.",
        "metrics": summarize(rows),
        "results": rows,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps({"output": str(args.output), "metrics": report["metrics"]}, indent=2))
    if report["metrics"]["errors"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
