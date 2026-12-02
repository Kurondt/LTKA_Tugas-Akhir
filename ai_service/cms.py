"""Prepare administrative fixtures from the public CMS inpatient DE-SynPUF sample."""

import copy
import hashlib
import zipfile
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from ai_service.models import ClaimRequest, Document
from ai_service.synthea import read_table

SOURCE_PAGE = "https://www.cms.gov/data-research/statistics-trends-and-reports/medicare-claims-synthetic-public-use-files/cms-2008-2010-data-entrepreneurs-synthetic-public-use-file-de-synpuf/de10-sample-1"
SOURCE_URL = "https://www.cms.gov/research-statistics-data-and-systems/downloadable-public-use-files/synpufs/downloads/de1_0_2008_to_2010_inpatient_claims_sample_1.zip"
SOURCE_SHA256 = "ac25124184d22863aff538607097d2d0c880d19f7d58f882f9d31129c492d893"
SOURCE_TABLE = "DE1_0_2008_to_2010_Inpatient_Claims_Sample_1.csv"
CODEBOOK = "https://www.cms.gov/files/document/de-10-codebook.pdf-0"


def document_text(document: Document) -> str:
    """Render an explicitly derived record; never leak its expected anomaly label."""
    lines = [
        "SYNTHETIC DOCUMENT derived from CMS 2008-2010 DE-SynPUF; not a hospital original.",
        f"Document type: {document.document_type}",
        f"Participant ID: {document.participant_id}",
        f"Provider: {document.provider}",
        f"Service date: {document.service_date}",
        "Currency: USD",
    ]
    for label, value in (
        ("Invoice number (derived claim reference)", document.invoice_number),
        ("Registration date (benchmark field, absent from source)", document.registration_date),
        ("Diagnosis", document.diagnosis),
        ("Procedure", document.procedure),
        ("Total amount (claim payment, not a billed charge)", document.total_amount),
    ):
        if value is not None:
            lines.append(f"{label}: {value}")
    if document.item_amounts:
        lines.append(
            "Line item amounts (injected aggregate for arithmetic testing; not source lines): "
            + ", ".join(str(amount) for amount in document.item_amounts)
        )
    return "\n".join(lines)


def prepare_cases(archive_path: Path, limit: int = 40) -> tuple[list[dict], dict]:
    if not 1 <= limit <= 100:
        raise ValueError("The claim limit must be between 1 and 100.")
    with zipfile.ZipFile(archive_path) as archive:
        rows = read_table(archive, SOURCE_TABLE)
    cases = []
    beneficiaries: set[str] = set()
    # Stable selection and patient-level partitioning prevent variants crossing splits.
    for row in sorted(rows, key=lambda row: (row["DESYNPUF_ID"], row["CLM_ID"])):
        beneficiary = row["DESYNPUF_ID"]
        if row["SEGMENT"] != "1" or not beneficiary or beneficiary in beneficiaries:
            continue
        amount = Decimal(row["CLM_PMT_AMT"])
        if not amount.is_finite() or amount <= 0:
            continue
        diagnoses = [row[f"ICD9_DGNS_CD_{i}"] for i in range(1, 11)]
        procedures = [row[f"ICD9_PRCDR_CD_{i}"] for i in range(1, 7)]
        service_date = datetime.strptime(row["CLM_FROM_DT"], "%Y%m%d").date()
        common: dict[str, Any] = {
            "participant_id": beneficiary,
            "provider": row["PRVDR_NUM"],
            "service_date": service_date,
            "currency": "USD",
        }
        claim_id = row["CLM_ID"]
        documents = [
            Document(filename="claim-form.txt", document_type="claim_form", **common),
            Document(
                filename="payment-record.txt",
                document_type="other",
                invoice_number=f"CMS-{claim_id}",
                total_amount=float(amount),
                **common,
            ),
            Document(
                filename="clinical-codes.txt",
                document_type="medical_summary",
                diagnosis="; ".join(f"ICD-9-CM:{code}" for code in diagnoses if code) or None,
                procedure="; ".join(f"ICD-9-CM:{code}" for code in procedures if code) or None,
                **common,
            ),
        ]
        split = (
            "test"
            if int(hashlib.sha256(beneficiary.encode()).hexdigest()[:8], 16) % 5 == 0
            else "development"
        )
        for variant in ("baseline", "identity_mismatch", "amount_mismatch", "date_order"):
            variant_docs = copy.deepcopy(documents)
            if variant == "identity_mismatch":
                variant_docs[1].participant_id = beneficiary + "-X"
            elif variant == "amount_mismatch":
                variant_docs[1].item_amounts = [float(amount)]
                variant_docs[1].total_amount = float(amount + Decimal("10.00"))
            elif variant == "date_order":
                variant_docs[0].registration_date = service_date + timedelta(days=1)
            for document in variant_docs:
                document.raw_text = document_text(document)
            request = ClaimRequest(title=f"CMS {claim_id} · {variant}", documents=variant_docs)
            cases.append(
                {
                    "id": f"{claim_id}-{variant}",
                    **request.model_dump(mode="json"),
                    "benchmark": {
                        "source": "CMS DE-SynPUF",
                        "source_url": SOURCE_PAGE,
                        "claim_id": claim_id,
                        "beneficiary_id": beneficiary,
                        "variant": variant,
                        "split": split,
                        "label_type": "synthetic_injection",
                        "clinical_correctness_verified": False,
                        "amount_semantics": "CLM_PMT_AMT: claim payment, not billed charges",
                    },
                }
            )
        beneficiaries.add(beneficiary)
        if len(beneficiaries) >= limit:
            break
    if not cases:
        raise ValueError("No first-segment claims with positive payments were found.")
    return cases, {
        "source_rows": len(rows),
        "selected_claims": len(beneficiaries),
        "selected_beneficiaries": len(beneficiaries),
        "prepared_cases": len(cases),
        "development_cases": sum(c["benchmark"]["split"] == "development" for c in cases),
        "test_cases": sum(c["benchmark"]["split"] == "test" for c in cases),
    }
