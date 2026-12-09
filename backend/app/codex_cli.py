"""Integration with the user's own, unmodified OpenAI Codex CLI, signed in with their ChatGPT account.

Same rules as the Claude side (see claude_cli.py):
  * Sign-in is OpenAI's own flow (`codex login`, browser). This app never reads, stores or forwards
    credentials, cookies or tokens - it only launches the binary. No API key is used.
  * Only documented flags are passed (https://developers.openai.com/codex/ -> non-interactive mode, CLI reference, MCP).
  * API-billing environment variables are removed from the child's environment, and runs are refused unless
    `codex login status` reports a ChatGPT sign-in (fail closed).

Safety parity with Claude: Codex's own command-execution tool is switched off (`features.shell_tool=false`) and the
sandbox is read-only, so ChatGPT can act on the PC ONLY through this app's MCP bridge, where the approvals, the
Privacy Guard, the PowerShell filter and the kill switch apply.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import sys
from pathlib import Path

from .claude_cli import AuthInfo, CliInfo, CliManager, _cmd_safe
from .procutil import run_quiet

log = logging.getLogger("codex_cli")

TOKEN_ENV = "DZA_OSAGENT_MCP_TOKEN"  # the child-only variable that carries the MCP bearer token (never on the command line)
INSTALL_COMMAND = "irm https://chatgpt.com/codex/install.ps1 | iex" if sys.platform == "win32" else 'npm install -g --prefix "$HOME/.local" @openai/codex'
INSTALL_GUIDE_URL = "https://developers.openai.com/codex/cli"

# Variables that would make Codex bill an API account / another provider instead of the ChatGPT plan.
STRIP_ENV = (
    "CLAUDE_OS_AGENT_TOKEN", "DZA_OS_AGENT_TOKEN", TOKEN_ENV,
    "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_BASE_URL", "OPENAI_API_BASE", "OPENAI_ORG_ID", "OPENAI_ORGANIZATION",
    "OPENAI_PROJECT", "OPENAI_PROJECT_ID", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_ENDPOINT",
)
# Default context windows in Codex (OpenAI "Models" page). Others fall back to the smallest documented default.
CODEX_CONTEXT_WINDOWS = {"gpt-6.2-astra": 272_000, "gpt-6.2-sol": 500_000, "gpt-6.1-sol": 500_000}
CODEX_DEFAULT_WINDOW = 272_000


def codex_window(model: str) -> int:
    return CODEX_CONTEXT_WINDOWS.get((model or "").strip().lower(), CODEX_DEFAULT_WINDOW)


FEATURES_OFF = ("shell_tool", "view_image", "multi_agent", "memories", "hooks", "apps")  # built-in tools that would bypass the OS bridge


def sanitized_env(extra: dict[str, str] | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in STRIP_ENV}
    env.setdefault("NO_COLOR", "1")
    env.update(extra or {})
    return env


# ----------------------------------------------------------------------------------
# Discovery
# ----------------------------------------------------------------------------------
def _registry_path_dirs() -> list[str]:
    """The CURRENT user+machine PATH from the registry (a just-run installer changes it, but this process still has the old one)."""
    if sys.platform != "win32":
        return []
    out: list[str] = []
    try:
        import winreg

        for root, sub in ((winreg.HKEY_CURRENT_USER, "Environment"), (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment")):
            try:
                with winreg.OpenKey(root, sub) as k:
                    val, _ = winreg.QueryValueEx(k, "Path")
                    out += [os.path.expandvars(p) for p in str(val).split(";") if p.strip()]
            except OSError:
                continue
    except ImportError:
        pass
    return out


def find_codex(custom: str = "") -> str | None:
    if custom:
        return custom if Path(custom).is_file() else None
    found = shutil.which("codex")
    if found:
        return found
    names = ["codex.exe", "codex.cmd", "codex"] if sys.platform == "win32" else ["codex"]
    for d in _registry_path_dirs():
        for n in names:
            p = Path(d) / n
            if p.is_file():
                return str(p)
    home = Path.home()
    cands: list[Path] = []
    if sys.platform == "win32":
        local = Path(os.environ.get("LOCALAPPDATA", home / "AppData" / "Local"))
        appdata = Path(os.environ.get("APPDATA", home / "AppData" / "Roaming"))
        cands = [
            home / ".codex" / "bin" / "codex.exe", home / ".local" / "bin" / "codex.exe", local / "Programs" / "codex" / "codex.exe",
            local / "Programs" / "OpenAI" / "Codex" / "codex.exe", local / "OpenAI" / "Codex" / "bin" / "codex.exe", local / "Microsoft" / "WinGet" / "Links" / "codex.exe",
            appdata / "npm" / "codex.cmd",
        ]
    else:
        cands = [home / ".local" / "bin" / "codex", home / ".codex" / "bin" / "codex", Path("/usr/local/bin/codex")]
    return next((str(c) for c in cands if c.is_file()), None)


def probe_codex(path: str) -> CliInfo | None:
    try:
        ver = run_quiet([path, "--version"], timeout=25, env=sanitized_env())
        help_ = run_quiet([path, "exec", "--help"], timeout=25, env=sanitized_env())
    except (OSError, Exception) as e:  # noqa: BLE001
        log.warning("probe failed for %s: %s", path, e)
        return None
    text = (help_.stdout or b"").decode("utf-8", "replace") + (help_.stderr or b"").decode("utf-8", "replace")
    flags = frozenset(re.findall(r"--[a-zA-Z][a-zA-Z0-9-]*", text))
    feats: set[str] = set()
    try:  # only toggle feature flags this build actually knows (an unknown key could make the run fail)
        fl = run_quiet([path, "features", "list"], timeout=25, env=sanitized_env())
        for line in (fl.stdout or b"").decode("utf-8", "replace").splitlines():
            tok = line.strip().split()
            if tok and re.fullmatch(r"[a-z][a-z0-9_]*", tok[0]):
                feats.add(tok[0])
    except (OSError, Exception):  # noqa: BLE001
        pass
    info = CliInfo(path=path, version=(ver.stdout or b"").decode("utf-8", "replace").strip().splitlines()[0] if ver.stdout and ver.stdout.strip() else "unknown", flags=flags, help_text=text)
    info.features = frozenset(feats)  # type: ignore[attr-defined]
    return info


# ----------------------------------------------------------------------------------
# Auth (fail closed: only a ChatGPT sign-in is accepted)
# ----------------------------------------------------------------------------------
def parse_login_status(rc: int, text: str) -> AuthInfo:
    a = AuthInfo(cli_found=True, provider="chatgpt")
    low = " ".join(text.lower().split())
    a.logged_in = rc == 0
    if rc != 0:
        a.message = "Not signed in to ChatGPT."
        return a
    if "api key" in low or "apikey" in low or "api-key" in low:
        a.method = "apikey"
        a.message = "Codex is signed in with an API key (pay-as-you-go). Sign in with your ChatGPT account instead."
    elif "chatgpt" in low or "chat gpt" in low:
        a.method = "chatgpt"
        a.subscription_ok = True
        m = re.search(r"\b(plus|pro|team|business|enterprise|edu|free|go)\b", low)
        a.plan = m.group(1).title() if m else ""
    else:
        a.method = "unknown"
        a.message = f"Could not confirm a ChatGPT sign-in from Codex ({text.strip()[:120] or 'no output'}). Sign in with your ChatGPT account."
    return a


class CodexManager(CliManager):
    """Same operations as the Claude CliManager, for the `codex` binary."""

    NOT_INSTALLED = "ChatGPT Codex is not installed."
    PRODUCT = "Codex"

    def _find(self) -> str | None:
        return find_codex(self._custom())

    def _probe(self, path: str) -> CliInfo | None:
        return probe_codex(path)

    def _env(self) -> dict[str, str]:
        return sanitized_env()

    def _fetch_auth(self, info: CliInfo) -> AuthInfo:
        cp = run_quiet([info.path, "login", "status"], timeout=30, env=self._env())
        text = (cp.stdout or b"").decode("utf-8", "replace") + "\n" + (cp.stderr or b"").decode("utf-8", "replace")
        return parse_login_status(cp.returncode, text)

    def _login_argv(self, info: CliInfo) -> list[str]:
        return [info.path, "login"]  # no flags: Codex opens the browser for the ChatGPT OAuth flow

    def _logout_argv(self, info: CliInfo) -> list[str]:
        return [info.path, "logout"]

    def _install_default(self) -> list[str]:
        if sys.platform != "win32":  # needs Node.js/npm; installs into ~/.local/bin (no root needed), which find_codex searches
            return ["bash", "-lc", INSTALL_COMMAND]
        return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", INSTALL_COMMAND]

    def auth_event(self, a: AuthInfo) -> dict:
        return a.to_event(INSTALL_COMMAND, INSTALL_GUIDE_URL)


# ----------------------------------------------------------------------------------
# Run command line
# ----------------------------------------------------------------------------------
def build_codex_argv(
    info: CliInfo,
    *,
    server_name: str,
    mcp_url: str,
    workspace: Path,
    instructions: str,
    model: str = "",
    effort: str = "",
    resume_id: str | None = None,
) -> list[str]:
    """Headless run: `codex exec --json ... -` (prompt on stdin). All flags go BEFORE `resume` (documented for -C/--sandbox)."""
    q = json.dumps  # a JSON string is a valid TOML basic string
    shim = info.path.lower().endswith((".cmd", ".bat"))  # cmd.exe shims mangle quotes: keep the prompt text plain
    text = _cmd_safe(instructions) if shim else instructions
    argv = [info.path, "exec", "--json"]
    for flag in ("--skip-git-repo-check", "--ignore-user-config", "--ignore-rules"):
        if info.has(flag) or not info.flags:
            argv.append(flag)
    argv += ["--sandbox", "read-only", "--color", "never", "-C", str(workspace)]
    sv = f"mcp_servers.{server_name}"
    overrides = {
        "approval_policy": q("never"),
        f"{sv}.url": q(mcp_url),
        f"{sv}.bearer_token_env_var": q(TOKEN_ENV),
        f"{sv}.required": "true",
        f"{sv}.startup_timeout_sec": "60",
        f"{sv}.tool_timeout_sec": "3600",  # approvals/pauses can outlast the 60 s default
        f"{sv}.default_tools_approval_mode": q("approve"),
        "developer_instructions": q(text),
    }
    feats = getattr(info, "features", frozenset())
    for name in FEATURES_OFF:
        if name in ("shell_tool", "view_image") or name in feats:
            overrides[f"features.{name}"] = "false"
    if effort:
        overrides["model_reasoning_effort"] = q(effort)
    for k, v in overrides.items():
        argv += ["-c", f"{k}={v}"]
    if model:
        argv += ["--model", model]
    if resume_id:
        argv += ["resume", resume_id]
    argv.append("-")
    return argv


# ----------------------------------------------------------------------------------
# JSONL parsing  (documented: thread.started, turn.started, turn.completed, turn.failed, item.*, error)
# ----------------------------------------------------------------------------------
def parse_codex_line(line: str) -> list[dict]:
    """One stdout line of `codex exec --json` -> zero or more normalised events (same shape the runner uses for Claude)."""
    line = line.strip()
    if not line.startswith("{"):
        return []
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        return []
    t = obj.get("type") or ""
    out: list[dict] = []
    if t == "thread.started":
        out.append({"kind": "init", "session_id": obj.get("thread_id"), "mcp_servers": [], "model": None, "errors": []})
    elif t in ("item.started", "item.completed", "item.updated"):
        item = obj.get("item") or {}
        it = str(item.get("type") or "")
        done = t == "item.completed"
        if it == "agent_message" and done:
            text = str(item.get("text") or "").strip()
            if text:
                out.append({"kind": "assistant_text", "text": text})
        elif it in ("command_execution", "file_change"):
            # Must never happen (shell tool off, read-only sandbox). If it does, the run is stopped: it would bypass approvals/Privacy Guard.
            out.append({"kind": "forbidden", "what": it, "detail": str(item.get("command") or item.get("changes") or "")[:200]})
        elif it == "web_search":
            if done:
                out.append({"kind": "step"})
            if t == "item.started":
                out.append({"kind": "tool_use", "id": item.get("id"), "name": "WebSearch", "input": {"query": item.get("query") or ""}})
            elif done:
                out.append({"kind": "tool_result", "tool_use_id": item.get("id"), "is_error": False, "text": ""})
        elif it == "mcp_tool_call":
            status = str(item.get("status") or "")
            if done:
                out.append({"kind": "step"})  # every finished tool call means one more request to the model
            if done and status in ("failed", "error"):
                out.append({"kind": "mcp_failed", "server": item.get("server"), "tool": item.get("tool"), "error": json.dumps(item.get("error"))[:300] if item.get("error") else status})
        elif it == "error" and done:
            out.append({"kind": "warning", "text": str(item.get("message") or "")[:300]})
    elif t == "turn.completed":
        out.append({"kind": "result", "ok": True, "text": "", "session_id": None, "turns": None, "duration_ms": None, "subtype": "success", "usage": obj.get("usage")})
    elif t == "turn.failed":
        err = obj.get("error") or {}
        msg = err.get("message") if isinstance(err, dict) else str(err)
        out.append({"kind": "result", "ok": False, "text": str(msg or "The turn failed."), "session_id": None, "turns": None, "duration_ms": None, "subtype": "error"})
    elif t == "error":
        out.append({"kind": "warning", "text": str(obj.get("message") or "")[:300]})
    return out
