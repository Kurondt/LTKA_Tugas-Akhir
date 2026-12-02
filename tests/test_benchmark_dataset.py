import asyncio
import io
import sys

import pytest
from PIL import Image

from ai_service.config import Settings
from ai_service.models import Document
from ai_service.provider import ModelError
from scripts import benchmark_dataset as benchmark


def make_case(variant="baseline", split="test", patient="SYNTHETIC"):
    return benchmark.Case(
        id=f"{patient}-{variant}-{split}",
        documents=[
            Document(
                filename="form.txt",
                participant_id=patient,
                raw_text="Participant ID: SYNTHETIC",
                currency="USD",
            )
        ],
        benchmark=benchmark.Labels(
            variant=variant,
            split=split,
            beneficiary_id=patient,
            label_type="synthetic_injection",
            clinical_correctness_verified=False,
        ),
    )


def test_selection_balances_variants_and_enforces_patient_partition():
    cases = [make_case(v, patient=p) for p in ("A", "B") for v in benchmark.EXPECTED_CHECKS]
    dataset = benchmark.Dataset(manifest={}, cases=cases)
    selected = benchmark.select_cases(dataset, "test", 4)
    assert {c.benchmark.variant for c in selected} == set(benchmark.EXPECTED_CHECKS)
    dataset.cases.append(make_case(split="development", patient="A"))
    with pytest.raises(ValueError, match="crosses"):
        benchmark.select_cases(dataset, "test", 4)
    dataset.cases = [cases[0], cases[0]]
    with pytest.raises(ValueError, match="unique"):
        benchmark.select_cases(dataset, "test", 4)
    dataset.cases = [make_case(split="development")]
    with pytest.raises(ValueError, match="No cases"):
        benchmark.select_cases(dataset, "test", 4)


@pytest.mark.parametrize("format_name", ["text", "png", "jpeg", "pdf"])
def test_raster_fixtures_are_real_files(format_name):
    content = benchmark.render_document("Synthetic claim\nUSD 123.45", format_name)
    if format_name == "text":
        assert content == b"Synthetic claim\nUSD 123.45"
    elif format_name == "pdf":
        assert content.startswith(b"%PDF")
    else:
        with Image.open(io.BytesIO(content)) as image:
            assert image.format == format_name.upper()
            assert image.width == 1600


def test_word_error_rate_counts_substitution_insertion_and_deletion():
    assert benchmark.word_errors("one two three", "one three four five") == (3, 3)
    assert benchmark.word_errors("one\n two", "one two") == (0, 2)


@pytest.mark.parametrize("format_name", ["png", "jpeg", "pdf"])
def test_generated_scans_use_the_document_reader_and_report_ocr_metrics(monkeypatch, format_name):
    case = make_case()

    class Model:
        last_usage = {"prompt_tokens": 4, "completion_tokens": 2}

        def __init__(self, settings):
            self.settings = settings

        async def ocr(self, data_url):
            assert data_url.startswith("data:image/png;base64,")
            return case.documents[0].raw_text

        async def extract(self, filename, text):
            return Document(filename=filename, participant_id="SYNTHETIC", currency="USD")

    monkeypatch.setattr(benchmark, "ModelClient", Model)
    row = asyncio.run(benchmark.evaluate(case, Settings(vision_enabled=True), format_name))
    metrics = benchmark.summarize([row], format_name)
    assert metrics["completed"] == 1 and metrics["field_exact_match"] == 1
    assert metrics["ocr_word_error_rate"] == 0
    assert metrics["ocr_source_words"] == 3
    assert metrics["usage"]["calls"] == 2


def test_live_evaluation_never_passes_labels_and_detects_extraction_damage(monkeypatch):
    case = make_case("identity_mismatch")
    case.documents.append(
        Document(
            filename="payment.txt",
            participant_id="OTHER",
            currency="USD",
            raw_text="Participant ID: OTHER",
        )
    )
    seen = []

    class Model:
        last_usage = {"prompt_tokens": 4, "completion_tokens": 2}

        def __init__(self, settings):
            pass

        async def extract(self, filename, text):
            seen.append((filename, text))
            return Document(filename=filename, currency="USD", participant_id=text.split(": ")[1])

    monkeypatch.setattr(benchmark, "ModelClient", Model)
    row = asyncio.run(benchmark.evaluate(case, Settings(), "text"))
    assert row["status"] == "completed" and row["correct_rules"]
    assert row["matched_fields"] == row["fields"]
    assert all(
        "identity_mismatch" not in str(item) and "synthetic_injection" not in str(item)
        for item in seen
    )
    case.documents[1].raw_text = "Participant ID: SYNTHETIC"
    row = asyncio.run(benchmark.evaluate(case, Settings(), "text"))
    assert not row["correct_rules"]
    assert row["matched_fields"] < row["fields"]


def test_failures_are_visible_and_never_store_provider_error_text(monkeypatch):
    class Model:
        last_usage = None

        def __init__(self, settings):
            pass

        async def extract(self, filename, text):
            raise ModelError("secret-key upstream response")

    monkeypatch.setattr(benchmark, "ModelClient", Model)
    row = asyncio.run(benchmark.evaluate(make_case(), Settings(), "text"))
    assert row["status"] == "error"
    assert "secret-key" not in str(row)
    metrics = benchmark.summarize([row], "text")
    assert metrics["errors"] == 1
    assert metrics["exact_rule_set_accuracy_per_attempt"] == 0
    assert metrics["usage"]["calls_with_usage"] == 0


def test_cli_requires_explicit_live_flag(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["benchmark_dataset"])
    with pytest.raises(SystemExit) as error:
        benchmark.main()
    assert error.value.code == 2


def test_unattempted_fields_remain_in_denominator_after_source_mismatch(monkeypatch):
    from ai_service.provider import ExtractionEvidenceError

    case = make_case("date_order")
    case.documents.append(
        Document(filename="second.txt", currency="USD", raw_text="Synthetic second source")
    )

    class Model:
        last_usage = None

        def __init__(self, settings):
            pass

        async def extract(self, filename, text):
            raise ExtractionEvidenceError("Date mismatch")

    monkeypatch.setattr(benchmark, "ModelClient", Model)
    row = asyncio.run(benchmark.evaluate(case, Settings(), "text"))
    metrics = benchmark.summarize([row], "text")
    assert row["error"] == "extraction_source_mismatch"
    assert row["fields"] == 24
    assert metrics["field_exact_match"] == 0
    assert metrics["populated_field_exact_match"] == 0
    assert metrics["exact_rule_set_accuracy_per_attempt"] == 0
    assert metrics["observed_missing_fields"] == 0
    assert metrics["hallucination_rate_on_observed_missing_fields"] is None
