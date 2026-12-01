"""'Copy diagnostics' report (v1.5.1): everything a bug report needs, with private data removed.

Never included: e-mail address, tokens, the Windows user name / home folder, chat contents, workflow prompts,
extra blocked words. Log lines pass through the same redaction the Privacy Guard uses for text sent to Claude.
"""
from __future__ import annotations

import os
import platform
import re
import sys
from pathlib import Path

from . import __version__
from .privacy import redact_text

_SECRET_SETTINGS = {"blocked_keywords", "claude_path"}


def scrub(text: str, extra_private: tuple[str, ...] = ()) -> str:
    """Remove the user's home folder / name and anything the text redactor recognises (e-mail, cards, tokens...)."""
    home = str(Path.home())
    names = {Path.home().name, os.environ.get("USERNAME", ""), os.environ.get("USER", ""), *extra_private}
    for h in {home, home.replace("\\", "/"), home.replace("/", "\\")}:
        if h:
            text = text.replace(h, "<home>")
    for n in sorted((n for n in names if n and len(n) >= 3), key=len, reverse=True):
        text = re.sub(re.escape(n), "<user>", text, flags=re.IGNORECASE)
    text, _ = redact_text(text)
    return text


def tail(path: Path, lines: int = 120) -> str:
    try:
        data = path.read_bytes()[-200_000:].decode("utf-8", "replace")
    except OSError:
        return "(no log file)"
    return "\n".join(data.splitlines()[-lines:])


def build_report(*, ready: dict, settings: dict, auth: dict, schedules: list[dict], workflows: int, chats: int, log_file: Path, extra_private: tuple[str, ...] = (), codex: dict | None = None) -> str:
    s = {k: ("<set>" if v else "<empty>") if k in _SECRET_SETTINGS else v for k, v in settings.items()}
    out = [
        f"Claude OS Agent diagnostics (backend {__version__})",
        f"platform: {sys.platform} · {platform.platform()} · python {platform.python_version()}",
        f"screen: {ready.get('screen')}",
        f"UI Automation: {ready.get('uia')} · speech recognition: {ready.get('stt')} · hotkey hook: {ready.get('hotkeys')}",
        f"OS errors: {ready.get('os_errors') or 'none'}",
        f"Claude Code: found={auth.get('cli_found')} version={auth.get('version')} signed_in={auth.get('logged_in')} method={auth.get('method')} provider={auth.get('provider')} plan={auth.get('plan')} subscription_ok={auth.get('subscription_ok')}",
        (f"ChatGPT Codex: found={codex.get('cli_found')} version={codex.get('version')} signed_in={codex.get('logged_in')} method={codex.get('method')} plan={codex.get('plan')} subscription_ok={codex.get('subscription_ok')}" if codex else "ChatGPT Codex: n/a"),
        f"chats: {chats} · workflows: {workflows} · schedules: {len(schedules)} ({sum(1 for x in schedules if x.get('missed'))} missed)",
        "settings: " + ", ".join(f"{k}={v}" for k, v in sorted(s.items())),
        "",
        "--- backend.log (last lines, redacted) ---",
        tail(log_file),
    ]
    return scrub("\n".join(out), extra_private)
