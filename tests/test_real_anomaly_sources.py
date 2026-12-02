import copy
import gzip
import hashlib
import json

import pytest
from pydantic import ValidationError

from ai_service.config import ROOT, Settings
from ai_service.provider import ModelClient
from scripts.benchmark_anomalies import Suite, evaluate, summarize
from scripts.prepare_mimic import build_suite, read_csv
from scripts.prepare_policy_claims import Contract
from scripts.prepare_policy_claims import build_suite as build_policy_suite


def fixture_tables():
    admissions, diagnoses, procedures = [], [], []
    for i in range(20):
        subject, stay = str(9000 + i), str(5000 + i)
        admissions.append(
            {"subject_id": subject, "hadm_id": stay, "admittime": "2150-01-01 10:00:00"}
        )
        diagnoses.append(
            {
                "subject_id": subject,
                "hadm_id": stay,
                "seq_num": "1",
                "icd_version": "9",
                "icd_code": "0010",
            }
        )
        procedures.append(
            {
                "subject_id": subject,
                "hadm_id": stay,
                "seq_num": "1",
                "chartdate": "2150-01-03",
                "icd_version": "9",
                "icd_code": "0039",
            }
        )
    dx = [
        {
            "icd_version": "9",
            "icd_code": "0010",
            "long_title": "Fictional diagnosis for a software fixture",
        }
    ]
    px = [
        {
            "icd_version": "9",
            "icd_code": "0039",
            "long_title": "Fictional procedure for a software fixture",
        }
    ]
    return admissions, diagnoses, procedures, dx, px


def test_real_adapter_preserves_codes_missing_money_unknown_truth_and_partitioned_history():
    suite = build_suite(*fixture_tables(), patients=8)
    assert len(suite.cases) == 48
    assert all(c.expected.clinical is None and c.expected_rule_codes is None for c in suite.cases)
    assert len({c.group_id for c in suite.cases}) == 8
    for case in suite.cases:
        for d in case.documents:
            assert d.patient_name is d.total_amount is d.invoice_number is d.provider is None
            assert d.currency == "XXX"
            assert d.diagnosis.startswith("ICD-9-CM 0010:")
            assert d.procedure.startswith("ICD-9-CM 0039:")
        for history in case.history:
            group = hashlib.sha256(history.documents[0].participant_id.encode()).hexdigest()
            assert (int(group[:8], 16) % 5 == 0) == (case.split == "development")
        if case.variant == "unmodified":
            assert case.expected.model_dump() == {"duplicate": None, "clinical": None, "data": None}
        elif case.variant == "consistent-copy":
            assert case.expected.data is False
            assert case.documents[0].raw_text == case.documents[1].raw_text
        elif case.variant == "replay":
            assert case.expected.duplicate is True
            assert case.documents[0].raw_text == case.history[0].documents[0].raw_text
        elif case.variant == "distinct-history":
            assert case.expected.duplicate is False
            assert case.documents[0].participant_id != case.history[0].documents[0].participant_id
        else:
            assert case.expected.data is True
    altered = suite.model_dump()
    duplicate = copy.deepcopy(altered["cases"][0])
    duplicate["id"] = "other-case"
    duplicate["split"] = "development" if duplicate["split"] == "test" else "test"
    altered["cases"].append(duplicate)
    with pytest.raises(ValidationError, match="crosses"):
        Suite.model_validate(altered)


def test_real_adapter_does_not_guess_missing_terminology_or_join_wrong_patients():
    tables = fixture_tables()
    tables[1][0]["subject_id"] = "wrong-patient"
    with pytest.raises(ValueError, match="patient keys"):
        build_suite(*tables, patients=4)
    tables = fixture_tables()
    tables[3].clear()
    with pytest.raises(ValueError, match="terminology"):
        build_suite(*tables, patients=4)


def test_gzip_csv_reader_preserves_string_codes():
    assert read_csv(gzip.compress(b"icd_code,icd_version\n0010,9\n")) == [
        {"icd_code": "0010", "icd_version": "9"}
    ]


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
    suite = build_suite(*fixture_tables(), patients=4)
    case = next(c for c in suite.cases if c.variant == "unmodified")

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
        "png",
    )
    assert row["status"] == "completed" and seen == ["image", "extraction", "analysis"]
    assert {f["code"] for f in row["findings"]} == {"date_order"}
    assert row["ocr_source_words"] > 0 and row["ocr_word_errors"] == 0
