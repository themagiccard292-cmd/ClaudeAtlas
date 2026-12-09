#!/usr/bin/env bash
# Builds backend/dist/backend/backend (the Linux sidecar). Run from anywhere. Python 3.10-3.13 (3.12 recommended).
# Set PY_CMD to force an interpreter, e.g.  PY_CMD=python3.12 ./build_backend.sh
set -euo pipefail
cd "$(dirname "$0")"
PY="${PY_CMD:-}"
if [ -z "$PY" ]; then
  for v in python3.12 python3.11 python3.13 python3.10 python3; do command -v "$v" >/dev/null 2>&1 && { PY="$v"; break; }; done
fi
[ -n "$PY" ] || { echo "[ERROR] Python 3.10-3.13 was not found."; exit 1; }
"$PY" -c 'import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] <= (3,13) else 1)' || { echo "[ERROR] Unsupported Python: $("$PY" --version). Use 3.10-3.13."; exit 1; }
echo "[backend] Using: $("$PY" --version)"
[ -x .venv/bin/python ] || "$PY" -m venv .venv
. .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt pyinstaller
echo "[backend] Running PyInstaller..."
pyinstaller --noconfirm --clean --distpath dist --workpath build backend.spec
[ -x dist/backend/backend ] || { echo "[ERROR] dist/backend/backend was not produced."; exit 1; }
echo "[backend] OK: $PWD/dist/backend/backend"
