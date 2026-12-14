import asyncio
import io

import pytest
from PIL import Image
from pydantic import ValidationError
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from ai_service.config import Settings
from ai_service.documents import MAX_BYTES, read_pages
from ai_service.models import Document
from ai_service.provider import ModelClient, ModelError
from ai_service.retrieval import chunk_pages, retrieve


def pdf_bytes(text=None):
    writer = PdfWriter()
    page = writer.add_blank_page(width=400, height=500)
    if text:
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})}
        )
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 30 400 Td ({text}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def test_pdf_text_extracts_without_api():
    model = ModelClient(Settings(_env_file=None))
    text = "Patient name: Example Patient Sintetis"
    assert text in asyncio.run(read_pages("claim.pdf", pdf_bytes(text), model))[0]


def test_scanned_pdf_requires_vision():
    with pytest.raises(ModelError, match="vision"):
        asyncio.run(read_pages("scan.pdf", pdf_bytes(), ModelClient(Settings(_env_file=None))))


def test_pdf_render_failure_has_a_reviewable_error_without_native_details(monkeypatch):
    import pypdfium2 as pdfium

    def broken_pdf(*args):
        raise pdfium.PdfiumError("Private native renderer detail")

    monkeypatch.setattr(pdfium, "PdfDocument", broken_pdf)
    model = ModelClient(Settings(_env_file=None, vision_enabled=True))
    with pytest.raises(ValueError) as error:
        asyncio.run(read_pages("scan.pdf", pdf_bytes(), model))
    assert "could not be rendered" in str(error.value)
    assert "Private" not in str(error.value)


def test_scan_and_image_ocr_render_valid_data_urls(monkeypatch):
    model = ModelClient(Settings(_env_file=None, vision_enabled=True))
    calls = []

    async def fake_ocr(data_url):
        assert data_url.startswith("data:image/png;base64,")
        calls.append(data_url)
        return "Synthetic OCR text for testing"

    monkeypatch.setattr(model, "ocr", fake_ocr)
    assert asyncio.run(read_pages("scan.pdf", pdf_bytes(), model))[0].startswith(
        "Synthetic OCR text"
    )
    image = io.BytesIO()
    Image.new("RGB", (100, 100), color="white").save(image, format="PNG")
    with pytest.raises(ValueError, match="Only PDF"):
        asyncio.run(read_pages("scan.png", image.getvalue(), model))
    assert len(calls) == 1


def test_size_and_text_limits_are_enforced():
    model = ModelClient(Settings(_env_file=None))
    with pytest.raises(ValueError, match="10 MB"):
        asyncio.run(read_pages("large.txt", b"a" * (MAX_BYTES + 1), model))
    with pytest.raises(ValueError, match="55,000"):
        asyncio.run(read_pages("large.pdf", pdf_bytes("a" * 55001), model))


def test_negative_and_nonfinite_amounts_are_rejected():
    for amount in (-1, float("inf"), float("nan")):
        with pytest.raises(ValidationError):
            Document(filename="x.txt", item_amounts=[amount])


def test_chunk_overlap_page_metadata_and_retrieval():
    chunks = chunk_pages(
        "guide.pdf", ["Simulated diagnosis A " * 100, "Participant ID wajib konsisten."]
    )
    assert {c["page"] for c in chunks} == {1, 2}
    assert chunks[0]["text"][-100:] in chunks[1]["text"]
    assert chunks == chunk_pages(
        "guide.pdf", ["Simulated diagnosis A " * 100, "Participant ID wajib konsisten."]
    )
    assert retrieve("participant ID", chunks)[0]["page"] == 2
    assert retrieve("zzzzzz", chunks) == []
    assert retrieve("dan atau di", chunks) == []
