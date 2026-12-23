"""End-to-end: real HTTP/WebSocket server + fake `claude` CLI that calls the real MCP endpoint."""
from __future__ import annotations

import sys
import asyncio
import json
import time
import urllib.error
import urllib.request

import psutil
import pytest
import websockets
from websockets.asyncio.client import connect

from app.osagent_tools import TOOL_SPECS, allowed_tool_names


class Ws:
    def __init__(self, ws):
        self.ws = ws
        self.events: list[dict] = []
        self._task = asyncio.create_task(self._pump())

    async def _pump(self):
        try:
            async for raw in self.ws:
                self.events.append(json.loads(raw))
        except websockets.ConnectionClosed:
            pass

    async def send(self, **msg):
        await self.ws.send(json.dumps(msg))

    async def wait(self, pred, timeout=15.0, start=0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            for i, e in enumerate(self.events[start:], start):
                if pred(e):
                    return e
            await asyncio.sleep(0.02)
        raise AssertionError(f"timed out; last events: {[ (e['type'], e.get('state') or e.get('status')) for e in self.events[-12:]]}")

    def of(self, type_):
        return [e for e in self.events if e["type"] == type_]

    async def close(self):
        self._task.cancel()
        await self.ws.close()


@pytest.fixture
async def client(live_backend):
    ws = Ws(await connect(live_backend.url, origin=None))
    await ws.send(type="hello")
    await ws.wait(lambda e: e["type"] == "auth.status")
    yield ws, live_backend
    await ws.close()


def items(ws: Ws, role=None):
    """Final state of every transcript item (item + item.update patches applied in order)."""
    out: dict[str, dict] = {}
    order: list[str] = []
    for e in ws.events:
        if e["type"] == "item":
            out[e["item"]["id"]] = dict(e["item"])
            order.append(e["item"]["id"])
        elif e["type"] == "item.update" and e["id"] in out:
            out[e["id"]].update(e["patch"])
    res = [out[i] for i in order]
    return [i for i in res if role is None or i["role"] == role]


def script(monkeypatch, steps, auth=None):
    monkeypatch.setenv("FAKE_CLAUDE_SCRIPT", json.dumps(steps))
    if auth is not None:
        monkeypatch.setenv("FAKE_CLAUDE_AUTH", json.dumps(auth))


def tool_log(lb):
    p = lb.tmp / "tool-calls.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines()] if p.exists() else []


def cli_log(lb):
    p = lb.tmp / "claude-calls.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines()] if p.exists() else []


def mcp(lb, body, token="m" * 32, headers=None):
    h = {"Content-Type": "application/json", "Authorization": f"Bearer {token}", **(headers or {})}
    req = urllib.request.Request(f"http://127.0.0.1:{lb.port}/mcp", data=json.dumps(body).encode(), headers=h, method="POST")
    return urllib.request.urlopen(req, timeout=10)


# --------------------------------------------------------------------------- connection / security
async def test_websocket_rejects_bad_token_and_foreign_origin(live_backend):
    for url, origin in [(f"ws://127.0.0.1:{live_backend.port}/ws?token=wrong", None), (live_backend.url, "https://evil.example")]:
        try:
            async with connect(url, origin=origin) as ws:
                await ws.send(json.dumps({"type": "hello"}))
                await asyncio.wait_for(ws.recv(), 2)
            pytest.fail("connection should have been refused")
        except (websockets.ConnectionClosed, websockets.InvalidStatus, asyncio.TimeoutError):
            pass


async def test_hello_reports_subscription_login(client):
    ws, lb = client
    ready = ws.of("ready")[0]
    assert ready["screen"]["width"] == 1920 and ready["screen"]["shot_width"] == 1280 and ready["uia"] is True
    auth = ws.of("auth.status")[-1]
    assert auth["subscription_ok"] and auth["plan"] == "Pro" and auth["email"] == "me@example.com" and auth["cli_found"]
    assert ws.of("settings")[0]["settings"]["approval_mode"] == "smart"


async def test_mcp_endpoint_security_and_protocol(live_backend):
    lb = live_backend
    for kwargs in [dict(token="wrong"), dict(headers={"Origin": "https://evil.example"})]:
        with pytest.raises(urllib.error.HTTPError) as e:
            mcp(lb, {"jsonrpc": "2.0", "id": 1, "method": "ping"}, **kwargs)
        assert e.value.code == 401
    init = json.loads(mcp(lb, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}).read())
    assert init["result"]["protocolVersion"] == "2025-06-18" and init["result"]["serverInfo"]["name"] == "osagent"
    assert mcp(lb, {"jsonrpc": "2.0", "method": "notifications/initialized"}).status == 202
    tools = json.loads(mcp(lb, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}).read())["result"]["tools"]
    assert {t["name"] for t in tools} >= {"screenshot", "click", "powershell", "request_approval", "ui_snapshot"}
    assert all(t["inputSchema"]["type"] == "object" for t in tools)
    unknown = json.loads(mcp(lb, {"jsonrpc": "2.0", "id": 3, "method": "nope"}).read())
    assert unknown["error"]["code"] == -32601
    # tool calls are refused outside an agent run
    res = json.loads(mcp(lb, {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "screenshot", "arguments": {}}}).read())["result"]
    assert res["isError"] and "No agent run is active" in res["content"][0]["text"]
    assert lb.drv.calls == []  # and nothing touched the (fake) desktop
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{lb.port}/mcp", headers={"Authorization": "Bearer " + "m" * 32}), timeout=5)
    assert e.value.code == 405


def test_allowed_tool_names_cover_every_tool():
    assert set(allowed_tool_names()) == {f"mcp__osagent__{t['name']}" for t in TOOL_SPECS}


# --------------------------------------------------------------------------- happy path
async def test_full_run_screenshot_click_powershell(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [
        {"say": "I'll take a look."},
        {"tool": "screenshot"},
        {"tool": "click", "args": {"x": 640, "y": 360}},          # model centre -> physical (960, 540)
        {"tool": "type_text", "args": {"text": "héllo"}},
        {"tool": "press_keys", "args": {"keys": "ctrl+s"}},
        {"tool": "ui_snapshot"},
        {"tool": "powershell", "args": {"command": "echo from-shell"}},
        {"say": "All done."},
    ])
    await ws.send(type="chat.send", text="do the thing")
    fin = await ws.wait(lambda e: e["type"] == "run.finished", 30)
    assert fin["status"] == "done"

    # OS side effects, with coordinate mapping from screenshot space to physical pixels
    assert ("click", 960, 540, "left", 1) in lb.drv.calls
    assert "".join(c[1] for c in lb.drv.of("type")) == "héllo"
    assert [c[1] for c in lb.drv.of("key_down")][-2:] == ["ctrl", "s"]

    # what Claude received back: text + a screenshot image after state-changing actions
    tl = tool_log(lb)
    assert [t["tool"] for t in tl] == ["screenshot", "click", "type_text", "press_keys", "ui_snapshot", "powershell"]
    assert tl[0]["images"] == 1 and tl[1]["images"] == 1 and "Screenshot 1280x720" in tl[1]["text"]
    assert tl[4]["images"] == 0 and "[1] Button" in tl[4]["text"]
    assert "from-shell" in tl[5]["text"] and "[exit code 0]" in tl[5]["text"]

    # transcript shown in the UI
    tr = items(ws)
    assert [i["role"] for i in tr][:2] == ["user", "assistant"] and tr[1]["text"] == "I'll take a look."
    actions = [i for i in tr if i["role"] == "action"]
    assert [a["summary"] for a in actions][:3] == ["Take screenshot", "Click (640, 360)", 'Type "héllo"']
    assert all(a["status"] == "done" for a in actions)
    assert actions[1]["coord"] == [640, 360] and actions[1]["shot_size"] == [1280, 720] and actions[1]["shot"]
    assert "from-shell" in actions[-1]["detail"]
    assert tr[-1]["role"] == "assistant" and tr[-1]["text"] == "All done."
    assert tr[1].get("streaming") is False

    # persisted + resumable session, screenshot thumbnails served with the token only
    chat_id = ws.of("chat.opened")[0]["chat"]["id"]
    saved = lb.svc.chats.get(chat_id)
    assert saved["session_id"].startswith("sess-") and saved["title"] == "do the thing"
    url = f"http://127.0.0.1:{lb.port}/shots/{actions[1]['shot']}"
    assert urllib.request.urlopen(url + f"?token={lb.ws_token}", timeout=5).headers["Content-Type"] == "image/jpeg"
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(url, timeout=5)
    assert e.value.code == 401
    assert lb.svc.runner.state == "idle" and not lb.svc.tools.active


async def test_follow_up_message_resumes_the_same_claude_session(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "ok"}])
    await ws.send(type="chat.send", text="first")
    await ws.wait(lambda e: e["type"] == "run.finished")
    chat_id = ws.of("chat.opened")[0]["chat"]["id"]
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=chat_id, text="second")
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    calls = cli_log(lb)
    assert calls[0]["resume"] is None and calls[1]["resume"] == lb.svc.chats.get(chat_id)["session_id"]
    assert "--resume" in calls[1]["argv"] and calls[1]["prompt"] == "second"


async def test_cli_invocation_is_subscription_safe(client, monkeypatch):
    ws, lb = client
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-should-never-reach-the-cli")
    script(monkeypatch, [{"say": "hi"}])
    await ws.send(type="chat.send", text="hello")
    await ws.wait(lambda e: e["type"] == "run.finished")
    call = cli_log(lb)[0]
    assert call["has_api_key"] is False  # stripped from the child's environment
    a = call["argv"]
    assert "-p" in a and a[a.index("--output-format") + 1] == "stream-json" and "--strict-mcp-config" in a
    assert not any("sk-ant" in x for x in a)
    allowed = a[a.index("--allowedTools") + 1].split(",")
    assert "mcp__osagent__click" in allowed and "WebSearch" in allowed and "Bash" not in allowed
    assert a[a.index("--tools") + 1] == "WebSearch,WebFetch" and a[a.index("--permission-mode") + 1] == "dontAsk"
    assert call["cwd"].endswith("workspace")
    cfg_path = lb.tmp / "data" / "runtime" / "mcp.json"
    cfg = json.loads(cfg_path.read_text())["mcpServers"]["osagent"]
    assert cfg["type"] == "http" and cfg["url"] == f"http://127.0.0.1:{lb.port}/mcp" and cfg["headers"]["Authorization"] == "Bearer " + "m" * 32
    assert oct(cfg_path.stat().st_mode & 0o777) == "0o600"  # private to the current user
    assert not any("m" * 32 in x for x in a)  # and never on the command line (visible in process lists)


# --------------------------------------------------------------------------- not signed in
async def test_run_is_refused_when_not_signed_in_with_a_subscription(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "should not run"}], auth={"loggedIn": True, "authMethod": "api_key", "apiProvider": "firstParty"})
    lb.svc.cli.invalidate()
    await ws.send(type="chat.send", text="hi")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "error"
    notes = items(ws, "system")
    assert notes and "Pro" in notes[0]["text"] and notes[0]["level"] == "error"
    assert cli_log(lb) == []  # the CLI was never launched for a run
    assert ws.of("auth.status")[-1]["subscription_ok"] is False


async def test_login_flow_relays_url_and_refreshes_status(client, monkeypatch):
    ws, lb = client
    n = len(ws.events)
    await ws.send(type="auth.login")
    url = await ws.wait(lambda e: e["type"] == "auth.login.url", start=n)
    assert url["url"].startswith("https://claude.ai/oauth/authorize")
    done = await ws.wait(lambda e: e["type"] == "auth.login.done", start=n)
    assert done["ok"] is True
    await ws.wait(lambda e: e["type"] == "auth.status" and e is not None, start=n)


async def test_missing_cli_explains_how_to_install(live_backend):
    lb = live_backend
    lb.svc.settings.update({"claude_path": "/nonexistent/claude"})
    ws = Ws(await connect(lb.url, origin=None))
    await ws.send(type="hello")
    st = await ws.wait(lambda e: e["type"] == "auth.status")
    assert st["cli_found"] is False and ("claude.ai/install.ps1" if sys.platform == "win32" else "claude.ai/install.sh") in st["install_command"]
    await ws.close()


# --------------------------------------------------------------------------- approvals
async def test_request_approval_approved_and_denied(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"tool": "request_approval", "args": {"action": "Delete the old reports", "category": "delete"}}, {"say": "finished"}])
    await ws.send(type="chat.send", text="clean up")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "delete" and "Delete the old reports" in req["summary"]
    await ws.send(type="approval.respond", id=req["id"], approved=True)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert tool_log(lb)[-1]["text"].startswith("APPROVED")

    (lb.tmp / "tool-calls.jsonl").unlink()
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=ws.of("chat.opened")[0]["chat"]["id"], text="again")
    req = await ws.wait(lambda e: e["type"] == "approval.request", start=n)
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert tool_log(lb)[-1]["text"].startswith("DENIED")


async def test_risky_powershell_needs_approval_and_denial_prevents_execution(client, monkeypatch, tmp_path):
    ws, lb = client
    victim = tmp_path / "precious.txt"
    victim.write_text("keep me")
    script(monkeypatch, [{"tool": "powershell", "args": {"command": f"rm -f {victim}"}}, {"say": "tried"}])
    await ws.send(type="chat.send", text="delete my file")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "powershell" and "deletes files" in req["details"] and str(victim) in req["details"]
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert victim.exists()  # NOT deleted
    assert "DENIED" in tool_log(lb)[-1]["text"] and tool_log(lb)[-1]["is_error"]

    # approved -> runs
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=ws.of("chat.opened")[0]["chat"]["id"], text="yes really")
    req = await ws.wait(lambda e: e["type"] == "approval.request", start=n)
    await ws.send(type="approval.respond", id=req["id"], approved=True)
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert not victim.exists()


async def test_smart_mode_guards_destructive_gui_clicks(client, monkeypatch):
    ws, lb = client
    # fake UIA: a "Delete" button sits at physical (200..280, 100..130) -> model coords scaled by 2/3
    script(monkeypatch, [{"tool": "click", "args": {"x": 160, "y": 77}}, {"say": "x"}])
    await ws.send(type="chat.send", text="click it")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "gui" and "Delete" in req["summary"]
    assert lb.drv.of("click") == []  # nothing clicked yet
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert lb.drv.of("click") == [] and "DENIED" in tool_log(lb)[-1]["text"]


async def test_never_mode_skips_prompts(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"approval_mode": "never"})
    script(monkeypatch, [{"tool": "request_approval", "args": {"action": "x"}}])
    await ws.send(type="chat.send", text="go")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert ws.of("approval.request") == [] and "APPROVED" in tool_log(lb)[-1]["text"]


# --------------------------------------------------------------------------- stop / kill / interrupt
def fake_claude_processes():
    out = []
    for p in psutil.process_iter(["cmdline"]):
        try:
            if any("fake_claude.py" in (c or "") for c in (p.info["cmdline"] or [])):
                out.append(p)
        except psutil.Error:
            pass
    return out


async def test_stop_button_kills_the_cli_and_halts_input(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "working"}, {"sleep": 60}])
    await ws.send(type="chat.send", text="long task")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running")
    await ws.wait(lambda e: e["type"] == "item" and e["item"]["role"] == "assistant")
    assert fake_claude_processes()
    t0 = time.time()
    await ws.send(type="agent.stop")
    kill = await ws.wait(lambda e: e["type"] == "kill")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "stopped" and time.time() - t0 < 6 and "Stopped by you" in kill["reason"]
    await asyncio.sleep(0.3)
    assert not fake_claude_processes()
    assert any("Stopped" in i["text"] for i in items(ws, "system"))
    assert lb.svc.runner.state == "idle" and not lb.svc.kill.halted  # re-armed for the next run


async def test_hotkey_kill_switch_stops_run(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "working"}, {"sleep": 60}])
    await ws.send(type="chat.send", text="long task")
    await ws.wait(lambda e: e["type"] == "item" and e["item"]["role"] == "assistant")
    lb.svc.kill.trigger("Esc Esc")  # what the global hotkey thread does
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "stopped" and ws.of("kill")[0]["reason"] == "Esc Esc"


async def test_voice_or_typed_interruption_resumes_session_with_new_instruction(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "starting", "when": "fresh"}, {"sleep": 60, "when": "fresh"}, {"say": "switching plans", "when": "resumed"}])
    await ws.send(type="chat.send", text="open notepad")
    await ws.wait(lambda e: e["type"] == "item" and e["item"]["role"] == "assistant")
    await ws.send(type="voice.speech_start")  # user starts talking: execution pauses immediately
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "paused")
    n = len(ws.events)
    chat_id = ws.of("chat.opened")[0]["chat"]["id"]
    await ws.send(type="chat.send", chat_id=chat_id, text="actually open the calculator")  # typed steering in the same chat
    fin = await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert fin["status"] == "done"
    calls = cli_log(lb)
    assert len(calls) == 2
    assert calls[1]["resume"] and calls[1]["resume"] == calls[0].get("resume") or calls[1]["resume"].startswith("sess-")
    assert "actually open the calculator" in calls[1]["prompt"] and "interrupted" in calls[1]["prompt"].lower()
    tr = items(ws)
    assert [i["text"] for i in tr if i["role"] == "user"] == ["open notepad", "actually open the calculator"]
    assert tr[-1]["text"] == "switching plans"
    assert not fake_claude_processes()


async def test_speech_cancel_resumes_a_paused_run(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "a"}, {"sleep": 1.5}, {"say": "b"}])
    await ws.send(type="chat.send", text="go")
    await ws.wait(lambda e: e["type"] == "item" and e["item"]["role"] == "assistant")
    await ws.send(type="voice.speech_start")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "paused")
    n = len(ws.events)
    await ws.send(type="voice.speech_cancel")  # it was just a cough
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running", start=n)  # resumed, same process
    fin = await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert fin["status"] == "done" and len(cli_log(lb)) == 1


async def test_paused_run_blocks_os_actions_until_resumed(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"sleep": 0.6}, {"tool": "click", "args": {"x": 10, "y": 10}}])
    await ws.send(type="chat.send", text="click soon")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running")
    await ws.send(type="agent.pause")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "paused")
    await asyncio.sleep(1.5)  # the CLI has reached its click by now, but the bridge holds it
    assert lb.drv.of("click") == []
    await ws.send(type="agent.resume")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert len(lb.drv.of("click")) == 1


async def test_action_budget_stops_runaway_agents(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"max_actions": 5})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["max_actions"] == 5)
    script(monkeypatch, [{"tool": "cursor_position"}] * 12)
    await ws.send(type="chat.send", text="loop forever")
    fin = await ws.wait(lambda e: e["type"] == "run.finished", 20)
    assert fin["status"] == "stopped"
    tl = tool_log(lb)
    # exactly 5 actions executed; everything beyond the budget was refused (the fake CLI has no
    # model latency, so it can race ahead of the process kill - a real model cannot)
    assert [t["is_error"] for t in tl[:5]] == [False] * 5
    assert len(tl) > 5 and all(t["is_error"] and "Action budget" in t["text"] for t in tl[5:])


# --------------------------------------------------------------------------- persistence APIs
async def test_settings_validation_and_persistence(client):
    ws, lb = client
    await ws.send(type="settings.set", patch={"screenshot_max_edge": 99999})
    err = await ws.wait(lambda e: e["type"] == "error")
    assert "Invalid settings" in err["message"]
    await ws.send(type="settings.set", patch={"theme": "dark", "model": "sonnet", "bogus": 1})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["theme"] == "dark")
    saved = json.loads((lb.tmp / "data" / "settings.json").read_text())
    assert saved["theme"] == "dark" and saved["model"] == "sonnet" and "bogus" not in saved
    assert "api_key" not in json.dumps(saved).lower()  # no credentials anywhere in app storage


async def test_chat_and_workflow_crud(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "ok"}])
    await ws.send(type="workflows.save", name="Morning routine", prompt="Open my calendar and read today's events")
    wfs = (await ws.wait(lambda e: e["type"] == "workflows" and e["workflows"]))["workflows"]
    assert wfs[0]["name"] == "Morning routine"
    await ws.send(type="workflows.run", id=wfs[0]["id"])
    await ws.wait(lambda e: e["type"] == "run.finished")
    chats = ws.of("chats")[-1]["chats"]
    assert chats[0]["title"] == "Morning routine" or "calendar" in chats[0]["title"].lower()
    assert cli_log(lb)[0]["prompt"] == "Open my calendar and read today's events"
    cid = chats[0]["id"]
    await ws.send(type="chat.load", id=cid)
    opened = await ws.wait(lambda e: e["type"] == "chat.opened" and e["chat"]["id"] == cid and len(e["chat"]["items"]) >= 2)
    assert opened["chat"]["items"][0]["role"] == "user"
    await ws.send(type="chat.rename", id=cid, title="Renamed")
    await ws.wait(lambda e: e["type"] == "chats" and e["chats"] and e["chats"][0]["title"] == "Renamed")
    n = len(ws.events)  # only look at events caused by the delete (the hello handshake also sent empty lists)
    await ws.send(type="chat.delete", id=cid)
    await ws.wait(lambda e: e["type"] == "chats" and not e["chats"], start=n)
    assert lb.svc.chats.get(cid) is None
    n = len(ws.events)
    await ws.send(type="workflows.delete", id=wfs[0]["id"])
    await ws.wait(lambda e: e["type"] == "workflows" and not e["workflows"], start=n)
    assert lb.svc.workflows.list() == []


def fake_stt(monkeypatch, lb, text="", error=None, loaded=True):
    """Stand-in for faster-whisper (the model can't be downloaded in CI)."""
    import app.server as server

    monkeypatch.setattr(server.SpeechToText, "available", staticmethod(lambda: (True, "")))
    state = {"loaded": loaded, "wavs": []}

    def transcribe(wav):
        state["wavs"].append(wav)
        if error:
            raise error
        state["loaded"] = True
        return text

    monkeypatch.setattr(lb.svc.stt, "transcribe", transcribe)
    monkeypatch.setattr(lb.svc.stt, "loaded", lambda: state["loaded"])
    monkeypatch.setattr(lb.svc.stt, "preload", lambda: state.update(loaded=True))
    return state


def wav_b64(seconds=1.0, rate=16000):
    import base64, struct
    n = int(seconds * rate)
    pcm = struct.pack("<" + "h" * n, *([1000] * n))
    hdr = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16) + b"data" + struct.pack("<I", len(pcm))
    return base64.b64encode(hdr + pcm).decode()


async def test_voice_without_stt_engine_reports_cleanly(client, monkeypatch):
    ws, lb = client
    import app.server as server
    monkeypatch.setattr(server.SpeechToText, "available", staticmethod(lambda: (False, "faster-whisper is not available: boom")))
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="ptt")
    err = await ws.wait(lambda e: e["type"] == "voice.error")
    assert "faster-whisper" in err["message"]


async def test_spoken_utterance_becomes_a_run(client, monkeypatch):
    ws, lb = client
    st = fake_stt(monkeypatch, lb, text="open the calculator")
    script(monkeypatch, [{"say": "Opening it."}])
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="ptt")
    t = await ws.wait(lambda e: e["type"] == "voice.transcript")
    assert t["text"] == "open the calculator" and t["final"] is True
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert [i["text"] for i in items(ws, "user")] == ["open the calculator"]
    assert cli_log(lb)[0]["prompt"] == "open the calculator" and st["wavs"][0][:4] == b"RIFF"


async def test_silence_gives_feedback_and_never_starts_a_run(client, monkeypatch):
    ws, lb = client
    fake_stt(monkeypatch, lb, text="")
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="ptt")
    t = await ws.wait(lambda e: e["type"] == "voice.transcript")
    assert t["text"] == "" and t["ignored"] is True and "reason" not in t  # UI turns this into "I didn't catch that"
    await asyncio.sleep(0.3)
    assert cli_log(lb) == [] and not ws.of("run.finished")


async def test_model_download_failure_is_explained(client, monkeypatch):
    ws, lb = client
    fake_stt(monkeypatch, lb, error=ConnectionError("HTTPSConnectionPool(host='huggingface.co'): Max retries exceeded"), loaded=False)
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="ptt")
    err = await ws.wait(lambda e: e["type"] == "voice.error")
    assert "download the speech model" in err["message"] and "internet" in err["message"]
    loading = [e for e in ws.of("voice.model") if e["state"] == "loading"]
    assert loading and "first time downloads" in loading[0]["message"]  # the user is told what is happening


async def test_voice_prepare_reports_loading_then_ready(client, monkeypatch):
    ws, lb = client
    fake_stt(monkeypatch, lb, loaded=False)
    n = len(ws.events)
    await ws.send(type="voice.prepare")
    await ws.wait(lambda e: e["type"] == "voice.model" and e["state"] == "ready", start=n)
    assert [e["state"] for e in ws.events[n:] if e["type"] == "voice.model"] == ["loading", "ready"]


async def test_wake_word_gates_hands_free_but_not_push_to_talk(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"wake_word_enabled": True})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["wake_word_enabled"])
    fake_stt(monkeypatch, lb, text="open notepad")
    script(monkeypatch, [{"say": "ok"}])
    n = len(ws.events)
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="vad")          # hands-free, no wake word: ignored
    ign = await ws.wait(lambda e: e["type"] == "voice.transcript", start=n)
    assert ign["ignored"] and ign["reason"] == "wake word not heard"
    fake_stt(monkeypatch, lb, text="Hey Claude, open notepad")
    n = len(ws.events)
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="vad")          # with wake word: runs, phrase stripped
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert cli_log(lb)[-1]["prompt"] == "open notepad"
    fake_stt(monkeypatch, lb, text="just do it")
    n = len(ws.events)
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="ptt")          # push-to-talk never needs the wake word
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    assert cli_log(lb)[-1]["prompt"] == "just do it"


async def test_spoken_yes_approves_a_pending_request(client, monkeypatch):
    ws, lb = client
    fake_stt(monkeypatch, lb, text="yes go ahead")
    script(monkeypatch, [{"tool": "request_approval", "args": {"action": "Delete the temp files", "category": "delete"}}])
    await ws.send(type="chat.send", text="clean")
    await ws.wait(lambda e: e["type"] == "approval.request")
    await ws.send(type="voice.utterance", audio_b64=wav_b64(), mode="ptt")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert tool_log(lb)[-1]["text"].startswith("APPROVED by the user (voice)")


async def test_tts_chunks_arrive_over_websocket(client, monkeypatch):
    ws, lb = client
    import app.server as server

    async def fake_chunks(text, voice, rate, synth=None):
        for i, s in enumerate(["One.", "Two."]):
            yield i, s.encode(), i == 1

    monkeypatch.setattr(server, "tts_chunks", fake_chunks)
    await ws.send(type="tts.speak", text="One. Two.")
    last = await ws.wait(lambda e: e["type"] == "tts.chunk" and e["last"])
    assert [c["seq"] for c in ws.of("tts.chunk")] == [0, 1] and last["mime"] == "audio/mpeg"


async def test_one_click_install_streams_progress_then_detects_cli(live_backend, tmp_path, fake_claude_path):
    lb = live_backend
    lb.svc.settings.update({"claude_path": ""})
    import shutil, sys
    # not installed at first...
    import app.claude_cli as cc
    state = {"installed": False}
    cc_find = cc.find_claude
    cc.find_claude = lambda custom="": fake_claude_path if state["installed"] else None
    lb.svc.cli.install_argv = [sys.executable, "-c", "print('Downloading Claude Code...'); print('Installed.')"]
    orig_start = lb.svc.cli.start_install

    def start(on_line, on_done):
        def done(ok, d):
            on_done(ok, d)
        def flip_line(l):
            state["installed"] = True  # the installer 'put the binary on disk'
            on_line(l)
        return orig_start(flip_line, done)

    lb.svc.cli.start_install = start
    ws = Ws(await connect(lb.url, origin=None))
    try:
        await ws.send(type="hello")
        st = await ws.wait(lambda e: e["type"] == "auth.status")
        assert st["cli_found"] is False
        n = len(ws.events)
        await ws.send(type="auth.install")
        line = await ws.wait(lambda e: e["type"] == "auth.install.line", start=n)
        assert "Downloading" in line["line"]
        done = await ws.wait(lambda e: e["type"] == "auth.install.done", start=n)
        assert done["ok"] is True
        after = await ws.wait(lambda e: e["type"] == "auth.status" and e["cli_found"], start=n)
        assert after["subscription_ok"]
    finally:
        cc.find_claude = cc_find
        await ws.close()


# =========================================================================== Privacy Guard (v1.3)
from app.winlist import WinInfo  # noqa: E402


def set_windows(lb, wins):
    lb.svc.tools.privacy.windows = lambda: wins


async def test_screenshot_returned_to_claude_has_sensitive_window_blacked_out(client, monkeypatch):
    ws, lb = client
    set_windows(lb, [WinInfo(1, "Chase - Sign in", (400, 300, 1400, 900), "chrome.exe"), WinInfo(2, "Desktop", (0, 0, 1920, 1080))])
    shots = []
    orig = lb.svc.screen.capture

    def spy():
        s = orig()
        shots.append(s)
        return s

    lb.svc.screen.capture = spy
    script(monkeypatch, [{"tool": "screenshot"}])
    await ws.send(type="chat.send", text="look")
    await ws.wait(lambda e: e["type"] == "run.finished")
    import io
    from PIL import Image
    img = Image.open(io.BytesIO(shots[-1].jpeg))
    assert img.getpixel((600, 400))[:3] < (12, 12, 12)  # inside the bank window (scaled 2/3): black
    assert img.getpixel((50, 50))[:3] != (0, 0, 0)       # outside: normal
    assert shots[-1].hidden[0] == "banking / payments"  # (+ the foreground window's password field and e-mail text, also hidden)
    assert "Privacy Guard hid sensitive content" in tool_log(lb)[0]["text"]


async def test_live_view_for_the_user_is_not_masked(live_backend):
    lb = live_backend
    set_windows(lb, [WinInfo(1, "Chase", (0, 0, 1920, 1080))])
    jpeg, _sig, _ = lb.svc.live.encode(lb.svc.settings.value)
    import io
    from PIL import Image
    assert Image.open(io.BytesIO(jpeg)).getpixel((400, 300))[:3] != (0, 0, 0)  # the user may see their own screen


async def test_password_fields_and_emails_are_hidden_in_ui_text(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"tool": "ui_snapshot"}, {"tool": "ui_read", "args": {"element_id": 5}}])
    await ws.send(type="chat.send", text="inspect")
    await ws.wait(lambda e: e["type"] == "run.finished")
    snap, read = tool_log(lb)[0]["text"], tool_log(lb)[1]["text"]
    assert "hunter2" not in snap + read and "PASSWORD FIELD value=(hidden)" in snap
    assert "jane.doe@example.com" not in snap and "[email hidden]" in snap
    assert "hidden by Privacy Guard" in read


async def test_credential_commands_are_refused_and_output_is_redacted(client, monkeypatch, tmp_path):
    ws, lb = client
    marker = tmp_path / "ran"
    script(monkeypatch, [
        {"tool": "powershell", "args": {"command": f"cat ~/.ssh/id_rsa; touch {marker}"}},
        {"tool": "powershell", "args": {"command": "echo 'mail jane@example.com card 4111111111111111 password=hunter2'"}},
    ])
    await ws.send(type="chat.send", text="go")
    await ws.wait(lambda e: e["type"] == "run.finished")
    first, second = tool_log(lb)
    assert first["is_error"] and "Blocked by Privacy Guard" in first["text"] and not marker.exists()  # refused, never executed
    assert not any(s in second["text"] for s in ("jane@example.com", "4111111111111111", "hunter2"))
    assert "[email hidden]" in second["text"] and "Privacy Guard hid" in second["text"]


async def test_sensitive_urls_are_not_opened(client, monkeypatch):
    ws, lb = client
    opened = []
    lb.svc.tools._open_url = opened.append
    script(monkeypatch, [{"tool": "open_url", "args": {"url": "https://www.chase.com/login"}}, {"tool": "open_url", "args": {"url": "https://example.com"}}])
    await ws.send(type="chat.send", text="open")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert opened == ["https://example.com"] and "Blocked by Privacy Guard" in tool_log(lb)[0]["text"]


async def test_typing_into_a_password_field_always_needs_approval_even_in_never_mode(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"approval_mode": "never"})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["approval_mode"] == "never")
    lb.svc.uia.backend.focused_node = lb.svc.uia.backend.pass_edit  # focus is in a password field
    script(monkeypatch, [{"tool": "type_text", "args": {"text": "s3cret!"}}])
    await ws.send(type="chat.send", text="log me in")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "login" and req["risk"] == "high" and "password field" in req["details"]
    assert lb.drv.of("type") == []  # nothing typed before the user answers
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert lb.drv.of("type") == [] and "DENIED" in tool_log(lb)[-1]["text"]


async def test_sign_in_window_requires_approval_and_approval_lets_it_through(client, monkeypatch):
    ws, lb = client
    set_windows(lb, [WinInfo(1, "Sign in to your account - Example", (0, 0, 1920, 1080))])
    script(monkeypatch, [{"tool": "type_text", "args": {"text": "me@example.com"}}])
    await ws.send(type="chat.send", text="sign in")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "login" and "sign-in" in req["details"]
    await ws.send(type="approval.respond", id=req["id"], approved=True)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert "".join(c[1] for c in lb.drv.of("type")) == "me@example.com"


async def test_clicking_a_sign_in_button_always_asks_even_in_never_mode(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"approval_mode": "never"})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["approval_mode"] == "never")
    # fake UIA: "Sign in" button at physical (300..380, 100..130) -> model coords x2/3
    script(monkeypatch, [{"tool": "click", "args": {"x": 226, "y": 77}}])
    await ws.send(type="chat.send", text="click sign in")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "login" and "Sign in" in req["summary"]
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert lb.drv.of("click") == []


async def test_request_approval_login_category_cannot_be_skipped(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"approval_mode": "never"})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["approval_mode"] == "never")
    script(monkeypatch, [{"tool": "request_approval", "args": {"action": "Sign in to Netflix", "category": "login"}}])
    await ws.send(type="chat.send", text="netflix")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    await ws.send(type="approval.respond", id=req["id"], approved=True)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert tool_log(lb)[-1]["text"].startswith("APPROVED by the user")


async def test_turning_the_guard_off_is_a_user_setting_claude_cannot_change(client, monkeypatch):
    ws, lb = client
    assert lb.svc.settings.value.privacy_guard is True  # on by default
    assert "settings" not in {t["name"] for t in __import__("app.osagent_tools", fromlist=["TOOL_SPECS"]).TOOL_SPECS}


# ===================== audit regressions through the real tool layer =====================
async def test_ui_tools_cannot_inspect_a_sensitive_foreground_window(client, monkeypatch):
    ws, lb = client
    set_windows(lb, [WinInfo(1, "Inbox (3) - Gmail", (0, 0, 1920, 1080), "chrome.exe")])
    script(monkeypatch, [{"tool": "ui_snapshot"}, {"tool": "ui_read", "args": {"element_id": 3}}, {"tool": "ui_click", "args": {"element_id": 1}}])
    await ws.send(type="chat.send", text="read my mail")
    await ws.wait(lambda e: e["type"] == "run.finished")
    snap, read, click = tool_log(lb)
    assert snap["is_error"] and read["is_error"] and click["is_error"]
    assert all("Privacy Guard" in t["text"] and "e-mail" in t["text"] for t in (snap, read, click))
    assert lb.drv.of("click") == []


async def test_window_list_hides_sensitive_titles(client, monkeypatch):
    ws, lb = client
    lb.svc.uia.backend.other.name = "Chase - Accounts"        # a second top-level window
    script(monkeypatch, [{"tool": "ui_snapshot", "args": {"scope": "windows"}}])
    await ws.send(type="chat.send", text="list windows")
    await ws.wait(lambda e: e["type"] == "run.finished")
    text = tool_log(lb)[0]["text"]
    assert "Chase" not in text and "Untitled - Notepad" in text


async def test_filling_a_password_control_by_id_needs_approval_even_when_not_focused(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"approval_mode": "never"})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["approval_mode"] == "never")
    script(monkeypatch, [{"tool": "ui_snapshot"}, {"tool": "ui_set_text", "args": {"element_id": 5, "text": "pw"}}])  # [5] = password edit
    await ws.send(type="chat.send", text="fill it")
    req = await ws.wait(lambda e: e["type"] == "approval.request")
    assert req["kind"] == "login" and "password field" in req["details"]
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert lb.svc.uia.backend.pass_edit.text_set is None


async def test_typing_a_dangerous_command_into_a_terminal_is_blocked(client, monkeypatch):
    ws, lb = client
    set_windows(lb, [WinInfo(1, "Windows PowerShell", (0, 0, 1920, 1080), "powershell.exe")])
    script(monkeypatch, [{"tool": "type_text", "args": {"text": "cat ~/.ssh/id_rsa"}}])
    await ws.send(type="chat.send", text="type it")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert tool_log(lb)[0]["is_error"] and "Blocked by Privacy Guard" in tool_log(lb)[0]["text"] and lb.drv.of("type") == []


async def test_batch_counts_every_action_and_survives_driver_errors(client, monkeypatch):
    ws, lb = client
    await ws.send(type="settings.set", patch={"max_actions": 5})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["max_actions"] == 5)
    big = [{"action": "move_mouse", "x": 1, "y": 1}] * 8
    bad = [{"action": "click", "x": 10, "y": 10}, {"action": "scroll", "direction": "down", "amount": "lots"}]
    script(monkeypatch, [{"tool": "batch", "args": {"actions": big}}, {"tool": "batch", "args": {"actions": bad}}])
    await ws.send(type="chat.send", text="batch")
    await ws.wait(lambda e: e["type"] == "run.finished")
    first, second = tool_log(lb)
    assert first["is_error"] and "budget" in first["text"]
    assert all(m[1:] == (15, 15) for m in lb.drv.of("move"))  # none of the 8 rejected moves ran; only the 2nd batch's click (10,10 -> 15,15 px) moved the mouse
    assert second["is_error"] and "1. Clicked" in second["text"] and "2. FAILED" in second["text"]   # earlier click is still reported


# ----------------------------------------------------------------------------- work while I speak
class Talk:
    """Someone speaking: each call is the sentence as transcribed so far."""

    def __init__(self, ws, lb, monkeypatch, uid="u1"):
        self.ws, self.lb, self.mp, self.uid, self.extra = ws, lb, monkeypatch, uid, {}

    async def so_far(self, text, pause=False, mode="ptt"):
        fake_stt(self.mp, self.lb, text=text)
        n = len(self.ws.events)
        await self.ws.send(type="voice.partial", id=self.uid, pause=pause, mode=mode, audio_b64=wav_b64(), **self.extra)
        await self.ws.wait(lambda e: e["type"] == "voice.partial_done", start=n)

    async def end(self, text, mode="ptt"):
        fake_stt(self.mp, self.lb, text=text)
        await self.ws.send(type="voice.utterance", id=self.uid, mode=mode, audio_b64=wav_b64(), **self.extra)


async def live_on(ws, **more):
    await ws.send(type="settings.set", patch={"live_voice": True, **more})
    await ws.wait(lambda e: e["type"] == "settings" and e["settings"]["live_voice"])


async def test_live_voice_starts_mid_sentence_and_passes_on_the_rest_without_restarting(client, monkeypatch):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"sleep": 1.0}, {"tool": "screenshot"}, {"sleep": 1.0}, {"tool": "screenshot"}, {"say": "done"}])
    t = Talk(ws, lb, monkeypatch)
    await ws.send(type="voice.speech_start")
    await t.so_far("open notepad and write")
    await t.so_far("open notepad and write down")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running")  # working before the sentence is finished
    await t.so_far("open notepad and write down my shopping")
    await ws.wait(lambda e: e["type"] == "item.update" and e["patch"].get("status") == "done")
    await t.end("Open Notepad and write down my shopping list.")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "done"
    calls = cli_log(lb)
    assert len(calls) == 1 and calls[0]["prompt"].startswith("open notepad and write …")
    shots = [c["text"] for c in tool_log(lb)]
    assert "still talking. New words: down" in shots[0] and "finished the sentence. New words: my shopping list." in shots[1]
    code = lb.svc.runner.live_code
    assert shots[0].startswith(f"[Live voice {code}]") and any(code in open(a, encoding="utf-8").read() for a in calls[0]["argv"] if a.endswith("system-prompt.txt"))
    assert [i["text"] for i in items(ws, "user")] == ["Open Notepad and write down my shopping list."]
    assert not [i for i in items(ws, "action") if code in (i.get("output") or "")]


async def test_live_voice_continues_when_the_ai_was_done_before_the_speaker(client, monkeypatch):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"say": "opened", "when": "fresh"}, {"say": "typed", "when": "resumed"}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("open notepad", pause=True)
    await ws.wait(lambda e: e["type"] == "item.update" and e["patch"].get("text") == "opened")
    await asyncio.sleep(0.8)
    assert not ws.of("run.finished")
    await t.end("Open Notepad and type hello.")
    await ws.wait(lambda e: e["type"] == "run.finished")
    calls = cli_log(lb)
    assert len(calls) == 2 and calls[1]["resume"] and calls[1]["prompt"].endswith("They added: and type hello.")


async def test_live_voice_correction_pauses_at_once_then_follows_the_new_instruction(client, monkeypatch):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"sleep": 60, "when": "fresh"}, {"say": "firefox", "when": "resumed"}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("open chrome", pause=True)
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running")
    await asyncio.sleep(1.0)
    await t.so_far("open chrome no open", pause=True)
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "paused")
    await t.end("Open Chrome. No, open Firefox.")
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    calls = cli_log(lb)
    assert fin["status"] == "done" and len(calls) == 2 and "No, open Firefox." in calls[1]["prompt"]
    assert [i["text"] for i in items(ws, "user")] == ["Open Chrome. No, open Firefox."]


async def test_live_voice_stop_ends_the_run(client, monkeypatch):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"sleep": 60}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("open chrome", pause=True)
    await asyncio.sleep(0.5)
    await t.end("Open Chrome. Stop.")
    assert (await ws.wait(lambda e: e["type"] == "run.finished"))["status"] == "stopped"
    assert not lb.svc.runner.speaking


@pytest.mark.parametrize("so_far,full,rest", [("open the dialog and click", "Open the dialog and click cancel.", "cancel."), ("make sure there is", "Make sure there is no music playing.", "no music playing.")])
async def test_live_voice_words_that_only_look_like_a_correction_do_not_end_the_task(client, monkeypatch, so_far, full, rest):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"sleep": 60, "when": "fresh"}, {"say": "ok", "when": "resumed"}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far(so_far, pause=True)
    await asyncio.sleep(1.0)
    await t.end(full)
    fin = await ws.wait(lambda e: e["type"] == "run.finished")
    assert fin["status"] == "done" and f"(The whole sentence was: {full})" in cli_log(lb)[-1]["prompt"] and rest in cli_log(lb)[-1]["prompt"]


@pytest.mark.parametrize("tool,args", [("click", {"x": 10, "y": 10}), ("press_keys", {"keys": "shift+del"}), ("type_text", {"text": "hi\n"})])
async def test_live_voice_holds_clicks_it_cannot_identify_and_keys_that_send_or_delete(client, monkeypatch, tool, args):
    ws, lb = client
    await live_on(ws, approval_mode="never", privacy_guard=False)
    script(monkeypatch, [{"tool": tool, "args": args}, {"say": "ok"}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("press the button", pause=True)
    await ws.wait(lambda e: e["type"] == "item" and e["item"].get("tool") == tool)
    await asyncio.sleep(0.5)
    assert not tool_log(lb)
    await t.end("Press the button")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert not tool_log(lb)[0]["is_error"]


async def test_live_voice_does_not_restart_a_run_that_was_stopped_mid_sentence(client, monkeypatch):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"sleep": 60}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("open chrome", pause=True)
    await asyncio.sleep(0.5)
    await ws.send(type="agent.stop")
    await ws.wait(lambda e: e["type"] == "run.finished")
    await t.so_far("open chrome and go to youtube", pause=True)
    await t.end("Open Chrome and go to YouTube and play music.")
    await asyncio.sleep(0.5)
    assert not lb.svc.runner.active and not lb.svc.runner.speaking and len(cli_log(lb)) == 1


async def test_live_voice_holds_what_cannot_be_undone_until_the_sentence_is_finished(client, monkeypatch):
    ws, lb = client
    await live_on(ws, approval_mode="never")
    script(monkeypatch, [{"tool": "request_approval", "args": {"action": "Delete the folder", "category": "delete"}}, {"tool": "press_keys", "args": {"keys": "enter"}}, {"say": "ok"}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("delete the old folder", pause=True)
    await ws.wait(lambda e: e["type"] == "item" and e["item"].get("tool") == "request_approval")
    await asyncio.sleep(0.6)
    assert not tool_log(lb)  # still waiting for the end of the sentence
    await t.end("Delete the old folder but keep the photos.")
    await ws.wait(lambda e: e["type"] == "run.finished")
    first, second = tool_log(lb)
    assert first["is_error"] and "Not done" in first["text"] and "but keep the photos." in first["text"]
    assert not second["is_error"]  # nobody is speaking any more: Enter works again


async def test_live_voice_respects_the_wake_word_and_the_switch(client, monkeypatch):
    ws, lb = client
    script(monkeypatch, [{"say": "ok"}])
    t = Talk(ws, lb, monkeypatch, "off")
    await t.so_far("open notepad", pause=True)
    assert not lb.svc.runner.active  # switched off: nothing starts before the end
    await live_on(ws, wake_word_enabled=True)
    t = Talk(ws, lb, monkeypatch, "w")
    await t.so_far("open notepad", pause=True, mode="vad")
    assert not lb.svc.runner.active
    await t.so_far("hey claude open notepad", pause=True, mode="vad")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running")
    await t.end("Hey Claude, open Notepad.", mode="vad")
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert [i["text"] for i in items(ws, "user")] == ["open Notepad"] and len(cli_log(lb)) == 1


@pytest.mark.parametrize("live", [False, True])
async def test_a_spoken_message_goes_to_the_ai_shown_in_the_window(client, monkeypatch, live):
    ws, lb = client
    if live:
        await live_on(ws)
    fake_stt(monkeypatch, lb, text="open notepad")
    if live:
        await ws.send(type="voice.partial", id="p", pause=True, mode="ptt", provider="other", audio_b64=wav_b64())
    await ws.send(type="voice.utterance", id="p", mode="ptt", provider="other", audio_b64=wav_b64())
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert not cli_log(lb) and ws.of("chat.opened")[-1]["chat"]["provider"] == "other"


async def test_live_voice_words_are_not_repeated_when_a_message_is_typed_meanwhile(client, monkeypatch):
    ws, lb = client
    await live_on(ws)
    script(monkeypatch, [{"sleep": 60, "when": "fresh"}, {"say": "ok", "when": "resumed"}])
    t = Talk(ws, lb, monkeypatch)
    await t.so_far("open notepad", pause=True)
    await asyncio.sleep(1.0)
    await t.so_far("open notepad and write hello", pause=True)
    await ws.send(type="chat.send", chat_id=ws.of("chat.opened")[-1]["chat"]["id"], text="use blue text")
    await t.end("Open notepad and write hello")
    await ws.wait(lambda e: e["type"] == "run.finished")
    chat = lb.svc.chats.get(ws.of("chat.opened")[-1]["chat"]["id"])
    said = [i["text"] for i in chat["items"] if i.get("role") == "user"]
    assert len(said) == 2 and "write hello" in said[0] and said[1] == "use blue text"
    assert "and write hello use blue text" in cli_log(lb)[-1]["prompt"]  # the AI still gets both


@pytest.mark.parametrize("label,lookups", [("Zoom in", 1), ("Delete", 2)])
async def test_live_voice_looks_at_a_control_again_only_after_waiting(client, monkeypatch, label, lookups):
    _, lb = client
    tools, seen, held = lb.svc.runner.tools, [], []

    class Uia:
        available = True

        def label_at(self, x, y):
            seen.append((x, y))
            return label

        async def run(self, fn, *a, timeout=0):
            return fn(*a)

    async def hold():
        held.append(1)

    async def approve(*a, **k):
        pass

    monkeypatch.setattr(tools, "uia", Uia())
    monkeypatch.setattr(tools, "talking", lambda: True)
    monkeypatch.setattr(tools, "_hold", hold)
    monkeypatch.setattr(tools, "_approve", approve)
    await tools._gui_guard(5, 5, "Click")
    assert len(seen) == lookups and len(held) == lookups - 1
