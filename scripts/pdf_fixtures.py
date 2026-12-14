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
from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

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
    version: Literal["pdf-medical-reports-v1", "pdf-medical-reports-v2"] = "pdf-medical-reports-v2"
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
    """Lay out supplied observations without inventing clinical or billing details."""
    output = io.BytesIO()
    document = SimpleDocTemplate(
        output,
        pagesize=A4,
        leftMargin=42,
        rightMargin=42,
        topMargin=36,
        bottomMargin=48,
        title="Reference policy" if reference else "Medical report and claim summary",
        author="Sentinel",
        invariant=1,
    )
    ink = colors.HexColor("#243746")
    muted = colors.HexColor("#52616b")
    rule = colors.HexColor("#cbd2d7")
    body = ParagraphStyle("body", fontName="Helvetica", fontSize=10, leading=14)
    title = ParagraphStyle(
        "title",
        parent=body,
        fontName="Helvetica-Bold",
        fontSize=20,
        leading=25,
        textColor=ink,
        spaceBefore=14,
        spaceAfter=14,
    )
    notice = ParagraphStyle(
        "notice",
        parent=body,
        fontSize=8,
        leading=11,
        textColor=muted,
        spaceAfter=8,
    )
    section = ParagraphStyle(
        "section",
        parent=body,
        fontName="Helvetica-Bold",
        fontSize=9,
        leading=13,
        textColor=ink,
        spaceBefore=13,
        spaceAfter=6,
        keepWithNext=True,
        borderWidth=0.5,
        borderColor=rule,
        borderPadding=5,
        backColor=colors.HexColor("#eef1f3"),
    )
    label = ParagraphStyle("label", parent=body, fontName="Helvetica-Bold", textColor=muted)
    fields: dict[str, str] = {}
    for line in text.splitlines():
        key, colon, value = line.partition(":")
        if colon:
            fields.setdefault(key.strip().casefold(), value.strip())
    facility = fields.get("provider") or "Medical Records Department"
    document_title = {
        "medical_summary": "MEDICAL REPORT",
        "receipt": "BILLING STATEMENT",
        "claim_form": "CLAIM SUBMISSION FORM",
    }.get(fields.get("document type", ""), "MEDICAL RECORD")
    letterhead = Table(
        [
            [
                Paragraph(
                    "SENTINEL REFERENCE LIBRARY" if reference else escape(facility),
                    ParagraphStyle("facility", parent=title, fontSize=16, leading=20),
                ),
                Paragraph("MEDICAL RECORDS<br/>DOCUMENT SERVICES", notice),
            ]
        ],
        colWidths=[document.width - 132, 132],
        style=TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
                ("LINEBELOW", (0, 0), (-1, -1), 1.2, ink),
            ]
        ),
    )
    story: list[Flowable] = [
        letterhead,
        Paragraph("REFERENCE POLICY" if reference else document_title, title),
    ]
    groups = {
        "document type": "DOCUMENT CLASSIFICATION",
        "patient name": "PATIENT IDENTIFICATION",
        "participant id": "PATIENT IDENTIFICATION",
        "invoice number": "BILLING SUMMARY",
        "provider": "ENCOUNTER DETAILS",
        "service date": "ENCOUNTER DETAILS",
        "registration date": "ENCOUNTER DETAILS",
        "diagnosis": "CLINICAL SUMMARY",
        "procedure": "CLINICAL SUMMARY",
        "total amount": "BILLING SUMMARY",
        "currency": "BILLING SUMMARY",
        "item amounts": "BILLING SUMMARY",
        "line item 1 amount": "BILLING SUMMARY",
        "line item 2 amount": "BILLING SUMMARY",
    }
    previous_group = ""
    for line in text.splitlines():
        if line.strip():
            key, colon, value = line.partition(":")
            group = groups.get(key.strip().casefold(), "RECORDED NOTES") if colon else ""
            if group and not reference:
                if group != previous_group:
                    story.append(Paragraph(group, section))
                previous_group = group
                story.append(
                    Table(
                        [[Paragraph(f"{escape(key)}:", label), Paragraph(escape(value), body)]],
                        colWidths=[145, document.width - 145],
                        style=TableStyle(
                            [
                                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                                ("TOPPADDING", (0, 0), (-1, -1), 6),
                                ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                                ("LINEBELOW", (0, 0), (-1, -1), 0.3, rule),
                            ]
                        ),
                    )
                )
            else:
                content = f"<b>{escape(key)}:</b>{escape(value)}" if colon else escape(line)
                story.extend([Paragraph(content, body), Spacer(1, 6)])
        else:
            story.append(Spacer(1, 6))

    class ReportCanvas(Canvas):
        def showPage(self):
            self.setStrokeColor(rule)
            self.line(42, 36, A4[0] - 42, 36)
            self.setFont("Helvetica", 8)
            self.drawString(42, 24, "Medical Records Department | Encounter documentation")
            self.drawRightString(A4[0] - 42, 24, f"Page {self.getPageNumber()}")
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
        normalized = " ".join(transcript.split())
        cursor = 0
        for line in source.splitlines():
            position = normalized.find(" ".join(line.split()), cursor)
            if position < 0:
                raise ValueError("PDF layout did not preserve the complete source text in order.")
            cursor = position + len(" ".join(line.split()))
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
        limitations="Authored synthetic medical-report layouts and policy fixtures. Synthetic provenance is recorded here, not printed on PDF pages. Clinical terminology does not make the authored coverage criteria validated clinical guidance. Text PDFs and clean image-only PDFs share cases, so they are not independent observations. Gold JSON and transcripts are evaluation-only; current reports, historical reports, and references enter the worker as PDF uploads. No original hospital scans, independent clinical judgments, or fraud labels.",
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
