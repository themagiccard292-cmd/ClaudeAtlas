"""Regression tests for the findings of the v1.4 code audit (each test = one confirmed bug)."""
from __future__ import annotations

import asyncio
import os
import time

import pytest

from app import claude_cli
from app.input_control import ToolError, normalize_combo
from app.privacy import classify_window, is_login_window, powershell_blocked
from app.safety import ApprovalManager, KillSwitch, classify_powershell
from app.shell import build_argv, run_command
from app.uia import UiaService


# 1 (critical): the control-socket token must never reach Claude or its PowerShell
def test_ws_token_is_not_inherited_by_child_processes(monkeypatch):
    monkeypatch.setenv("CLAUDE_OS_AGENT_TOKEN", "super-secret-token-value")
    assert "CLAUDE_OS_AGENT_TOKEN" not in claude_cli.sanitized_env()
    res = run_command(build_argv("echo \"[$CLAUDE_OS_AGENT_TOKEN]\""), 10, None, KillSwitch())
    assert "super-secret" not in res.output and "[]" in res.output


def test_main_pops_the_token_from_the_environment():
    import inspect, app.main as m
    src = inspect.getsource(m.main)
    assert 'os.environ.pop("CLAUDE_OS_AGENT_TOKEN"' in src  # read once, then removed before any child is spawned


# 2/4 (high): the credential/secret filter must be case-insensitive and protect the app's own data
@pytest.mark.parametrize("cmd", [
    "get-credential", "CMDKEY /list", "gc 'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\LOGIN DATA'", "get-content ~\\.SSH\\ID_RSA",
    "MIMIKATZ", "gc x.KDBX", "Get-Content $env:APPDATA\\ClaudeOSAgent\\settings.json", "type '%APPDATA%\\Claude OS Agent\\runtime\\mcp.json'",
    "$env:CLAUDE_OS_AGENT_TOKEN", "[Environment]::GetEnvironmentVariable('CLAUDE_OS_AGENT_TOKEN')",
    "Set-Content -Path $env:APPDATA\\x.json -Value 1",
])
def test_secret_access_is_blocked_whatever_the_casing(cmd):
    assert powershell_blocked(cmd), cmd


@pytest.mark.parametrize("cmd", ["Write-Output \"loading...\"", "Get-ChildItem C:\\Users\\me\\Documents", "Start-Process calc", "Get-Process | Select -First 3"])
def test_ordinary_commands_still_work(cmd):
    assert powershell_blocked(cmd) is None


# 5: evasions are now risky; GUI route is covered by a terminal guard (e2e below)
@pytest.mark.parametrize("cmd,level", [
    ("Set-Content a.txt hi", "medium"), ("[IO.File]::WriteAllText('a','b')", "medium"), ("Clear-Content a.txt", "medium"), ("robocopy a b /mir", "medium"),
    ("iex $s", "high"), ("Invoke-Expression $payload", "high"), ("powershell -enc SQBFAFgA", "high"), ("[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($x))", "high"),
])
def test_command_evasions_need_approval(cmd, level):
    assert classify_powershell(cmd).level == level, cmd


# 14: Win+L under other key names
@pytest.mark.parametrize("combo", ["winleft+l", "lwin+L", "rwin+l", "super+l", "ctrlleft+altleft+delete"])
def test_lock_screen_combos_blocked_under_any_alias(combo):
    with pytest.raises(ToolError):
        normalize_combo(combo)


# 15: spoofed self-title
def test_a_web_page_cannot_hide_behind_our_window_title():
    assert classify_window("Claude OS Agent - Chase bank login", "chrome.exe") == "banking / payments"
    assert classify_window("Claude OS Agent", "Claude OS Agent.exe") is None
    assert is_login_window("Claude OS Agent - Sign in", "chrome.exe") is True


# 11: output survives a background child that keeps the pipe open
def test_partial_shell_output_is_kept_when_a_child_holds_the_pipe():
    t0 = time.time()
    res = run_command(build_argv("echo hello; (sleep 6 &); exit 0"), 10, None, KillSwitch())
    assert "hello" in res.output and time.time() - t0 < 5


# 8: a hung UI Automation call must not wedge every later call
@pytest.mark.asyncio
async def test_uia_recovers_after_a_hung_call(fake_uia):
    import threading
    svc = UiaService(fake_uia)
    gate = threading.Event()
    with pytest.raises(ToolError):
        await svc.run(lambda: gate.wait(5), timeout=0.2)  # hangs
    t0 = time.time()
    assert await svc.run(lambda: 42, timeout=2) == 42       # served by a fresh worker, not queued behind the hung one
    assert time.time() - t0 < 1.0
    gate.set()


def test_call_sync_resets_the_pool_after_a_timeout(fake_uia):
    import threading
    svc = UiaService(fake_uia)
    gate = threading.Event()
    with pytest.raises(Exception):
        svc.call_sync(lambda: gate.wait(5), timeout=0.2)
    assert svc.call_sync(lambda: 7, timeout=2) == 7
    gate.set()


# 7: spoken approvals
@pytest.mark.asyncio
async def test_spoken_yes_is_limited_to_push_to_talk_and_ordinary_requests():
    mgr = ApprovalManager(lambda *a, **k: None, KillSwitch())

    async def pending(kind, risk):
        task = asyncio.create_task(mgr.request(kind, "x", risk=risk))
        await asyncio.sleep(0.02)
        return task

    t = await pending("delete", "medium")
    assert mgr.resolve_by_voice("yes", allow_approve=False) is None      # ambient (hands-free) speech cannot approve
    assert mgr.resolve_by_voice("yes", allow_approve=True) is True and (await t).approved
    t = await pending("login", "high")
    assert mgr.resolve_by_voice("yes", allow_approve=True) is None       # sign-ins: never by voice
    assert mgr.resolve_by_voice("no", allow_approve=False) is False and not (await t).approved   # but a spoken NO always works
    t = await pending("delete", "medium")
    assert mgr.resolve_by_voice("yes please go ahead and delete everything now", allow_approve=True) is None  # must be a short answer
    mgr.cancel_all("done")
    await t


# 9: a message after Stop must not restart the run
@pytest.mark.asyncio
async def test_interrupt_after_stop_is_ignored(live_backend):
    from app.runner import Run
    runner = live_backend.svc.runner
    runner.run = Run(chat={"id": "c", "items": []})
    runner.run.user_stopped = True
    await runner.interrupt_with("carry on")
    assert runner.run.pending_interrupt is None
    runner.run = None


# 13: a locked chat file (antivirus) is retried, not fatal
def test_atomic_write_retries_a_briefly_locked_file(tmp_path, monkeypatch):
    from app import history
    real, calls = os.replace, {"n": 0}

    def flaky(src, dst):
        calls["n"] += 1
        if calls["n"] < 3:
            raise PermissionError("locked by antivirus")
        return real(src, dst)

    monkeypatch.setattr(history.os, "replace", flaky)
    history._atomic_write(tmp_path / "chat.json", "{}")
    assert (tmp_path / "chat.json").read_text() == "{}" and calls["n"] == 3


# 15: non-ASCII token is a clean 401, not a 500
def test_non_ascii_token_is_rejected_cleanly(live_backend):
    import urllib.error, urllib.parse, urllib.request
    url = f"http://127.0.0.1:{live_backend.port}/shots/abc/x.jpg?token=" + urllib.parse.quote("é")
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(url, timeout=5)
    assert e.value.code == 401


# ---- v2.1.1: "NoSuchProcess: process PID not found" after a run ended
def test_kill_tree_survives_the_process_exiting_mid_cleanup(monkeypatch):
    import psutil

    from app.procutil import kill_tree

    class Gone:  # the process existed when looked up, then exited before we could list its children
        def children(self, recursive=False):
            raise psutil.NoSuchProcess(57592)

    monkeypatch.setattr(psutil, "Process", lambda pid: Gone())
    kill_tree(57592)  # must not raise

    class HalfGone:
        def children(self, recursive=False):
            return []

        def kill(self):
            raise psutil.NoSuchProcess(57592)

    monkeypatch.setattr(psutil, "Process", lambda pid: HalfGone())
    monkeypatch.setattr(psutil, "wait_procs", lambda procs, timeout=None: (_ for _ in ()).throw(psutil.NoSuchProcess(57592)))
    kill_tree(57592)  # kill() and wait_procs() racing with the exit must not raise either


def test_kill_tree_on_an_already_finished_process_and_on_a_real_child():
    import subprocess
    import sys

    from app.procutil import kill_tree

    done = subprocess.Popen([sys.executable, "-c", "pass"])
    done.wait()
    kill_tree(done.pid)                       # long gone
    alive = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    kill_tree(alive.pid)
    assert alive.wait(timeout=10) is not None  # really killed
    kill_tree(alive.pid)                      # and killing it twice is fine


# ---- v3.0 bug hunt: a tool call arriving between a streamed message and its final text
async def test_tool_call_between_stream_and_final_text_does_not_duplicate_the_message(live_backend):
    from app.runner import Run

    lb = live_backend
    runner = lb.svc.runner
    chat = lb.svc.chats.create(provider="claude")
    run = Run(chat=chat, provider="claude")
    runner.run = run
    try:
        runner._handle(run, {"kind": "text_delta", "text": "I'll take "})
        runner._handle(run, {"kind": "text_delta", "text": "a look."})
        runner.begin("screenshot", {}, "Take screenshot", "screen")                 # the tool call overtakes the final "assistant" event
        runner._handle(run, {"kind": "assistant_text", "text": "I'll take a look."})  # ... which only now gets processed
        msgs = [i for i in chat["items"] if i["role"] == "assistant"]
        assert len(msgs) == 1 and msgs[0]["text"] == "I'll take a look." and msgs[0]["streaming"] is False   # one message, no stuck caret
        assert [i["role"] for i in chat["items"]] == ["assistant", "action"]
        runner._handle(run, {"kind": "text_delta", "text": "Next"})                  # the following message starts cleanly
        runner._handle(run, {"kind": "assistant_text", "text": "Next"})
        assert [i["text"] for i in chat["items"] if i["role"] == "assistant"] == ["I'll take a look.", "Next"]
        runner._handle(run, {"kind": "assistant_text", "text": "Codex style: no deltas at all"})   # ChatGPT sends only the final text
        assert chat["items"][-1]["text"] == "Codex style: no deltas at all" and len([i for i in chat["items"] if i["role"] == "assistant"]) == 3
    finally:
        runner.run = None


async def test_flush_waits_for_unread_cli_output_but_never_hangs(live_backend):
    import asyncio
    import time

    runner = live_backend.svc.runner
    runner._lines = None
    t = time.monotonic()
    await runner.flush_stream()                                   # nothing running: returns at once
    assert time.monotonic() - t < 0.05
    q: asyncio.Queue = asyncio.Queue()
    runner._lines = q
    q.put_nowait("a line the runner has not processed yet")

    async def consumer():
        await asyncio.sleep(0.06)
        await q.get()

    task = asyncio.create_task(consumer())
    t = time.monotonic()
    await runner.flush_stream()
    assert q.empty() and time.monotonic() - t >= 0.05             # it really waited for the line to be consumed
    await task
    q.put_nowait("a line nobody will ever read")
    t = time.monotonic()
    await runner.flush_stream(timeout=0.1)                        # a stuck reader cannot hang a tool call
    assert 0.09 <= time.monotonic() - t < 0.5
    runner._lines = None
