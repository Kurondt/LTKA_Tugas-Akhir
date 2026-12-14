"""RAG baseline: overlapping chunks and BM25 without an embedding API."""

import hashlib
import math
import re
from collections import Counter

from ai_service.models import ClinicalAssessment, Document

STOPWORDS = set(
    "the and of in to from with for or this that is a an within what how are was were should does do have has".split()
)
# Source documents may still be Indonesian; generated output remains English.
STOPWORDS.update(
    "yang dan di ke dari dengan pada untuk atau ini itu adalah dalam sebuah saya apa bagaimana apakah".split()
)


def tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"\w+", text.casefold()) if len(t) > 1 and t not in STOPWORDS]


def chunk_pages(filename: str, pages: list[str], size=1000, overlap=150) -> list[dict]:
    if not 0 <= overlap < size <= 4000:
        raise ValueError("Chunk size must be at most 4,000 characters and exceed overlap.")
    chunks = []
    for page, text in enumerate(pages, 1):
        start = 0
        while start < len(text):
            end = min(start + size, len(text))
            if end < len(text):
                boundary = max(
                    text.rfind("\n\n", start + size // 2, end),
                    text.rfind(". ", start + size // 2, end),
                )
                if boundary < 0:
                    boundary = text.rfind(" ", start + size // 2, end)
                if boundary >= 0:
                    end = boundary + 1
            content = text[start:end].strip()
            if not content:
                start = end
                continue
            identity = f"{filename}:{page}:{start}:{content}"
            chunks.append(
                {
                    "id": hashlib.sha256(identity.encode()).hexdigest()[:20],
                    "filename": filename,
                    "page": page,
                    "text": content,
                }
            )
            if end == len(text):
                break
            following = max(start + 1, end - overlap)
            if following > 0 and text[following - 1].isalnum() and text[following].isalnum():
                boundary = text.find(" ", following, end)
                following = boundary + 1 if boundary >= 0 else end
            start = following
    return chunks


def retrieve(query: str, chunks: list[dict], limit=5) -> list[dict]:
    terms = set(tokens(query))
    if not chunks or not terms:
        return []
    bags = [Counter(tokens(c["text"])) for c in chunks]
    lengths = [sum(b.values()) for b in bags]
    average = sum(lengths) / len(lengths) or 1
    df = {t: sum(t in b for b in bags) for t in terms}
    ranked = []
    for chunk, bag, length in zip(chunks, bags, lengths, strict=True):
        score = 0.0
        for term in terms:
            freq = bag[term]
            idf = math.log(1 + (len(chunks) - df[term] + 0.5) / (df[term] + 0.5))
            score += idf * freq * 2.5 / (freq + 1.5 * (0.25 + 0.75 * length / average))
        if score > 0:
            ranked.append({**chunk, "score": round(score, 4)})
    return sorted(ranked, key=lambda c: (-c["score"], c["id"]))[:limit]


def claim_context(
    documents: list[Document], chunks: list[dict], *, limit: int = 8, max_characters: int = 12000
) -> tuple[list[dict], list[ClinicalAssessment]]:
    """Balance retrieval across clinical documents and make unavailable checks explicit."""
    clinical = [
        (index, document)
        for index, document in enumerate(documents, 1)
        if document.document_type == "medical_summary" or document.diagnosis or document.procedure
    ]
    candidates = {
        index: retrieve(f"{document.diagnosis or ''} {document.procedure or ''}", chunks, limit=3)
        if document.diagnosis or document.procedure
        else []
        for index, document in clinical
    }
    selected: dict[str, dict] = {}
    fingerprints: set[str] = set()
    characters = 0
    for rank in range(3):
        for index, _ in clinical:
            if rank >= len(candidates[index]):
                continue
            chunk = candidates[index][rank]
            fingerprint = " ".join(chunk["text"].casefold().split())
            if fingerprint in fingerprints or len(selected) >= limit:
                continue
            if characters + len(chunk["text"]) > max_characters:
                continue
            selected[chunk["id"]] = chunk
            fingerprints.add(fingerprint)
            characters += len(chunk["text"])
    assessments = []
    for index, document in clinical:
        ids = [c["id"] for c in candidates[index] if c["id"] in selected]
        sufficient = bool(document.diagnosis and document.procedure and ids)
        assessments.append(
            ClinicalAssessment(
                source=f"doc:{index}",
                status="no_supported_findings" if sufficient else "insufficient_evidence",
                reason="References retrieved; absence of a supported finding does not establish clinical validity."
                if sufficient
                else "Diagnosis, procedure, or relevant references are unavailable within the context budget.",
                reference_ids=ids,
            )
        )
    return list(selected.values()), assessments
