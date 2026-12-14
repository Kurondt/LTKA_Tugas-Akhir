import asyncio

import pytest
from fastapi.testclient import TestClient

from ai_service.config import Settings
from ai_service.main import create_app
from ai_service.models import Document
from ai_service.provider import ExtractionEvidenceError, ModelClient
from ai_service.rules import check_rules
from tests.pdf_support import pdf_bytes


@pytest.mark.parametrize("value", [None, "2027-02-08"])
def test_provider_rejects_omitted_or_changed_explicit_registration_date(monkeypatch, value):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {"service_date": "2027-02-07", "registration_date": value}

    monkeypatch.setattr(model, "json", response)
    with pytest.raises(ExtractionEvidenceError):
        asyncio.run(
            model.extract("claim.txt", "Service date: 2027-02-07\nRegistration date: 2027-02-09")
        )


@pytest.mark.parametrize(
    "text",
    [
        "Registration date: 2027-02-30",
        "Registration date: 2027-02-07\nRegistration date: 2027-02-08",
    ],
)
def test_invalid_or_conflicting_source_dates_require_review(monkeypatch, text):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {"registration_date": "2027-02-07"}

    monkeypatch.setattr(model, "json", response)
    with pytest.raises(ExtractionEvidenceError):
        asyncio.run(model.extract("claim.txt", text))


def test_verified_dates_and_absent_fields_are_preserved(monkeypatch):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {"service_date": "2027-02-07", "registration_date": "2027-02-09"}

    monkeypatch.setattr(model, "json", response)
    text = "SERVICE DATE: 2027-02-07\nRegistration date (synthetic field): 2027-02-09"
    document = asyncio.run(model.extract("claim.txt", text))
    assert str(document.registration_date) == "2027-02-09"
    assert document.patient_name is None
    assert document.raw_text == text


def test_date_omission_is_an_extraction_error_instead_of_a_clean_claim(monkeypatch):
    app = create_app(Settings(_env_file=None, llm_api_key="test-only", llm_model="test-only"))

    async def response(*args):
        return {"service_date": "2027-02-07", "registration_date": None}

    monkeypatch.setattr(app.state.model, "json", response)
    with TestClient(app) as client:
        result = client.post(
            "/internal/extract",
            files=[
                (
                    "files",
                    (
                        "claim.pdf",
                        pdf_bytes(b"Service date: 2027-02-07\nRegistration date: 2027-02-09"),
                    ),
                )
            ],
        )
    assert result.status_code == 502
    assert "dates could not be verified" in result.json()["detail"]
    assert "documents" not in result.json()


def test_unlabeled_narrative_dates_are_not_guessed(monkeypatch):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {}

    monkeypatch.setattr(model, "json", response)
    document = asyncio.run(
        model.extract(
            "claim.txt", "An earlier letter mentioned 02/07/2027; its purpose is unknown."
        )
    )
    assert document == Document(filename="claim.txt", raw_text=document.raw_text)


@pytest.mark.parametrize("source,extracted", [("EUR", "USD"), ("JPY", "IDR"), ("XXX", "USD")])
def test_changed_explicit_currency_is_rejected_before_cross_document_checks(
    monkeypatch, source, extracted
):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {"currency": extracted}

    monkeypatch.setattr(model, "json", response)
    with pytest.raises(ExtractionEvidenceError):
        asyncio.run(model.extract("record.txt", f"Currency: {source}"))


@pytest.mark.parametrize("currency", ["EUR", "JPY", "XXX"])
def test_verified_currencies_are_preserved_including_no_currency(monkeypatch, currency):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {"currency": currency}

    monkeypatch.setattr(model, "json", response)
    document = asyncio.run(model.extract("record.txt", f"currency: {currency.lower()}"))
    assert document.currency == currency and document.total_amount is None


def test_conflicting_currency_labels_need_review_and_narratives_are_not_guessed(monkeypatch):
    model = ModelClient(Settings(_env_file=None))

    async def response(*args):
        return {"currency": "EUR"}

    monkeypatch.setattr(model, "json", response)
    with pytest.raises(ExtractionEvidenceError):
        asyncio.run(model.extract("record.txt", "Currency: EUR\nCurrency: JPY"))
    document = asyncio.run(
        model.extract("record.txt", "Currency: EUR or JPY; denomination unknown.")
    )
    assert document.currency == "EUR"  # No automatic guess or replacement at an ambiguous label.
    other = Document(filename="other.txt", currency="JPY")
    assert "inconsistent_currency" in {f.code for f in check_rules([document, other], [])}


def test_currency_hallucination_returns_extraction_error_instead_of_a_claim_finding(monkeypatch):
    app = create_app(Settings(_env_file=None, llm_api_key="test-only", llm_model="test-only"))

    async def response(*args):
        return {"currency": "USD"}

    monkeypatch.setattr(app.state.model, "json", response)
    with TestClient(app) as client:
        result = client.post(
            "/internal/extract",
            files=[
                (
                    "files",
                    (
                        "record.pdf",
                        pdf_bytes(b"Currency: EUR"),
                    ),
                )
            ],
        )
    assert result.status_code == 502 and "currency could not be verified" in result.json()["detail"]
    assert "documents" not in result.json()
