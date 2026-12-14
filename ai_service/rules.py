import re
from statistics import median

from ai_service.models import Document, Evidence, Finding


def normalized(value) -> str:
    return re.sub(r"[\W_]", "", str(value or "").casefold())


def matching_identifier(left: str | None, right: str | None) -> bool:
    return bool(normalized(left)) and normalized(left) == normalized(right)


def conflicting_identifiers(current: list[Document], previous: list[Document], field: str) -> bool:
    current_keys = {normalized(getattr(d, field)) for d in current} - {""}
    previous_keys = {normalized(getattr(d, field)) for d in previous} - {""}
    return bool(current_keys and previous_keys and current_keys.isdisjoint(previous_keys))


def canonical(documents: list[Document]) -> dict:
    # Preserve disagreements in individual documents; this projection is only for history matching.
    fields = (
        "patient_name",
        "participant_id",
        "invoice_number",
        "provider",
        "service_date",
        "registration_date",
        "diagnosis",
        "procedure",
        "total_amount",
        "currency",
    )
    return {
        field: next((getattr(d, field) for d in documents if getattr(d, field) is not None), None)
        for field in fields
    }


def check_rules(documents: list[Document], history: list[dict]) -> list[Finding]:
    findings = []

    def add(code, category, severity, title, explanation, evidence):
        findings.append(
            Finding(
                code=code,
                category=category,
                severity=severity,
                title=title,
                explanation=explanation,
                evidence=[Evidence(source=s, quote=q) for s, q in evidence],
            )
        )

    for field, label in (
        ("participant_id", "participant ID"),
        ("patient_name", "patient name"),
        ("service_date", "service date"),
        ("total_amount", "total amount"),
        ("currency", "currency"),
    ):
        present = [
            (d.filename, getattr(d, field)) for d in documents if getattr(d, field) is not None
        ]
        values = {normalized(v) for _, v in present}
        if field == "total_amount" and len({d.currency for d in documents}) > 1:
            continue  # Amounts in different currencies are not comparable.
        if len(values) > 1:
            add(
                f"inconsistent_{field}",
                "Document consistency",
                "medium",
                f"Conflicting {label} across documents",
                "Review the source documents for revisions or input errors.",
                [(name, f"{label}: {value}") for name, value in present],
            )

    c = canonical(documents)
    # Compare dates across documents as well as within a single document.
    service_dates = [(d.filename, d.service_date) for d in documents if d.service_date]
    registrations = [(d.filename, d.registration_date) for d in documents if d.registration_date]
    bad_dates = [
        (sn, sd, rn, rd) for sn, sd in service_dates for rn, rd in registrations if sd < rd
    ]
    if bad_dates:
        sn, sd, rn, rd = bad_dates[0]
        add(
            "date_order",
            "Chronology",
            "medium",
            "Service predates registration",
            "Verify what registration date means in this workflow; a mismatch does not prove fraud.",
            [(sn, f"Service date: {sd}"), (rn, f"Registration date: {rd}")],
        )

    for d in documents:
        tolerance = 1 if d.currency == "IDR" else 0.01
        if (
            d.item_amounts
            and d.total_amount is not None
            and abs(sum(d.item_amounts) - d.total_amount) > tolerance + 1e-8
        ):
            add(
                "amount_sum",
                "Billing",
                "medium",
                "Total differs from line item sum",
                "Check for discounts, taxes, or missing line items.",
                [(d.filename, f"Total: {d.total_amount}; line item sum: {sum(d.item_amounts)}")],
            )

    for previous in history:
        old_docs = [Document.model_validate(d) for d in previous["documents"]]
        old = canonical(old_docs)
        conflicting_keys = any(
            conflicting_identifiers(documents, old_docs, field)
            for field in ("provider", "invoice_number")
        )
        invoice_match = any(
            matching_identifier(d.invoice_number, o.invoice_number)
            and matching_identifier(d.provider, o.provider)
            for d in documents
            for o in old_docs
        )
        duplicate = not conflicting_keys and any(
            matching_identifier(d.participant_id, o.participant_id)
            and d.service_date
            and d.total_amount is not None
            and d.service_date == o.service_date
            and d.total_amount == o.total_amount
            and d.currency == o.currency
            for d in documents
            for o in old_docs
        )
        replay = next(
            (
                (d, o)
                for d in documents
                for o in old_docs
                if not conflicting_keys
                and matching_identifier(d.participant_id, o.participant_id)
                and d.service_date
                and d.service_date == o.service_date
                and len(re.sub(r"\s+", " ", d.raw_text).strip()) >= 80
                and re.sub(r"\s+", " ", d.raw_text).strip()
                == re.sub(r"\s+", " ", o.raw_text).strip()
            ),
            None,
        )
        if invoice_match or duplicate or replay:
            replay_only = replay is not None and not (invoice_match or duplicate)
            evidence = (
                [
                    (replay[0].filename, replay[0].raw_text[:400]),
                    (f"claim:{previous['id']}", replay[1].raw_text[:400]),
                ]
                if replay_only and replay is not None
                else [
                    (
                        "current claim",
                        f"{c['participant_id']}; {c['service_date']}; {c['total_amount']}",
                    ),
                    (
                        f"claim:{previous['id']}",
                        f"{previous['title']}: {old['participant_id']}; {old['service_date']}; {old['total_amount']}",
                    ),
                ]
            )
            add(
                "possible_duplicate",
                "Duplication",
                "high",
                "Possible match with a previous claim",
                "Participant and service date match with an identical document transcript (ignoring whitespace). Check for legitimate resubmissions or repeated uploads; no billing amount is inferred."
                if replay_only
                else "Invoice and provider match, or participant, service date, amount, and currency match without conflicting known provider or invoice identifiers. Check for legitimate resubmissions or revisions; matching fields do not establish duplicate payment.",
                evidence,
            )

    peers = []
    for previous in history:
        old = canonical([Document.model_validate(d) for d in previous["documents"]])
        if (
            c["diagnosis"]
            and c["provider"]
            and normalized(old["diagnosis"]) == normalized(c["diagnosis"])
            and normalized(old["provider"]) == normalized(c["provider"])
            and old["total_amount"] is not None
            and old["currency"] == c["currency"]
        ):
            peers.append((previous["id"], old["total_amount"]))
    if len(peers) >= 5 and c["total_amount"] is not None:
        center = median(v for _, v in peers)
        if center > 0 and c["total_amount"] > 3 * center:
            add(
                "amount_outlier",
                "Submission patterns",
                "medium",
                "Amount exceeds comparable claim history",
                f"Amount exceeds 3 times the median of {len(peers)} claims with the same diagnosis and provider. This is a heuristic threshold.",
                [("current claim", str(c["total_amount"]))]
                + [(f"claim:{i}", str(v)) for i, v in peers],
            )
    return findings


def risk_score(findings: list[Finding]) -> int:
    # One contribution per check, so multiple historical duplicates do not inflate the score.
    weights = {"low": 10, "medium": 20, "high": 45}
    by_code: dict[str, int] = {}
    for finding in findings:
        by_code[finding.code] = max(by_code.get(finding.code, 0), weights[finding.severity])
    return min(100, sum(by_code.values()))


def verification_status(
    documents: list[Document], history: list[dict], findings: list[Finding], clinical_status: str
) -> dict[str, str]:
    """Distinguish unavailable comparisons from checks that produced no indicators."""
    codes = {finding.code for finding in findings}
    projection = canonical(documents)
    identity_available = any(
        sum(bool(getattr(document, field)) for document in documents) >= 2
        for field in ("participant_id", "patient_name")
    )
    dates_available = bool(projection["service_date"] and projection["registration_date"])
    duplicate_available = bool(history) and bool(
        projection["invoice_number"]
        and projection["provider"]
        or projection["participant_id"]
        and projection["service_date"]
        and projection["total_amount"] is not None
        and projection["currency"]
    )
    total_available = any(d.item_amounts and d.total_amount is not None for d in documents)
    total_available = total_available or sum(d.total_amount is not None for d in documents) >= 2

    def state(flag_codes: set[str], available: bool) -> str:
        return (
            "flagged"
            if codes & flag_codes
            else "no_flags"
            if available
            else "insufficient_evidence"
        )

    return {
        "identity": state(
            {"inconsistent_participant_id", "inconsistent_patient_name"}, identity_available
        ),
        "dates": state({"date_order", "inconsistent_service_date"}, dates_available),
        "duplicate": state({"possible_duplicate"}, duplicate_available),
        "total": state(
            {"amount_sum", "amount_outlier", "inconsistent_total_amount", "inconsistent_currency"},
            bool(total_available),
        ),
        "clinical": "flagged"
        if clinical_status == "findings_supported"
        else "no_flags"
        if clinical_status == "no_supported_findings"
        else "insufficient_evidence",
    }
