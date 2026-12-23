"""Rename / release consistency (DZA Vector): the seams that would silently break installs, updates or the HUD shield."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from app import __version__
from app.hudshield import HUD_TITLE, LIVE_TITLE
from app.privacy import classify_window, is_login_window, powershell_blocked

ROOT = Path(__file__).resolve().parents[2]
read = lambda p: (ROOT / p).read_text(encoding="utf-8")  # noqa: E731


def test_hud_window_titles_match_on_both_sides():
    main = read("electron/main.ts")
    assert re.search(rf"HUD_TITLE = '{re.escape(HUD_TITLE)}'", main), "Electron HUD title must equal the Python shield's title"
    assert f"title: '{HUD_TITLE.replace(' HUD', '')} Overlay'" in main
    assert LIVE_TITLE.startswith("DZA Vector")


def test_existing_installs_keep_their_data_folder_and_update_identity():
    main = read("electron/main.ts")
    assert "const usualData = path.join(app.getPath('appData'), 'Claude OS Agent')" in main            # chats/settings/sign-in stay put
    assert "const storeData = IS_STORE ? " in main and "app.setPath('userData', storeData ?? usualData)" in main  # only the Store package differs
    assert main.index("app.setPath('userData'") < main.index("requestSingleInstanceLock")             # ... and it happens before anything reads it
    pkg = json.loads(read("package.json"))
    assert pkg["build"]["appId"] == "com.claudeosagent.app"                                            # same app id = same install lineage + auto-update
    assert "com.claudeosagent.app" in main                                                             # AppUserModelId unchanged
    assert pkg["productName"] == pkg["build"]["productName"] == "DZA Vector"
    assert pkg["build"]["win"]["executableName"] == "DZA OS Agent"                                      # pins, firewall rules and auto-start keep working


def test_versions_and_installer_names_agree_everywhere():
    pkg = json.loads(read("package.json"))
    assert pkg["version"] == __version__
    assert re.search(rf"version: '{re.escape(__version__)}'", read("src/lib/changelog.ts")) or f"'{__version__}'" in read("src/lib/changelog.ts").split("export const BRAND")[0].split("RELEASES")[1][:200]
    assert f"default: 'v{__version__}'" in read(".github/workflows/build-windows.yml")
    setup, portable = pkg["build"]["nsis"]["artifactName"].replace("${ext}", "exe"), pkg["build"]["portable"]["artifactName"].replace("${ext}", "exe")
    wf, readme = read(".github/workflows/build-windows.yml"), read("README.md")
    for name in (setup, portable):
        assert f"release/{name}" in wf, f"{name} missing from the workflow upload list"
        assert f"releases/latest/download/{name}" in readme, f"{name} missing from the README download links"
    assert "Claude-OS-Agent" not in wf and "Claude-OS-Agent" not in readme


def test_privacy_guard_knows_both_app_names_but_not_impostors():
    for t, e in [("DZA OS Agent", "DZA OS Agent.exe"), ("DZA OS Agent HUD", "electron.exe"), ("DZA Vector", "DZA OS Agent.exe"), ("DZA Vector HUD", "DZA OS Agent.exe"), ("Claude OS Agent", "Claude OS Agent.exe"), ("Claude OS Agent", "")]:
        assert classify_window(t, e) is None, (t, e)   # our own windows (new and pre-2.0 names) are never hidden from the AI
    assert classify_window("DZA OS Agent", "DZA OS Agent.exe") is None
    assert classify_window("DZA OS Agent", "") is None
    assert classify_window("DZA OS Agent - Chase bank login", "chrome.exe") == "banking / payments"   # a web page faking our title is still judged
    assert is_login_window("DZA OS Agent - Sign in", "chrome.exe") is True


@pytest.mark.parametrize("cmd", [
    "Get-Content $env:APPDATA\\DZA OS Agent\\settings.json",
    "type $env:APPDATA\\x\\workspace.sqlite",
    "type %APPDATA%\\DZAOSAgent\\runtime\\mcp.json",
    "Get-Content ~\\.codex\\auth.json",
    "cat C:\\Users\\bob\\.codex\\auth.json",
    "echo $env:OPENAI_API_KEY",
])
def test_powershell_cannot_read_the_app_or_codex_secrets(cmd):
    assert powershell_blocked(cmd), cmd


def test_the_app_is_branded_everywhere_users_look():
    for f in ("index.html", "src/lib/changelog.ts", "README.md", "build.bat"):
        assert "DZA Vector" in read(f), f
    assert "Claude OS Agent" not in read("index.html")
    icon = (ROOT / "build" / "icon.ico").read_bytes()
    assert icon[:4] == b"\x00\x00\x01\x00" and int.from_bytes(icon[4:6], "little") >= 6


# ---- taskbar / exe icon (v2.0.1)
def _ico_entries(path: Path):
    d = path.read_bytes()
    n = int.from_bytes(d[4:6], "little")
    out = []
    for i in range(n):
        w, h, _c, _r, _pl, bpp, size, off = __import__("struct").unpack("<BBBBHHII", d[6 + 16 * i:22 + 16 * i])
        out.append((w or 256, h or 256, bpp, "PNG" if d[off:off + 4] == b"\x89PNG" else "BMP", size))
    return out


def test_ico_has_every_size_in_the_format_windows_expects():
    entries = _ico_entries(ROOT / "build" / "icon.ico")
    assert {e[0] for e in entries} >= {16, 32, 48, 64, 128, 256}
    for w, h, bpp, fmt, size in entries:
        assert w == h and bpp == 32 and size > 0
        assert fmt == ("PNG" if w == 256 else "BMP"), f"{w}px must be {'PNG' if w == 256 else 'BMP'} (Windows shell / NSIS)"


def test_the_icon_is_actually_shipped_and_used_at_runtime():
    pkg = json.loads(read("package.json"))
    shipped = {e["to"] for e in pkg["build"]["extraResources"]}
    assert {"icon.ico", "icon.png"} <= shipped, "build/ is not inside app.asar: the icon must be an extraResource"
    assert pkg["build"]["win"]["icon"] == "build/icon.ico"
    assert "build/**" not in " ".join(pkg["build"]["files"])  # (documenting why extraResources is needed)
    main = read("electron/main.ts")
    assert "process.resourcesPath, name" in main and "icon: appIcon()" in main
    assert "build', 'icon.png'),\n" not in main.split("function createMainWindow")[1].split("webPreferences")[0]   # no more asar-relative icon path
    assert main.index("app.setAppUserModelId(APP_ID)") < main.index("requestSingleInstanceLock")             # taskbar identity set first
    assert "repairPinnedShortcuts()" in main.split("app.whenReady()")[1]
