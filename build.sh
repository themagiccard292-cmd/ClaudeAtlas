#!/usr/bin/env bash
# DZA OS Agent - one-command Linux build. Produces, in ./release:
#    DZA-OS-Agent-Linux.AppImage   (runs anywhere, updates itself)
#    DZA-OS-Agent-Linux.deb        (Debian / Ubuntu)
# Build machine needs: Linux x64, Node.js 22+, Python 3.10-3.13. End users need neither.
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "[ERROR] Node.js 22+ is required."; exit 1; }
echo "[1/3] Building the engine (backend) with PyInstaller..."
./backend/build_backend.sh
echo "[2/3] Installing JavaScript dependencies..."
if [ -f package-lock.json ]; then npm ci; else npm install; fi
echo "[3/3] Building the UI and packaging (electron-builder)..."
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist:linux
echo; echo "SUCCESS. Output in: $PWD/release"; ls -1 release | grep -E 'AppImage|deb|yml' || true
