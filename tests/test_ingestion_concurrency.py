import asyncio
import base64
import io
import json
from threading import get_ident

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from pypdf import PdfWriter

from ai_service.concurrency import gather_cancel_on_error
from ai_service.config import Settings
from ai_service.documents import read_pages
from ai_service.main import create_app
from ai_service.provider import ModelClient, ModelError
from tests.pdf_support import pdf_bytes


def settings(**kwargs):
    return Settings(
        _env_file=None,
        llm_api_key="test-key",
        llm_model="test-model",
        processing_concurrency=2,
        **kwargs,
    )


def reply(payload):
    return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(payload)}}]})


def test_extract_overlaps_requests_but_preserves_file_order_and_fields(monkeypatch):
    original = httpx.AsyncClient
    active = peak = 0
    second_finished = asyncio.Event()

    async def respond(request):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        try:
            if active == 2:
                second_finished.set()
            await asyncio.wait_for(second_finished.wait(), 2)
            text = json.loads(request.content)["messages"][1]["content"]
            name = text.split("Patient name: ", 1)[1].strip()
            return reply({"patient_name": name})
        finally:
            active -= 1

    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kwargs: original(transport=httpx.MockTransport(respond), **kwargs),
    )
    with TestClient(create_app(settings())) as client:
        response = client.post(
            "/internal/extract",
            files=[
                ("files", (f"report-{i}.pdf", pdf_bytes(f"Patient name: Source {i}")))
                for i in range(5)
            ],
        )
    assert response.status_code == 200
    documents = response.json()["documents"]
    assert [document["filename"] for document in documents] == [f"report-{i}.pdf" for i in range(5)]
    assert [document["patient_name"] for document in documents] == [f"Source {i}" for i in range(5)]
    assert peak == 2
    assert active == 0


def test_mixed_pdf_ocr_overlaps_only_scanned_pages_and_preserves_page_numbers(monkeypatch):
    original = httpx.AsyncClient
    main_thread = get_ident()
    active = peak = 0
    observed = []
    second_finished = asyncio.Event()

    def render(content, index):
        assert get_ident() != main_thread
        return str(index).encode()

    async def respond(request):
        nonlocal active, peak
        content = json.loads(request.content)["messages"][1]["content"]
        index = int(base64.b64decode(content[1]["image_url"]["url"].split(",", 1)[1]))
        observed.append(index)
        active += 1
        peak = max(peak, active)
        try:
            if active == 2:
                second_finished.set()
            await asyncio.wait_for(second_finished.wait(), 2)
            return reply({"text": f"Transcribed medical report page {index + 1}"})
        finally:
            active -= 1

    monkeypatch.setattr("ai_service.documents._render_pdf_page", render)
    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kwargs: original(transport=httpx.MockTransport(respond), **kwargs),
    )
    writer = PdfWriter()
    writer.append(io.BytesIO(pdf_bytes("Original searchable medical report page")))
    for _ in range(3):
        writer.add_blank_page(width=400, height=500)
    output = io.BytesIO()
    writer.write(output)
    pages = asyncio.run(
        read_pages("mixed.pdf", output.getvalue(), ModelClient(settings(vision_enabled=True)))
    )
    assert "Original searchable medical report page" in pages[0]
    assert pages[1:] == [f"Transcribed medical report page {page}" for page in range(2, 5)]
    assert sorted(observed) == [1, 2, 3]
    assert peak == 2
    assert active == 0


@pytest.mark.parametrize("limit", [1, 2])
def test_provider_concurrency_limit_applies_across_simultaneous_requests(monkeypatch, limit):
    original = httpx.AsyncClient
    active = peak = 0

    async def respond(request):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(0.01)
            return reply({"status": "ok"})
        finally:
            active -= 1

    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kwargs: original(transport=httpx.MockTransport(respond), **kwargs),
    )

    async def run():
        model = ModelClient(settings().model_copy(update={"processing_concurrency": limit}))
        results = await gather_cancel_on_error(*(model.json("Test", "Test") for _ in range(6)))
        assert results == [{"status": "ok"}] * 6

    asyncio.run(run())
    assert peak == limit
    assert active == 0


def test_failed_batch_stops_pending_work_and_preserves_original_error():
    async def run():
        started = asyncio.Event()
        stopped = asyncio.Event()

        async def pending():
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()

        async def fail():
            await started.wait()
            raise ModelError("Provider unavailable.")

        with pytest.raises(ModelError, match="Provider unavailable"):
            await gather_cancel_on_error(pending(), fail())
        assert stopped.is_set()

    asyncio.run(run())


def test_indexing_parallel_scans_preserves_each_filename_and_page(monkeypatch):
    original = httpx.AsyncClient
    active = peak = 0
    overlap = asyncio.Event()

    async def respond(request):
        nonlocal active, peak
        content = json.loads(request.content)["messages"][1]["content"]
        page = int(base64.b64decode(content[1]["image_url"]["url"].split(",", 1)[1])) + 1
        active += 1
        peak = max(peak, active)
        try:
            if active == 2:
                overlap.set()
            await asyncio.wait_for(overlap.wait(), 2)
            return reply({"text": f"Reference policy transcription on page {page}"})
        finally:
            active -= 1

    monkeypatch.setattr(
        "ai_service.documents._render_pdf_page", lambda content, index: str(index).encode()
    )
    monkeypatch.setattr(
        "ai_service.provider.httpx.AsyncClient",
        lambda **kwargs: original(transport=httpx.MockTransport(respond), **kwargs),
    )
    writer = PdfWriter()
    for _ in range(2):
        writer.add_blank_page(width=400, height=500)
    output = io.BytesIO()
    writer.write(output)
    with TestClient(create_app(settings(vision_enabled=True))) as client:
        response = client.post(
            "/internal/knowledge/prepare",
            files=[("files", (f"policy-{index}.pdf", output.getvalue())) for index in range(4)],
        )
    assert response.status_code == 200
    chunks = response.json()["chunks"]
    assert [(chunk["filename"], chunk["page"], chunk["text"]) for chunk in chunks] == [
        (f"policy-{index}.pdf", page, f"Reference policy transcription on page {page}")
        for index in range(4)
        for page in (1, 2)
    ]
    assert len({chunk["id"] for chunk in chunks}) == 8
    assert peak == 2


@pytest.mark.parametrize("route", ["/internal/extract", "/internal/knowledge/prepare"])
def test_failed_upload_batch_returns_no_partial_result_and_releases_capacity(route):
    good = pdf_bytes("Medical report for a synthetic batch test")
    with TestClient(
        create_app(Settings(_env_file=None, demo_mode=True, llm_api_key="", llm_model=""))
    ) as client:
        response = client.post(
            route,
            files=[
                ("files", ("good.pdf", good)),
                ("files", ("broken.pdf", b"damaged")),
            ],
        )
        assert response.status_code == 422
        assert "documents" not in response.json()
        assert "chunks" not in response.json()
        assert client.post(route, files=[("files", ("good.pdf", good))]).status_code == 200


@pytest.mark.parametrize("value", [0, 11])
def test_processing_concurrency_rejects_unsafe_limits(value):
    with pytest.raises(ValidationError):
        Settings(_env_file=None, processing_concurrency=value)
