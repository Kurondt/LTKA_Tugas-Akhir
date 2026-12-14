"""Build text PDFs for HTTP contract tests without calling a model."""

from scripts.benchmark_helpers import render_document


def pdf_bytes(text: str | bytes) -> bytes:
    if isinstance(text, bytes):
        text = text.decode()
    if len(text.replace(" ", "")) < 20:
        text = "Medical report\n" + text
    return render_document(text, "text")
