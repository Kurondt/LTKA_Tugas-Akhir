import asyncio
import io
import json
import sys
import zipfile

import pytest
from PIL import Image

from ai_service.config import Settings
from ai_service.provider import ModelError
from scripts import benchmark_clinocr as benchmark


@pytest.fixture
def scan_archive(tmp_path):
    buffer = io.BytesIO()
    Image.new("RGB", (200, 100), "white").save(buffer, format="JPEG")
    entries = []
    path = tmp_path / "scans.zip"
    with zipfile.ZipFile(path, "w") as archive:
        for subset in benchmark.SUBSETS:
            for sample in (2, 3):
                row = {
                    "doc_id": f"{subset}-{sample}",
                    "subset": subset,
                    "template": 1,
                    "sample": sample,
                    "image": f"scans/{subset}/{sample}.jpg",
                    "ground_truth": f"ground_truth/{subset}/{sample}.txt",
                }
                entries.append(row)
                archive.writestr("ClinOCR-Bench/" + row["image"], buffer.getvalue())
                archive.writestr(
                    "ClinOCR-Bench/" + row["ground_truth"], "Synthetic measurement 120 mg"
                )
        archive.writestr("ClinOCR-Bench/oneshot_lookup.json", json.dumps(entries))
    return path


def test_selection_covers_each_artifact_subset_before_repeating(scan_archive):
    with zipfile.ZipFile(scan_archive) as archive:
        scans = benchmark.load_scans(archive, 6)
        assert {s.subset for s in scans} == set(benchmark.SUBSETS)
        assert all(s.sample != 1 for s in scans)
        assert benchmark.load_scans(archive, 6) == scans
        with pytest.raises(ValueError, match="Unsafe"):
            benchmark.member(archive, "../private.txt", 100)
        with pytest.raises(ValueError, match="size"):
            benchmark.member(archive, scans[0].image, 1)


def test_ocr_scores_real_reader_output_against_unseen_gold_text(monkeypatch, scan_archive):
    seen = []

    class Model:
        last_usage = {"prompt_tokens": 10, "completion_tokens": 8}

        def __init__(self, settings):
            self.settings = settings

        async def ocr(self, data_url):
            seen.append(data_url)
            return "Synthetic measurement 12 mg"

    monkeypatch.setattr(benchmark, "ModelClient", Model)
    with zipfile.ZipFile(scan_archive) as archive:
        row = asyncio.run(
            benchmark.evaluate(
                benchmark.load_scans(archive, 1)[0],
                archive,
                Settings(_env_file=None, vision_enabled=True),
            )
        )
    assert len(seen) == 1 and seen[0].startswith("data:image/png;base64,")
    assert row["word_errors"] == 1 and row["source_words"] == 4
    metrics = benchmark.summarize([row])
    assert metrics["word_error_rate_on_completed"] == 0.25
    assert metrics["numeric_token_recall_per_attempt"] == 0
    assert "Synthetic measurement" not in json.dumps(row)


def test_failed_ocr_remains_visible_in_coverage_and_numeric_recall(monkeypatch, scan_archive):
    class Model:
        last_usage = None

        def __init__(self, settings):
            self.settings = settings

        async def ocr(self, data_url):
            raise ModelError("secret provider body")

    monkeypatch.setattr(benchmark, "ModelClient", Model)
    with zipfile.ZipFile(scan_archive) as archive:
        row = asyncio.run(
            benchmark.evaluate(benchmark.load_scans(archive, 1)[0], archive, Settings())
        )
    metrics = benchmark.summarize([row])
    assert metrics["errors"] == 1 and metrics["completed"] == 0
    assert metrics["word_error_rate_on_completed"] is None
    assert metrics["numeric_token_recall_per_attempt"] == 0
    assert "secret provider body" not in json.dumps(row)


def test_clinocr_cli_requires_provider_authorization(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["benchmark_clinocr"])
    with pytest.raises(SystemExit) as result:
        benchmark.main()
    assert result.value.code == 2
