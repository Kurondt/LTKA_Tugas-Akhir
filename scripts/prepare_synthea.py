"""Download the pinned public Synthea sample and prepare synthetic benchmark cases."""

import argparse
import hashlib
import json
from datetime import UTC, datetime
from urllib.request import urlopen

from ai_service.config import ROOT
from ai_service.synthea import SOURCE_PAGE, SOURCE_SHA256, SOURCE_URL, prepare_cases


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--download", action="store_true", help="Download the public sample if it is missing."
    )
    parser.add_argument(
        "--limit", type=int, default=20, help="Number of linked encounters to prepare (1–100)."
    )
    args = parser.parse_args()
    if not 1 <= args.limit <= 100:
        parser.error("--limit must be between 1 and 100.")
    folder = ROOT / "data" / "synthea"
    archive = folder / "sample.zip"
    folder.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        if not args.download:
            parser.error("Archive is missing. Run again with --download.")
        with urlopen(SOURCE_URL, timeout=45) as response:
            content = response.read(30 * 1024 * 1024 + 1)
        if len(content) > 30 * 1024 * 1024:
            raise ValueError("The download exceeds the 30 MB limit.")
        if hashlib.sha256(content).hexdigest() != SOURCE_SHA256:
            raise ValueError(
                "The upstream sample changed. Review its version and checksum before updating the pin."
            )
        archive.write_bytes(content)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != SOURCE_SHA256:
        raise ValueError("The archive checksum does not match the pinned sample.")
    cases, counts = prepare_cases(archive, args.limit)
    manifest = {
        "source": "Synthea",
        "source_page": SOURCE_PAGE,
        "download_url": SOURCE_URL,
        "sha256": digest,
        "archive_bytes": archive.stat().st_size,
        "prepared_at": datetime.now(UTC).isoformat(),
        "currency": "USD",
        "counts": counts,
        "attribution": "Walonoski et al. (2018), Synthea. https://doi.org/10.1093/jamia/ocx079",
        "notes": "Synthetic source data and derived document fixtures; injected anomaly labels are not fraud labels.",
    }
    output = {"manifest": manifest, "cases": cases}
    destination = folder / "cases.json"
    temporary = folder / "cases.json.tmp"
    temporary.write_text(json.dumps(output, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(destination)
    print(json.dumps({"output": str(destination), **counts, "sha256": digest}, indent=2))


if __name__ == "__main__":
    main()
