import asyncio

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_service.config import Settings
from ai_service.main import create_app
from ai_service.models import Document
from ai_service.provider import ModelClient, ModelError, ModelErrorCode
from ai_service.retrieval import chunk_pages, claim_context
from tests.pdf_support import pdf_bytes


def settings():
    return Settings(_env_file=None, llm_api_key="test-only", llm_model="test-model")


def test_retrieval_balances_documents_and_limits_context_without_truncating_sources():
    documents = [
        Document(filename="anemia.pdf", diagnosis="Anemia", procedure="Blood count"),
        Document(filename="hypertension.pdf", diagnosis="Hypertension", procedure="Monitoring"),
    ]
    chunks = chunk_pages("anemia-policy.pdf", ["Anemia blood count coverage. " * 100])
    chunks += chunk_pages("hypertension-policy.pdf", ["Hypertension monitoring coverage."])
    references, assessments = claim_context(documents, chunks, max_characters=1500)
    assert {r["filename"] for r in references} == {"anemia-policy.pdf", "hypertension-policy.pdf"}
    assert sum(len(r["text"]) for r in references) <= 1500
    assert all(
        r["text"] == next(c["text"] for c in chunks if c["id"] == r["id"]) for r in references
    )
    assert all(a.status == "no_supported_findings" and a.reference_ids for a in assessments)
    assert len({" ".join(r["text"].casefold().split()) for r in references}) == len(references)


def test_missing_clinical_fields_and_exhausted_budget_are_not_verified():
    documents = [Document(filename="summary.pdf", diagnosis="Anemia", procedure="Blood count")]
    chunks = chunk_pages("policy.pdf", ["Anemia blood count coverage."])
    references, assessments = claim_context(documents, chunks, max_characters=5)
    assert references == [] and assessments[0].status == "insufficient_evidence"
    documents[0].procedure = None
    _, assessments = claim_context(documents, chunks)
    assert assessments[0].status == "insufficient_evidence"


@pytest.mark.parametrize("extension", ["txt", "md", "csv", "png", "jpg"])
@pytest.mark.parametrize("route", ["/internal/extract", "/internal/knowledge/prepare"])
def test_non_pdf_uploads_are_rejected_before_model_calls(monkeypatch, extension, route):
    async def unexpected(*args, **kwargs):
        pytest.fail("Non-PDF inputs must not consume model quota.")

    monkeypatch.setattr(ModelClient, "json", unexpected)
    with TestClient(create_app(settings())) as client:
        result = client.post(
            route, files=[("files", (f"record.{extension}", pdf_bytes("Medical report content")))]
        )
    assert result.status_code == 422


@pytest.mark.parametrize(
    "problem", ["reserved_id", "duplicate_id", "missing_page", "oversized_chunk"]
)
def test_reference_contract_rejects_ambiguous_sources_before_inference(monkeypatch, problem):
    async def unexpected(*args, **kwargs):
        pytest.fail("Invalid reference contexts must not call the provider.")

    monkeypatch.setattr(ModelClient, "json", unexpected)
    chunks = [
        {"id": "ref-1", "filename": "policy.pdf", "page": 1, "text": "Anemia blood count coverage."}
    ]
    if problem == "reserved_id":
        chunks[0]["id"] = "doc:1"
    elif problem == "duplicate_id":
        chunks *= 2
    elif problem == "missing_page":
        del chunks[0]["page"]
    else:
        chunks[0]["text"] = "a" * 4001
    with TestClient(create_app(settings())) as client:
        result = client.post(
            "/internal/analyze",
            json={
                "claim": {
                    "title": "Review",
                    "documents": [
                        {
                            "filename": "summary.pdf",
                            "diagnosis": "Anemia",
                            "procedure": "Blood count",
                        }
                    ],
                },
                "chunks": chunks,
            },
        )
    assert result.status_code == 422


def test_report_distinguishes_incomplete_clinical_evidence_from_no_supported_findings(monkeypatch):
    async def no_findings(*args):
        return {"findings": []}

    monkeypatch.setattr(ModelClient, "json", no_findings)
    payload = {
        "claim": {
            "title": "Review",
            "documents": [
                {
                    "filename": "summary.pdf",
                    "document_type": "medical_summary",
                    "diagnosis": "Anemia",
                    "procedure": "Blood count",
                }
            ],
        },
        "chunks": chunk_pages("policy.pdf", ["Anemia blood count coverage."]),
    }
    with TestClient(create_app(settings())) as client:
        complete = client.post("/internal/analyze", json=payload)
        assert complete.status_code == 200
        assert complete.json()["clinical_review"]["status"] == "no_supported_findings"
        assert complete.json()["verification"]["identity"] == "insufficient_evidence"
        assert complete.json()["verification"]["duplicate"] == "insufficient_evidence"
        assert complete.json()["verification"]["total"] == "insufficient_evidence"
        payload["claim"]["documents"][0].pop("procedure")
        incomplete = client.post("/internal/analyze", json=payload)
    assert incomplete.status_code == 200
    assert incomplete.json()["clinical_review"]["status"] == "insufficient_evidence"
    assert any("Clinical evidence is incomplete" in w for w in incomplete.json()["warnings"])


def test_context_limit_is_checked_before_calling_the_model(monkeypatch):
    model = ModelClient(settings())

    async def unexpected(*args):
        pytest.fail("Oversized context must not be sent to the provider.")

    monkeypatch.setattr(model, "json", unexpected)
    with pytest.raises(ModelError) as error:
        asyncio.run(
            model.medical_findings(
                [Document(filename=f"report-{i}.pdf", raw_text="x" * 60000) for i in range(2)],
                chunk_pages("policy.pdf", ["Anemia blood count coverage."]),
            )
        )
    assert error.value.code == ModelErrorCode.CONTEXT_LIMIT


def test_truncated_provider_response_is_never_accepted(monkeypatch):
    original = httpx.AsyncClient

    def response(request):
        return httpx.Response(
            200,
            json={
                "choices": [{"finish_reason": "length", "message": {"content": '{"findings":[]}'}}]
            },
        )

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: original(transport=httpx.MockTransport(response), **kwargs),
    )
    with pytest.raises(ModelError) as error:
        asyncio.run(ModelClient(settings()).json("Review", "Claim"))
    assert error.value.code == ModelErrorCode.TRUNCATED_RESPONSE


def test_excess_model_findings_fail_instead_of_disappearing(monkeypatch):
    model = ModelClient(settings())

    async def excessive(*args):
        return {"findings": [{}] * 11}

    monkeypatch.setattr(model, "json", excessive)
    with pytest.raises(ModelError):
        asyncio.run(
            model.medical_findings(
                [Document(filename="summary.pdf")],
                chunk_pages("policy.pdf", ["Anemia blood count coverage."]),
            )
        )


def test_supported_finding_is_retained_when_another_document_lacks_evidence(monkeypatch):
    async def finding(*args):
        return {
            "findings": [
                {
                    "code": "clinical_mismatch",
                    "category": "Diagnosis and procedure",
                    "severity": "medium",
                    "title": "Coverage conflict",
                    "explanation": "The supplied policy excludes this procedure.",
                    "evidence": [
                        {"source": "doc:1", "quote": "Knee surgery"},
                        {"source": "policy-1", "quote": "Anemia excludes Knee surgery."},
                    ],
                }
            ]
        }

    monkeypatch.setattr(ModelClient, "json", finding)
    with TestClient(create_app(settings())) as client:
        result = client.post(
            "/internal/analyze",
            json={
                "claim": {
                    "title": "Review",
                    "documents": [
                        {
                            "filename": "summary.pdf",
                            "diagnosis": "Anemia",
                            "procedure": "Knee surgery",
                            "raw_text": "Anemia, Knee surgery",
                        },
                        {
                            "filename": "additional.pdf",
                            "document_type": "medical_summary",
                            "diagnosis": "Anemia",
                        },
                    ],
                },
                "chunks": [
                    {
                        "id": "policy-1",
                        "filename": "policy.pdf",
                        "page": 1,
                        "text": "Anemia excludes Knee surgery.",
                    }
                ],
            },
        )
    assert result.status_code == 200
    report = result.json()
    assert report["clinical_review"]["status"] == "findings_supported"
    assert report["verification"]["clinical"] == "flagged"
    assert report["clinical_review"]["assessments"][1]["status"] == "insufficient_evidence"
    assert report["findings"][0]["code"] == "clinical_mismatch"
    assert any("Clinical evidence is incomplete" in warning for warning in report["warnings"])
