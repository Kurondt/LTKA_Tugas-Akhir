import base64
import hashlib
import io
import json
import sys

import pypdfium2 as pdfium
import pytest
from pydantic import ValidationError
from pypdf import PdfReader

from ai_service.config import ROOT, Settings
from ai_service.provider import ModelClient, ModelError
from scripts import benchmark_pdf as benchmark
from scripts.benchmark_anomalies import Suite
from scripts.pdf_fixtures import PDFDataset, load_dataset, prepare, read_pdf, render_report


@pytest.fixture(scope="module")
def prepared(tmp_path_factory):
    root = tmp_path_factory.mktemp("pdf-inputs") / "dataset"
    source = Suite.model_validate_json((ROOT / "benchmarks/medical-reports-v2.json").read_bytes())
    data = prepare(source.model_dump_json().encode(), root)
    return root, data


def settings():
    return Settings(
        _env_file=None,
        llm_api_key="test-only-secret",
        llm_model="test-model",
        internal_api_token="test-worker-token",
    )


def provider(monkeypatch, root, dataset, *, failing_history=False, changed_history=False):
    documents, images = {}, {}
    history_texts = set()
    for case in dataset.suite.cases:
        inputs = dataset.cases[case.id]
        for artifact, source in zip(inputs.documents, case.documents, strict=True):
            documents[artifact.transcript] = source
        for history in case.history:
            for artifact, source in zip(inputs.history[history.id], history.documents, strict=True):
                documents[artifact.transcript] = source
                history_texts.add(artifact.transcript)
    artifacts = list(dataset.references.values())
    for inputs in dataset.cases.values():
        artifacts.extend(inputs.documents)
        artifacts.extend(a for history in inputs.history.values() for a in history)
    for artifact in artifacts:
        pdf = pdfium.PdfDocument(read_pdf(root, artifact, "scan"))
        try:
            assert len(pdf) == 1
            page = pdf[0]
            bitmap = page.render(scale=1.5)
            try:
                output = io.BytesIO()
                bitmap.to_pil().save(output, format="PNG")
                images[hashlib.sha256(output.getvalue()).hexdigest()] = artifact.transcript
            finally:
                bitmap.close()
                page.close()
        finally:
            pdf.close()
    seen = []

    async def response(self, system, user):
        self.last_usage = {"prompt_tokens": 10, "completion_tokens": 5}
        if system.startswith("Transcribe"):
            data_url = user[1]["image_url"]["url"]
            return {
                "text": images[
                    hashlib.sha256(base64.b64decode(data_url.split(",", 1)[1])).hexdigest()
                ]
            }
        if system.startswith("Extract"):
            if failing_history and user in history_texts:
                raise ModelError("DO NOT STORE PRIVATE UPSTREAM CONTENT")
            result = documents[user].model_dump(mode="json", exclude={"filename", "raw_text"})
            if changed_history and user in history_texts:
                result["provider"] = "A different extracted clinic"
            return result
        payload = json.loads(user)
        seen.append(payload)
        document = payload["documents"][0]
        if document["procedure"] not in {"Arthroscopic knee surgery", "Intravenous chemotherapy"}:
            return {"findings": []}
        reference = next(
            r for r in payload["references"] if document["procedure"] in " ".join(r["text"].split())
        )
        return {
            "findings": [
                {
                    "code": "clinical_mismatch",
                    "category": "Diagnosis and procedure",
                    "severity": "medium",
                    "title": "Policy conflict",
                    "explanation": "The supplied policy excludes this procedure.",
                    "evidence": [
                        {"source": "doc:1", "quote": document["procedure"]},
                        {"source": reference["id"], "quote": reference["text"]},
                    ],
                }
            ]
        }

    monkeypatch.setattr(ModelClient, "json", response)
    return seen


def test_prepared_inputs_are_real_text_and_image_only_pdfs(prepared):
    root, data = prepared
    assert load_dataset(root / "manifest.json") == data
    assert len(list(root.rglob("*.pdf"))) == 88
    sample = data.cases["consistent-claim"].documents[0]
    text = read_pdf(root, sample, "text")
    scan = read_pdf(root, sample, "scan")
    assert text.startswith(b"%PDF-") and scan.startswith(b"%PDF-")
    assert "MEDICAL REPORT" in PdfReader(io.BytesIO(text)).pages[0].extract_text()
    assert PdfReader(io.BytesIO(scan)).pages[0].extract_text() == ""
    assert len(list(PdfReader(io.BytesIO(scan)).pages[0].images)) == 1
    with pytest.raises(ValueError):
        prepare(data.suite.model_dump_json().encode(), root)


def test_medical_report_wraps_long_records_across_real_pages():
    text = "\n".join(
        f"Recorded observation {i}: Synthetic assessment for software evaluation."
        for i in range(90)
    )
    pdf = PdfReader(io.BytesIO(render_report(text)))
    assert len(pdf.pages) >= 2
    extracted = " ".join(" ".join(p.extract_text().split()) for p in pdf.pages)
    assert "Recorded observation 0:" in extracted and "Recorded observation 89:" in extracted


def test_report_layout_preserves_source_values_and_does_not_invent_medical_details(prepared):
    root, data = prepared
    assert data.version == "pdf-medical-reports-v2"
    for artifact in data.references.values():
        assert all(
            term not in artifact.transcript.casefold()
            for term in ("fictional", "synthetic", "mock", "test fixture")
        )
    for case in data.suite.cases:
        inputs = data.cases[case.id]
        pairs = list(zip(inputs.documents, case.documents, strict=True))
        for history in case.history:
            pairs.extend(zip(inputs.history[history.id], history.documents, strict=True))
        for artifact, source in pairs:
            pdf = PdfReader(io.BytesIO(read_pdf(root, artifact, "text")))
            transcript = " ".join(" ".join(p.extract_text().split()) for p in pdf.pages)
            assert "PATIENT IDENTIFICATION" in transcript and "CLINICAL SUMMARY" in transcript
            assert "BILLING SUMMARY" in transcript
            assert case.id not in transcript and case.rationale not in transcript
            for line in source.raw_text.splitlines():
                assert " ".join(line.split()) in transcript
            assert all(
                term not in transcript for term in ("Blood pressure:", "Date of birth:", "Dr.")
            )
            assert all(
                term not in transcript.casefold()
                for term in ("fictional", "synthetic", "mock", "test fixture")
            )


def test_prior_pdf_dataset_version_remains_readable(prepared):
    root, data = prepared
    prior = data.model_dump(mode="json")
    prior["version"] = "pdf-medical-reports-v1"
    path = root / "prior-manifest.json"
    path.write_text(json.dumps(prior), encoding="utf-8")
    assert load_dataset(path).version == "pdf-medical-reports-v1"


def test_v2_keeps_all_three_anomaly_scenarios_and_provenance(prepared):
    _, data = prepared
    prior = Suite.model_validate_json((ROOT / "benchmarks/anomalies-v1.json").read_bytes())
    assert data.suite.label_origin == "developer_authored_synthetic"
    assert "Synthetic provenance is recorded here" in data.limitations
    for old, new in zip(prior.cases, data.suite.cases, strict=True):
        assert old.id == new.id
        assert old.expected == new.expected
        assert old.expected_rule_codes == new.expected_rule_codes
        assert len(old.documents) == len(new.documents)
        assert len(old.history) == len(new.history)


@pytest.mark.parametrize("problem", ["path", "checksum", "missing_history", "hidden_text"])
def test_invalid_pdf_artifacts_are_rejected(prepared, problem):
    root, data = prepared
    artifact = data.cases["consistent-claim"].documents[0].model_copy(deep=True)
    if problem == "path":
        artifact.text.path = "../outside.pdf"
    elif problem == "checksum":
        artifact.text.sha256 = "0" * 64
    elif problem == "hidden_text":
        artifact.scan = artifact.text
    else:
        raw = data.model_dump()
        raw["cases"]["duplicate-invoice-resubmission"]["history"] = {}
        with pytest.raises(ValidationError):
            PDFDataset.model_validate(raw)
        return
    with pytest.raises(ValueError):
        read_pdf(root, artifact, "scan" if problem == "hidden_text" else "text")


@pytest.mark.parametrize("variant", ["text", "scan"])
def test_pdf_uploads_reference_indexing_history_and_three_families(prepared, monkeypatch, variant):
    root, data = prepared
    seen = provider(monkeypatch, root, data)
    configured = settings().model_copy(update={"vision_enabled": variant == "scan"})
    chunks, preparation = benchmark.prepare_references(data, root, variant, configured)
    assert preparation["status"] == "completed"
    assert all(c["filename"].endswith(".pdf") for c in chunks)
    rows = [
        benchmark.evaluate(c, data, root, variant, configured, chunks) for c in data.suite.cases
    ]
    assert all(r["status"] == "completed" for r in rows)
    metrics = benchmark.pdf_metrics(rows)
    assert metrics["exact_rule_codes_per_attempt"] == 1
    for family, positives in (("duplicate", 3), ("clinical", 3), ("data", 7)):
        assert metrics["detection"]["combined"][family]["true_positive"] == positives
        assert metrics["detection"]["combined"][family]["false_positive"] == 0
        assert metrics["detection"]["combined"][family]["false_negative"] == 0
    assert metrics["extraction"]["exact_match"] == 1
    assert metrics["history_extraction"]["exact_match"] == 1
    assert metrics["ocr_word_error_rate_on_observed_text"] == (0 if variant == "scan" else None)
    assert all(d["filename"].endswith(".pdf") for p in seen for d in p["documents"])
    assert all("expected" not in p and "rationale" not in p for p in seen)
    assert all(
        call["pdf_sha256"] for r in rows for call in r["calls"] if "extraction" in call["phase"]
    )


def test_gold_historical_fields_cannot_override_pdf_extraction(prepared, monkeypatch):
    root, data = prepared
    provider(monkeypatch, root, data, changed_history=True)
    chunks, _ = benchmark.prepare_references(data, root, "text", settings())
    case = next(c for c in data.suite.cases if c.id == "duplicate-invoice-resubmission")
    row = benchmark.evaluate(case, data, root, "text", settings(), chunks)
    assert row["status"] == "completed"
    assert not any(f["code"] == "possible_duplicate" for f in row["findings"])
    assert row["history_field_matches"][0]["provider"] is False
    assert benchmark.pdf_metrics([row])["detection"]["combined"]["duplicate"]["false_negative"] == 1


def test_historical_extraction_failure_blocks_analysis_and_keeps_denominators(
    prepared, monkeypatch
):
    root, data = prepared
    seen = provider(monkeypatch, root, data, failing_history=True)
    chunks, _ = benchmark.prepare_references(data, root, "text", settings())
    case = next(c for c in data.suite.cases if c.id == "duplicate-invoice-resubmission")
    row = benchmark.evaluate(case, data, root, "text", settings(), chunks)
    assert row["status"] == "error" and row["error_phase"] == "history_extraction"
    assert not seen
    metrics = benchmark.pdf_metrics([row])
    assert metrics["detection"]["combined"]["duplicate"]["errors_on_labeled"] == 1
    assert metrics["history_extraction"]["exact_match"] == 0
    assert metrics["errors_by_phase"]["history_extraction"] == 1
    assert "PRIVATE" not in json.dumps(row)


def test_reference_failure_never_falls_back_to_gold_text(prepared, monkeypatch):
    root, data = prepared

    async def failed(*args):
        raise ModelError("PRIVATE UPSTREAM CONTENT")

    monkeypatch.setattr(ModelClient, "json", failed)
    chunks, preparation = benchmark.prepare_references(
        data, root, "scan", settings().model_copy(update={"vision_enabled": True})
    )
    assert chunks == [] and preparation["status"] == "error"
    row = benchmark.evaluate(data.suite.cases[0], data, root, "scan", settings(), chunks)
    assert row["status"] == "error" and row["error_phase"] == "reference_preparation"
    assert not row["calls"] and row["findings"] == []
    assert "PRIVATE" not in json.dumps(preparation)


def test_cli_reports_pdf_variants_and_preserves_existing_outputs(prepared, monkeypatch, tmp_path):
    root, data = prepared
    provider(monkeypatch, root, data)
    monkeypatch.setattr(benchmark, "Settings", settings)
    output = tmp_path / "report.json"
    arguments = ["benchmark_pdf", "--dataset", str(root / "manifest.json"), "--output", str(output)]
    monkeypatch.setattr(sys, "argv", arguments)
    with pytest.raises(SystemExit) as error:
        benchmark.main()
    assert error.value.code == 2 and not output.exists()
    monkeypatch.setattr(sys, "argv", arguments + ["--live"])
    benchmark.main()
    raw = output.read_bytes()
    report = json.loads(raw)
    assert report["metrics_version"] == "pdf-anomalies-v1" and len(report["results"]) == 40
    assert all(m["completed"] == 20 for m in report["metrics_by_pdf_variant"].values())
    assert (
        b"test-only-secret" not in raw
        and b"test-worker-token" not in raw
        and b"raw_text" not in raw
    )
    with pytest.raises(SystemExit) as error:
        benchmark.main()
    assert error.value.code == 2 and output.read_bytes() == raw
