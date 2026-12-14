"""Exercise the real Go API, Python worker, and a supplied PostgreSQL test database.

Run from the repository root with TEST_DATABASE_URL set. Only synthetic records
are added; the script never deletes existing data or calls a paid model API.
"""

import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

from ai_service.config import ROOT
from scripts.benchmark_helpers import render_document


def free_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def stop(process: subprocess.Popen) -> None:
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=10)


def wait_ready(client: httpx.Client, path: str) -> None:
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            if client.get(path).status_code == 200:
                return
        except httpx.TransportError:
            pass
        time.sleep(0.2)
    raise RuntimeError(f"Service did not become ready: {path}")


def main() -> None:
    dsn = os.environ.get("TEST_DATABASE_URL")
    if not dsn:
        raise SystemExit("Set TEST_DATABASE_URL to an isolated PostgreSQL test database.")
    ai_port, api_port = free_port(), free_port()
    env = {
        **os.environ,
        "DATABASE_URL": dsn,
        "HTTP_ADDR": f"127.0.0.1:{api_port}",
        "AI_SERVICE_URL": f"http://127.0.0.1:{ai_port}",
        "DEMO_MODE": "true",
        "LLM_API_KEY": "",
        "LLM_MODEL": "",
        "VISION_ENABLED": "false",
    }
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.CREATE_NO_WINDOW
    processes: list[subprocess.Popen] = []
    with tempfile.TemporaryDirectory(prefix="sentinel-smoke-") as folder:
        binary = Path(folder) / ("api.exe" if sys.platform == "win32" else "api")
        subprocess.run(
            ["go", "build", "-o", str(binary), "./cmd/server"], cwd=ROOT / "backend", check=True
        )
        with (Path(folder) / "services.log").open("w+", encoding="utf-8") as log:

            def start(args: list[str], cwd: Path) -> subprocess.Popen:
                process = subprocess.Popen(
                    args, cwd=cwd, env=env, stdout=log, stderr=log, creationflags=flags
                )
                processes.append(process)
                return process

            try:
                start(
                    [
                        sys.executable,
                        "-m",
                        "uvicorn",
                        "ai_service.main:app",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(ai_port),
                    ],
                    ROOT,
                )
                api_process = start([str(binary)], ROOT / "backend")
                with httpx.Client(base_url=f"http://127.0.0.1:{api_port}", timeout=30) as client:
                    wait_ready(client, "/api/health")
                    # The application can start before the worker has finished importing.
                    with httpx.Client(base_url=env["AI_SERVICE_URL"], timeout=3) as ai:
                        wait_ready(ai, "/internal/health")
                    health = client.get("/api/health").json()
                    assert health["demo_mode"] and not health["ai_configured"]
                    assert health["database"] == "postgresql" and health["orm"] == "GORM"
                    for _ in range(2):
                        result = client.post(
                            "/api/knowledge",
                            files=[
                                (
                                    "files",
                                    (
                                        "smoke-guide.pdf",
                                        render_document(
                                            "Synthetic software test fixture. Simulated diagnosis A requires procedure B.",
                                            "text",
                                        ),
                                    ),
                                )
                            ],
                        )
                        result.raise_for_status()
                    collection = client.get("/api/knowledge").json()
                    assert len([r for r in collection if r["filename"] == "smoke-guide.pdf"]) == 1
                    extracted = client.post(
                        "/api/extract",
                        files=[
                            (
                                "files",
                                (
                                    "smoke-claim.pdf",
                                    render_document(
                                        "Document type: receipt\nParticipant ID: SYNTHETIC-001\n"
                                        "Service date: 2026-11-20\nTotal amount: 500000\nCurrency: IDR\n"
                                        "Diagnosis: Simulated diagnosis A\nProcedure: Simulated procedure X",
                                        "text",
                                    ),
                                ),
                            )
                        ],
                    )
                    extracted.raise_for_status()
                    docs = extracted.json()["documents"]
                    assert docs[0]["total_amount"] == 500000
                    payload = {"title": "Synthetic stack smoke check", "documents": docs}
                    first = client.post("/api/claims", json=payload)
                    first.raise_for_status()
                    assert (
                        first.status_code == 201 and first.json()["ai_status"] == "not_configured"
                    )
                    repeated = client.post("/api/claims", json=payload)
                    repeated.raise_for_status()
                    assert "possible_duplicate" in {f["code"] for f in repeated.json()["findings"]}
                    claim_id = repeated.json()["id"]
                    review = client.post(
                        f"/api/claims/{claim_id}/reviews",
                        json={"decision": "reviewed", "note": "Synthetic smoke check review."},
                    )
                    review.raise_for_status()
                    chat = client.post(
                        "/api/chat",
                        json={"question": "simulated diagnosis A", "claim_id": claim_id},
                    )
                    chat.raise_for_status()
                    assert chat.json()["references"]
                    # An actual Go process restart verifies database-backed persistence.
                    stop(api_process)
                    start([str(binary)], ROOT / "backend")
                    wait_ready(client, "/api/health")
                    restored = client.get(f"/api/claims/{claim_id}")
                    restored.raise_for_status()
                    assert restored.json()["reviews"][0]["note"] == "Synthetic smoke check review."
                    print(
                        "PASS: PostgreSQL/GORM persistence, reference deduplication, extraction, history, review, chat, and Go restart (explicit demo mode)."
                    )
            except Exception:
                log.flush()
                log.seek(0)
                print(log.read()[-6000:], file=sys.stderr)
                raise
            finally:
                for process in reversed(processes):
                    stop(process)


if __name__ == "__main__":
    main()
