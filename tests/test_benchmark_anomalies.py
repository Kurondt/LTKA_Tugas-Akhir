import copy
import json
import sys

import pytest
from pydantic import ValidationError

from ai_service.config import ROOT, Settings
from ai_service.provider import ModelClient, ModelError
from scripts import benchmark_anomalies as benchmark


def suite():
    return benchmark.Suite.model_validate_json((ROOT / "benchmarks/anomalies-v1.json").read_bytes())


def settings():
    return Settings(_env_file=None, llm_api_key="test-only", llm_model="test-model")


def fake_provider(monkeypatch, data):
    documents = {d.raw_text: d for c in data.cases for d in c.documents}
    seen = []

    async def response(self, system, user):
        seen.append(user)
        self.last_usage = {"prompt_tokens": 10, "completion_tokens": 5}
        if system.startswith("Extract"):
            return documents[user].model_dump(mode="json", exclude={"filename", "raw_text"})
        payload = json.loads(user)
        document = payload["documents"][0]
        procedure = document["procedure"]
        if procedure not in {"Amber surgery", "Cobalt infusion"}:
            return {"findings": []}
        reference = next(r for r in payload["references"] if procedure in r["text"])
        return {
            "findings": [
                {
                    "code": "clinical_mismatch",
                    "category": "Diagnosis and procedure",
                    "severity": "medium",
                    "title": "Synthetic mismatch",
                    "explanation": "Fictional policy mismatch.",
                    "evidence": [
                        {"source": "doc:1", "quote": procedure},
                        {"source": reference["id"], "quote": reference["text"]},
                    ],
                }
            ]
        }

    monkeypatch.setattr(ModelClient, "json", response)
    return seen


def test_authored_suite_has_all_families_controls_history_and_unknown_labels():
    data = suite()
    assert len(data.cases) == 20
    assert sum(c.expected.duplicate for c in data.cases) == 3
    assert sum(c.expected.clinical is True for c in data.cases) == 3
    assert sum(c.expected.data for c in data.cases) == 7
    assert sum(c.expected.clinical is None for c in data.cases) == 1
    assert all(c.history for c in data.cases if c.expected.duplicate)
    assert any(len(c.documents) > 1 for c in data.cases)


@pytest.mark.parametrize("mode", ["reviewed", "raw"])
def test_duplicate_controls_preserve_resubmission_indicators_without_scoring_unknowns(
    monkeypatch, mode
):
    data = benchmark.Suite.model_validate_json(
        (ROOT / "benchmarks/duplicate-controls-v1.json").read_bytes()
    )
    fake_provider(monkeypatch, data)
    rows = [benchmark.evaluate(c, data, settings(), mode) for c in data.cases]
    assert all(r["status"] == "completed" for r in rows)
    metrics = benchmark.summarize(rows)
    duplicate = metrics["detection"]["combined"]["duplicate"]
    assert duplicate["true_positive"] == duplicate["true_negative"] == 8
    assert duplicate["false_positive"] == duplicate["false_negative"] == 0
    assert metrics["exact_rule_codes_per_attempt"] == 1
    for family in ("clinical", "data"):
        assert metrics["detection"]["combined"][family]["labeled_attempts"] == 0
        assert metrics["detection"]["combined"][family]["unknown_label_attempts"] == 16


@pytest.mark.parametrize(
    "problem", ["duplicate", "reference", "rule", "family", "source", "no_controls"]
)
def test_invalid_suite_is_rejected_before_model_usage(problem):
    data = suite().model_dump()
    if problem == "duplicate":
        data["cases"].append(copy.deepcopy(data["cases"][0]))
    elif problem == "reference":
        data["cases"][0]["relevant_reference_ids"] = ["unknown"]
    elif problem == "rule":
        data["cases"][0]["expected_rule_codes"] = ["unknown"]
    elif problem == "family":
        data["cases"][0]["expected"]["duplicate"] = True
    elif problem == "source":
        data["cases"][0]["documents"][0]["raw_text"] = ""
    else:
        for case in data["cases"]:
            case["expected"]["clinical"] = False
    with pytest.raises(ValidationError):
        benchmark.Suite.model_validate(data)


@pytest.mark.parametrize("mode", ["reviewed", "raw"])
def test_actual_routes_preserve_history_cross_document_and_model_findings(monkeypatch, mode):
    data = suite()
    seen = fake_provider(monkeypatch, data)
    rows = [benchmark.evaluate(c, data, settings(), mode) for c in data.cases]
    assert all(r["status"] == "completed" for r in rows)
    metrics = benchmark.summarize(rows)
    assert metrics["exact_rule_codes_per_attempt"] == 1
    for family in benchmark.FAMILIES:
        combined = metrics["detection"]["combined"][family]
        assert combined["precision_on_completed"] == combined["recall_on_completed"] == 1
        assert combined["false_positive"] == 0
    assert metrics["detection"]["rule"]["clinical"]["recall_on_completed"] == 0
    assert metrics["detection"]["model"]["duplicate"]["recall_on_completed"] == 0
    assert metrics["detection"]["combined"]["clinical"]["unknown_label_completed"] == 1
    assert metrics["detection"]["combined"]["clinical"]["findings_on_unknown_labels"] == 0
    assert metrics["extraction"]["exact_match"] == (1 if mode == "raw" else None)
    assert metrics["completed_with_missing_data_warnings"] == 1
    multi = next(r for r in rows if r["id"] == "multiple-anomaly-families")
    assert {f["code"] for f in multi["findings"]} == {
        "possible_duplicate",
        "date_order",
        "clinical_mismatch",
    }
    assert multi["risk_score"] == 85 and multi["priority"] == "high"
    assert metrics["usage"]["endpoint_requests"] == (44 if mode == "raw" else 20)
    assert all(
        '"expected"' not in message and '"expected_rule_codes"' not in message for message in seen
    )
    assert all(c.rationale not in message for c in data.cases for message in seen)


@pytest.mark.parametrize("phase", ["extraction", "analysis", "bad_evidence"])
def test_failed_routes_remain_unscored_and_do_not_leak_errors(monkeypatch, phase):
    data = suite()
    case = next(c for c in data.cases if c.id == "service-before-registration")

    async def response(self, system, user):
        if system.startswith("Extract"):
            document = case.documents[0].model_dump(mode="json", exclude={"filename", "raw_text"})
            if phase == "extraction":
                document["registration_date"] = None
            return document
        if phase == "bad_evidence":
            return {
                "findings": [
                    {
                        "code": "clinical_mismatch",
                        "category": "Test",
                        "severity": "medium",
                        "title": "Unsupported",
                        "explanation": "Not supported",
                        "evidence": [{"source": "invented", "quote": "invented evidence"}],
                    }
                ]
            }
        raise ModelError("SECRET MUST NOT BE IN REPORTS")

    monkeypatch.setattr(ModelClient, "json", response)
    row = benchmark.evaluate(case, data, settings(), "raw")
    assert row["status"] == "error"
    assert row["error_phase"] == ("extraction" if phase == "extraction" else "analysis")
    assert row["findings"] == []
    metrics = benchmark.summarize([row])
    assert metrics["detection"]["combined"]["data"]["detected_positives_per_positive_attempt"] == 0
    assert metrics["detection"]["combined"]["data"]["false_negative"] == 0
    assert metrics["detection"]["combined"]["data"]["errors_on_labeled"] == 1
    assert metrics["exact_rule_codes_per_attempt"] == 0
    assert "SECRET" not in json.dumps(row)
    code = "extraction_date_unverified" if phase == "extraction" else "model_error"
    assert row["calls"][-1]["error_code"] == code
    assert metrics["errors_by_code"] == {code: 1}


def test_false_positives_misses_errors_and_unknowns_have_separate_denominators(monkeypatch):
    data = suite()
    fake_provider(monkeypatch, data)
    base = benchmark.evaluate(data.cases[0], data, settings(), "reviewed")
    finding = {"code": "clinical_mismatch", "origin": "model", "severity": "medium"}
    rows = []
    for expected, found, status in [
        (True, True, "completed"),
        (False, True, "completed"),
        (True, False, "completed"),
        (False, False, "completed"),
        (True, False, "error"),
        (None, True, "completed"),
    ]:
        rows.append(
            {
                **base,
                "expected": {"clinical": expected},
                "status": status,
                "findings": [finding] if found else [],
            }
        )
    metrics = benchmark.detection(rows, "clinical", "combined")
    assert [
        metrics[k] for k in ("true_positive", "false_positive", "false_negative", "true_negative")
    ] == [1, 1, 1, 1]
    assert (
        metrics["precision_on_completed"]
        == metrics["recall_on_completed"]
        == metrics["f1_on_completed"]
        == 0.5
    )
    assert metrics["false_positive_rate_on_completed"] == 0.5
    assert metrics["correct_per_labeled_attempt"] == 0.4
    assert metrics["detected_positives_per_positive_attempt"] == pytest.approx(1 / 3)
    assert metrics["errors_on_labeled"] == 1
    assert metrics["findings_on_unknown_labels"] == 1


@pytest.mark.parametrize("arguments", [[], ["--live", "--concurrency", "4"]])
def test_cli_requires_explicit_live_usage_and_bounded_concurrency(monkeypatch, arguments):
    monkeypatch.setattr(sys, "argv", ["benchmark_anomalies", *arguments])
    monkeypatch.setattr(
        benchmark, "Settings", lambda: pytest.fail("Must reject before configuration")
    )
    with pytest.raises(SystemExit) as error:
        benchmark.main()
    assert error.value.code == 2


def test_cli_records_provenance_without_overwriting_reports_or_leaking_keys(tmp_path, monkeypatch):
    output = tmp_path / "report.json"
    data = suite()
    fake_provider(monkeypatch, data)
    monkeypatch.setattr(benchmark, "Settings", settings)
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "benchmark_anomalies",
            "--live",
            "--input-mode",
            "reviewed",
            "--concurrency",
            "2",
            "--output",
            str(output),
        ],
    )
    benchmark.main()
    raw = output.read_bytes()
    report = json.loads(raw)
    assert (
        len(report["results"]) == 20 and report["metrics_by_input_mode"]["reviewed"]["errors"] == 0
    )
    assert (
        report["git_revision"]
        and report["suite_sha256"]
        and report["label_origin"] == "developer_authored_synthetic"
    )
    assert b"test-only" not in raw and b"raw_text" not in raw
    with pytest.raises(SystemExit) as error:
        benchmark.main()
    assert error.value.code == 2 and output.read_bytes() == raw
