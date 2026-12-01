"""Convert linked Synthea CSV tables into clearly labeled synthetic claim cases."""

import copy
import csv
import io
import json
import zipfile
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from ai_service.models import ClaimRequest, Document

SOURCE_URL = "https://synthetichealth.github.io/synthea-sample-data/downloads/latest/synthea_sample_data_csv_latest.zip"
SOURCE_SHA256 = "2d96d9ea4dc099f433e648d6403a8651b5c5362c8d706ac8aeffb98ed33b5426"
SOURCE_PAGE = "https://synthetichealth.github.io/downloads.html"


def read_table(archive: zipfile.ZipFile, name: str) -> list[dict[str, str]]:
    matches = [n for n in archive.namelist() if Path(n).name == name]
    if len(matches) != 1:
        raise ValueError(f"Expected exactly one {name} in the Synthea archive.")
    info = archive.getinfo(matches[0])
    if info.file_size > 40 * 1024 * 1024:
        raise ValueError(f"{name} exceeds the 40 MB table limit.")
    with archive.open(info) as stream:
        return list(csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig")))


def source_text(document: Document, encounter_id: str) -> str:
    fields = document.model_dump(mode="json", exclude={"raw_text"})
    return (
        "SYNTHETIC DOCUMENT derived from Synthea encounter data; not an original hospital document.\n"
        f"Encounter: {encounter_id}\n"
        + "\n".join(
            f"{key}: {json.dumps(value, ensure_ascii=False)}"
            for key, value in fields.items()
            if value is not None
        )
    )


def prepare_cases(archive_path: Path, limit: int = 20) -> tuple[list[dict], dict]:
    if not 1 <= limit <= 100:
        raise ValueError("The encounter limit must be between 1 and 100.")
    with zipfile.ZipFile(archive_path) as archive:
        patients = {r["Id"]: r for r in read_table(archive, "patients.csv")}
        encounters = read_table(archive, "encounters.csv")
        conditions = read_table(archive, "conditions.csv")
        procedures = read_table(archive, "procedures.csv")
        organizations = {r["Id"]: r for r in read_table(archive, "organizations.csv")}
    diagnosis_by_encounter = defaultdict(list)
    procedures_by_encounter = defaultdict(list)
    for row in conditions:
        diagnosis_by_encounter[row["ENCOUNTER"]].append(row)
    for row in procedures:
        procedures_by_encounter[row["ENCOUNTER"]].append(row)
    cases = []
    selected = 0
    # A stable sort makes case selection repeatable for the pinned archive.
    for encounter in sorted(encounters, key=lambda row: row["Id"]):
        encounter_id = encounter["Id"]
        patient = patients.get(encounter["PATIENT"])
        diagnoses = diagnosis_by_encounter[encounter_id]
        treatments = procedures_by_encounter[encounter_id]
        if not patient or not diagnoses or not treatments:
            continue
        diagnoses = [row for row in diagnoses if row["PATIENT"] == patient["Id"]]
        treatments = [row for row in treatments if row["PATIENT"] == patient["Id"]]
        if not diagnoses or not treatments:
            continue
        amount = Decimal(encounter["TOTAL_CLAIM_COST"])
        if not amount.is_finite() or amount <= 0:
            continue
        diagnosis = "; ".join(f"{r['DESCRIPTION']} [{r['SYSTEM']}:{r['CODE']}]" for r in diagnoses)
        procedure = "; ".join(f"{r['DESCRIPTION']} [{r['SYSTEM']}:{r['CODE']}]" for r in treatments)
        if len(diagnosis) > 1000 or len(procedure) > 2000:
            continue  # Do not silently truncate clinical context.
        service_date = date.fromisoformat(encounter["START"][:10])
        organization = organizations.get(encounter["ORGANIZATION"], {})
        common: dict[str, Any] = {
            "patient_name": " ".join(filter(None, (patient.get("FIRST"), patient.get("LAST")))),
            "participant_id": patient["Id"],
            "provider": organization.get("NAME") or encounter["ORGANIZATION"],
            "service_date": service_date,
            "currency": "USD",
        }
        documents = [
            Document(filename="claim-form.txt", document_type="claim_form", **common),
            Document(
                filename="receipt.txt",
                document_type="receipt",
                invoice_number=f"SYN-{encounter_id}",
                total_amount=float(amount),
                **common,
            ),
            Document(
                filename="medical-summary.txt",
                document_type="medical_summary",
                diagnosis=diagnosis,
                procedure=procedure,
                **common,
            ),
        ]
        for variant in ("baseline", "identity_mismatch", "amount_mismatch", "date_order"):
            variant_docs = copy.deepcopy(documents)
            if variant == "identity_mismatch":
                variant_docs[1].participant_id = str(
                    uuid5(NAMESPACE_URL, patient["Id"] + ":variant")
                )
            elif variant == "amount_mismatch":
                # An aggregate benchmark line, not an assertion about original billing line items.
                variant_docs[1].item_amounts = [float(amount)]
                variant_docs[1].total_amount = float(amount + Decimal("10.00"))
            elif variant == "date_order":
                # Registration is absent from the source, so this date is explicitly injected.
                variant_docs[0].registration_date = service_date + timedelta(days=1)
            for document in variant_docs:
                document.raw_text = source_text(document, encounter_id)
            request = ClaimRequest(
                title=f"Synthea {encounter_id[:8]} · {variant}", documents=variant_docs
            )
            cases.append(
                {
                    "id": f"{encounter_id}-{variant}",
                    **request.model_dump(mode="json"),
                    "benchmark": {
                        "source": "Synthea",
                        "source_url": SOURCE_PAGE,
                        "encounter_id": encounter_id,
                        "variant": variant,
                        "label_type": "synthetic_injection",
                        "expected_rule_codes": []
                        if variant == "baseline"
                        else [
                            {
                                "identity_mismatch": "inconsistent_participant_id",
                                "amount_mismatch": "amount_sum",
                                "date_order": "date_order",
                            }[variant]
                        ],
                        "clinical_correctness_verified": False,
                    },
                }
            )
        selected += 1
        if selected >= limit:
            break
    if not cases:
        raise ValueError(
            "No linked encounters with diagnoses, procedures, and positive costs were found."
        )
    return cases, {
        "patients": len(patients),
        "encounters": len(encounters),
        "conditions": len(conditions),
        "procedures": len(procedures),
        "selected_encounters": selected,
        "prepared_cases": len(cases),
    }
