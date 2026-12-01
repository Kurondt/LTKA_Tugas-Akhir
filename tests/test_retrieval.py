from ai_service.retrieval import chunk_pages, retrieve


def test_chunks_preserve_page_and_have_stable_ids():
    chunks = chunk_pages(
        "guideline.pdf",
        ["Simulated diagnosis A. " * 100, "Duplicate invoice."],
        size=100,
        overlap=20,
    )
    assert chunks[-1]["page"] == 2
    assert chunks == chunk_pages(
        "guideline.pdf",
        ["Simulated diagnosis A. " * 100, "Duplicate invoice."],
        size=100,
        overlap=20,
    )
    assert len({c["id"] for c in chunks}) == len(chunks)


def test_retrieval_rejects_unrelated_and_ranks_relevant_sources():
    chunks = chunk_pages(
        "guide.txt",
        [
            "Simulated diagnosis A requires simulated procedure B.",
            "Duplicate invoice numbers require review.",
        ],
    )
    assert retrieve("diagnosis procedure", chunks)[0]["page"] == 1
    assert retrieve("astronomy", chunks) == []
    assert retrieve("the and what", chunks) == []
