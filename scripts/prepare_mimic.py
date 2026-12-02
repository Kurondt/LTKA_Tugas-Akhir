"""Prepare real open MIMIC-IV Demo records and explicitly controlled administrative mutations."""

import argparse
import csv
import gzip
import hashlib
import io
import json
from collections import defaultdict
from datetime import datetime, timedelta

from ai_service.config import ROOT
from ai_service.models import Document
from scripts.benchmark_anomalies import Suite
from scripts.public_sources import pinned_download

BASE = "https://physionet.org/files/mimic-iv-demo/2.2"
SOURCE = "https://physionet.org/content/mimic-iv-demo/2.2/"
PINS = {
    "README.txt": "4eaae533164245e59e5eb70b52695c061900cdc067cebe508105706b4d10e393",
    "LICENSE.txt": "bcdfcd4f31c790e30fb645dc36414907172405897adff329ad379eed85d12017",
    "hosp/admissions.csv.gz": "910b9f160ffdf1e08ea673585393f347c773ccc87d66875c627584a903ae8493",
    "hosp/diagnoses_icd.csv.gz": "958565670c0b3903c0c12825366dc2bae8561d2d55f16feac0c949dd630ed3e4",
    "hosp/procedures_icd.csv.gz": "68f21dcba9ae0c4b7faa3ef38aa950a8ebeb6d167bc74416314dccdcf28674e0",
    "hosp/d_icd_diagnoses.csv.gz": "0f715a3c4c5e44400305d4deb86ff648e499a3bfcb946f353e8b030022d3ec06",
    "hosp/d_icd_procedures.csv.gz": "a921a20fbf3220e2a7fe874d6392d671c1cc769a001ef0a7841b80eb01030bb6",
}


def read_csv(content: bytes) -> list[dict]:
    with gzip.GzipFile(fileobj=io.BytesIO(content)) as stream:
        raw = stream.read(40 * 1024 * 1024 + 1)
    if len(raw) > 40 * 1024 * 1024:
        raise ValueError("Source expands beyond the allowed size.")
    return list(csv.DictReader(io.StringIO(raw.decode("utf-8-sig"))))


def record_document(
    subject: str, admission: str, service, registered, diagnosis: str, procedure: str
) -> Document:
    text = (
        "DERIVED STRUCTURED EXTRACT from MIMIC-IV Clinical Database Demo v2.2. Not an original claim or scan.\n"
        f"Admission identifier: {admission}\nDocument type: medical_summary\nParticipant ID: {subject}\n"
        f"Service date: {service}\nRegistration date: {registered}\n"
        f"Diagnosis: {diagnosis}\nProcedure: {procedure}\nCurrency: XXX\n"
        "Registration date maps to hospital admission day; service date maps to procedure chart day.\n"
        "XXX denotes no source currency. No source billing amount, invoice, patient name, or billing provider is available."
    )
    return Document(
        filename="record.txt",
        document_type="medical_summary",
        participant_id=subject,
        service_date=service,
        registration_date=registered,
        diagnosis=diagnosis,
        procedure=procedure,
        currency="XXX",
        raw_text=text,
    )


def build_suite(
    admissions: list[dict],
    diagnoses: list[dict],
    procedures: list[dict],
    diagnosis_terms: list[dict],
    procedure_terms: list[dict],
    patients: int,
) -> Suite:
    dx_names = {(x["icd_version"], x["icd_code"]): x["long_title"] for x in diagnosis_terms}
    px_names = {(x["icd_version"], x["icd_code"]): x["long_title"] for x in procedure_terms}
    dx: dict[str, list] = defaultdict(list)
    px: dict[str, list] = defaultdict(list)
    for row in diagnoses:
        dx[row["hadm_id"]].append(row)
    for row in procedures:
        px[row["hadm_id"]].append(row)
    records = {}
    for admission in sorted(admissions, key=lambda x: (x["admittime"], x["hadm_id"])):
        stay = admission["hadm_id"]
        if not dx[stay] or not px[stay]:
            continue
        diagnosis = min(dx[stay], key=lambda x: int(x["seq_num"]))
        procedure = min(px[stay], key=lambda x: (x["chartdate"], int(x["seq_num"])))
        if any(r["subject_id"] != admission["subject_id"] for r in (diagnosis, procedure)):
            raise ValueError("Admission/diagnosis/procedure patient keys disagree.")
        registered = datetime.fromisoformat(admission["admittime"]).date()
        service = datetime.fromisoformat(procedure["chartdate"]).date()
        if service < registered:
            continue  # Explicit chronological invariant for the controlled comparisons.
        names = []
        for row, terms, kind in [
            (diagnosis, dx_names, "diagnosis"),
            (procedure, px_names, "procedure"),
        ]:
            if row["icd_version"] not in {"9", "10"}:
                raise ValueError("Unsupported ICD source version.")
            key = (row["icd_version"], row["icd_code"])
            if key not in terms:
                raise ValueError("Source code has no matching terminology entry.")
            system = (
                "ICD-9-CM"
                if row["icd_version"] == "9"
                else ("ICD-10-CM" if kind == "diagnosis" else "ICD-10-PCS")
            )
            names.append(f"{system} {row['icd_code']}: {terms[key]}")
        subject = admission["subject_id"]
        if subject not in records:
            records[subject] = (
                record_document(subject, stay, service, registered, *names),
                names,
                service,
            )
    selected = sorted(records, key=lambda subject: hashlib.sha256(subject.encode()).hexdigest())[
        :patients
    ]
    if len(selected) < 2:
        raise ValueError(
            "At least two eligible source patients are needed for distinct-history controls."
        )
    cases, references = [], []
    for subject in selected:
        document, names, service = records[subject]
        group = hashlib.sha256(subject.encode()).hexdigest()
        split = "development" if int(group[:8], 16) % 5 == 0 else "test"
        reference_id = f"terminology-{group[:12]}"
        references.append(
            {
                "id": reference_id,
                "filename": "mimic-icd-terminology.txt",
                "page": 1,
                "text": "Source terminology from MIMIC-IV Demo dictionaries. Code names only, not an appropriateness or coverage guideline.\n"
                + "\n".join(names),
            }
        )
        peers = [
            s
            for s in records
            if s != subject
            and (int(hashlib.sha256(s.encode()).hexdigest()[:8], 16) % 5 == 0)
            == (split == "development")
        ]
        if not peers:
            raise ValueError(
                "Distinct-history controls need another patient in the same partition."
            )
        distinct = records[sorted(peers)[0]][0]
        changed_id = document.model_copy(
            update={
                "participant_id": "CONTROLLED-ID-CHANGE",
                "filename": "second-record.txt",
                "raw_text": document.raw_text.replace(
                    f"Participant ID: {subject}", "Participant ID: CONTROLLED-ID-CHANGE"
                ),
            }
        )
        later = service + timedelta(days=1)
        changed_date = document.model_copy(
            update={
                "registration_date": later,
                "raw_text": document.raw_text.replace(
                    f"Registration date: {document.registration_date}",
                    f"Registration date: {later}",
                ),
            }
        )
        variants = [
            (
                "consistent-copy",
                [document, document.model_copy(update={"filename": "second-record.txt"})],
                [],
                None,
                False,
                "Controlled pair of identical fields with source service day on/after admission day. Negative control for available consistency/date checks only; clinical truth remains unknown.",
            ),
            (
                "unmodified",
                [document],
                [],
                None,
                None,
                "Unmodified real source fields; no expert anomaly labels exist.",
            ),
            (
                "replay",
                [document],
                [document],
                True,
                None,
                "Controlled replay of the same derived record into fixture history; not an observed duplicate bill.",
            ),
            (
                "distinct-history",
                [document],
                [distinct],
                False,
                None,
                "Controlled history contains a distinct patient/record; this is not a natural claim-history label.",
            ),
            (
                "identity-conflict",
                [document, changed_id],
                [],
                None,
                True,
                "Controlled second-document participant ID mutation; clinical truth remains unknown.",
            ),
            (
                "date-order",
                [changed_date],
                [],
                None,
                True,
                "Controlled admission-proxy date mutation after the procedure day; not an observed hospital error.",
            ),
        ]
        for variant, docs, history, duplicate, data, rationale in variants:
            cases.append(
                {
                    "id": f"mimic-{group[:12]}-{variant}",
                    "group_id": group,
                    "split": split,
                    "variant": variant,
                    "rationale": rationale,
                    "documents": [d.model_dump(mode="json") for d in docs],
                    "history": [
                        {
                            "id": "fixture-history",
                            "title": "Controlled prior submission context",
                            "documents": [d.model_dump(mode="json")],
                        }
                        for d in history
                    ],
                    "expected": {"duplicate": duplicate, "clinical": None, "data": data},
                    "expected_rule_codes": None,
                    "relevant_reference_ids": [reference_id],
                }
            )
    return Suite.model_validate(
        dict(
            version="mimic-demo-anomalies-v1",
            label_origin="real_records_controlled_mutations",
            scope="Real deidentified hospital record fields with controlled replay/identity/date mutations. Not real billing claims, expert anomaly labels, or natural claim history. Original records and all clinical appropriateness labels are unknown.",
            source_manifest={
                "source": "MIMIC-IV Clinical Database Demo v2.2",
                "url": SOURCE,
                "doi": "10.13026/dp1f-ex47",
                "license": "ODbL-1.0; source and derived database retain this license, separately from Sentinel code.",
                "attribution": "Contains information from MIMIC-IV Clinical Database Demo v2.2, made available under ODbL v1.0. Johnson et al. (2023), PhysioNet.",
                "source_sha256": PINS,
                "selected_patients": len(selected),
                "eligible_patients": len(records),
                "mapping": "Primary diagnosis by seq_num and first dated procedure with code-version terminology joins. Date-shifted source dates retained. Admission day is a registration proxy; procedure chart day is service day. Currency XXX means no source money. No names, invoice numbers, charges, or billing providers invented.",
                "partitions": "SHA256(subject_id) modulo 5; all variants of a patient remain together. Distinct-history controls use another eligible patient from the same partition. Not a model-training dataset or independent sample.",
                "history": "Fixture availability assumptions only, not observed submission dates/history. No comparisons of absolute shifted dates across patients.",
            },
            references=references,
            cases=cases,
        )
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--patients", type=int, default=8)
    args = parser.parse_args()
    if not 2 <= args.patients <= 100:
        parser.error("--patients must be between 2 and 100.")
    folder = ROOT / "data/mimic/source"
    try:
        sources = {
            name: pinned_download(
                f"{BASE}/{name}", folder / name, sha, 8 * 1024 * 1024, args.download
            )
            for name, sha in PINS.items()
        }
        tables = [
            read_csv(sources[f"hosp/{name}.csv.gz"])
            for name in (
                "admissions",
                "diagnoses_icd",
                "procedures_icd",
                "d_icd_diagnoses",
                "d_icd_procedures",
            )
        ]
        suite = build_suite(tables[0], tables[1], tables[2], tables[3], tables[4], args.patients)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    output = ROOT / "data/mimic/anomalies.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(suite.model_dump_json(indent=2), encoding="utf-8")
    print(
        json.dumps(
            {
                "output": str(output),
                "cases": len(suite.cases),
                "patients": suite.source_manifest["selected_patients"],
                "clinical_labels": "unknown",
                "splits": {
                    s: sum(c.split == s for c in suite.cases) for s in ("development", "test")
                },
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
