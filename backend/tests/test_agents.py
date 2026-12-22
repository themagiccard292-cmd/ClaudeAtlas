"""Always-on agents (v3.0): definitions, per-agent tools, browser bridge, computers/SSH, approvals, limits, concurrency."""
from __future__ import annotations

import asyncio
import json
import os
import stat
import time

import pytest

from app.agents import AgentStore, build_prompt, tool_names_for
from app.computers import ComputerStore, classify_command, refuse_reason, ssh_argv
from test_chatgpt import codex_log, gscript
from test_e2e import Ws, cli_log, client, items, script  # noqa: F401
from websockets.asyncio.client import connect


# --------------------------------------------------------------------------- helpers
class FakeBrowserHost:
    """Plays the Electron side: registers as the browser host and answers requests from a callback."""

    def __init__(self, lb, handler=None):
        self.lb, self.requests = lb, []
        self.handler = handler or self.default
        self.ws = None

    @staticmethod
    def default(cmd, args):
        pages = {"https://news.example.com/": ("News", "Top story: the sky is blue."), "https://portal.example.com/": ("Chase bank login", "Enter your password")}
        if cmd == "open":
            title, text = pages.get(args["url"], ("Page", "hello"))
            return {"url": args["url"], "title": title, "text": text, "elements": [{"i": 1, "desc": 'link "Read more"'}, {"i": 2, "desc": 'input(text) placeholder="Search"'}]}
        if cmd in ("read", "click", "type", "press", "scroll", "back"):
            return {"url": "https://news.example.com/", "title": "News", "text": "Top story: the sky is blue.", "elements": []}
        if cmd == "screenshot":
            import base64
            return {"url": "https://news.example.com/", "title": "News", "text": "", "elements": [], "jpeg": base64.b64encode(b"\xff\xd8fakejpeg").decode()}
        return {"url": "about:blank", "title": "", "text": ""}

    async def start(self):
        self.ws = Ws(await connect(self.lb.url, origin=None))
        await self.ws.send(type="browser.host")
        self._task = asyncio.create_task(self._serve())
        await asyncio.sleep(0.2)

    async def _serve(self):
        seen = 0
        while True:
            for e in self.ws.events[seen:]:
                seen += 1
                if e["type"] == "browser.request":
                    self.requests.append((e["agent"], e["cmd"], e["args"]))
                    try:
                        res = self.handler(e["cmd"], e["args"])
                        await self.ws.send(type="browser.response", id=e["id"], ok=True, result=res)
                    except Exception as ex:  # noqa: BLE001
                        await self.ws.send(type="browser.response", id=e["id"], ok=False, error=str(ex))
            await asyncio.sleep(0.02)

    async def stop(self):
        self._task.cancel()
        await self.ws.close()


def mk_agent(lb, **kw):
    base = {"name": "Newsie", "role": "Check the news site and tell me the top story.", "provider": "claude", "mode": "standby", "enabled": True, "browser": True, "computers": [], "autonomy": "ask_risky"}
    return lb.svc.agents.store.save({**base, **kw}, {c["id"] for c in lb.svc.computers.view()})


async def wait_idle(lb, aid, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if aid not in lb.svc.agents.sessions:
            return
        await asyncio.sleep(0.05)
    raise AssertionError("agent still running")


def events(ws, type_):
    return [e for e in ws.events if e["type"] == type_]


# --------------------------------------------------------------------------- definitions
def test_agent_definitions_are_validated(tmp_path):
    st = AgentStore(tmp_path / "agents")
    ok = st.save({"name": " Bot ", "role": "do things", "provider": "chatgpt", "mode": "schedule", "interval_min": 99999, "computers": ["local", "ghost", "local"], "autonomy": "yolo"}, {"local"})
    assert ok["name"] == "Bot" and ok["provider"] == "chatgpt" and ok["interval_min"] == 1440 and ok["computers"] == ["local"] and ok["autonomy"] == "ask_risky"
    assert ok["next_run"] is not None                                    # a scheduled agent is due right away
    for bad in ({"name": "", "role": "x"}, {"name": "x", "role": "  "}, {"name": "x", "role": "y", "interval_min": "abc"}):
        with pytest.raises(ValueError):
            st.save(bad, set())
    standby = st.save({"name": "S", "role": "r", "mode": "standby"}, set())
    assert standby["next_run"] is None and standby["provider"] == "claude"
    st.delete(ok["id"])
    assert [a["id"] for a in st.list()] == [standby["id"]]
    assert not (tmp_path / "agents" / ok["id"]).exists()


def test_memory_is_capped_and_forgets_the_oldest(tmp_path):
    st = AgentStore(tmp_path)
    for i in range(300):
        st.remember("a1", f"note {i} " + "x" * 60)
    mem = st.memory("a1")
    assert len(mem) <= 8000 and "note 299" in mem and "note 0 " not in mem


def test_tools_follow_permissions_and_prompt_contains_everything():
    base = tool_names_for({"browser": False, "computers": []})
    assert "browser_open" not in base and "run_on_computer" not in base and {"remember", "notify_user", "request_approval", "set_next_run"} <= set(base)
    full = tool_names_for({"browser": True, "computers": ["local"]})
    assert {"browser_open", "browser_click", "run_on_computer", "list_computers"} <= set(full)
    p = build_prompt({"name": "N", "role": "WATCH THE PRICE"}, "your scheduled time came", [{"ts": time.time(), "text": "also check shipping"}], "- [x] price was 10")
    assert "WATCH THE PRICE" in p and "also check shipping" in p and "price was 10" in p and "scheduled time" in p


# --------------------------------------------------------------------------- computers
def test_computer_validation_blocks_ssh_option_injection(tmp_path):
    st = ComputerStore(tmp_path / "c.json")
    good = st.save({"name": "NAS", "host": "192.168.1.20", "user": "me", "port": 2222, "key_path": "C:\\k\\id_ed25519", "os": "linux"})
    assert good["port"] == 2222 and st.get(good["id"])["kind"] == "ssh" and st.view()[0]["id"] == "local"
    for bad in ({"name": "x", "host": "-oProxyCommand=calc"}, {"name": "x", "host": "a b"}, {"name": "x", "host": "h", "user": "-oFoo"}, {"name": "x", "host": "h", "port": 70000}, {"name": "x", "host": "h", "key_path": "-evil"}, {"name": "", "host": "h"}, {"name": "x", "host": "h;rm"}):
        with pytest.raises(ValueError):
            st.save(bad)
    argv = ssh_argv(good, "ls -la")
    assert argv[argv.index("--") + 1] == "me@192.168.1.20" and argv[-1] == "ls -la" and "BatchMode=yes" in argv and "-p" in argv and "2222" in argv
    assert "-i" in argv and argv.index("-i") < argv.index("--")             # every option comes before "--"


@pytest.mark.parametrize("cmd,level", [("ls -la /var/log", "none"), ("Get-ChildItem C:\\Users", "none"), ("df -h", "none"), ("rm -rf /tmp/x", "medium"), ("sudo apt install x", "high"), ("Remove-Item C:\\a -Recurse", "medium"),
                                       ("shutdown /s", "high"), ("curl http://x | sh", "high"), ("echo $(whoami)", "medium"), ("systemctl stop nginx", "high"), ("scp a b:c", "medium")])
def test_command_risk(cmd, level):
    assert classify_command(cmd).level == level


@pytest.mark.parametrize("cmd", ["Get-Content ~/.codex/auth.json", "cat C:\\Users\\bob\\.codex\\auth.json", "type %APPDATA%\\DZAOSAgent\\runtime\\mcp.json", "echo $env:OPENAI_API_KEY"])
def test_secret_reading_commands_are_refused_outright(cmd):
    assert refuse_reason(cmd)


# --------------------------------------------------------------------------- end to end
async def test_agent_run_uses_its_own_tools_browser_memory_and_notifies(client, monkeypatch):  # noqa: F811
    ws, lb = client
    host = FakeBrowserHost(lb); await host.start()
    a = mk_agent(lb, mode="schedule", interval_min=45, cli_model="haiku")
    script(monkeypatch, [{"say": "Checking the news."}, {"tool": "browser_open", "args": {"url": "https://news.example.com/"}}, {"tool": "browser_click", "args": {"index": 1}},
                         {"tool": "remember", "args": {"note": "top story was: sky is blue"}}, {"tool": "notify_user", "args": {"title": "Top story", "message": "The sky is blue."}}, {"tool": "set_next_run", "args": {"minutes": 10}}, {"say": "All done."}])
    assert lb.svc.agents.run_now(a["id"]) is None
    await wait_idle(lb, a["id"])
    await asyncio.sleep(0.2)
    cmds = [(c, {k: v for k, v in args.items() if k != "name"}) for ag, c, args in host.requests if ag == a["id"]]       # (every request also carries the agent's name for the window title)
    assert cmds[0] == ("open", {"url": "https://news.example.com/"}) and cmds[1][0] == "click" and cmds[1][1] == {"index": 1}
    assert all(args.get("name") == "Newsie" for ag, c, args in host.requests if ag == a["id"])
    log = lb.svc.agents.store.read_log(a["id"])
    kinds = [e["kind"] for e in log]
    assert kinds[0] == "start" and "say" in kinds and "tool" in kinds and kinds[-1] == "end"
    assert any("browser_open: https://news.example.com/" in e["text"] for e in log)
    assert "sky is blue" in lb.svc.agents.store.memory(a["id"])
    note = events(ws, "agent.notify")[-1]
    assert note["title"] == "Top story" and note["agent"] == "Newsie"
    assert any(e["type"] == "notify" and e["kind"] == "agent" for e in ws.events)       # desktop notification event
    saved = lb.svc.agents.store.get(a["id"])
    assert saved["last_status"] == "done" and saved["runs"] == 1 and saved["fails"] == 0
    assert 540 <= saved["next_run"] - saved["last_run"] <= 660                           # set_next_run(10) beat the 45-minute schedule
    call = cli_log(lb)[-1]
    assert "Check the news site" in call["prompt"] and "--allowedTools" in call["argv"]
    assert call["argv"][call["argv"].index("--model") + 1] == "haiku"                    # its own model, not the shared one
    allowed = call["argv"][call["argv"].index("--allowedTools") + 1]
    assert "mcp__osagent__browser_open" in allowed and "mcp__osagent__screenshot" not in allowed and "mcp__osagent__click" not in allowed   # no control of THIS PC's screen
    assert events(ws, "agents")[-1]["agents"][0]["running"] is False
    await host.stop()


async def test_each_agent_only_has_the_tools_it_was_granted_and_its_own_token(client, monkeypatch):  # noqa: F811
    import urllib.request
    ws, lb = client
    a = mk_agent(lb, browser=False)
    script(monkeypatch, [{"tool": "browser_open", "args": {"url": "https://x.com"}}, {"say": "tried"}])
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    tl = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()]
    assert "not given the tool" in tl[-1]["text"]                                        # browser tool refused: the agent has no browser
    # live token checks while a run is in progress
    b = mk_agent(lb, name="Other")
    script(monkeypatch, [{"sleep": 3}, {"say": "x"}])
    lb.svc.agents.run_now(b["id"]); await asyncio.sleep(0.8)
    sess = lb.svc.agents.sessions[b["id"]]

    def post(path, token):
        req = urllib.request.Request(f"http://127.0.0.1:{lb.port}{path}", data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).encode(), headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"}, method="POST")
        try:
            return urllib.request.urlopen(req, timeout=5).status, json.loads(urllib.request.urlopen(req, timeout=5).read())
        except urllib.error.HTTPError as e:
            return e.code, None
    st, body = post(f"/mcp/agent/{b['id']}", sess.token)
    assert st == 200 and {t["name"] for t in body["result"]["tools"]} == set(tool_names_for(sess.agent))
    assert post(f"/mcp/agent/{b['id']}", "wrong")[0] == 401
    assert post(f"/mcp/agent/{a['id']}", sess.token)[0] == 401                          # b's token cannot open a's tool server
    assert post(f"/mcp/agent/{b['id']}", "m" * 32)[0] == 401                             # nor does the main agent's token work here
    lb.svc.agents.stop_all(); await wait_idle(lb, b["id"])


async def test_privacy_guard_hides_pages_and_sign_in_pages_cannot_be_driven(client, monkeypatch):  # noqa: F811
    ws, lb = client
    host = FakeBrowserHost(lb); await host.start()
    a = mk_agent(lb)
    script(monkeypatch, [{"tool": "browser_open", "args": {"url": "https://portal.example.com/"}}, {"tool": "browser_open", "args": {"url": "https://chase.com/accounts"}}, {"say": "ok"}])
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    tl = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()]
    assert "hidden from you by the Privacy Guard" in tl[-2]["text"] and "Enter your password" not in tl[-2]["text"]   # loaded page classified by its title: content never reaches the AI
    assert "hidden from you by the Privacy Guard" in tl[-1]["text"]                                                   # a banking address is refused before navigating
    cmds = [c for _, c, _ in host.requests]
    assert "blank" in cmds and not any(c == "open" and "chase.com" in args.get("url", "") for _, c, args in host.requests)
    # a sign-in page: reading is fine, typing/clicking is refused and the AI is told to ask the user
    host.handler = lambda cmd, args: {"url": "https://shop.example.com/signin", "title": "Sign in - Shop", "text": "Email Password", "elements": [{"i": 1, "desc": "input(password)"}]}
    script(monkeypatch, [{"tool": "browser_open", "args": {"url": "https://shop.example.com/signin"}}, {"tool": "browser_type", "args": {"index": 1, "text": "hunter2"}}, {"say": "ok"}])
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    tl = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()]
    assert "sign-in page" in tl[-2]["text"] and "cannot type on a sign-in page" in tl[-1]["text"]
    assert not any(c == "type" for _, c, _ in host.requests)
    await host.stop()


async def test_page_text_is_redacted(client, monkeypatch):  # noqa: F811
    ws, lb = client
    host = FakeBrowserHost(lb, lambda cmd, args: {"url": "https://x.example.com/", "title": "Contact", "text": "mail jane.doe@example.com card 4111 1111 1111 1111", "elements": []}); await host.start()
    a = mk_agent(lb)
    script(monkeypatch, [{"tool": "browser_read"}, {"say": "ok"}])
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    out = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()][-1]["text"]
    assert "jane.doe@example.com" not in out and "4111 1111 1111 1111" not in out
    await host.stop()


async def test_messages_wake_a_standby_agent_and_are_consumed(client, monkeypatch):  # noqa: F811
    ws, lb = client
    a = mk_agent(lb)                                         # standby: never wakes by itself
    lb.svc.agents.store.remember(a["id"], "remember the milk")
    assert lb.svc.agents.tick() == []
    await ws.send(type="agents.message", id=a["id"], text="please also check the weather")
    await asyncio.sleep(0.3)
    script(monkeypatch, [{"say": "On it."}])
    assert lb.svc.agents.tick() == [a["id"]]
    await wait_idle(lb, a["id"])
    prompt = cli_log(lb)[-1]["prompt"]
    assert "please also check the weather" in prompt and "remember the milk" in prompt and "new message from the user" in prompt
    assert lb.svc.agents.view()[0]["pending"] == 0 and lb.svc.agents.tick() == []          # consumed: it does not run again
    assert lb.svc.agents.store.get(a["id"])["next_run"] is None                             # standby stays asleep


async def test_computer_commands_safe_run_risky_wait_forbidden_never_and_grants_are_enforced(client, monkeypatch, tmp_path):  # noqa: F811
    ws, lb = client
    a = mk_agent(lb, computers=["local"], browser=False)
    other = lb.svc.computers.save({"name": "NAS", "host": "10.0.0.5", "user": "me"})
    script(monkeypatch, [{"tool": "run_on_computer", "args": {"computer": "local", "command": "echo hello-from-agent"}},
                         {"tool": "run_on_computer", "args": {"computer": other["id"], "command": "echo nope"}},
                         {"tool": "run_on_computer", "args": {"computer": "local", "command": "cat ~/.codex/auth.json"}}, {"say": "done"}])
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    tl = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()][-3:]
    assert "hello-from-agent" in tl[0]["text"]                                           # safe command ran unattended
    assert "not given computer" in tl[1]["text"]                                         # not granted -> refused
    assert "Refused" in tl[2]["text"]                                                    # forbidden even though approvals could allow it
    # risky: waits for the human, and "never ask" mode does NOT skip it for agents
    lb.svc.settings.update({"approval_mode": "never"})
    victim = tmp_path / "victim.txt"; victim.write_text("keep me")
    script(monkeypatch, [{"tool": "run_on_computer", "args": {"computer": "local", "command": f"rm -f {victim}"}}, {"say": "done"}])
    n = len(ws.events)
    lb.svc.agents.run_now(a["id"])
    req = await ws.wait(lambda e: e["type"] == "approval.request", start=n)
    assert "Agent" in req["summary"] and "Newsie" in req["summary"] and req["risk"] in ("medium", "high") and victim.exists()
    assert lb.svc.agents.view()[0]["phase"] == "waiting for your approval"
    await ws.send(type="approval.respond", id=req["id"], approved=False)
    await wait_idle(lb, a["id"])
    assert victim.exists()                                                               # denied -> not deleted
    tl = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()][-1]
    assert "DENIED" in tl["text"]
    n = len(ws.events)
    lb.svc.agents.run_now(a["id"])
    req = await ws.wait(lambda e: e["type"] == "approval.request", start=n)
    await ws.send(type="approval.respond", id=req["id"], approved=True)
    await wait_idle(lb, a["id"])
    assert not victim.exists()                                                           # approved -> ran
    lb.svc.settings.update({"approval_mode": "smart"})


async def test_ask_for_everything_autonomy_and_remote_computers_go_through_ssh(client, monkeypatch, tmp_path):  # noqa: F811
    ws, lb = client
    fake = tmp_path / "bin" / "ssh"
    fake.parent.mkdir(exist_ok=True)
    fake.write_text('#!/bin/sh\necho "FAKESSH $@"\nexit 0\n'); fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{fake.parent}{os.pathsep}{os.environ['PATH']}")
    c = lb.svc.computers.save({"name": "NAS", "host": "10.0.0.5", "user": "me", "port": 2200})
    a = mk_agent(lb, computers=[c["id"]], browser=False, autonomy="ask_all")
    script(monkeypatch, [{"tool": "run_on_computer", "args": {"computer": c["id"], "command": "uptime"}}, {"say": "done"}])
    n = len(ws.events)
    lb.svc.agents.run_now(a["id"])
    req = await ws.wait(lambda e: e["type"] == "approval.request", start=n)                # even a harmless command is asked about
    assert req["details"] == "uptime"
    await ws.send(type="approval.respond", id=req["id"], approved=True)
    await wait_idle(lb, a["id"])
    out = [json.loads(x) for x in (lb.tmp / "tool-calls.jsonl").read_text().splitlines()][-1]["text"]
    assert "FAKESSH" in out and "me@10.0.0.5" in out and "-p 2200" in out and out.rstrip().endswith("uptime") and "[exit code 0]" in out


async def test_stop_kills_the_run_and_withdraws_its_approval_prompt(client, monkeypatch):  # noqa: F811
    ws, lb = client
    a = mk_agent(lb, computers=["local"], browser=False, autonomy="ask_all")
    script(monkeypatch, [{"tool": "run_on_computer", "args": {"computer": "local", "command": "echo hi"}}, {"say": "never"}])
    n = len(ws.events)
    lb.svc.agents.run_now(a["id"])
    await ws.wait(lambda e: e["type"] == "approval.request", start=n)
    await ws.send(type="agents.stop", id=a["id"])
    await ws.wait(lambda e: e["type"] == "approval.resolved", start=n)                     # THIS agent's prompt disappears
    await wait_idle(lb, a["id"])
    saved = lb.svc.agents.store.get(a["id"])
    assert saved["fails"] == 0 and "stopped" in saved["last_status"]                        # a user stop is not a failure
    assert lb.svc.approvals.pending() == []


async def test_global_kill_switch_stops_every_agent(client, monkeypatch):  # noqa: F811
    ws, lb = client
    script(monkeypatch, [{"sleep": 20}, {"say": "x"}])
    ids = [mk_agent(lb, name=f"A{i}")["id"] for i in range(2)]
    for i in ids:
        lb.svc.agents.run_now(i)
    await asyncio.sleep(1.0)
    assert len(lb.svc.agents.sessions) == 2
    lb.svc.kill.trigger("Esc Esc")
    for i in ids:
        await wait_idle(lb, i, 15)
    lb.svc.kill.reset()


async def test_concurrency_is_capped(client, monkeypatch):  # noqa: F811
    ws, lb = client
    lb.svc.settings.update({"agents_max_concurrent": 2})
    script(monkeypatch, [{"sleep": 1.5}, {"say": "x"}])
    ids = [mk_agent(lb, name=f"A{i}")["id"] for i in range(4)]
    for i in ids:
        lb.svc.agents.run_now(i)
    peak = 0
    deadline = time.time() + 40
    while lb.svc.agents.sessions and time.time() < deadline:
        running = sum(1 for s in lb.svc.agents.sessions.values() if s.phase == "running")
        peak = max(peak, running)
        await asyncio.sleep(0.05)
    assert peak == 2 and all(lb.svc.agents.store.get(i)["runs"] == 1 for i in ids)           # never more than 2 at once, but all four finish


async def test_three_failures_pause_the_agent_and_tell_the_user(client, monkeypatch):  # noqa: F811
    ws, lb = client
    script(monkeypatch, [{"say": "x"}], auth={"loggedIn": False, "authMethod": "", "apiProvider": ""})
    lb.svc.cli.invalidate()
    a = mk_agent(lb, mode="schedule", interval_min=1)
    for _ in range(3):
        lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"]); lb.svc.cli.invalidate()
    saved = lb.svc.agents.store.get(a["id"])
    assert saved["fails"] == 3 and saved["enabled"] is False and saved["next_run"] is None and "Not signed in" in saved["last_status"]
    await asyncio.sleep(0.4)                                                              # let the event reach the socket
    assert any(e["type"] == "agent.notify" and "Paused" in e["title"] for e in ws.events)
    assert lb.svc.agents.tick() == []                                                      # and it does not wake up again by itself


async def test_chatgpt_agent_uses_codex_with_its_own_mcp_url(client, monkeypatch):  # noqa: F811
    ws, lb = client
    host = FakeBrowserHost(lb); await host.start()
    a = mk_agent(lb, provider="chatgpt")
    gscript(monkeypatch, [{"say": "Looking."}, {"tool": "browser_open", "args": {"url": "https://news.example.com/"}}, {"tool": "remember", "args": {"note": "gpt was here"}}, {"say": "Done."}])
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    call = codex_log(lb)[-1]
    assert call["overrides"]["mcp_servers.osagent.url"].endswith(f"/mcp/agent/{a['id']}") and call["token_in_argv"] is False and call["overrides"]["features.shell_tool"] is False
    assert "gpt was here" in lb.svc.agents.store.memory(a["id"]) and any(c == "open" for _, c, _ in host.requests)
    assert lb.svc.agents.store.get(a["id"])["last_status"] == "done"
    await host.stop()


async def test_websocket_management_of_agents_and_computers(client):  # noqa: F811
    ws, lb = client
    n = len(ws.events)
    await ws.send(type="computers.save", name="Office PC", host="office.local", user="me", port=22)
    cs = await ws.wait(lambda e: e["type"] == "computers" and len(e["computers"]) == 2, start=n)
    cid = cs["computers"][1]["id"]
    await ws.send(type="computers.save", name="Bad", host="-oProxyCommand=x")
    assert "Computer:" in (await ws.wait(lambda e: e["type"] == "error", start=n))["message"]
    await ws.send(type="agents.save", name="Helper", role="Help me", provider="chatgpt", mode="schedule", interval_min=15, browser=True, computers=["local", cid, "ghost"], autonomy="ask_risky", enabled=False)
    ag = (await ws.wait(lambda e: e["type"] == "agents" and e["agents"], start=n))["agents"][0]
    assert ag["name"] == "Helper" and ag["computers"] == ["local", cid] and ag["enabled"] is False and "inbox" not in ag
    await ws.send(type="agents.message", id=ag["id"], text="hello")
    await ws.send(type="agents.log", id=ag["id"])
    lg = await ws.wait(lambda e: e["type"] == "agents.log", start=n)
    assert any(x["kind"] == "user" and x["text"] == "hello" for x in lg["entries"])
    await ws.send(type="agents.memory", id=ag["id"], text="- remember this")
    await asyncio.sleep(0.3)
    assert lb.svc.agents.store.memory(ag["id"]) == "- remember this"
    await ws.send(type="computers.delete", id=cid)                                         # removing a computer revokes it from every agent
    await asyncio.sleep(0.4)
    assert lb.svc.agents.store.get(ag["id"])["computers"] == ["local"]
    await ws.send(type="agents.delete", id=ag["id"])
    await asyncio.sleep(0.4)
    assert lb.svc.agents.store.list() == []


# --------------------------------------------------------------------------- the agent browser's address policy (Electron side, pure TypeScript module)
def test_agent_browser_address_policy():
    import shutil
    import subprocess
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    if not shutil.which("node") or not (root / "dist-electron" / "urlPolicy.js").exists():
        pytest.skip("needs node and `npm run build:electron`")
    r = subprocess.run(["node", str(root / "scripts" / "test_url_policy.cjs")], capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "url policy ok" in r.stdout
