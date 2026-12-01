"""Fail the commit check when Go sources need gofmt."""

import subprocess
import sys


def main() -> int:
    result = subprocess.run(
        ["gofmt", "-l", *sys.argv[1:]], capture_output=True, text=True, check=True
    )
    if result.stdout:
        print("Run gofmt -w on these files:\n" + result.stdout)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
