"""ChatGPT provider (OpenAI Codex CLI, ChatGPT sign-in): argv, parsing, auth gating, safety parity, sessions."""
from __future__ import annotations

import sys
import json
from pathlib import Path

import pytest

from app.claude_cli import CliInfo
from app.codex_cli import FEATURES_OFF, TOKEN_ENV, build_codex_argv, parse_codex_line, parse_login_status
from test_e2e import client, items  # noqa: F401  (client fixture)


def gscript(monkeypatch, steps, auth_text=None, auth_rc=None):
    monkeypatch.setenv("FAKE_CODEX_SCRIPT", json.dumps(steps))
    if auth_text is not None:
        monkeypatch.setenv("FAKE_CODEX_AUTH_TEXT", auth_text)
    if auth_rc is not None:
        monkeypatch.setenv("FAKE_CODEX_AUTH_RC", str(auth_rc))


async def settled(ws):
    """Wait for the status check the client triggers on connect, so it cannot finish later and cache a stale answer."""
    await ws.wait(lambda e: e["type"] == "codex.status")


def codex_log(lb):
    p = lb.tmp / "codex-calls.jsonl"
    return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


def info(features=("shell_tool", "view_image", "multi_agent", "memories", "hooks", "apps")):
    i = CliInfo(path="/bin/codex", version="9", flags=frozenset({"--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules"}))
    i.features = frozenset(features)  # type: ignore[attr-defined]
    return i


# --------------------------------------------------------------------------- unit: auth parsing (fails closed)
@pytest.mark.parametrize(
    "rc,text,ok,method",
    [
        (0, "Logged in using ChatGPT", True, "chatgpt"),
        (0, "Logged in using ChatGPT Plus", True, "chatgpt"),
        (0, "Logged in using an API key - sk-proj-***", False, "apikey"),
        (0, "Logged in", False, "unknown"),          # unrecognised wording: refuse rather than guess
        (1, "Not logged in", False, ""),
    ],
)
def test_login_status_parsing_fails_closed(rc, text, ok, method):
    a = parse_login_status(rc, text)
    assert a.subscription_ok is ok and a.method == method
    if rc == 0 and not ok:
        assert a.message


# --------------------------------------------------------------------------- unit: argv
def test_argv_is_locked_down_and_keeps_the_token_off_the_command_line():
    argv = build_codex_argv(info(), server_name="osagent", mcp_url="http://127.0.0.1:5555/mcp", workspace=Path("/w"), instructions='Be careful. "Quote" it.\nLine 2', model="gpt-x", effort="low")
    j = " ".join(argv)
    assert argv[:3] == ["/bin/codex", "exec", "--json"] and argv[-1] == "-"
    for flag in ("--skip-git-repo-check", "--ignore-user-config", "--ignore-rules"):
        assert flag in argv
    assert argv[argv.index("--sandbox") + 1] == "read-only"
    assert "--trust" not in argv and "--ephemeral" not in argv and "--yolo" not in j and "danger" not in j
    cfg = {a.split("=", 1)[0]: a.split("=", 1)[1] for i, a in enumerate(argv) if i and argv[i - 1] == "-c"}
    assert cfg["approval_policy"] == '"never"'
    assert cfg["mcp_servers.osagent.url"] == '"http://127.0.0.1:5555/mcp"'
    assert cfg["mcp_servers.osagent.bearer_token_env_var"] == json.dumps(TOKEN_ENV)
    assert cfg["mcp_servers.osagent.required"] == "true" and cfg["mcp_servers.osagent.tool_timeout_sec"] == "3600"
    assert cfg["mcp_servers.osagent.default_tools_approval_mode"] == '"approve"'
    assert json.loads(cfg["developer_instructions"]) == 'Be careful. "Quote" it.\nLine 2'   # valid TOML string, newlines + quotes intact
    for f in FEATURES_OFF:
        assert cfg[f"features.{f}"] == "false"
    assert cfg["model_reasoning_effort"] == '"low"' and argv[argv.index("--model") + 1] == "gpt-x"
    assert "Bearer" not in j and "m" * 32 not in j


def test_unknown_features_are_not_passed_but_the_shell_is_always_switched_off():
    argv = build_codex_argv(info(features=()), server_name="osagent", mcp_url="u", workspace=Path("/w"), instructions="x")
    cfg = {a.split("=", 1)[0] for i, a in enumerate(argv) if i and argv[i - 1] == "-c"}
    assert "features.shell_tool" in cfg and "features.view_image" in cfg and "features.memories" not in cfg


def test_resume_comes_after_all_flags():
    argv = build_codex_argv(info(), server_name="osagent", mcp_url="u", workspace=Path("/w"), instructions="x", resume_id="thr-1")
    assert argv[-3:] == ["resume", "thr-1", "-"] and argv.index("--sandbox") < argv.index("resume") and argv.index("--json") < argv.index("resume")


# --------------------------------------------------------------------------- unit: parsing the documented JSONL
def test_parse_documented_events():
    p = lambda o: parse_codex_line(json.dumps(o))  # noqa: E731
    assert p({"type": "thread.started", "thread_id": "abc"}) == [{"kind": "init", "session_id": "abc", "mcp_servers": [], "model": None, "errors": []}]
    assert p({"type": "item.completed", "item": {"id": "i", "type": "agent_message", "text": " Hi there "}}) == [{"kind": "assistant_text", "text": "Hi there"}]
    assert p({"type": "item.started", "item": {"id": "i", "type": "agent_message"}}) == []
    assert p({"type": "item.started", "item": {"id": "x", "type": "command_execution", "command": "bash -lc ls"}})[0]["kind"] == "forbidden"
    assert p({"type": "item.completed", "item": {"id": "x", "type": "file_change", "changes": []}})[0]["kind"] == "forbidden"
    assert p({"type": "item.started", "item": {"id": "w", "type": "web_search", "query": "cats"}})[0] == {"kind": "tool_use", "id": "w", "name": "WebSearch", "input": {"query": "cats"}}
    assert "mcp_failed" in [e["kind"] for e in p({"type": "item.completed", "item": {"id": "m", "type": "mcp_tool_call", "server": "osagent", "tool": "click", "status": "failed", "error": {"message": "x"}}})]
    assert p({"type": "item.completed", "item": {"id": "m", "type": "mcp_tool_call", "status": "completed"}}) == [{"kind": "step"}]   # counted for the context estimate
    assert p({"type": "turn.completed", "usage": {"input_tokens": 1}})[0]["ok"] is True
    f = p({"type": "turn.failed", "error": {"message": "You've hit your usage limit"}})[0]
    assert f["kind"] == "result" and f["ok"] is False and "usage limit" in f["text"]
    assert p({"type": "error", "message": "Reconnecting 1/5"})[0] == {"kind": "warning", "text": "Reconnecting 1/5"}   # transient: not terminal
    assert parse_codex_line("not json") == [] and parse_codex_line("") == [] and p({"type": "turn.started"}) == []
    assert p({"type": "item.completed", "item": {"type": "reasoning", "text": "thinking"}}) == []


# --------------------------------------------------------------------------- e2e through the real backend
async def test_codex_status_event_and_fail_closed(client, monkeypatch):  # noqa: F811
    ws, lb = client
    await settled(ws)
    n = len(ws.events)
    await ws.send(type="auth.status", which="chatgpt", force=True)
    st = await ws.wait(lambda e: e["type"] == "codex.status", start=n)
    assert st["subscription_ok"] is True and st["method"] == "chatgpt" and st["cli_found"] is True and "version" in st
    assert ("chatgpt.com/codex/install.ps1" if sys.platform == "win32" else "@openai/codex") in st["install_command"] and "email" in st

    gscript(monkeypatch, [], auth_text="Logged in using an API key")
    lb.svc.codex.invalidate()
    n = len(ws.events)
    await ws.send(type="auth.status", which="chatgpt", force=True)
    st = await ws.wait(lambda e: e["type"] == "codex.status" and e["subscription_ok"] is False, start=n)
    assert "API key" in st["message"]


async def test_chatgpt_run_end_to_end_with_safety_parity(client, monkeypatch):  # noqa: F811
    ws, lb = client
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-should-never-reach-codex")
    monkeypatch.setenv("CODEX_API_KEY", "sk-test-2")
    gscript(monkeypatch, [{"say": "Taking a screenshot."}, {"tool": "screenshot"}, {"say": "Notepad is in front."}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="what app is open?")
    opened = await ws.wait(lambda e: e["type"] == "chat.opened")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "done"
    texts = [i["text"] for i in items(ws, "assistant")]
    assert texts == ["Taking a screenshot.", "Notepad is in front."]
    acts = items(ws, "action")
    assert len(acts) == 1 and acts[0]["tool"] == "screenshot" and acts[0]["status"] == "done" and acts[0].get("shot")   # the app's own tool reported it
    call = codex_log(lb)[0]
    assert call["prompt"] == "what app is open?"
    assert call["has_openai_key"] is False                                      # API-billing variables are stripped
    assert call["token_env_set"] is True and call["token_in_argv"] is False    # token only via the child's environment
    assert call["overrides"]["features.shell_tool"] is False and call["overrides"]["approval_policy"] == "never"
    assert call["argv"][call["argv"].index("--sandbox") + 1] == "read-only" and call["cwd"] == str(lb.svc.paths.workspace)
    assert call["overrides"]["mcp_servers.osagent.required"] is True
    assert "DZA Vector" in call["overrides"]["developer_instructions"] and "osagent" in call["overrides"]["developer_instructions"]
    chat = lb.svc.chats.get(opened["chat"]["id"])
    assert chat["provider"] == "chatgpt" and (chat.get("sessions") or {}).get("chatgpt", "").startswith("thr-") and not chat.get("session_id")
    assert [c for c in lb.svc.chats.list() if c["id"] == chat["id"]][0]["provider"] == "chatgpt"
    states = [e for e in ws.events if e["type"] == "state" and e["state"] == "running"]
    assert states and states[0]["provider"] == "chatgpt"                         # the UI can tint the HUD / glow blue
    tl = (lb.tmp / "codex-tool-calls.jsonl").read_text().splitlines()
    assert json.loads(tl[0])["images"] == 1                                      # the MCP result carried the screenshot image


async def test_chatgpt_follow_up_resumes_its_own_session(client, monkeypatch):  # noqa: F811
    ws, lb = client
    gscript(monkeypatch, [{"say": "one"}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="first")
    cid = (await ws.wait(lambda e: e["type"] == "chat.opened"))["chat"]["id"]
    await ws.wait(lambda e: e["type"] == "run.finished")
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=cid, text="second")
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    calls = codex_log(lb)
    assert len(calls) == 2 and calls[0]["resume"] is None and calls[1]["resume"] == lb.svc.chats.get(cid)["sessions"]["chatgpt"]
    assert calls[1]["prompt"] == "second"


async def test_switching_provider_mid_chat_uses_history_not_foreign_sessions(client, monkeypatch):  # noqa: F811
    from test_e2e import cli_log, script
    ws, lb = client
    script(monkeypatch, [{"say": "Claude here"}])
    await ws.send(type="chat.send", chat_id=None, provider="claude", text="hello from claude")
    cid = (await ws.wait(lambda e: e["type"] == "chat.opened"))["chat"]["id"]
    await ws.wait(lambda e: e["type"] == "run.finished")
    gscript(monkeypatch, [{"say": "ChatGPT here"}])
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=cid, provider="chatgpt", text="now you, ChatGPT")
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    g = codex_log(lb)[0]
    assert g["resume"] is None                                                   # a Claude session id is never handed to Codex
    assert "hello from claude" in g["prompt"] and "Claude here" in g["prompt"] and "now you, ChatGPT" in g["prompt"]
    chat = lb.svc.chats.get(cid)
    assert chat["provider"] == "chatgpt" and chat["session_id"] and chat["sessions"]["chatgpt"]
    script(monkeypatch, [{"say": "back"}])
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=cid, provider="claude", text="back to claude")
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert cli_log(lb)[-1]["resume"] == chat["session_id"]                       # Claude resumes ITS session


async def test_builtin_shell_use_is_stopped(client, monkeypatch):  # noqa: F811
    ws, lb = client
    gscript(monkeypatch, [{"say": "ok"}, {"shell": "type C:\\secrets.txt"}, {"sleep": 5}, {"say": "should never appear"}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="do it")
    fin = await ws.wait(lambda e: e["type"] == "run.finished", timeout=20)
    assert fin["status"] == "error"
    notes = " ".join(i["text"] for i in items(ws, "system"))
    assert "built-in" in notes and "guarded tools" in notes
    assert "should never appear" not in [i["text"] for i in items(ws, "assistant")]


@pytest.mark.parametrize("text,rc,expect", [("Logged in using an API key", 0, "API key"), ("Not logged in", 1, "Not signed in"), ("Logged in", 0, "Could not confirm")])
async def test_unsafe_or_missing_sign_in_never_spawns_codex(client, monkeypatch, text, rc, expect):  # noqa: F811
    ws, lb = client
    await settled(ws)
    gscript(monkeypatch, [{"say": "x"}], auth_text=text, auth_rc=rc)
    lb.svc.codex.invalidate()
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="go")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "error" and codex_log(lb) == []
    assert expect in " ".join(i["text"] for i in items(ws, "system"))


async def test_failed_resume_retries_once_with_history(client, monkeypatch):  # noqa: F811
    ws, lb = client
    gscript(monkeypatch, [{"say": "first answer"}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="first")
    cid = (await ws.wait(lambda e: e["type"] == "chat.opened"))["chat"]["id"]
    await ws.wait(lambda e: e["type"] == "run.finished")
    monkeypatch.setenv("FAKE_CODEX_RESUME_FAILS", "1")
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=cid, text="second")
    fin = await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert fin["status"] == "done"
    last = codex_log(lb)[-1]
    assert last["resume"] is None and "first answer" in last["prompt"] and "second" in last["prompt"]


async def test_usage_limit_is_explained(client, monkeypatch):  # noqa: F811
    ws, lb = client
    gscript(monkeypatch, [{"fail": "You've reached your usage limit. Try again later."}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="go")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "error"
    assert "ChatGPT plan's usage limit" in " ".join(i["text"] for i in items(ws, "system"))


async def test_chatgpt_sign_in_flow_over_websocket(client):  # noqa: F811
    ws, lb = client
    n = len(ws.events)
    await ws.send(type="auth.login", which="chatgpt")
    started = await ws.wait(lambda e: e["type"] == "auth.login.started", start=n)
    assert started["started"] is True and started["which"] == "chatgpt"
    url = await ws.wait(lambda e: e["type"] == "auth.login.url", start=n)
    assert url["url"].startswith("https://auth.openai.com/") and url["which"] == "chatgpt"
    done = await ws.wait(lambda e: e["type"] == "auth.login.done", start=n)
    assert done["ok"] is True and done["which"] == "chatgpt"
    await ws.wait(lambda e: e["type"] == "codex.status", start=n)


def test_provider_settings_validation(tmp_path):
    from app.config import SettingsStore

    st = SettingsStore(tmp_path / "s.json")
    st.update({"provider": "chatgpt", "chatgpt_model": "gpt-5.1-codex", "chatgpt_effort": "high"})
    assert st.value.provider == "chatgpt" and st.value.chatgpt_effort == "high"
    for bad in ({"provider": "gemini"}, {"chatgpt_model": "x; rm -rf /"}, {"chatgpt_model": 'a"b'}, {"chatgpt_effort": "ludicrous"}):
        with pytest.raises(Exception):
            st.update(bad)
    assert st.value.chatgpt_model == "gpt-5.1-codex"


async def test_diagnostics_includes_chatgpt_without_private_data(client):  # noqa: F811
    ws, lb = client
    await ws.send(type="diagnostics.get")
    text = (await ws.wait(lambda e: e["type"] == "diagnostics"))["text"]
    assert "ChatGPT Codex: found=True" in text and "subscription_ok=True" in text


# ---- v2.1: model lineup
async def test_chosen_model_is_passed_and_unavailable_models_are_explained(client, monkeypatch):  # noqa: F811
    ws, lb = client
    lb.svc.settings.update({"chatgpt_model": "gpt-6.2-sol"})
    gscript(monkeypatch, [{"say": "ok"}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="hi")
    await ws.wait(lambda e: e["type"] == "run.finished")
    argv = codex_log(lb)[-1]["argv"]
    assert argv[argv.index("--model") + 1] == "gpt-6.2-sol"
    lb.svc.settings.update({"chatgpt_model": "gpt-6-astra"})
    n = len(ws.events)
    gscript(monkeypatch, [{"fail": "The model `gpt-6-astra` does not exist or you do not have access to it."}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="try astra")
    fin = await ws.wait(lambda e: e["type"] == "run.finished" and e["status"] == "error", start=n, timeout=20)
    assert fin
    notes = " ".join(i["text"] for i in items(ws, "system"))
    assert "gpt-6-astra" in notes and "model menu" in notes and "Default" in notes


async def test_chatgpt_hears_words_spoken_while_it_works(client, monkeypatch):  # noqa: F811
    from test_e2e import Talk, live_on

    ws, lb = client
    await live_on(ws)
    log = lb.tmp / "live-tools.jsonl"
    monkeypatch.setenv("FAKE_CODEX_TOOLLOG", str(log))
    for n, uid in enumerate(("one", "two")):
        gscript(monkeypatch, [{"sleep": 0.8}, {"tool": "screenshot"}, {"say": "ok"}])
        t = Talk(ws, lb, monkeypatch, uid)
        t.extra = {"provider": "chatgpt", "chat_id": ws.of("chat.opened")[-1]["chat"]["id"] if n else None}
        start = len(ws.events)
        await t.so_far("open notepad", pause=True)
        await t.end("Open Notepad and type hello.")
        assert (await ws.wait(lambda e: e["type"] == "run.finished", start=start))["status"] == "done"
        text = json.loads(log.read_text().splitlines()[-1])["text"]
        assert text.startswith(f"[Live voice {lb.svc.runner.live_code}]") and "and type hello." in text
    assert codex_log(lb)[-1]["resume"] and lb.svc.runner.live_code in codex_log(lb)[-1]["prompt"]  # also explained to a resumed session
