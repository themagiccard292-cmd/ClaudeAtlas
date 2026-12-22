"""Agents and the OS Agent on models from API Providers / Local Models: the desktop app (faked here) answers one step at a
time, the backend runs the real tools."""
from __future__ import annotations

import asyncio
import json

import pytest
from test_agents import FakeBrowserHost, events, mk_agent, wait_idle
from test_e2e import client, items  # noqa: F401

from app.agents import AgentStore
from app.config import Settings
from app.model_loop import Loop, forget_raw, valid_ref
from app.osagent_tools import ToolOutput
from app.screen import Shot

REF = {"providerId": "p1", "modelId": "m-1", "name": "Mock One"}


class ModelHost(FakeBrowserHost):
    """Plays the desktop app, including `model.step`. `steps` = answers in order (a dict, an Exception, or a function of the args)."""

    def __init__(self, lb, steps, info=None):
        super().__init__(lb, self.handle)
        self.steps, self.info, self.seen = list(steps), {"tools": True, "images": True, **(info or {})}, []

    def handle(self, cmd, args):
        if cmd == "model.describe":
            return self.info
        if cmd != "model.step":
            return self.default(cmd, args)
        self.seen.append(json.loads(json.dumps(args)))
        s = self.steps.pop(0)
        s = s(args) if callable(s) else s
        if isinstance(s, Exception):
            raise s
        return s


def say(text, **kw):
    return {"text": text, "calls": [], "stop": "end", "usage": {"input": 100, "output": 10}, "context": 1000, **kw}


def use(name, args=None, text="", id="c1", **kw):
    return {"text": text, "calls": [{"id": id, "name": name, "arguments": args or {}}], "stop": "tools", "usage": {"input": 100, "output": 10}, "context": 1000, "raw": {"r": 1}, **kw}


async def idle(lb, timeout=15):
    for _ in range(int(timeout / 0.05)):
        await asyncio.sleep(0.05)
        if not lb.svc.runner.active:
            return
    raise AssertionError("still running")


# --------------------------------------------------------------------------- the OS Agent
async def test_os_agent_runs_the_real_tools_and_remembers_the_chat(client):  # noqa: F811
    ws, lb = client
    lb.svc.settings.update({"other_model": REF})
    host = ModelHost(lb, [use("click", {"x": 100, "y": 50}, "Clicking the button."), say("Clicked it."), say("You are welcome.")]); await host.start()
    await ws.send(type="chat.send", chat_id=None, text="Click the button", provider="other")
    await asyncio.sleep(0.2); await idle(lb)
    chat = lb.svc.chats.get(lb.svc.chats.list()[0]["id"])
    assert chat["provider"] == "other" and lb.svc.chats.list()[0]["model"] == "Mock One"
    roles = [(i["role"], i.get("text") or i.get("tool")) for i in chat["items"]]
    assert roles == [("user", "Click the button"), ("assistant", "Clicking the button."), ("action", "click"), ("assistant", "Clicked it.")]
    assert chat["items"][1]["model"] == "Mock One" and chat["items"][2]["status"] == "done"
    assert any(c[0] in ("click", "down", "button") or "down" in str(c) for c in lb.drv.calls)
    first, second = host.seen
    assert {t["name"] for t in first["tools"]} >= {"click", "request_approval"} and "Call them by those names" in first["instructions"] and "cannot see pictures" not in first["instructions"]
    assert second["turns"][1]["raw"] == {"r": 1} and second["turns"][2]["role"] == "tool" and second["turns"][2]["image"]
    assert chat["context"]["other"]["window"] == 1000
    # the next message continues the same conversation, with the tool results still in it
    await ws.send(type="chat.send", chat_id=chat["id"], text="Thanks", provider="other")
    await asyncio.sleep(0.2); await idle(lb)
    assert [t["role"] for t in host.seen[2]["turns"]] == ["user", "assistant", "tool", "assistant", "user"] and host.seen[2]["turns"][-1]["text"] == "Thanks"
    await host.stop()


async def test_os_agent_risky_actions_still_ask(client):  # noqa: F811
    ws, lb = client
    lb.svc.settings.update({"other_model": REF})
    host = ModelHost(lb, [use("request_approval", {"action": "Delete the file"}), say("Denied, so I stopped.")]); await host.start()
    await ws.send(type="chat.send", chat_id=None, text="Delete it", provider="other")
    for _ in range(100):
        await asyncio.sleep(0.05)
        if ws.of("approval.request"):
            break
    await ws.send(type="approval.respond", id=ws.of("approval.request")[0]["id"], approved=False)
    await idle(lb)
    assert "DENIED" in host.seen[1]["turns"][-1]["text"]
    await host.stop()


async def test_os_agent_stop_ends_the_model_request(client):  # noqa: F811
    ws, lb = client
    lb.svc.settings.update({"other_model": REF})
    host = ModelHost(lb, []); host.handler = lambda cmd, args: host.info if cmd == "model.describe" else (_ for _ in ()).throw(AssertionError("unused"))
    real = host.ws
    await host.start()
    host._task.cancel()  # answer by hand: describe, then never answer the step

    async def serve():
        done = set()
        while True:
            for e in list(host.ws.events):
                if e["type"] == "browser.request" and e["id"] not in done:
                    done.add(e["id"])
                    if e["cmd"] == "model.describe":
                        await host.ws.send(type="browser.response", id=e["id"], ok=True, result=host.info)
                    else:
                        await host.ws.send(type="browser.delta", id=e["id"], text="Let me ")
            await asyncio.sleep(0.02)

    host._task = asyncio.create_task(serve())
    await ws.send(type="chat.send", chat_id=None, text="Do something long", provider="other")
    await asyncio.sleep(0.6)
    assert lb.svc.runner.active
    await ws.send(type="agent.stop")
    await idle(lb, 5)
    assert events(host.ws, "browser.cancel") or await asyncio.sleep(0.3) or events(host.ws, "browser.cancel")
    chat = lb.svc.chats.get(lb.svc.chats.list()[0]["id"])
    said = next(i for i in chat["items"] if i["role"] == "assistant")
    assert said["text"] == "Let me " and said["streaming"] is False and chat["items"][-1]["text"].startswith("Stopped")
    assert real is None
    await host.stop()


async def test_os_agent_explains_what_is_missing(client):  # noqa: F811
    ws, lb = client
    host = ModelHost(lb, [RuntimeError("OpenAI rejected the API key.")]); await host.start()
    await ws.send(type="chat.send", chat_id=None, text="Hi", provider="other")
    await asyncio.sleep(0.2); await idle(lb)
    assert "Choose a model" in lb.svc.chats.get(lb.svc.chats.list()[0]["id"])["items"][-1]["text"]
    lb.svc.settings.update({"other_model": REF})
    await ws.send(type="chat.send", chat_id=None, text="Hi again", provider="other")
    await asyncio.sleep(0.2); await idle(lb)
    texts = [c["items"][-1]["text"] for c in (lb.svc.chats.get(x["id"]) for x in lb.svc.chats.list())]
    assert "Mock One: OpenAI rejected the API key." in texts
    host.info["tools"] = False
    await ws.send(type="chat.send", chat_id=None, text="Third", provider="other")
    await asyncio.sleep(0.2); await idle(lb)
    assert any("can’t use tools" in c["items"][-1]["text"] for c in (lb.svc.chats.get(x["id"]) for x in lb.svc.chats.list()))
    await host.stop()


# --------------------------------------------------------------------------- background agents
async def test_agent_on_an_app_model_uses_its_own_browser_and_memory(client):  # noqa: F811
    ws, lb = client
    host = ModelHost(lb, [use("browser_open", {"url": "https://news.example.com/"}), use("remember", {"note": "sky is blue"}), use("click", {"x": 1, "y": 1}), say("The sky is blue.")]); await host.start()
    a = mk_agent(lb, provider="other", model_ref=REF)
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    assert lb.svc.agents.store.get(a["id"])["last_status"] == "done" and "sky is blue" in lb.svc.agents.store.memory(a["id"])
    assert "Top story" in host.seen[1]["turns"][-1]["text"] and "click" not in [t["name"] for t in host.seen[0]["tools"]]
    assert host.seen[3]["turns"][-1]["error"]  # a tool it was never given does nothing
    assert not lb.drv.calls
    assert any(e["kind"] == "say" and e["text"] == "The sky is blue." for e in lb.svc.agents.store.read_log(a["id"]))
    await host.stop()


async def test_agent_budget_and_failures(client):  # noqa: F811
    ws, lb = client
    lb.svc.agents.max_calls = 2
    host = ModelHost(lb, [use("recall")] * 30); await host.start()
    a = mk_agent(lb, provider="other", model_ref=REF)
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    assert len(host.seen) <= 6  # a model that never stops calling is ended soon after its budget
    host.steps = [RuntimeError("No credit left.")]
    lb.svc.agents.run_now(a["id"]); await wait_idle(lb, a["id"])
    assert lb.svc.agents.store.get(a["id"])["last_status"] == "No credit left." and lb.svc.agents.store.get(a["id"])["fails"] == 1
    await host.stop()


def test_agent_definition_with_a_model(tmp_path):
    from app.agents import AgentStore, _valid

    base = {"name": "A", "role": "B", "provider": "other"}
    with pytest.raises(ValueError):
        _valid(base, set())
    assert _valid({**base, "model_ref": {**REF, "key": "secret"}}, set())["model_ref"] == REF
    assert "model_ref" not in _valid({**base, "provider": "claude", "model_ref": REF}, set())
    st = AgentStore(tmp_path)
    a = st.save({**base, "model_ref": REF}, set())
    assert "model_ref" not in st.save({**base, "provider": "claude"}, set(), a["id"])
    assert valid_ref({"providerId": "", "modelId": "x"}) is None and valid_ref("x") is None
    assert Settings.model_validate({"provider": "other", "other_model": REF}).other_model.name == "Mock One"


# --------------------------------------------------------------------------- the loop itself
class Bridge:
    def __init__(self, steps):
        self.steps, self.turns = list(steps), []

    async def call(self, agent, cmd, args, **kw):
        self.turns.append(json.loads(json.dumps(args["turns"])))
        s = self.steps.pop(0)
        if isinstance(s, Exception):
            raise s
        return s


class Tools:
    def __init__(self, text="ok", shot=None):
        self.calls, self.text, self.shot = [], text, shot

    async def call(self, name, args):
        self.calls.append((name, args))
        return ToolOutput(self.text, self.shot)


def mk(steps, tools=None, **kw):
    b, t = Bridge(steps), tools or Tools()
    return Loop(b, REF, t, [], "", **kw), b, t


async def test_unusable_calls_go_back_to_the_model_and_do_not_run():
    broken = {**use("x"), "calls": [{"id": "1", "name": "click", "arguments": {}, "invalid": '{"x": 1,'}]}
    loop, b, t = mk([broken, use("click", {"x": 1}), say("Done")])
    assert await loop.run("go") == "" and t.calls == [("click", {"x": 1})] and loop.text == "Done"
    assert "not valid JSON" in b.turns[1][-1]["text"] and b.turns[1][-1]["error"]
    loop, b, t = mk([broken] * 20)
    assert "can’t be used" in await loop.run("go") and len(b.turns) == 6


async def test_a_hiccup_in_the_middle_is_retried_once():
    loop, b, _ = mk([use("a"), RuntimeError("The connection dropped."), say("Done")])
    assert await loop.run("go") == "" and b.turns[1] == b.turns[2]
    loop, b, _ = mk([RuntimeError("bad key"), say("never")])
    assert await loop.run("go") == "bad key" and len(b.turns) == 1 and loop.turns == []
    loop, *_ = mk([{**say("half an ans"), "stop": "length"}])
    assert "cut off" in await loop.run("go")
    loop, *_ = mk([say("")])
    assert "empty answer" in await loop.run("go")


async def test_old_screenshots_are_dropped_in_batches():
    shot = Shot(jpeg=b"\xff\xd8x", width=1, height=1, scale=1, phys_width=1, phys_height=1, thumb=b"")
    loop, b, _ = mk([use("a", id=f"c{i}") for i in range(12)] + [say("Done")], Tools(shot=shot))
    assert await loop.run("go") == ""
    counts = [sum(1 for t in turns if t.get("image")) for turns in b.turns]
    assert max(counts) == 6 and counts[7] == 2
    assert not any(t.get("stale") for t in b.turns[6]) and all(t["stale"] for t in b.turns[7] if "raw" in t)
    assert not any("raw" in t or "stale" in t for t in forget_raw(loop.turns))


async def test_a_full_context_is_shortened_without_breaking_pairs():
    big = {"usage": {"input": 950, "output": 0}}
    loop, b, _ = mk([{**use("a", id=f"c{i}"), **big} for i in range(20)] + [say("Done")], Tools("y" * 9000))
    assert await loop.run("the job") == ""
    last = b.turns[-1]
    assert last[0]["text"].startswith("the job") and len(last) < 20
    asked = {c["id"] for t in last for c in t.get("calls", [])}
    assert asked == {t["id"] for t in last if t["role"] == "tool"}
    loop, b, _ = mk([use("a", id=f"c{i}") for i in range(8)] + [RuntimeError("maximum context length is 1000 tokens"), say("Done")], Tools("y" * 9000))
    assert await loop.run("the job") == "" and len(json.dumps(b.turns[-1])) < len(json.dumps(b.turns[-2])) / 2


async def test_stop_keeps_the_conversation_usable():
    class Slow(Tools):
        async def call(self, name, args):
            await asyncio.sleep(30)

    two = {**use("a"), "calls": [{"id": "1", "name": "a", "arguments": {}}, {"id": "2", "name": "b", "arguments": {}}]}
    loop, *_ = mk([two], Slow(), grace=0.05)
    task = asyncio.create_task(loop.run("go"))
    await asyncio.sleep(0.05)
    loop.stop()
    assert await asyncio.wait_for(task, 2) == ""
    assert [t["role"] for t in loop.turns] == ["user", "assistant", "tool", "tool"] and all("Stopped" in t["text"] for t in loop.turns[2:])


def test_agents_from_the_beta_keep_their_model(tmp_path):
    """The 4.1 beta kept provider "claude" on such an agent; reading that literally would spend the wrong account."""
    store = AgentStore(tmp_path)
    store.path.write_text(json.dumps([
        {"id": "a", "name": "A", "provider": "claude", "model_ref": {"providerId": "p1", "modelId": "m/x"}},
        {"id": "b", "name": "B", "provider": "chatgpt", "model_ref": None, "cli_model": ""}]))
    a, b = store.list()
    assert a["provider"] == "other" and a["model_ref"]["modelId"] == "m/x"
    assert b["provider"] == "chatgpt"


def test_each_agent_can_have_its_own_claude_or_chatgpt_model(tmp_path):
    store = AgentStore(tmp_path)
    base = {"name": "A", "role": "r", "provider": "claude"}
    a = store.save({**base, "cli_model": "opus"}, set())
    assert store.get(a["id"])["cli_model"] == "opus"
    assert "cli_model" not in store.save(base, set(), a["id"])  # back to the shared one
    for bad in ("--dangerously-skip-permissions", "a b", "x" * 90):
        with pytest.raises(ValueError):
            store.save({**base, "cli_model": bad}, set())
