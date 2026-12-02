"""Prepare claim-shaped policy-conflict cases using official source pages, not fictional policies."""

import argparse
import hashlib
import io
import json
from datetime import date
from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from pypdf import PdfReader

from ai_service.config import ROOT
from ai_service.models import Document
from ai_service.retrieval import chunk_pages
from scripts.benchmark_anomalies import Suite
from scripts.prepare_evidence import CMS_SHA, CMS_URL
from scripts.public_sources import pinned_download


class Scenario(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str
    diagnosis: str
    procedure: str
    details: str
    clinical: bool | None
    pages: list[int] = Field(min_length=1)


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: str
    scope: str
    cases: list[Scenario] = Field(min_length=1)


def build_suite(contract: Contract, pages: list[str]) -> Suite:
    references: list[dict[str, Any]] = []
    for number in sorted({p for c in contract.cases for p in c.pages}):
        if not 1 <= number <= len(pages):
            raise ValueError("Policy scenario names a missing source page.")
        chunks = chunk_pages(f"cms-ncd-part1-original-page-{number}.txt", [pages[number - 1]])
        references.extend({**c, "page": number} for c in chunks)
    cases = []
    for index, scenario in enumerate(contract.cases, 1):
        text = (
            "AUTHORED POLICY-REVIEW SCENARIO. Not a real patient or adjudicated claim.\n"
            f"Document type: medical_summary\nParticipant ID: POLICY-SCENARIO-{index}\n"
            "Service date: 2026-06-10\nRegistration date: 2026-06-09\n"
            f"Diagnosis: {scenario.diagnosis}\nProcedure: {scenario.procedure}\n"
            f"Recorded context: {scenario.details}\nCurrency: XXX\nNo monetary amount is supplied."
        )
        document = Document(
            filename="scenario.txt",
            document_type="medical_summary",
            participant_id=f"POLICY-SCENARIO-{index}",
            service_date=date(2026, 6, 10),
            registration_date=date(2026, 6, 9),
            diagnosis=scenario.diagnosis,
            procedure=scenario.procedure,
            currency="XXX",
            raw_text=text,
        )
        cases.append(
            {
                "id": scenario.id,
                "rationale": "Authored policy conflict label; not an independent clinical judgment.",
                "documents": [document.model_dump(mode="json")],
                "history": [],
                "expected": {"duplicate": None, "clinical": scenario.clinical, "data": None},
                "expected_rule_codes": None,
                "relevant_reference_ids": [
                    r["id"] for r in references if r["page"] in scenario.pages
                ],
                "variant": "official-policy-scenario",
            }
        )
    return Suite.model_validate(
        dict(
            version=contract.version,
            scope=contract.scope,
            label_origin="developer_authored_official_policy",
            source_manifest={
                "source": "CMS NCD Chapter 1 Part 1",
                "url": CMS_URL,
                "sha256": CMS_SHA,
                "snapshot": "Manual snapshot issued May 28, 2026; individual NCD effective dates apply.",
                "jurisdiction": "US Medicare only",
                "label_scope": "Supplied-reference policy conflict, not independent diagnosis/procedure appropriateness or expert claim labels.",
                "license": "US government source; source attribution and page metadata retained. Source data not relicensed as Sentinel code.",
                "source_pages": sorted({p for c in contract.cases for p in c.pages}),
            },
            references=references,
            cases=cases,
        )
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    raw = pinned_download(
        CMS_URL,
        ROOT / "data/clinical-sources/cms-ncd-part1.pdf",
        CMS_SHA,
        12 * 1024 * 1024,
        args.download,
    )
    contract_raw = (ROOT / "benchmarks/policy-claims-v1.json").read_bytes()
    contract = Contract.model_validate_json(contract_raw)
    suite = build_suite(
        contract, [p.extract_text() or "" for p in PdfReader(io.BytesIO(raw)).pages]
    )
    suite.source_manifest["contract_sha256"] = hashlib.sha256(contract_raw).hexdigest()
    output = ROOT / "data/clinical-sources/claim-anomalies.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(suite.model_dump_json(indent=2), encoding="utf-8")
    print(
        json.dumps(
            {"output": str(output), "cases": len(suite.cases), "label_origin": suite.label_origin},
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
