import asyncio
import base64
import io
import math
import re
from pathlib import Path
from threading import Lock

from pypdf import PdfReader

from ai_service.concurrency import gather_cancel_on_error
from ai_service.models import Document
from ai_service.provider import ModelClient, ModelError

MAX_BYTES = 10 * 1024 * 1024
MAX_PAGES = 20
_PDFIUM_LOCK = Lock()


def image_url(content: bytes, mime="image/png") -> str:
    return f"data:{mime};base64," + base64.b64encode(content).decode()


def _render_pdf_page(content: bytes, index: int) -> bytes:
    import pypdfium2 as pdfium

    # PDFium forbids concurrent calls even when documents differ. Release before model I/O.
    with _PDFIUM_LOCK:
        try:
            pdf = pdfium.PdfDocument(content)
            try:
                page = pdf[index]
                try:
                    width, height = page.get_size()
                    if not all(
                        math.isfinite(value) and 0 < value <= 14400 for value in (width, height)
                    ):
                        raise ValueError("The PDF page dimensions are unsupported.")
                    bitmap = page.render(scale=min(1.5, 2200 / max(width, height)))
                    try:
                        out = io.BytesIO()
                        bitmap.to_pil().save(out, format="PNG")
                        return out.getvalue()
                    finally:
                        bitmap.close()
                finally:
                    page.close()
            finally:
                pdf.close()
        except pdfium.PdfiumError as exc:
            raise ValueError("The PDF page could not be rendered for OCR.") from exc


def _extract_pdf_text(filename: str, content: bytes) -> list[str]:
    if not content or len(content) > MAX_BYTES:
        raise ValueError("Documents must be nonempty and at most 10 MB.")
    if Path(filename).suffix.lower() != ".pdf":
        raise ValueError("Only PDF documents are supported.")
    if not content.startswith(b"%PDF-"):
        raise ValueError("The file does not have a valid PDF signature.")
    try:
        reader = PdfReader(io.BytesIO(content))
        if reader.is_encrypted:
            raise ValueError("Encrypted PDFs are not supported. Upload an unencrypted copy.")
        if not 0 < len(reader.pages) <= MAX_PAGES:
            raise ValueError(f"PDFs must contain 1-{MAX_PAGES} pages.")
        pages = [(page.extract_text() or "").strip() for page in reader.pages]
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("The PDF file is damaged or unreadable.") from exc
    return pages


async def read_pages(filename: str, content: bytes, model: ModelClient) -> list[str]:
    pages = await asyncio.to_thread(_extract_pdf_text, filename, content)
    scanned = [index for index, text in enumerate(pages) if len(re.sub(r"\s", "", text)) < 20]
    if scanned:
        if not model.settings.vision_enabled:
            raise ModelError("Some PDF pages have no extractable text. Enable vision for OCR.")
        slots = asyncio.Semaphore(model.settings.processing_concurrency)

        async def transcribe(index: int) -> str:
            async with slots:
                rendered = await asyncio.to_thread(_render_pdf_page, content, index)
                return await model.ocr(image_url(rendered))

        transcripts = await gather_cancel_on_error(*(transcribe(index) for index in scanned))
        for index, text in zip(scanned, transcripts, strict=True):
            pages[index] = text
    if not any(p.strip() for p in pages):
        raise ValueError("The document contains no readable text.")
    if sum(map(len, pages)) > 55000:
        raise ValueError(
            "Document text exceeds 55,000 characters. Split the file to avoid truncation."
        )
    return pages


def parse_labeled_text(filename: str, text: str) -> Document:
    """Offline demo parser, only for explicit field labels; never guesses free-form medical text."""
    aliases = {
        "document type": "document_type",
        "patient name": "patient_name",
        "participant id": "participant_id",
        "invoice number": "invoice_number",
        "provider": "provider",
        "service date": "service_date",
        "registration date": "registration_date",
        "diagnosis": "diagnosis",
        "procedure": "procedure",
        "total amount": "total_amount",
        "currency": "currency",
    }
    values = {"filename": filename, "raw_text": text}
    for line in text.splitlines():
        key, separator, value = line.partition(":")
        if separator and key.strip().casefold() in aliases and value.strip():
            field = aliases[key.strip().casefold()]
            values[field] = value.strip()
    return Document.model_validate(values)
