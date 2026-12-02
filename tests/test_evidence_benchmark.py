import hashlib
import json
import sys

import pytest
from fastapi.testclient import TestClient

from ai_service.config import Settings
from ai_service.main import create_app
from ai_service.provider import ModelError
from scripts import benchmark_evidence as benchmark
from scripts.prepare_evidence import cms_cases, pubmed_cases
from scripts.public_sources import pinned_download


def public_fixture():
    # Fictional biomedical content; real abstracts are downloaded only for live evaluation.
    return {
        "100": {
            "QUESTION": "Does fictional treatment Amber change fictional marker Cobalt?",
            "CONTEXTS": ["The fictional Amber trial found no change in marker Cobalt."],
            "final_decision": "no",
            "LONG_ANSWER": "GOLD_CONCLUSION_MUST_NOT_ENTER_MODEL_INPUT",
            "reasoning_required_pred": "GOLD_PREDICTION",
        },
        "200": {
            "QUESTION": "Does fictional Moss improve fictional Lumen?",
            "CONTEXTS": ["The fictional Moss trial reported an improvement in fictional Lumen."],
            "final_decision": "yes",
            "LONG_ANSWER": "GOLD_OTHER_CONCLUSION",
        },
    }


def suite_fixture():
    cases, references = pubmed_cases(public_fixture(), {"100": "no"})
    return benchmark.Suite(
        manifest={"label_origin": "Synthetic unit-test labels"}, cases=cases, references=references
    )


def test_pubmed_preparation_preserves_external_labels_and_excludes_conclusions():
    cases, references = pubmed_cases(public_fixture(), {"100": "no"})
    assert [(c["id"], c["expected_answer"], c["split"]) for c in cases] == [
        ("100", "no", "test"),
        ("200", "yes", "development"),
    ]
    assert "GOLD_" not in json.dumps(references)
    assert all(c["gold_reference_ids"] for c in cases)
    with pytest.raises(ValueError):
        pubmed_cases(public_fixture(), {"100": "yes"})
    with pytest.raises(ValueError):
        pubmed_cases(public_fixture(), {"999": "no"})


def test_cms_page_metadata_and_gold_labels_are_traceable():
    cases, references = cms_cases(
        ["Fictional policy first page.", "Fictional policy second page."],
        {
            "cases": [
                {
                    "id": "one",
                    "question": "Is fictional Amber covered?",
                    "expected_answer": "no",
                    "pages": [2],
                }
            ]
        },
    )
    gold = set(cases[0]["gold_reference_ids"])
    assert all(r["page"] == 2 for r in references if r["id"] in gold)
    assert cases[0]["expected_answer"] == "no"
    with pytest.raises(ValueError):
        cms_cases(["Only one page"], {"cases": [{"pages": [99]}]})


@pytest.mark.parametrize("mode", ["retrieved", "gold-only"])
def test_benchmark_exercises_real_assistant_route_without_gold_answer_leakage(monkeypatch, mode):
    suite = suite_fixture()
    app = create_app(Settings(_env_file=None, llm_api_key="test-only", llm_model="test-only"))
    seen = []

    async def response(system, user):
        seen.append(user)
        payload = json.loads(user)
        source, text = next(
            (key, text) for key, text in payload["sources"].items() if "Cobalt" in text
        )
        return {
            "answer": "No. The trial found no change.",
            "citations": [{"source": source, "quote": text}],
        }

    monkeypatch.setattr(app.state.model, "json", response)
    with TestClient(app) as client:
        row = benchmark.evaluate(suite.cases[0], suite, client, mode)
    assert row["status"] == "completed" and row["predicted_answer"] == "no"
    assert row["gold_source_retrieved"] and row["gold_source_cited"]
    assert "expected_answer" not in seen[0] and "GOLD_" not in seen[0]
    assert "LONG_ANSWER" not in seen[0]


def test_invalid_citations_do_not_become_successful_answers(monkeypatch):
    suite = suite_fixture()
    app = create_app(Settings(_env_file=None, llm_api_key="test-only", llm_model="test-only"))

    async def response(*args):
        return {
            "answer": "No.",
            "citations": [{"source": "invented", "quote": "Invented evidence"}],
        }

    monkeypatch.setattr(app.state.model, "json", response)
    with TestClient(app) as client:
        row = benchmark.evaluate(suite.cases[0], suite, client, "retrieved")
    assert row["status"] == "error" and row["predicted_answer"] is None
    metrics = benchmark.summarize([row])
    assert metrics["answer_accuracy_per_attempt"] == 0
    assert metrics["errors"] == 1


def test_metrics_include_wrong_answers_and_request_failures():
    base = {
        "retrieved_reference_ids": ["source"],
        "gold_source_retrieved": True,
        "gold_source_cited": True,
        "verified_citations": 1,
        "latency_seconds": 1,
    }
    rows = [
        {**base, "expected_answer": "yes", "predicted_answer": "yes", "status": "completed"},
        {**base, "expected_answer": "no", "predicted_answer": "yes", "status": "completed"},
        {**base, "expected_answer": "maybe", "predicted_answer": None, "status": "error"},
    ]
    metrics = benchmark.summarize(rows)
    assert metrics["answer_accuracy_per_attempt"] == pytest.approx(1 / 3)
    assert metrics["accuracy_on_completed"] == 0.5
    assert metrics["per_class"]["yes"]["precision"] == 0.5
    assert metrics["per_class"]["maybe"]["recall"] == 0
    assert metrics["confusion"]["maybe"]["error"] == 1
    assert metrics["accuracy_wilson_95"][0] < 1 / 3 < metrics["accuracy_wilson_95"][1]


def test_provider_failure_does_not_count_as_an_observed_retrieval_miss(monkeypatch):
    suite = suite_fixture()
    app = create_app(Settings(_env_file=None, llm_api_key="test-only", llm_model="test-only"))

    async def response(*args):
        raise ModelError("Unavailable")

    monkeypatch.setattr(app.state.model, "json", response)
    with TestClient(app) as client:
        failed = benchmark.evaluate(suite.cases[0], suite, client, "retrieved")
    assert failed["error"] == "worker_or_provider_error"
    assert failed["gold_source_retrieved"] is None
    metrics = benchmark.summarize([failed])
    assert metrics["retrieval_unobserved_cases"] == 1
    assert metrics["gold_source_retrieved_at_5"] is None
    observed = {
        **failed,
        "retrieved_reference_ids": ["gold"],
        "gold_source_retrieved": True,
    }
    metrics = benchmark.summarize([failed, observed])
    assert metrics["retrieval_observed_cases"] == 1
    assert metrics["gold_source_retrieved_at_5"] == 1
    assert metrics["gold_source_available_per_attempt"] == 0.5
    assert metrics["answer_accuracy_per_attempt"] == 0
    missed = {**observed, "retrieved_reference_ids": [], "gold_source_retrieved": False}
    metrics = benchmark.summarize([failed, observed, missed])
    assert metrics["retrieval_observed_cases"] == 2
    assert metrics["gold_source_retrieved_at_5"] == 0.5
    assert metrics["gold_source_available_per_attempt"] == pytest.approx(1 / 3)


def test_checksum_mismatch_prevents_use_of_changed_cached_sources(tmp_path):
    path = tmp_path / "source.json"
    path.write_bytes(b"tampered")
    with pytest.raises(ValueError, match="checksum"):
        pinned_download(
            "https://invalid.example/unused",
            path,
            hashlib.sha256(b"expected").hexdigest(),
            100,
            False,
        )
    assert path.read_bytes() == b"tampered"
    with pytest.raises(ValueError, match="missing"):
        pinned_download(
            "https://invalid.example/unused", tmp_path / "missing", "unused", 100, False
        )


def test_evidence_cli_never_calls_provider_without_live_flag(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["benchmark_evidence", "pubmedqa"])
    with pytest.raises(SystemExit) as error:
        benchmark.main()
    assert error.value.code == 2
