"""Download the pinned CMS public inpatient sample and prepare synthetic claim cases."""

import argparse
import hashlib
import json
from datetime import UTC, datetime
from urllib.request import urlopen

from ai_service.cms import CODEBOOK, SOURCE_PAGE, SOURCE_SHA256, SOURCE_URL, prepare_cases
from ai_service.config import ROOT


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--limit", type=int, default=40, help="Distinct beneficiaries (1-100).")
    args = parser.parse_args()
    if not 1 <= args.limit <= 100:
        parser.error("--limit must be between 1 and 100.")
    folder = ROOT / "data/cms"
    archive = folder / "sample.zip"
    folder.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        if not args.download:
            parser.error("Archive is missing. Run again with --download.")
        with urlopen(SOURCE_URL, timeout=60) as response:
            content = response.read(30 * 1024 * 1024 + 1)
        if len(content) > 30 * 1024 * 1024:
            raise ValueError("The download exceeds the 30 MB limit.")
        if hashlib.sha256(content).hexdigest() != SOURCE_SHA256:
            raise ValueError(
                "The upstream archive changed. Review it before updating the checksum."
            )
        archive.write_bytes(content)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != SOURCE_SHA256:
        raise ValueError("The archive checksum does not match the pinned CMS sample.")
    cases, counts = prepare_cases(archive, args.limit)
    manifest = {
        "source": "CMS DE-SynPUF",
        "source_page": SOURCE_PAGE,
        "download_url": SOURCE_URL,
        "codebook_url": CODEBOOK,
        "sha256": digest,
        "prepared_at": datetime.now(UTC).isoformat(),
        "currency": "USD",
        "counts": counts,
        "data_access": "CMS public-use synthetic sample, downloaded without credentials; source data is not licensed under Sentinel's AGPL.",
        "notes": "2008-2010 inpatient claims. ICD-9-CM codes are preserved without inventing descriptions. CLM_PMT_AMT is payment, not a billed charge. No real patient names, source invoices, or verified fraud/clinical labels are available. Derived documents and injected administrative labels are for software evaluation. Patient-level test/development partitions do not establish independent clinical validation.",
    }
    destination = folder / "cases.json"
    temporary = destination.with_suffix(".json.tmp")
    temporary.write_text(
        json.dumps({"manifest": manifest, "cases": cases}, indent=2), encoding="utf-8"
    )
    temporary.replace(destination)
    print(json.dumps({"output": str(destination), **counts, "sha256": digest}, indent=2))


if __name__ == "__main__":
    main()
