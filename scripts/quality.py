"""Run the same quality checks during development and in CI, or apply formatters with --fix."""

import argparse
import os
import shlex
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATICCHECK = "honnef.co/go/tools/cmd/staticcheck@v0.8.2"


def run(*command: str) -> None:
    executable = shutil.which(command[0])
    if executable is None:
        raise SystemExit(f"Required tool is missing: {command[0]}")
    print("+ " + shlex.join(command), flush=True)
    environment = os.environ.copy()
    if command[0] == "go" and "test" in command:
        # Go #75031: coverage needs the selected toolchain explicit in test subprocesses.
        environment["GOTOOLCHAIN"] = subprocess.check_output(
            [executable, "-C", "backend", "env", "GOVERSION"], cwd=ROOT, text=True
        ).strip()
    subprocess.run([executable, *command[1:]], cwd=ROOT, env=environment, check=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "scope",
        nargs="?",
        choices=["all", "python", "go", "frontend", "config", "staticcheck"],
        default="all",
    )
    parser.add_argument(
        "--fix",
        action="store_true",
        help="Apply formatters and safe lint fixes instead of running tests.",
    )
    args = parser.parse_args()
    scopes = ["python", "go", "frontend", "config"] if args.scope == "all" else [args.scope]
    for scope in scopes:
        if scope == "python":
            run("uv", "run", "--locked", "ruff", "check", ".", *(["--fix"] if args.fix else []))
            run("uv", "run", "--locked", "ruff", "format", *([] if args.fix else ["--check"]), ".")
            if not args.fix:
                for target_platform in ["linux", "win32"]:
                    run("uv", "run", "--locked", "mypy", "--platform", target_platform)
                run(
                    "uv",
                    "run",
                    "--locked",
                    "pytest",
                    "--cov",
                    "--cov-report=term-missing",
                    "--cov-report=xml:coverage.xml",
                )
        elif scope == "go":
            if args.fix:
                run("gofmt", "-w", "backend")
            else:
                run("uv", "run", "--locked", "python", "-m", "scripts.check_go_format", "backend")
                run("go", "-C", "backend", "vet", "./...")
                run("go", "-C", "backend", "run", STATICCHECK, "./...")
                if not os.environ.get("TEST_DATABASE_URL"):
                    print(
                        "TEST_DATABASE_URL is unset: PostgreSQL integration tests will be skipped.",
                        flush=True,
                    )
                run(
                    "go",
                    "-C",
                    "backend",
                    "test",
                    "./...",
                    "-count=1",
                    "-coverprofile=coverage.out",
                    "-covermode=atomic",
                )
        elif scope == "staticcheck":
            run("go", "-C", "backend", "run", STATICCHECK, "./...")
        elif scope == "frontend":
            if args.fix:
                run("npm", "--prefix", "frontend", "run", "lint:fix")
                run("npm", "--prefix", "frontend", "run", "lint:css:fix")
                run("npm", "--prefix", "frontend", "run", "format")
            else:
                for task in [
                    "lint",
                    "lint:css",
                    "format:check",
                    "typecheck",
                    "test:coverage",
                    "build",
                ]:
                    run("npm", "--prefix", "frontend", "run", task)
        elif scope == "config":
            run(
                "npm",
                "--prefix",
                "frontend",
                "run",
                "format:config" if args.fix else "format:config:check",
            )
            run(
                "uv",
                "run",
                "--locked",
                "yamllint",
                "--strict",
                ".github",
                "compose.yaml",
                "compose.production.yaml",
                ".pre-commit-config.yaml",
                ".yamllint.yaml",
            )


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        raise SystemExit(exc.returncode) from None
