"""Prepare public expert-labeled biomedical QA or official CMS policy-reading evaluation."""

import argparse
import hashlib
import io
import json
from collections import Counter
from datetime import UTC, datetime

from pypdf import PdfReader

from ai_service.config import ROOT
from ai_service.retrieval import chunk_pages
from scripts.public_sources import pinned_download

PUBMED_REVISION = "1cbae8e92f72f20c8d3747cbb3bf5bc53554d997"
PUBMED_BASE = f"https://raw.githubusercontent.com/pubmedqa/pubmedqa/{PUBMED_REVISION}"
PUBMED_SHA = "8b3276be8942ebbd77f3ddcda12c1749bf0e490045a736fd8438ee40cf37a41d"
PUBMED_TEST_SHA = "939fe566f09017d13b1ca64d2ddfee0bc2374b366048152997669cccedc44d51"
CMS_URL = (
    "https://www.cms.gov/regulations-and-guidance/guidance/manuals/downloads/ncd103c1_part1.pdf"
)
CMS_SHA = "23e0618117953876b3952c7397e3b6f780b293f62919b1aa8974209acd5a5a7a"


def pubmed_cases(raw: dict, test_labels: dict) -> tuple[list[dict], list[dict]]:
    cases, references = [], []
    if not set(test_labels) <= set(raw):
        raise ValueError("The official test labels do not match the source records.")
    for pmid, item in sorted(raw.items()):
        decision = item["final_decision"]
        if decision not in {"yes", "no", "maybe"}:
            raise ValueError("Unknown expert answer label.")
        if pmid in test_labels and test_labels[pmid] != decision:
            raise ValueError("An official test label disagrees with the annotated dataset.")
        contexts = item["CONTEXTS"]
        if not contexts or not all(isinstance(text, str) and text.strip() for text in contexts):
            raise ValueError("Abstract contexts must be nonempty text.")
        # Deliberately exclude LONG_ANSWER, final_decision, and annotator predictions.
        chunks = chunk_pages(f"pubmed-{pmid}.txt", ["\n\n".join(contexts)])
        references.extend(chunks)
        cases.append(
            {
                "id": pmid,
                "question": item["QUESTION"],
                "expected_answer": decision,
                "split": "test" if pmid in test_labels else "development",
                "gold_reference_ids": [c["id"] for c in chunks],
                "source_url": f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/",
            }
        )
    return cases, references


def cms_cases(pages: list[str], contract: dict) -> tuple[list[dict], list[dict]]:
    references = chunk_pages("cms-ncd-chapter1-part1-snapshot-2026-05-28.pdf", pages)
    cases = []
    for item in contract["cases"]:
        gold = [c["id"] for c in references if c["page"] in item["pages"]]
        if not gold or not all(1 <= page <= len(pages) for page in item["pages"]):
            raise ValueError("A policy question references an unavailable PDF page.")
        cases.append(
            {
                "id": item["id"],
                "question": item["question"],
                "expected_answer": item["expected_answer"],
                "split": "test",
                "gold_reference_ids": gold,
                "source_url": CMS_URL,
            }
        )
    return cases, references


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", choices=["pubmedqa", "cms"])
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    if args.source == "pubmedqa":
        folder = ROOT / "data/pubmedqa"
        raw = pinned_download(
            f"{PUBMED_BASE}/data/ori_pqal.json",
            folder / "ori_pqal.json",
            PUBMED_SHA,
            5 * 1024 * 1024,
            args.download,
        )
        labels = pinned_download(
            f"{PUBMED_BASE}/data/test_ground_truth.json",
            folder / "test_ground_truth.json",
            PUBMED_TEST_SHA,
            100000,
            args.download,
        )
        # Preserve upstream notice alongside downloaded material.
        license_bytes = pinned_download(
            f"{PUBMED_BASE}/LICENSE",
            folder / "LICENSE",
            "8e75abc6136be91e5ae66dbb6dda07c8bc9dcc215ed3bc1ba3ae7fab7904777e",
            20000,
            args.download,
        )
        cases, references = pubmed_cases(json.loads(raw), json.loads(labels))
        manifest = {
            "source": "PubMedQA PQA-L",
            "source_url": "https://pubmedqa.github.io/",
            "revision": PUBMED_REVISION,
            "sha256": PUBMED_SHA,
            "test_labels_sha256": PUBMED_TEST_SHA,
            "label_origin": "Upstream expert-annotated yes/no/maybe labels; official 500-item test membership is preserved.",
            "license": "Upstream repository MIT notice retained; underlying PubMed abstracts may retain publisher rights. Downloaded text is not redistributed or relicensed by Sentinel.",
            "license_sha256": hashlib.sha256(license_bytes).hexdigest(),
            "scope": "Biomedical abstract evidence reading, not medical record extraction, clinical appropriateness, claim coverage, or fraud. Conclusion/LONG_ANSWER and annotation predictions are excluded from model inputs. Public benchmark contamination in pretrained models cannot be ruled out. Chunk-level gold IDs identify the source abstract, not expert-annotated supporting spans.",
        }
    else:
        folder = ROOT / "data/clinical-sources"
        raw = pinned_download(
            CMS_URL, folder / "cms-ncd-part1.pdf", CMS_SHA, 12 * 1024 * 1024, args.download
        )
        pages = [p.extract_text() or "" for p in PdfReader(io.BytesIO(raw)).pages]
        contract_raw = (ROOT / "benchmarks/cms-policy-v1.json").read_bytes()
        contract = json.loads(contract_raw)
        cases, references = cms_cases(pages, contract)
        manifest = {
            "source": "CMS NCD Chapter 1 Part 1",
            "source_url": CMS_URL,
            "sha256": CMS_SHA,
            "contract_sha256": hashlib.sha256(contract_raw).hexdigest(),
            "label_origin": contract["label_origin"],
            "snapshot": contract["snapshot"],
            "jurisdiction": contract["jurisdiction"],
            "scope": "Official policy reading against a pinned 2026 manual snapshot, using developer-authored questions. Not independent expert-labeled claims, current-policy monitoring, or individual adjudication. Historical 2008-2010 CMS records must not be adjudicated against this snapshot.",
        }
        exports = folder / "reference-pages"
        exports.mkdir(parents=True, exist_ok=True)
        for page in sorted({page for c in contract["cases"] for page in c["pages"]}):
            (exports / f"cms-ncd-part1-page-{page:03}.txt").write_text(
                f"Official CMS NCD Manual Chapter 1 Part 1. Snapshot issued May 28, 2026.\nSource: {CMS_URL}#page={page}\nOriginal PDF page: {page}. SHA-256: {CMS_SHA}\nUS Medicare policy; verify applicability and effective dates before use.\n\n"
                + pages[page - 1],
                encoding="utf-8",
            )
    manifest["prepared_at"] = datetime.now(UTC).isoformat()
    output = ROOT / "data/evidence" / f"{args.source}.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(
            {"manifest": manifest, "cases": cases, "references": references},
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "output": str(output),
                "cases": len(cases),
                "chunks": len(references),
                "splits": dict(Counter(c["split"] for c in cases)),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
