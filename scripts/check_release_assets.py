"""Validate electron-builder's generated update manifest against the actual package."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re


def verify(platform: str, release: Path, version: str) -> None:
    if platform == "windows":
        manifest, filename = "latest.yml", "DZA-OS-Agent-Setup.exe"
        support = (filename + ".blockmap",)
    else:
        manifest, filename = "latest-linux.yml", "DZA-OS-Agent-Linux.AppImage"
        support = ("DZA-OS-Agent-Linux.deb",)
    content = (release / manifest).read_text(encoding="utf-8")
    for field, expected in (("version", version), ("path", filename)):
        match = re.search(rf"^{field}:\s*(\S+)\s*$", content, re.MULTILINE)
        if not match or match[1].strip("'\"") != expected:
            raise ValueError(f"{manifest} has an unexpected {field}. Expected {expected}.")
    match = re.search(r"^sha512:\s*(\S+)\s*$", content, re.MULTILINE)
    artifact = release / filename
    with artifact.open("rb") as file:
        digest = base64.b64encode(hashlib.file_digest(file, "sha512").digest()).decode("ascii")
    if not match or match[1].strip("'\"") != digest:
        raise ValueError(f"{manifest} does not match {filename}.")
    for name in support:
        if (release / name).stat().st_size <= 0:
            raise ValueError(f"{name} is empty.")
    print(f"{manifest}: {version}, {filename}, and SHA-512 verified.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("platform", choices=("windows", "linux"))
    parser.add_argument("--release", type=Path, default=Path("release"))
    parser.add_argument("--version", default=json.loads(Path("package.json").read_text(encoding="utf-8"))["version"])
    args = parser.parse_args()
    verify(args.platform, args.release, args.version)
