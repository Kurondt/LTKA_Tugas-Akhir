from datetime import date

import pytest
from pydantic import ValidationError

from ai_service.models import Document
from ai_service.rules import check_rules, risk_score


def doc(**kwargs):
    return Document(filename="claim.txt", **kwargs)


def historical(i=1, **kwargs):
    return {
        "id": str(i),
        "title": f"Claim {i}",
        "documents": [doc(**kwargs).model_dump(mode="json")],
    }


def codes(documents, history=None):
    return {f.code for f in check_rules(documents, history or [])}


def test_cross_document_identity_chronology_and_totals():
    documents = [
        doc(participant_id="A-001", patient_name="Patient A", registration_date=date(2026, 1, 2)),
        doc(
            participant_id="B-001",
            patient_name="Patient B",
            service_date=date(2026, 1, 1),
            total_amount=100,
            item_amounts=[30, 40],
        ),
    ]
    assert {
        "inconsistent_participant_id",
        "inconsistent_patient_name",
        "date_order",
        "amount_sum",
    } <= codes(documents)


def test_duplicate_identity_date_and_zero_amount():
    fields = {"participant_id": "A001", "service_date": date(2026, 1, 1), "total_amount": 0}
    assert "possible_duplicate" in codes([doc(**fields)], [historical(**fields)])


@pytest.mark.parametrize(
    ("current", "previous"),
    [
        ({"provider": "Clinic A"}, {"provider": "Clinic B"}),
        ({"invoice_number": "INV-2"}, {"invoice_number": "INV-1"}),
        ({"participant_id": "---"}, {"participant_id": "..."}),
    ],
)
def test_matching_nominal_amount_does_not_override_distinct_claim_identifiers(current, previous):
    common = {"participant_id": "A001", "service_date": date(2028, 4, 3), "total_amount": 100}
    assert "possible_duplicate" not in codes(
        [doc(**{**common, **current})], [historical(**{**common, **previous})]
    )


@pytest.mark.parametrize("field", ["provider", "invoice_number"])
def test_another_document_with_missing_keys_does_not_hide_a_known_claim_conflict(field):
    common = {"participant_id": "A001", "service_date": date(2028, 4, 3), "total_amount": 100}
    documents = [
        doc(**common, **{field: "CURRENT"}),
        Document(filename="summary.txt", **common),
    ]
    assert "possible_duplicate" not in codes(documents, [historical(**common, **{field: "PRIOR"})])


@pytest.mark.parametrize("field", ["invoice_number", "provider"])
@pytest.mark.parametrize("placeholder", ["---", "...", "___", "   "])
def test_punctuation_only_invoice_keys_do_not_establish_a_duplicate(field, placeholder):
    fields = {"invoice_number": "INV-1", "provider": "Clinic A", field: placeholder}
    assert "possible_duplicate" not in codes([doc(**fields)], [historical(**fields)])


def test_legitimate_corrected_resubmission_remains_a_review_indicator():
    fields = {"invoice_number": "INV-1", "provider": "Clinic A"}
    findings = check_rules(
        [doc(total_amount=90, **fields)], [historical(total_amount=100, **fields)]
    )
    finding = next(f for f in findings if f.code == "possible_duplicate")
    assert "resubmissions" in finding.explanation
    assert finding.origin == "rule"


def test_invoice_duplicate_requires_same_provider():
    assert "possible_duplicate" not in codes(
        [doc(invoice_number="INV-1", provider="Clinic A")],
        [historical(invoice_number="INV-1", provider="Clinic B")],
    )
    assert "possible_duplicate" in codes(
        [doc(invoice_number="INV-1", provider="Clinic A")],
        [historical(invoice_number="INV-1", provider="Clinic A")],
    )


def test_missing_values_do_not_create_duplicate():
    assert "possible_duplicate" not in codes([doc()], [historical()])


def test_identical_record_replay_is_reviewable_without_fabricating_bill_amounts():
    text = "Structured record transcript with participant ID A001, service date 2027-01-03, and fictional procedure Amber panel."
    fields = {"participant_id": "A001", "service_date": date(2027, 1, 3), "raw_text": text}
    current = doc(**fields)
    assert current.total_amount is None and current.invoice_number is None
    assert "possible_duplicate" in codes([current], [historical(**fields)])
    wrapped = {**fields, "raw_text": text.replace("record transcript", "record\ntranscript")}
    assert "possible_duplicate" in codes([current], [historical(**wrapped)])
    assert "possible_duplicate" not in codes(
        [current], [historical(**{**fields, "service_date": date(2027, 1, 4)})]
    )
    assert "possible_duplicate" not in codes(
        [current], [historical(**{**fields, "participant_id": "OTHER"})]
    )
    assert "possible_duplicate" not in codes(
        [current], [historical(**{**fields, "raw_text": text + " Updated procedure."})]
    )
    short = {**fields, "raw_text": "Generic header"}
    assert "possible_duplicate" not in codes([doc(**short)], [historical(**short)])


def test_name_punctuation_does_not_trigger_mismatch():
    assert "inconsistent_patient_name" not in codes(
        [doc(patient_name="Example A."), doc(patient_name="example a")]
    )


def test_outlier_requires_at_least_five_comparable_claims():
    fields = {"diagnosis": "SIM-A", "provider": "Clinic A"}
    history = [historical(i, total_amount=100 + i, **fields) for i in range(5)]
    current = [doc(total_amount=1000, **fields)]
    assert "amount_outlier" in codes(current, history)
    assert "amount_outlier" not in codes(current, history[:4])
    assert "amount_outlier" not in codes(
        [doc(total_amount=1000, diagnosis="SIM-B", provider="Clinic A")], history
    )


def test_repeated_duplicates_do_not_inflate_score():
    fields = {"invoice_number": "INV-1", "provider": "Clinic A"}
    findings = check_rules([doc(**fields)], [historical(i, **fields) for i in range(6)])
    assert len(findings) == 6
    assert risk_score(findings) == 45


def test_currency_prevents_comparing_unrelated_nominal_amounts():
    fields = {"participant_id": "P1", "service_date": date(2026, 1, 1), "total_amount": 100}
    current = [doc(currency="USD", **fields)]
    assert "possible_duplicate" not in codes(current, [historical(currency="IDR", **fields)])
    compared = [doc(total_amount=100, currency="USD"), doc(total_amount=200, currency="IDR")]
    assert "inconsistent_currency" in codes(compared)
    assert "inconsistent_total_amount" not in codes(compared)


def test_usd_line_item_precision():
    assert "amount_sum" in codes([doc(total_amount=100.50, item_amounts=[100], currency="USD")])
    assert "amount_sum" not in codes([doc(total_amount=100.01, item_amounts=[100], currency="USD")])


@pytest.mark.parametrize("amount", [-1, float("nan"), float("inf")])
def test_invalid_amount_rejected(amount):
    with pytest.raises(ValidationError):
        doc(total_amount=amount)
    with pytest.raises(ValidationError):
        doc(item_amounts=[amount])
