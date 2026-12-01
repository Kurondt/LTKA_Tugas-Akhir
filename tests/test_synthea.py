import csv
import io
import zipfile

import pytest

from ai_service.models import Document
from ai_service.rules import check_rules
from ai_service.synthea import prepare_cases
from scripts.verify_synthea import verify_cases


@pytest.fixture
def sample_archive(tmp_path):
    tables = {
        "patients.csv": [{"Id": "P1", "FIRST": "Synthetic", "LAST": "Patient"}],
        "organizations.csv": [{"Id": "O1", "NAME": "Synthetic Hospital"}],
        "encounters.csv": [
            {
                "Id": "E1",
                "PATIENT": "P1",
                "ORGANIZATION": "O1",
                "START": "2020-01-02T12:00:00Z",
                "TOTAL_CLAIM_COST": "123.45",
            },
            {
                "Id": "E2",
                "PATIENT": "P1",
                "ORGANIZATION": "O1",
                "START": "2020-01-03T12:00:00Z",
                "TOTAL_CLAIM_COST": "678.90",
            },
        ],
        "conditions.csv": [
            {
                "PATIENT": "P1",
                "ENCOUNTER": "E1",
                "DESCRIPTION": "Synthetic diagnosis",
                "SYSTEM": "SNOMED",
                "CODE": "123",
            },
            {
                "PATIENT": "P_OTHER",
                "ENCOUNTER": "E2",
                "DESCRIPTION": "Unrelated diagnosis",
                "SYSTEM": "SNOMED",
                "CODE": "999",
            },
        ],
        "procedures.csv": [
            {
                "PATIENT": "P1",
                "ENCOUNTER": "E1",
                "DESCRIPTION": "Synthetic procedure",
                "SYSTEM": "SNOMED",
                "CODE": "456",
            },
            {
                "PATIENT": "P1",
                "ENCOUNTER": "E2",
                "DESCRIPTION": "Unrelated procedure",
                "SYSTEM": "SNOMED",
                "CODE": "789",
            },
        ],
    }
    path = tmp_path / "sample.zip"
    with zipfile.ZipFile(path, "w") as archive:
        for name, rows in tables.items():
            stream = io.StringIO()
            writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
            archive.writestr(name, stream.getvalue())
    return path


def test_synthea_mapping_preserves_linked_data_currency_and_provenance(sample_archive):
    cases, counts = prepare_cases(sample_archive)
    assert counts["selected_encounters"] == 1
    assert counts["prepared_cases"] == 4
    baseline = cases[0]
    documents = [Document.model_validate(d) for d in baseline["documents"]]
    assert {d.participant_id for d in documents} == {"P1"}
    assert {d.currency for d in documents} == {"USD"}
    assert documents[1].total_amount == 123.45
    assert "SNOMED:123" in documents[2].diagnosis
    assert "SNOMED:456" in documents[2].procedure
    assert all("Unrelated" not in d.raw_text for d in documents)
    assert check_rules(documents, []) == []
    assert baseline["benchmark"]["label_type"] == "synthetic_injection"
    assert not baseline["benchmark"]["clinical_correctness_verified"]
    assert all("SYNTHETIC DOCUMENT" in d.raw_text for d in documents)
    assert cases == prepare_cases(sample_archive)[0]


def test_injected_variants_trigger_expected_checks(sample_archive):
    cases, _ = prepare_cases(sample_archive)
    for case in cases[1:]:
        documents = [Document.model_validate(d) for d in case["documents"]]
        actual = {f.code for f in check_rules(documents, [])}
        assert actual == set(case["benchmark"]["expected_rule_codes"])
        assert all(case["benchmark"]["variant"] not in d.raw_text for d in documents)
    # Loading a variant does not mutate the baseline case.
    assert cases[0]["documents"][1]["participant_id"] == "P1"


def test_invalid_archive_and_limit_are_rejected(tmp_path, sample_archive):
    with pytest.raises(ValueError, match="between 1 and 100"):
        prepare_cases(sample_archive, 0)
    empty = tmp_path / "empty.zip"
    with zipfile.ZipFile(empty, "w"):
        pass
    with pytest.raises(ValueError, match="patients.csv"):
        prepare_cases(empty)


def test_benchmark_verification_detects_missing_injected_behavior(sample_archive):
    cases, _ = prepare_cases(sample_archive)
    assert verify_cases(cases)["passed"]
    identity_case = next(
        case for case in cases if case["benchmark"]["variant"] == "identity_mismatch"
    )
    identity_case["documents"][1]["participant_id"] = "P1"
    # A stale generator label must not make a broken fixture pass verification.
    report = verify_cases(cases)
    assert not report["passed"]
    assert len(report["failures"]) == 1
    assert report["failures"][0]["actual_checks"] == []
