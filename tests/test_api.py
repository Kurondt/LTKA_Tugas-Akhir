import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_service.config import Settings
from ai_service.main import create_app
from ai_service.models import Document
from ai_service.provider import ModelClient, ModelError
from tests.pdf_support import pdf_bytes


@pytest.fixture
def client():
    app = create_app(
        Settings(
            _env_file=None,
            llm_api_key="",
            llm_model="",
            demo_mode=True,
        )
    )
    with TestClient(app) as test:
        yield test


@pytest.mark.parametrize(
    ("filename", "content"),
    [("script.exe", b"123"), ("broken.pdf", b"invalid pdf"), ("empty.txt", b"")],
)
def test_worker_rejects_invalid_uploads(client, filename, content):
    response = client.post("/internal/extract", files=[("files", (filename, content))])
    assert response.status_code == 422


def test_worker_extract_and_external_history(client):
    content = (
        b"Document type: receipt\nParticipant ID: SYNTHETIC-001\n"
        b"Service date: 2026-11-20\nTotal amount: 500000\nCurrency: IDR"
    )
    response = client.post(
        "/internal/extract",
        files=[
            (
                "files",
                (
                    "claim.pdf",
                    pdf_bytes(content),
                ),
            )
        ],
    )
    assert response.status_code == 200
    docs = response.json()["documents"]
    assert docs[0]["total_amount"] == 500000
    claim = {"title": "Synthetic", "documents": docs}
    result = client.post("/internal/analyze", json={"claim": claim}).json()
    assert "id" not in result
    repeated = client.post(
        "/internal/analyze", json={"claim": claim, "history": [{"id": "old", **claim}]}
    ).json()
    assert "possible_duplicate" in {finding["code"] for finding in repeated["findings"]}
    assert client.get("/api/claims").status_code == 404


def test_worker_prepares_deterministic_chunks_and_does_not_retain_them(client):
    content = b"Synthetic software test fixture. Simulated diagnosis A requires procedure B."
    responses = [
        client.post(
            "/internal/knowledge/prepare",
            files=[
                (
                    "files",
                    (
                        "guide.pdf",
                        pdf_bytes(content),
                    ),
                )
            ],
        )
        for _ in range(2)
    ]
    assert responses[0].status_code == 200
    assert responses[0].json() == responses[1].json()
    chunks = responses[0].json()["chunks"]
    assert client.post(
        "/internal/chat", json={"question": "simulated diagnosis", "chunks": chunks}
    ).json()["references"]
    assert (
        client.post("/internal/chat", json={"question": "simulated diagnosis"}).json()["references"]
        == []
    )


def model_settings(**kwargs):
    return Settings(_env_file=None, llm_api_key="test-secret", llm_model="test-model", **kwargs)


def mock_provider(monkeypatch, result, status=200, raw_content=None):
    original = httpx.AsyncClient

    def handler(request):
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer test-secret"
        payload = json.loads(request.content)
        assert payload["model"] == "test-model"
        assert payload["response_format"]["type"] == "json_object"
        return httpx.Response(
            status,
            json={
                "choices": [
                    {
                        "message": {
                            "content": raw_content
                            if raw_content is not None
                            else json.dumps(result)
                        }
                    }
                ]
            },
        )

    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kw: original(transport=httpx.MockTransport(handler), **kw),
    )


def test_provider_extract_contract(monkeypatch):
    mock_provider(monkeypatch, {"patient_name": "Example", "document_type": "claim_form"})
    document = asyncio.run(
        ModelClient(model_settings()).extract("file.txt", "Patient name: Example")
    )
    assert document.patient_name == "Example"
    assert document.filename == "file.txt"
    assert document.raw_text == "Patient name: Example"


def test_opencode_requests_identify_the_app_and_independent_sessions(monkeypatch):
    original = httpx.AsyncClient
    sessions = []

    def handler(request):
        assert str(request.url) == "https://opencode.ai/inference/go/openai/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer test-secret"
        assert request.headers["user-agent"].startswith("sentinel/")
        session = request.headers["x-opencode-session"]
        assert session and session not in sessions
        sessions.append(session)
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"status":"ok"}'}}]})

    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kw: original(transport=httpx.MockTransport(handler), **kw),
    )
    client = ModelClient(model_settings(llm_base_url="https://opencode.ai/inference/go/openai/v1"))
    for _ in range(2):
        assert asyncio.run(client.json("Return JSON.", "Synthetic connection check.")) == {
            "status": "ok"
        }


def test_model_citations_are_validated(monkeypatch):
    finding = {
        "code": "invented-code",
        "category": "Diagnosis",
        "severity": "high",
        "title": "Review required",
        "explanation": "Supporting quotation",
        "evidence": [
            {"source": "doc:1", "quote": "Simulated diagnosis A"},
            {"source": "ref1", "quote": "requires procedure B"},
        ],
    }
    mock_provider(
        monkeypatch,
        {
            "findings": [
                finding,
                {**finding, "evidence": [{"source": "fake", "quote": "fabricated evidence"}]},
            ]
        },
    )
    results, warnings = asyncio.run(
        ModelClient(model_settings()).medical_findings(
            [Document(filename="a.txt", raw_text="Simulated diagnosis A, procedure X")],
            [{"id": "ref1", "text": "Simulated diagnosis A requires procedure B"}],
        )
    )
    assert len(results) == 1 and len(warnings) == 1
    assert results[0].severity == "medium"
    assert results[0].code == "clinical_mismatch"


def test_provider_error_does_not_disclose_key(monkeypatch):
    mock_provider(monkeypatch, {"secret": "test-secret"}, status=401)
    with pytest.raises(ModelError) as error:
        asyncio.run(ModelClient(model_settings()).json("Test", "Test"))
    assert "401" in str(error.value)
    assert "test-secret" not in str(error.value)


@pytest.mark.parametrize(
    ("result", "source", "status", "raw_content", "expected_code"),
    [
        ({"total_amount": -1}, "Synthetic source", 200, None, "extraction_schema_invalid"),
        ({}, "Service date: 2028-04-03", 200, None, "extraction_date_unverified"),
        ({"currency": "USD"}, "Currency: EUR", 200, None, "extraction_currency_unverified"),
        ({"secret": "test-secret"}, "Synthetic source", 402, None, "model_http_error"),
        ({}, "Synthetic source", 200, "test-secret invalid JSON", "model_response_invalid"),
    ],
)
def test_extraction_errors_have_safe_machine_readable_reasons(
    monkeypatch, result, source, status, raw_content, expected_code
):
    mock_provider(monkeypatch, result, status=status, raw_content=raw_content)
    with TestClient(create_app(model_settings())) as test:
        response = test.post(
            "/internal/extract",
            files=[
                (
                    "files",
                    (
                        "synthetic.pdf",
                        pdf_bytes(source.encode()),
                    ),
                )
            ],
        )
    assert response.status_code == 502
    assert response.json()["code"] == expected_code
    assert "test-secret" not in response.text and source not in response.text


@pytest.mark.parametrize(
    ("exception_type", "expected_code"),
    [(httpx.ReadTimeout, "model_timeout"), (httpx.ConnectError, "model_connection_error")],
)
def test_transport_failures_have_safe_distinct_reasons(monkeypatch, exception_type, expected_code):
    original = httpx.AsyncClient

    def handler(request):
        raise exception_type("test-secret and private document text", request=request)

    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kw: original(transport=httpx.MockTransport(handler), **kw),
    )
    with TestClient(create_app(model_settings())) as test:
        response = test.post("/internal/ai/check")
    assert response.status_code == 502
    assert response.json()["code"] == expected_code
    assert "test-secret" not in response.text and "private document" not in response.text


@pytest.mark.parametrize("content", ["not JSON", "[]", "null", '"plain text"'])
def test_provider_rejects_malformed_or_nonobject_json(monkeypatch, content):
    mock_provider(monkeypatch, None, raw_content=content)
    with pytest.raises(ModelError):
        asyncio.run(ModelClient(model_settings()).json("Synthetic test", "Synthetic input"))


def test_provider_accepts_a_json_object_inside_markdown_fences(monkeypatch):
    mock_provider(monkeypatch, None, raw_content='```json\n{"status":"ok"}\n```')
    assert asyncio.run(ModelClient(model_settings()).json("Synthetic test", "Synthetic input")) == {
        "status": "ok"
    }


def test_extraction_rejects_provider_fields_that_violate_the_document_schema(monkeypatch):
    mock_provider(monkeypatch, {"total_amount": -1})
    with pytest.raises(ModelError):
        asyncio.run(ModelClient(model_settings()).extract("synthetic.txt", "Synthetic source"))


def test_ocr_rejects_a_provider_response_without_readable_text(monkeypatch):
    mock_provider(monkeypatch, {"text": "   "})
    with pytest.raises(ModelError):
        asyncio.run(
            ModelClient(model_settings(vision_enabled=True)).ocr(
                "data:image/png;base64,c3ludGhldGlj"
            )
        )


def test_rag_analysis_with_mock_model(monkeypatch):
    finding = {
        "code": "clinical_mismatch",
        "category": "Diagnosis and procedure",
        "severity": "medium",
        "title": "Review required",
        "explanation": "The simulated diagnosis and procedure differ from the reference.",
        "evidence": [
            {"source": "doc:1", "quote": "Simulated diagnosis A"},
            {"source": "ref1", "quote": "requires procedure B"},
        ],
    }
    mock_provider(monkeypatch, {"findings": [finding]})
    app = create_app(model_settings())
    chunks = [
        {
            "id": "ref1",
            "filename": "ref.txt",
            "page": 1,
            "text": "Simulated diagnosis A requires procedure B",
        }
    ]
    with TestClient(app) as test:
        response = test.post(
            "/internal/analyze",
            json={
                "claim": {
                    "title": "RAG",
                    "documents": [
                        {
                            "filename": "a.txt",
                            "diagnosis": "Simulated diagnosis A",
                            "raw_text": "Simulated diagnosis A",
                        }
                    ],
                },
                "chunks": chunks,
            },
        )
        assert response.status_code == 200
        assert response.json()["findings"][0]["origin"] == "model"
        assert response.json()["references"][0]["id"] == "ref1"


def test_provider_failure_preserves_rule_findings(monkeypatch):
    app = create_app(model_settings(demo_mode=True))
    chunks = [{"id": "ref1", "filename": "ref.txt", "page": 1, "text": "Simulated diagnosis A"}]

    async def failed_model(*args):
        raise ModelError("API unavailable.")

    monkeypatch.setattr(app.state.model, "medical_findings", failed_model)
    with TestClient(app) as test:
        result = test.post(
            "/internal/analyze",
            json={
                "claim": {
                    "title": "Failure",
                    "documents": [
                        {
                            "filename": "a.txt",
                            "diagnosis": "Simulated diagnosis A",
                            "total_amount": 100,
                            "item_amounts": [50],
                        },
                    ],
                },
                "chunks": chunks,
            },
        ).json()
        assert result["ai_status"] == "failed"
        assert result["findings"][0]["code"] == "amount_sum"
        assert "API unavailable." in result["warnings"]


def test_chat_with_fabricated_or_invalid_citations_is_withheld(monkeypatch):
    app = create_app(model_settings())
    chunks = [{"id": "ref1", "filename": "ref.txt", "page": 1, "text": "Simulated diagnosis A"}]

    async def bad_reply(*args):
        return {
            "answer": "Unsupported conclusion",
            "citations": [{"source": ["ref1"], "quote": "Simulated diagnosis A"}],
        }

    monkeypatch.setattr(app.state.model, "json", bad_reply)
    with TestClient(app) as test:
        result = test.post(
            "/internal/chat",
            json={
                "question": "simulated diagnosis",
                "chunks": chunks,
            },
        ).json()
        assert result["citations"] == []
        assert "has no verifiable citations" in result["answer"]


def test_malformed_model_output_is_not_treated_as_clean(monkeypatch):
    app = create_app(model_settings())
    chunks = [{"id": "ref1", "filename": "ref.txt", "page": 1, "text": "Simulated diagnosis A"}]

    async def wrong_schema(*args):
        return {"unrelated": "data"}

    monkeypatch.setattr(app.state.model, "json", wrong_schema)
    with TestClient(app) as test:
        response = test.post(
            "/internal/analyze",
            json={
                "claim": {
                    "title": "Malformed",
                    "documents": [
                        {"filename": "a.txt", "diagnosis": "Simulated diagnosis A"},
                    ],
                },
                "chunks": chunks,
            },
        )
        assert response.status_code == 502


def test_main_mode_requires_real_ai_configuration():
    app = create_app(
        Settings(
            _env_file=None,
            llm_api_key="",
            llm_model="",
            demo_mode=False,
        )
    )
    with TestClient(app) as test:
        assert test.get("/internal/health").json()["ai_required"]
        assert (
            test.post(
                "/internal/analyze",
                json={
                    "claim": {"title": "No AI", "documents": [{"filename": "x.txt"}]},
                },
            ).status_code
            == 503
        )
        assert (
            test.post(
                "/internal/extract",
                files=[
                    (
                        "files",
                        (
                            "x.pdf",
                            pdf_bytes(b"Patient name: Example"),
                        ),
                    )
                ],
            ).status_code
            == 503
        )
        assert (
            test.post(
                "/internal/chat",
                json={
                    "question": "Which references?",
                },
            ).status_code
            == 503
        )


def test_main_mode_requires_references_and_rejects_disabling_ai():
    app = create_app(model_settings())
    with TestClient(app) as test:
        payload = {"title": "No references", "documents": [{"filename": "x.txt", "diagnosis": "A"}]}
        assert test.post("/internal/analyze", json={"claim": payload}).status_code == 422
        assert (
            test.post("/internal/analyze", json={"claim": {**payload, "use_ai": False}}).status_code
            == 422
        )


def test_live_connection_check_contract(monkeypatch):
    mock_provider(monkeypatch, {"status": "ok"})
    app = create_app(model_settings())
    with TestClient(app) as test:
        response = test.post("/internal/ai/check")
        assert response.status_code == 200
        assert response.json()["model"] == "test-model"


def test_main_mode_provider_failure_returns_error(monkeypatch):
    app = create_app(model_settings())
    chunks = [{"id": "ref1", "filename": "ref.txt", "page": 1, "text": "Simulated diagnosis A"}]

    async def failure(*args):
        raise ModelError("API unavailable.")

    monkeypatch.setattr(app.state.model, "medical_findings", failure)
    with TestClient(app) as test:
        response = test.post(
            "/internal/analyze",
            json={
                "claim": {
                    "title": "AI required",
                    "documents": [
                        {
                            "filename": "x.txt",
                            "diagnosis": "Simulated diagnosis A",
                            "total_amount": 100,
                            "item_amounts": [50],
                        },
                    ],
                },
                "chunks": chunks,
            },
        )
        assert response.status_code == 502


def test_internal_token_protects_worker_routes():
    app = create_app(Settings(demo_mode=True, internal_api_token="secret-internal-token"))
    with TestClient(app) as test:
        assert test.get("/internal/health").status_code == 200
        assert test.post("/internal/chat", json={"question": "Any references?"}).status_code == 401
        assert (
            test.post(
                "/internal/chat",
                headers={"X-Internal-Token": "wrong-token"},
                json={"question": "Any references?"},
            ).status_code
            == 401
        )
        assert (
            test.post(
                "/internal/chat",
                headers={"X-Internal-Token": "secret-internal-token"},
                json={"question": "Any references?"},
            ).status_code
            == 200
        )
