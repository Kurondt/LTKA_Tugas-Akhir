import json

import pytest

from ai_service.config import ROOT, Settings
from ai_service.provider import ModelClient
from scripts.benchmark_anomalies import Expected, Suite, evaluate, summarize
from scripts.prepare_policy_claims import Contract
from scripts.prepare_policy_claims import build_suite as build_policy_suite


def test_policy_claim_contract_tracks_official_pages_without_claiming_expert_labels():
    contract = Contract.model_validate_json(
        (ROOT / "benchmarks/policy-claims-v1.json").read_bytes()
    )
    # Fictional page text in unit tests; official PDFs are only downloaded for actual preparation.
    suite = build_policy_suite(
        contract, [f"Fictional source text for page {i}." for i in range(1, 102)]
    )
    assert len(suite.cases) == 8
    assert sum(c.expected.clinical is True for c in suite.cases) == 5
    assert sum(c.expected.clinical is False for c in suite.cases) == 2
    assert sum(c.expected.clinical is None for c in suite.cases) == 1
    assert suite.label_origin == "developer_authored_official_policy"
    assert all(c.expected.duplicate is None and c.expected.data is None for c in suite.cases)
    assert all(r.page in {97, 98, 99, 100, 101} for r in suite.references)
    assert all("Fictional source text" not in d.raw_text for c in suite.cases for d in c.documents)
    with pytest.raises(ValueError, match="missing source page"):
        build_policy_suite(contract, ["Only one page"])


def test_unknown_real_labels_are_not_scored_as_clean_claims(monkeypatch):
    suite = Suite.model_validate_json((ROOT / "benchmarks/medical-reports-v2.json").read_bytes())
    case = suite.cases[0].model_copy(
        update={
            "expected": Expected(duplicate=None, clinical=None, data=None),
            "expected_rule_codes": None,
        }
    )
    suite = suite.model_copy(update={"cases": [case]})

    async def response(self, system, user):
        assert "expected" not in json.loads(user)
        return {"findings": []}

    monkeypatch.setattr(ModelClient, "json", response)
    row = evaluate(
        case, suite, Settings(_env_file=None, llm_api_key="test-only", llm_model="test"), "reviewed"
    )
    assert row["status"] == "completed"
    metrics = summarize([row])
    for family in ("duplicate", "clinical", "data"):
        detection = metrics["detection"]["combined"][family]
        assert detection["labeled_attempts"] == 0 and detection["true_negative"] == 0
        assert detection["correct_per_labeled_attempt"] is None
        assert detection["unknown_label_completed"] == 1
    assert metrics["exact_rule_codes_per_attempt"] is None


def test_generated_scan_runs_ocr_extraction_and_analysis_routes(monkeypatch):
    suite = Suite.model_validate_json((ROOT / "benchmarks/anomalies-v1.json").read_bytes())
    case = next(c for c in suite.cases if c.id == "service-before-registration")
    document = case.documents[0]
    seen = []

    async def ocr(self, url):
        assert url.startswith("data:image/png;base64,")
        seen.append("image")
        return document.raw_text

    async def response(self, system, user):
        if system.startswith("Extract"):
            assert user == document.raw_text
            seen.append("extraction")
            return document.model_dump(mode="json", exclude={"filename", "raw_text"})
        seen.append("analysis")
        return {"findings": []}

    monkeypatch.setattr(ModelClient, "ocr", ocr)
    monkeypatch.setattr(ModelClient, "json", response)
    row = evaluate(
        case,
        suite,
        Settings(_env_file=None, llm_api_key="test-only", llm_model="test", vision_enabled=True),
        "raw",
        "pdf",
    )
    assert row["status"] == "completed" and seen == ["image", "extraction", "analysis"]
    assert {f["code"] for f in row["findings"]} == {"date_order"}
    assert row["ocr_source_words"] > 0 and row["ocr_word_errors"] == 0
