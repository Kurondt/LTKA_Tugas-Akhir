import csv
import io
import sys
import zipfile

import pytest

from ai_service.cms import SOURCE_TABLE, prepare_cases
from scripts import prepare_cms
from scripts.verify_dataset import verify_cases


@pytest.fixture
def cms_archive(tmp_path):
    row = {
        "DESYNPUF_ID": "SYNTHETIC1",
        "CLM_ID": "001234",
        "SEGMENT": "1",
        "CLM_FROM_DT": "20090412",
        "CLM_PMT_AMT": "26000.00",
        "PRVDR_NUM": "3900MB",
        **{f"ICD9_DGNS_CD_{i}": "" for i in range(1, 11)},
        **{f"ICD9_PRCDR_CD_{i}": "" for i in range(1, 7)},
    }
    row["ICD9_DGNS_CD_1"] = "0010"
    row["ICD9_PRCDR_CD_1"] = "0066"
    rows = [
        row,
        {**row, "SEGMENT": "2"},
        {**row, "CLM_ID": "009999"},  # Same patient must not become another independent case.
        {**row, "DESYNPUF_ID": "SYNTHETIC2", "CLM_ID": "002345", "CLM_PMT_AMT": "0"},
        {**row, "DESYNPUF_ID": "SYNTHETIC3", "CLM_ID": "003456", "ICD9_PRCDR_CD_1": ""},
    ]
    stream = io.StringIO()
    writer = csv.DictWriter(stream, fieldnames=list(row))
    writer.writeheader()
    writer.writerows(rows)
    archive = tmp_path / "sample.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr(SOURCE_TABLE, stream.getvalue())
    return archive


def test_cms_preserves_source_payment_codes_and_missing_fields(cms_archive):
    cases, counts = prepare_cases(cms_archive)
    assert counts["source_rows"] == 5
    assert counts["selected_claims"] == counts["selected_beneficiaries"] == 2
    assert counts["prepared_cases"] == 8
    form, payment, clinical = cases[0]["documents"]
    assert form["participant_id"] == "SYNTHETIC1"
    assert form["service_date"] == "2009-04-12"
    assert payment["total_amount"] == 26000
    assert payment["document_type"] == "other"  # Payment is not an original receipt.
    assert clinical["diagnosis"] == "ICD-9-CM:0010"
    assert clinical["procedure"] == "ICD-9-CM:0066"
    assert all(d["currency"] == "USD" and d["patient_name"] is None for d in cases[0]["documents"])
    assert "not a billed charge" in payment["raw_text"]
    assert cases[4]["documents"][2]["procedure"] is None
    assert verify_cases(cases)["passed"]
    assert prepare_cases(cms_archive)[0] == cases


def test_cms_variants_do_not_leak_labels_or_cross_patient_splits(cms_archive):
    cases, _ = prepare_cases(cms_archive)
    for start in (0, 4):
        group = cases[start : start + 4]
        assert len({c["benchmark"]["split"] for c in group}) == 1
        assert len({c["benchmark"]["beneficiary_id"] for c in group}) == 1
        assert all(c["benchmark"]["label_type"] == "synthetic_injection" for c in group)
        assert all(not c["benchmark"]["clinical_correctness_verified"] for c in group)
        for case in group:
            assert all(case["benchmark"]["variant"] not in d["raw_text"] for d in case["documents"])
    assert cases[0]["documents"][1]["participant_id"] == "SYNTHETIC1"


def test_cms_limits_and_empty_archive(cms_archive, tmp_path):
    assert len(prepare_cases(cms_archive, limit=1)[0]) == 4
    with pytest.raises(ValueError, match="between 1 and 100"):
        prepare_cases(cms_archive, 101)
    empty = tmp_path / "empty.zip"
    with zipfile.ZipFile(empty, "w") as z:
        z.writestr(SOURCE_TABLE, "DESYNPUF_ID,CLM_ID\n")
    with pytest.raises(ValueError, match="No first-segment"):
        prepare_cases(empty)


@pytest.mark.parametrize("limit", ["0", "101"])
def test_cms_cli_rejects_invalid_limits_before_download(tmp_path, monkeypatch, limit):
    monkeypatch.setattr(prepare_cms, "ROOT", tmp_path)
    monkeypatch.setattr(sys, "argv", ["prepare_cms", "--download", "--limit", limit])
    monkeypatch.setattr(prepare_cms, "urlopen", lambda *a, **kw: pytest.fail("Unexpected download"))
    with pytest.raises(SystemExit) as error:
        prepare_cms.main()
    assert error.value.code == 2
    assert not (tmp_path / "data").exists()


def test_cms_cli_rejects_changed_archive(tmp_path, monkeypatch):
    folder = tmp_path / "data/cms"
    folder.mkdir(parents=True)
    (folder / "sample.zip").write_bytes(b"changed")
    monkeypatch.setattr(prepare_cms, "ROOT", tmp_path)
    monkeypatch.setattr(sys, "argv", ["prepare_cms"])
    with pytest.raises(ValueError, match="checksum"):
        prepare_cms.main()
    assert not (folder / "cases.json").exists()
