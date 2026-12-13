"""Saved computers that agents may be given access to (v3.0).

These are the SSH computers of this PC (computers.json in this PC's data folder). Computers linked through the optional DZA account (v4.0) are separate: see cloud.py / remote.py. "This PC" is built in;
other machines are reached over SSH (key-based, never a password - the app stores no secrets, only host/user/port and the
path of the key file). Every command runs through the same Privacy Guard filter as the main agent, risky commands always
need a human OK, and an agent can only use computers it was explicitly granted.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path

from .privacy import powershell_blocked
from .procutil import kill_tree, popen_flags
from .safety import Risk, classify_powershell
from .shell import MAX_OUTPUT_CHARS, ShellResult, _truncate, build_argv, run_command

LOCAL_ID = "local"
_HOST = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,251}[A-Za-z0-9])?$")   # no spaces, never starts with "-": cannot become an ssh option
_USER = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._@-]{0,63}$")


def _valid(item: dict) -> dict:
    name = str(item.get("name", "")).strip()[:60]
    host = str(item.get("host", "")).strip()
    user = str(item.get("user", "")).strip()
    if not name:
        raise ValueError("give the computer a name")
    if not _HOST.match(host):
        raise ValueError("host must be a name or IP address (letters, digits, . - : only)")
    if user and not _USER.match(user):
        raise ValueError("user name has characters that are not allowed")
    try:
        port = int(item.get("port") or 22)
    except (TypeError, ValueError):
        raise ValueError("port must be a number") from None
    if not 1 <= port <= 65535:
        raise ValueError("port must be between 1 and 65535")
    key = str(item.get("key_path", "")).strip()
    if key.startswith("-") or "\n" in key or len(key) > 400:
        raise ValueError("key file path is not valid")
    return {"name": name, "host": host, "user": user, "port": port, "key_path": key, "os": item.get("os") if item.get("os") in ("windows", "linux", "mac") else "windows"}


class ComputerStore:
    def __init__(self, path: Path):
        self.path, self._lock = path, threading.Lock()

    def list(self) -> list[dict]:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            return [c for c in data if isinstance(c, dict) and c.get("id") and c.get("host")] if isinstance(data, list) else []
        except (FileNotFoundError, json.JSONDecodeError):
            return []

    def view(self) -> list[dict]:
        """What the UI sees: This PC first, then the saved machines."""
        return [{"id": LOCAL_ID, "name": "This PC", "kind": "local", "host": "", "user": "", "port": 0, "key_path": "", "os": "windows"}] + [{**c, "kind": "ssh"} for c in self.list()]

    def get(self, cid: str) -> dict | None:
        if cid == LOCAL_ID:
            return {"id": LOCAL_ID, "name": "This PC", "kind": "local"}
        return next(({**c, "kind": "ssh"} for c in self.list() if c["id"] == cid), None)

    def save(self, item: dict, cid: str | None = None) -> dict:
        data = _valid(item)
        with self._lock:
            items = self.list()
            cur = next((c for c in items if c["id"] == cid), None) if cid else None
            if cur:
                cur.update(data)
            else:
                cur = {"id": uuid.uuid4().hex[:8], **data}
                items.append(cur)
            self._write(items)
            return cur

    def delete(self, cid: str) -> None:
        with self._lock:
            self._write([c for c in self.list() if c["id"] != cid])

    def _write(self, items: list[dict]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(items, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)


# ----------------------------------------------------------------------------------
# Risk: PowerShell rules + the usual Unix dangers (remote machines are often Linux/macOS)
# ----------------------------------------------------------------------------------
_UNIX_RULES = [
    (re.compile(r"(?<![\w-])(?:sudo|su|doas)(?![\w-])", re.I), "high", "admin", "runs with administrator privileges"),
    (re.compile(r"(?<![\w-])(?:shutdown|reboot|halt|poweroff|init\s+[06])(?![\w-])", re.I), "high", "system", "shuts down / restarts the machine"),
    (re.compile(r"(?<![\w-])(?:mkfs(?:\.\w+)?|fdisk|parted|dd\s+if=|wipefs)\b", re.I), "high", "system", "modifies disks"),
    (re.compile(r"\brm\s+(?:-[a-z]*[rf][a-z]*\s+)+", re.I), "medium", "delete", "deletes files or folders"),
    (re.compile(r"(?<![\w-])(?:chmod|chown)\s+-R\b|(?<![\w-])chmod\s+[0-7]*7{2,3}\b", re.I), "medium", "system", "changes permissions broadly"),
    (re.compile(r"(?:curl|wget)[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b", re.I), "high", "system", "downloads and runs remote code"),
    (re.compile(r"(?<![\w-])(?:kill|killall|pkill)\s", re.I), "medium", "system", "terminates running programs"),
    (re.compile(r"(?<![\w-])(?:systemctl|service)\s+(?:stop|disable|mask|restart)\b", re.I), "high", "system", "stops or restarts services"),
    (re.compile(r"(?<![\w-])(?:crontab\s+-[re]|at\s+now)\b", re.I), "high", "system", "changes scheduled jobs"),
    (re.compile(r">\s*/(?:etc|boot|dev/sd)", re.I), "high", "system", "writes to system locations"),
    (re.compile(r"(?<![\w-])(?:mv|cp)\s[^\n]*\s-f\b|(?<![\w-])(?:tee|truncate)\s", re.I), "medium", "delete", "may overwrite files"),
    (re.compile(r"(?<![\w-])(?:scp|rsync|sftp)\s", re.I), "medium", "send", "copies files to or from another machine"),
]


def classify_command(command: str) -> Risk:
    """Risk of a shell command on any machine: 'none' commands may run unattended, anything else needs a human OK."""
    risk = classify_powershell(command)
    for rx, level, cat, why in _UNIX_RULES:
        if rx.search(command):
            risk.reasons.append(why)
            if risk.level == "none" or (level == "high" and risk.level != "high"):
                risk.level, risk.category = level, cat
    if re.search(r"[;&|`$]\s*\(|`[^`]+`|\$\([^)]+\)", command) and risk.level == "none":
        risk.level, risk.category = "medium", "other"  # command substitution / chaining hides what really runs
        risk.reasons.append("builds the command dynamically")
    return risk


# ----------------------------------------------------------------------------------
# Running commands
# ----------------------------------------------------------------------------------
def ssh_argv(c: dict, command: str) -> list[str]:
    exe = shutil.which("ssh") or "ssh"
    target = f"{c['user']}@{c['host']}" if c.get("user") else c["host"]
    argv = [exe, "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "StrictHostKeyChecking=accept-new", "-o", "LogLevel=ERROR", "-p", str(int(c.get("port") or 22))]
    if c.get("key_path"):
        argv += ["-i", str(c["key_path"]), "-o", "IdentitiesOnly=yes"]
    return argv + ["--", target, command]  # "--" ends the options: the host can never be read as one


def run_ssh(c: dict, command: str, timeout: float, stopped: "threading.Event") -> ShellResult:
    """Blocking (run in a thread). Honors the stop flag and the timeout; output is truncated like the local shell's."""
    start = time.monotonic()
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "SYSTEMROOT", "USERPROFILE", "HOME", "TEMP", "TMP", "SSH_AUTH_SOCK", "USERNAME", "LOCALAPPDATA", "APPDATA")}
    proc = subprocess.Popen(ssh_argv(c, command), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, **popen_flags())
    chunks: list[bytes] = []

    def reader() -> None:
        assert proc.stdout is not None
        for block in iter(lambda: proc.stdout.read1(4096), b""):
            chunks.append(block)

    t = threading.Thread(target=reader, daemon=True)
    t.start()
    timed_out = killed = False
    try:
        while proc.poll() is None:
            if stopped.is_set():
                killed = True
                break
            if time.monotonic() - start > timeout:
                timed_out = True
                break
            time.sleep(0.05)
    finally:
        if proc.poll() is None:
            kill_tree(proc.pid)
        t.join(timeout=2)
    out, truncated = _truncate(b"".join(chunks).decode("utf-8", errors="replace"), MAX_OUTPUT_CHARS)
    return ShellResult(proc.returncode, out, timed_out=timed_out, killed=killed, duration=time.monotonic() - start, truncated=truncated)


def run_local(command: str, timeout: float, stopped: "threading.Event") -> ShellResult:
    """This PC: the same PowerShell runner as the main agent, with a private stop flag instead of the global kill switch."""
    class _Kill:  # duck-typed KillSwitch: run_command only reads .halted / .reason
        reason = "agent stopped"

        @property
        def halted(self) -> bool:
            return stopped.is_set()

    try:
        return run_command(build_argv(command), timeout, None, _Kill())  # type: ignore[arg-type]
    except Exception as e:  # noqa: BLE001 - Halted
        if stopped.is_set():
            return ShellResult(None, "", killed=True)
        raise e


def refuse_reason(command: str) -> str | None:
    """Commands nobody may run, approved or not (reading saved passwords, this app's own data/tokens, obfuscation...)."""
    return powershell_blocked(command)
