"""Shared document rendering and OCR metrics for offline evaluations."""

import io
import re
import textwrap

from PIL import Image, ImageDraw, ImageFont


def render_document(text: str, format_name: str) -> bytes:
    if format_name == "text":
        from reportlab.pdfgen.canvas import Canvas

        output = io.BytesIO()
        canvas = Canvas(output, invariant=1)
        content = canvas.beginText(42, 800)
        content.setFont("Helvetica", 9)
        for line in text.splitlines():
            content.textLine(line)
        canvas.drawText(content)
        canvas.save()
        return output.getvalue()
    # Raster fixtures exercise the same image/PDF ingestion used by uploaded claims.
    lines = [part for line in text.splitlines() for part in textwrap.wrap(line, width=95) or [""]]
    image = Image.new("RGB", (1600, 80 + 32 * len(lines)), "white")
    draw = ImageDraw.Draw(image)
    draw.multiline_text(
        (35, 35), "\n".join(lines), font=ImageFont.load_default(size=23), fill="black", spacing=9
    )
    output = io.BytesIO()
    image.save(output, format={"png": "PNG", "jpeg": "JPEG", "pdf": "PDF"}[format_name])
    return output.getvalue()


def word_errors(expected: str, actual: str) -> tuple[int, int]:
    gold = re.findall(r"\S+", expected)
    predicted = re.findall(r"\S+", actual)
    previous = list(range(len(predicted) + 1))
    for i, word in enumerate(gold, 1):
        current = [i]
        for j, candidate in enumerate(predicted, 1):
            current.append(
                min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (word != candidate))
            )
        previous = current
    return previous[-1], len(gold)
