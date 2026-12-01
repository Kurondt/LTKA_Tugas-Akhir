"""RAG baseline: overlapping chunks and BM25 without an embedding API."""

import hashlib
import math
import re
from collections import Counter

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
    chunks = []
    for page, text in enumerate(pages, 1):
        for start in range(0, len(text), size - overlap):
            content = text[start : start + size].strip()
            if not content:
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
    return sorted(ranked, key=lambda c: c["score"], reverse=True)[:limit]
