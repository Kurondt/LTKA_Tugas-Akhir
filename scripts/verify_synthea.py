"""Compatibility entry point for the Synthea administrative fixture verifier."""

import sys

from ai_service.config import ROOT
from scripts.verify_dataset import main, verify_cases  # noqa: F401

if __name__ == "__main__":
    if "--path" not in sys.argv:
        sys.argv.extend(["--path", str(ROOT / "data/synthea/cases.json")])
    main()
