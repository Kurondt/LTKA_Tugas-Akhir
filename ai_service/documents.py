import base64
import io
import re
from pathlib import Path
from threading import Lock

from pypdf import PdfReader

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
                    bitmap = page.render(scale=1.5)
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


async def read_pages(filename: str, content: bytes, model: ModelClient) -> list[str]:
    if not content or len(content) > MAX_BYTES:
        raise ValueError("Documents must be nonempty and at most 10 MB.")
    ext = Path(filename).suffix.lower()
    if ext in {".txt", ".md"}:
        try:
            pages = [content.decode("utf-8-sig")]
        except UnicodeDecodeError as exc:
            raise ValueError("Text files must use UTF-8 encoding.") from exc
    elif ext == ".pdf":
        try:
            reader = PdfReader(io.BytesIO(content))
            if reader.is_encrypted:
                raise ValueError("Encrypted PDFs are not supported. Upload an unencrypted copy.")
            if not 0 < len(reader.pages) <= MAX_PAGES:
                raise ValueError(f"PDFs must contain 1–{MAX_PAGES} pages.")
            pages = [(page.extract_text() or "").strip() for page in reader.pages]
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("The PDF file is damaged or unreadable.") from exc
        if any(len(re.sub(r"\s", "", p)) < 20 for p in pages):
            if not model.settings.vision_enabled:
                raise ModelError(
                    "Some pages have no extractable text. Enable vision for OCR or upload an OCR-processed file."
                )
            for i, text in enumerate(pages):
                if len(re.sub(r"\s", "", text)) < 20:
                    pages[i] = await model.ocr(image_url(_render_pdf_page(content, i)))
    elif ext in {".png", ".jpg", ".jpeg"}:
        from PIL import Image, UnidentifiedImageError

        try:
            with Image.open(io.BytesIO(content)) as image:
                image.thumbnail((2200, 2200))
                out = io.BytesIO()
                image.convert("RGB").save(out, format="PNG")
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
            raise ValueError("The image is invalid or too large.") from exc
        pages = [await model.ocr(image_url(out.getvalue()))]
    else:
        raise ValueError("Supported formats: PDF, TXT, MD, PNG, JPG, JPEG.")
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
