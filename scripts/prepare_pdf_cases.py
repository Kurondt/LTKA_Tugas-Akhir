"""Prepare actual medical-report PDF inputs for all three anomaly families."""

import argparse
import json
from pathlib import Path

from ai_service.config import ROOT
from scripts.pdf_fixtures import load_dataset, prepare


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", type=Path, default=ROOT / "benchmarks/medical-reports-v2.json")
    parser.add_argument("--output", type=Path, default=ROOT / "data/pdf-medical-reports/v2")
    args = parser.parse_args()
    try:
        prepare(args.suite.read_bytes(), args.output)
        dataset = load_dataset(args.output / "manifest.json")
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(
        json.dumps(
            {
                "manifest": str(args.output / "manifest.json"),
                "cases": len(dataset.cases),
                "current_reports_per_variant": sum(
                    len(c.documents) for c in dataset.cases.values()
                ),
                "historical_reports_per_variant": sum(
                    len(a) for c in dataset.cases.values() for a in c.history.values()
                ),
                "references_per_variant": len(dataset.references),
                "variants": ["text", "scan"],
                "label_origin": dataset.suite.label_origin,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
