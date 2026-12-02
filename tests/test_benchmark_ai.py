import asyncio
import copy
import json
import sys

import httpx
import pytest
from pydantic import ValidationError

from ai_service.config import ROOT, Settings
from ai_service.models import Document, Evidence, Finding
from ai_service.provider import ModelClient, ModelError
from scripts import benchmark_ai


def suite():
    return benchmark_ai.Suite.model_validate_json((ROOT / "benchmarks/claims-v1.json").read_bytes())


def test_suite_contains_independent_positive_negative_and_insufficient_evidence_labels():
    cases = suite().cases
    assert len(cases) == 12
    assert sum(c.expected_anomaly is True for c in cases) == 4
    assert sum(c.expected_anomaly is False for c in cases) == 6
    assert sum(c.expected_anomaly is None for c in cases) == 2


@pytest.mark.parametrize(
    "problem", ["duplicate_case", "duplicate_reference", "unknown_reference", "invalid_field"]
)
def test_suite_rejects_unusable_labels(problem):
    data = suite().model_dump()
    if problem == "duplicate_case":
        data["cases"].append(copy.deepcopy(data["cases"][0]))
    elif problem == "duplicate_reference":
        data["references"].append(copy.deepcopy(data["references"][0]))
    elif problem == "unknown_reference":
        data["cases"][0]["relevant_reference_ids"] = ["missing"]
    else:
        data["cases"][0]["expected_fields"] = {"raw_text": "Must not score input echoing."}
    with pytest.raises(ValidationError):
        benchmark_ai.Suite.model_validate(data)


def sample_rows():
    rows = []
    for expected, predicted, status in [
        (True, True, "completed"),
        (False, True, "completed"),
        (True, False, "completed"),
        (False, False, "completed"),
        (None, True, "completed"),
        (True, None, "error"),
    ]:
        rows.append(
            {
                "status": status,
                "expected_anomaly": expected,
                "predicted_anomaly": predicted,
                "calls": [{"prompt_tokens": 10, "completion_tokens": 2}],
                "latency_seconds": len(rows) + 1,
                "field_matches": {"diagnosis": status == "completed"},
                "retrieval_recall": 0.5,
                "evidence_count": 2 if predicted else 0,
                "verification_failed": status == "error",
            }
        )
    return rows


def test_metrics_include_false_predictions_failures_and_abstention_without_inflating_accuracy():
    metrics = benchmark_ai.summarize(sample_rows(), 1, 2)
    detection = metrics["detection"]
    assert [
        detection[k] for k in ["true_positive", "false_positive", "false_negative", "true_negative"]
    ] == [1, 1, 1, 1]
    assert detection["precision"] == detection["recall"] == detection["f1"] == 0.5
    assert detection["accuracy_on_completed_cases"] == 0.5
    assert detection["correct_binary_cases_per_attempt"] == 0.4
    assert detection["unsupported_finding_rate"] == 1
    assert metrics["completion_rate"] == 5 / 6 and metrics["errors"] == 1
    assert metrics["extraction"]["exact_match_accuracy"] == 5 / 6
    assert metrics["retrieval"]["recall_at_5"] == 0.5
    assert metrics["latency_seconds"]["p50"] == 3.5 and metrics["latency_seconds"]["p95"] == 6
    assert metrics["cost"]["estimated_list_price_usd"] == pytest.approx(0.000084)


def test_missing_usage_or_rates_never_produces_a_zero_cost_claim():
    rows = sample_rows()
    assert benchmark_ai.summarize(rows, None, None)["cost"]["estimated_list_price_usd"] is None
    rows[0]["calls"][0]["prompt_tokens"] = None
    metrics = benchmark_ai.summarize(rows, 1, 2)
    assert metrics["cost"]["estimated_list_price_usd"] is None
    assert metrics["usage"]["calls_with_usage"] == 5
    assert metrics["usage"]["observed_completion_tokens"] == 12
    for row in rows:
        row["status"] = "error"
    assert benchmark_ai.summarize(rows, None, None)["detection"]["precision"] is None


def test_evaluation_scores_extraction_and_retrieval_without_sending_labels(monkeypatch):
    data = suite()
    case = data.cases[0]

    async def extract(self, filename, text):
        assert filename == "amber-mismatch.txt" and text == case.document.raw_text
        self.last_usage = {"prompt_tokens": 10, "completion_tokens": 5}
        return Document(filename=filename, raw_text=text, **case.expected_fields)

    async def findings(self, documents, references):
        assert len(documents) == 1 and any(r["id"] == "amber" for r in references)
        self.last_usage = {"prompt_tokens": 20, "completion_tokens": 7}
        return [
            Finding(
                code="clinical_mismatch",
                category="Test",
                severity="medium",
                title="Mismatch",
                explanation="Synthetic",
                origin="model",
                evidence=[Evidence(source="doc:1", quote="Amber surgery")],
            )
        ], []

    monkeypatch.setattr(ModelClient, "extract", extract)
    monkeypatch.setattr(ModelClient, "medical_findings", findings)
    row = asyncio.run(
        benchmark_ai.evaluate(
            case, [r.model_dump() for r in data.references], Settings(_env_file=None), 1
        )
    )
    assert row["status"] == "completed" and row["predicted_anomaly"]
    assert all(row["field_matches"].values()) and row["retrieval_recall"] == 1
    assert row["calls"][1]["completion_tokens"] == 7


@pytest.mark.parametrize("failure", ["provider", "no_references", "invalid_evidence"])
def test_failed_evaluation_stays_an_error_without_recording_sensitive_exception_text(
    monkeypatch, failure
):
    data = suite()
    case = data.cases[0]

    async def extract(self, filename, text):
        if failure == "provider":
            raise ModelError("SECRET MUST NOT BE IN A REPORT")
        return Document(filename=filename, raw_text=text, **case.expected_fields)

    async def findings(self, documents, references):
        return [], ["Invalid source quote"]

    monkeypatch.setattr(ModelClient, "extract", extract)
    monkeypatch.setattr(ModelClient, "medical_findings", findings)
    refs = [] if failure == "no_references" else [r.model_dump() for r in data.references]
    row = asyncio.run(benchmark_ai.evaluate(case, refs, Settings(_env_file=None), 1))
    assert row["status"] == "error" and row["predicted_anomaly"] is None
    assert "SECRET" not in json.dumps(row)
    assert row["latency_seconds"] >= 0


@pytest.mark.parametrize(
    "arguments",
    [
        [],
        ["--live", "--repeats", "0"],
        ["--live", "--concurrency", "4"],
        ["--live", "--input-usd-per-million", "1"],
        ["--live", "--input-usd-per-million", "nan", "--output-usd-per-million", "1"],
    ],
)
def test_cli_rejects_unauthorized_or_invalid_usage_before_loading_configuration(
    monkeypatch, arguments
):
    monkeypatch.setattr(sys, "argv", ["benchmark_ai", *arguments])
    monkeypatch.setattr(benchmark_ai, "Settings", lambda: pytest.fail("Must validate CLI first"))
    with pytest.raises(SystemExit) as exc:
        benchmark_ai.main()
    assert exc.value.code == 2


def test_provider_usage_is_read_from_the_envelope_and_reset_after_a_failed_call(monkeypatch):
    original = httpx.AsyncClient
    count = 0

    def handler(request):
        nonlocal count
        count += 1
        if count == 2:
            return httpx.Response(429, json={"error": "quota"})
        return httpx.Response(
            200,
            json={
                "usage": {"prompt_tokens": 100, "completion_tokens": 20},
                "choices": [{"message": {"content": '{"ok":true}'}}],
            },
        )

    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kw: original(transport=httpx.MockTransport(handler), **kw),
    )
    client = ModelClient(Settings(_env_file=None, llm_api_key="test", llm_model="test"))
    assert asyncio.run(client.json("JSON", "Synthetic")) == {"ok": True}
    assert client.last_usage == {"prompt_tokens": 100, "completion_tokens": 20}
    with pytest.raises(ModelError):
        asyncio.run(client.json("JSON", "Synthetic"))
    assert client.last_usage is None


def test_live_cli_preserves_error_results_and_excludes_credentials(tmp_path, monkeypatch):
    destination = tmp_path / "results.json"
    monkeypatch.setattr(sys, "argv", ["benchmark_ai", "--live", "--output", str(destination)])
    monkeypatch.setattr(
        benchmark_ai,
        "Settings",
        lambda: Settings(
            _env_file=None, llm_api_key="private-benchmark-key", llm_model="test-model"
        ),
    )

    async def run(suite, settings, repeats, concurrency):
        assert repeats == concurrency == 1
        return sample_rows()

    monkeypatch.setattr(benchmark_ai, "run_suite", run)
    with pytest.raises(SystemExit) as exc:
        benchmark_ai.main()
    assert exc.value.code == 1
    report = json.loads(destination.read_text(encoding="utf-8"))
    assert report["metrics"]["errors"] == 1 and report["suite_sha256"]
    assert report["git_revision"] and report["model"] == "test-model"
    assert "private-benchmark-key" not in destination.read_text(encoding="utf-8")


def test_suite_repeats_and_concurrency_are_bounded(monkeypatch):
    active = peak = 0

    async def evaluate(case, references, settings, repeat):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        return {"id": case.id, "repeat": repeat, "status": "completed"}

    monkeypatch.setattr(benchmark_ai, "evaluate", evaluate)
    rows = asyncio.run(benchmark_ai.run_suite(suite(), Settings(_env_file=None), 2, 2))
    assert len(rows) == 24 and peak == 2
    assert len({(r["id"], r["repeat"]) for r in rows}) == 24
