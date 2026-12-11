"""Create and verify PDF artifacts; keep gold fields outside worker requests."""

import hashlib
import io
from pathlib import Path
from typing import Literal
from xml.sax.saxutils import escape

import pypdfium2 as pdfium
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pypdf import PdfReader
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

from ai_service.documents import MAX_BYTES, MAX_PAGES
from scripts.benchmark_anomalies import Suite

Variant = Literal["text", "scan"]


class PDFFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class PDFArtifact(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: PDFFile
    scan: PDFFile
    pages: int = Field(ge=1, le=MAX_PAGES)
    transcript: str = Field(min_length=20)


class PDFInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    documents: list[PDFArtifact]
    history: dict[str, list[PDFArtifact]]


class PDFDataset(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal["pdf-medical-reports-v1"] = "pdf-medical-reports-v1"
    source_suite_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    suite: Suite
    references: dict[str, PDFArtifact]
    cases: dict[str, PDFInputs]
    limitations: str

    @model_validator(mode="after")
    def complete_pdf_inputs(self):
        if set(self.cases) != {c.id for c in self.suite.cases}:
            raise ValueError("Every case needs PDF inputs, with no additional cases.")
        if set(self.references) != {r.id for r in self.suite.references}:
            raise ValueError("Every reference needs a PDF artifact.")
        for case in self.suite.cases:
            inputs = self.cases[case.id]
            if len(inputs.documents) != len(case.documents) or set(inputs.history) != {
                h.id for h in case.history
            }:
                raise ValueError("Current and historical PDF inputs must match the case contract.")
            if any(len(inputs.history[h.id]) != len(h.documents) for h in case.history):
                raise ValueError("A historical document is missing its PDF artifact.")
        return self


def render_report(text: str, *, reference: bool = False) -> bytes:
    output = io.BytesIO()
    document = SimpleDocTemplate(
        output,
        pagesize=A4,
        leftMargin=48,
        rightMargin=48,
        topMargin=48,
        bottomMargin=48,
        title="Reference policy" if reference else "Medical report and claim summary",
        author="Sentinel synthetic evaluation",
        invariant=1,
    )
    title = ParagraphStyle(
        "title",
        fontName="Helvetica-Bold",
        fontSize=19,
        leading=24,
        textColor=colors.HexColor("#153e50"),
        spaceAfter=12,
    )
    body = ParagraphStyle("body", fontName="Helvetica", fontSize=10.5, leading=16, spaceAfter=6)
    notice = ParagraphStyle(
        "notice",
        parent=body,
        fontSize=8,
        leading=12,
        textColor=colors.HexColor("#52656e"),
        spaceAfter=18,
    )
    story = [
        Paragraph("REFERENCE POLICY" if reference else "MEDICAL REPORT AND CLAIM SUMMARY", title),
        Paragraph(
            "SYNTHETIC SOFTWARE TEST FIXTURE - not a real patient record or clinical guidance.",
            notice,
        ),
    ]
    for line in text.splitlines():
        if line.strip():
            key, colon, value = line.partition(":")
            content = f"<b>{escape(key)}:</b>{escape(value)}" if colon else escape(line)
            story.append(Paragraph(content, body))
        else:
            story.append(Spacer(1, 6))

    def footer(canvas, _document):
        canvas.setStrokeColor(colors.HexColor("#bccbd1"))
        canvas.line(48, 36, A4[0] - 48, 36)
        canvas.setFont("Helvetica", 8)
        canvas.drawString(48, 24, "Sentinel | Synthetic evaluation document")
        canvas.drawRightString(A4[0] - 48, 24, f"Page {canvas.getPageNumber()}")

    class ReportCanvas(Canvas):
        def showPage(self):
            footer(self, document)
            super().showPage()

    document.build(story, canvasmaker=ReportCanvas)
    return output.getvalue()


def raster_pdf(content: bytes) -> bytes:
    images = []
    pdf = pdfium.PdfDocument(content)
    try:
        for index in range(len(pdf)):
            page = pdf[index]
            bitmap = page.render(scale=2)
            try:
                images.append(bitmap.to_pil().convert("RGB"))
            finally:
                bitmap.close()
                page.close()
    finally:
        pdf.close()
    try:
        output = io.BytesIO()
        images[0].save(
            output, format="PDF", save_all=True, append_images=images[1:], resolution=144
        )
        return output.getvalue()
    finally:
        for image in images:
            image.close()


def prepare(suite_bytes: bytes, destination: Path) -> PDFDataset:
    suite = Suite.model_validate_json(suite_bytes)
    if destination.exists():
        raise ValueError("Destination already exists; preserve earlier PDF datasets.")
    destination.mkdir(parents=True)
    serial = 0

    def artifact(source: str, *, reference: bool = False) -> PDFArtifact:
        nonlocal serial
        serial += 1
        text = render_report(source, reference=reference)
        reader = PdfReader(io.BytesIO(text))
        transcript = "\n\n".join(p.extract_text().strip() for p in reader.pages)
        if " ".join(source.split()) not in " ".join(transcript.split()):
            raise ValueError("PDF layout did not preserve the complete source text.")
        files = {}
        for variant, content in (("text", text), ("scan", raster_pdf(text))):
            relative = (
                f"{variant}/{'references' if reference else 'reports'}/report-{serial:03}.pdf"
            )
            target = destination / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
            files[variant] = PDFFile(path=relative, sha256=hashlib.sha256(content).hexdigest())
        return PDFArtifact(**files, pages=len(reader.pages), transcript=transcript)

    references = {r.id: artifact(r.text, reference=True) for r in suite.references}
    cases = {
        c.id: PDFInputs(
            documents=[artifact(d.raw_text) for d in c.documents],
            history={h.id: [artifact(d.raw_text) for d in h.documents] for h in c.history},
        )
        for c in suite.cases
    }
    dataset = PDFDataset(
        source_suite_sha256=hashlib.sha256(suite_bytes).hexdigest(),
        suite=suite,
        references=references,
        cases=cases,
        limitations="Authored synthetic medical-report layouts and policy fixtures. Text PDFs and clean image-only PDFs share cases, so they are not independent observations. Gold JSON and transcripts are evaluation-only; current reports, historical reports, and references enter the worker as PDF uploads. No original hospital scans, independent clinical judgments, or fraud labels.",
    )
    (destination / "manifest.json").write_text(dataset.model_dump_json(indent=2), encoding="utf-8")
    return dataset


def read_pdf(root: Path, artifact: PDFArtifact, variant: Variant) -> bytes:
    file = getattr(artifact, variant)
    path = (root / file.path).resolve()
    if not path.is_relative_to(root.resolve()) or path.suffix.lower() != ".pdf":
        raise ValueError("PDF paths must stay inside the dataset directory.")
    if path.stat().st_size > MAX_BYTES:
        raise ValueError("PDF exceeds the worker file-size limit.")
    content = path.read_bytes()
    if not content.startswith(b"%PDF-") or hashlib.sha256(content).hexdigest() != file.sha256:
        raise ValueError("PDF bytes do not match the prepared artifact checksum.")
    reader = PdfReader(io.BytesIO(content))
    if reader.is_encrypted or len(reader.pages) != artifact.pages:
        raise ValueError("PDF page count or encryption state differs from the artifact contract.")
    texts = [p.extract_text() or "" for p in reader.pages]
    if variant == "scan":
        if any(t.strip() for t in texts) or any(not list(p.images) for p in reader.pages):
            raise ValueError("Scan inputs must be image-only PDFs without a hidden text layer.")
    elif "\n\n".join(t.strip() for t in texts) != artifact.transcript:
        raise ValueError("Text PDF does not match its transcript.")
    return content


def load_dataset(path: Path) -> PDFDataset:
    dataset = PDFDataset.model_validate_json(path.read_bytes())
    artifacts = list(dataset.references.values())
    for inputs in dataset.cases.values():
        artifacts.extend(inputs.documents)
        artifacts.extend(a for history in inputs.history.values() for a in history)
    # Validate every input before spending provider quota.
    for artifact in artifacts:
        for variant in ("text", "scan"):
            read_pdf(path.parent, artifact, variant)
    return dataset
