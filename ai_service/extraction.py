"""Check extracted critical fields against explicit, unambiguous source labels."""

import re
from datetime import date

from ai_service.models import Document


def validate_date_evidence(document: Document, text: str) -> None:
    for field, label in (
        ("service_date", "Service date"),
        ("registration_date", "Registration date"),
    ):
        matches = re.findall(
            rf"^\s*{label}(?:\s*\([^\r\n)]*\))?\s*:\s*(\d{{4}}-\d{{2}}-\d{{2}})\s*$",
            text,
            flags=re.IGNORECASE | re.MULTILINE,
        )
        if not matches:
            continue
        dates = {date.fromisoformat(value) for value in matches}
        if len(dates) != 1 or getattr(document, field) != next(iter(dates)):
            raise ValueError("An extracted date disagrees with an explicit source field.")
