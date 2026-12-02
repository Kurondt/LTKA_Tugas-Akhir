"""Bounded, checksum-pinned downloads for public evaluation artifacts."""

import hashlib
from pathlib import Path
from urllib.request import urlopen


def pinned_download(
    url: str, destination: Path, checksum: str, max_bytes: int, download: bool
) -> bytes:
    if destination.exists():
        if destination.stat().st_size > max_bytes:
            raise ValueError("Cached source exceeds the size limit.")
        content = destination.read_bytes()
    else:
        if not download:
            raise ValueError("Source is missing. Run again with --download.")
        with urlopen(url, timeout=45) as response:
            content = response.read(max_bytes + 1)
        if len(content) > max_bytes:
            raise ValueError("Downloaded source exceeds the size limit.")
    if hashlib.sha256(content).hexdigest() != checksum:
        raise ValueError(
            "Source checksum changed. Review the upstream artifact before updating the pin."
        )
    if not destination.exists():
        destination.parent.mkdir(parents=True, exist_ok=True)
        temporary = destination.with_suffix(destination.suffix + ".tmp")
        temporary.write_bytes(content)
        temporary.replace(destination)
    return content
