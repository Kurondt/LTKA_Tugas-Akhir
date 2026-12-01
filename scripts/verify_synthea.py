"""Verify prepared administrative benchmark cases without making model calls."""

import argparse
import json
from pathlib import Path

from ai_service.config import ROOT
from ai_service.models import ClaimRequest
from ai_service.rules import check_rules

EXPECTED_CHECKS = {
    "baseline": set(),
    "identity_mismatch": {"inconsistent_participant_id"},
    "amount_mismatch": {"amount_sum"},
    "date_order": {"date_order"},
}


def verify_cases(cases: list[dict]) -> dict:
    if not cases:
        raise ValueError("No benchmark cases were supplied.")
    failures = []
    for case in cases:
        claim = ClaimRequest.model_validate(case)
        variant = case["benchmark"]["variant"]
        if variant not in EXPECTED_CHECKS:
            raise ValueError(f"Unknown benchmark variant: {variant}")
        # Expectations come from the benchmark contract, not from the generator's labels.
        expected = EXPECTED_CHECKS[variant]
        actual = {finding.code for finding in check_rules(claim.documents, [])}
        currencies = {document.currency for document in claim.documents}
        if actual != expected or currencies != {"USD"}:
            failures.append(
                {
                    "case_id": case["id"],
                    "expected_checks": sorted(expected),
                    "actual_checks": sorted(actual),
                    "currencies": sorted(currencies),
                }
            )
    return {
        "scope": "Administrative synthetic fixtures only; no AI or clinical accuracy evaluation.",
        "total_cases": len(cases),
        "passed": not failures,
        "failures": failures,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--path", type=Path, default=ROOT / "data/synthea/cases.json")
    args = parser.parse_args()
    try:
        data = json.loads(args.path.read_text(encoding="utf-8"))
        report = verify_cases(data["cases"])
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(f"Cannot verify the benchmark: {exc}")
    print(json.dumps(report, indent=2))
    if not report["passed"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
