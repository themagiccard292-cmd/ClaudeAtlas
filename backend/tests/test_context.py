"""Context-window percentage (v2.2): Claude reports real usage; ChatGPT (Codex) is an estimate from per-turn totals."""
from __future__ import annotations

import json

import pytest

from app.claude_cli import parse_stream_line
from app.codex_cli import CODEX_DEFAULT_WINDOW, codex_window, parse_codex_line
from test_chatgpt import gscript
from test_e2e import client, items, script  # noqa: F401


# --------------------------------------------------------------------------- unit
def test_claude_usage_and_window_are_parsed():
    a = {"type": "assistant", "message": {"model": "claude-x", "content": [{"type": "text", "text": "hi"}], "usage": {"input_tokens": 3, "cache_creation_input_tokens": 100, "cache_read_input_tokens": 9000, "output_tokens": 7}}}
    evs = parse_stream_line(json.dumps(a))
    assert evs[0] == {"kind": "usage", "used": 9110, "model": "claude-x"} and evs[1]["kind"] == "assistant_text"
    assert [e["kind"] for e in parse_stream_line(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "x"}]}}))] == ["assistant_text"]   # no usage: unchanged
    sub = {**a, "parent_tool_use_id": "t1"}
    assert parse_stream_line(json.dumps(sub)) == []                                                                              # sub-agent chatter is still ignored
    r = parse_stream_line(json.dumps({"type": "result", "subtype": "success", "result": "ok", "modelUsage": {"m1": {"contextWindow": 200000}, "m2": {"contextWindow": 1000000}}}))[0]
    assert r["context_window"] == 1_000_000
    assert parse_stream_line(json.dumps({"type": "result", "subtype": "success", "result": "ok"}))[0]["context_window"] == 0


def test_codex_windows_and_steps():
    assert codex_window("gpt-6.2-sol") == 500_000 and codex_window("GPT-6.2-ASTRA") == 272_000
    assert codex_window("") == CODEX_DEFAULT_WINDOW and codex_window("something-new") == CODEX_DEFAULT_WINDOW
    done = {"type": "item.completed", "item": {"id": "i", "type": "mcp_tool_call", "server": "osagent", "tool": "click", "status": "completed"}}
    assert parse_codex_line(json.dumps(done)) == [{"kind": "step"}]
    failed = {**done, "item": {**done["item"], "status": "failed"}}
    assert [e["kind"] for e in parse_codex_line(json.dumps(failed))] == ["step", "mcp_failed"]
    assert [e["kind"] for e in parse_codex_line(json.dumps({"type": "item.completed", "item": {"id": "w", "type": "web_search"}}))][0] == "step"


# --------------------------------------------------------------------------- end to end
def ctx_events(ws, provider=None):
    return [e for e in ws.events if e["type"] == "context" and (provider is None or e["provider"] == provider)]


async def test_claude_context_is_real_and_uses_the_models_own_window(client, monkeypatch):  # noqa: F811
    ws, lb = client
    monkeypatch.setenv("FAKE_CLAUDE_USAGE", json.dumps({"input_tokens": 1000, "cache_read_input_tokens": 49000, "output_tokens": 0}))
    monkeypatch.setenv("FAKE_CLAUDE_WINDOW", "1000000")
    script(monkeypatch, [{"say": "hello"}])
    await ws.send(type="chat.send", chat_id=None, provider="claude", text="hi")
    cid = (await ws.wait(lambda e: e["type"] == "chat.opened"))["chat"]["id"]
    await ws.wait(lambda e: e["type"] == "run.finished")
    evs = ctx_events(ws, "claude")
    assert evs[0]["used"] == 50000 and evs[0]["window"] == 200000 and evs[0]["percent"] == 25 and evs[0]["approx"] is False     # first guess: 200k
    assert evs[-1]["window"] == 1_000_000 and evs[-1]["percent"] == 5 and evs[-1]["chat_id"] == cid                          # corrected by Claude Code's own number
    saved = lb.svc.chats.get(cid)["context"]["claude"]
    assert saved == {"used": 50000, "window": 1_000_000, "approx": False}
    n = len(ws.events)                                                                                                         # next message in the same chat starts from the known window
    await ws.send(type="chat.send", chat_id=cid, text="again")
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    later = [e for i, e in enumerate(ws.events) if i >= n and e["type"] == "context" and e["provider"] == "claude"]
    assert later and later[0]["window"] == 1_000_000


async def test_chatgpt_context_is_an_estimate_per_request(client, monkeypatch):  # noqa: F811
    ws, lb = client
    lb.svc.settings.update({"chatgpt_model": "gpt-6.2-sol"})
    monkeypatch.setenv("FAKE_CODEX_USAGE", json.dumps({"input_tokens": 90000, "cached_input_tokens": 80000, "output_tokens": 1000}))
    gscript(monkeypatch, [{"say": "looking"}, {"tool": "screenshot"}, {"tool": "screenshot"}, {"say": "done"}])
    await ws.send(type="chat.send", chat_id=None, provider="chatgpt", text="go")
    cid = (await ws.wait(lambda e: e["type"] == "chat.opened"))["chat"]["id"]
    await ws.wait(lambda e: e["type"] == "run.finished")
    (e,) = ctx_events(ws, "chatgpt")
    # 2 tool calls -> 3 requests: 90000 / 3 + 1000 output
    assert e["used"] == 31000 and e["window"] == 500_000 and e["percent"] == 6 and e["approx"] is True
    assert lb.svc.chats.get(cid)["context"]["chatgpt"]["approx"] is True


async def test_contexts_are_kept_per_provider_and_clamped(client, monkeypatch):  # noqa: F811
    ws, lb = client
    monkeypatch.setenv("FAKE_CLAUDE_USAGE", json.dumps({"input_tokens": 300000}))     # larger than the window
    script(monkeypatch, [{"say": "c"}])
    await ws.send(type="chat.send", chat_id=None, provider="claude", text="one")
    cid = (await ws.wait(lambda e: e["type"] == "chat.opened"))["chat"]["id"]
    await ws.wait(lambda e: e["type"] == "run.finished")
    assert ctx_events(ws, "claude")[0]["percent"] == 100                                # never above 100
    gscript(monkeypatch, [{"say": "g"}])
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=cid, provider="chatgpt", text="two")
    await ws.wait(lambda e: e["type"] == "run.finished", start=n)
    ctx = lb.svc.chats.get(cid)["context"]
    assert set(ctx) == {"claude", "chatgpt"} and ctx["claude"]["used"] == 300000 and ctx["chatgpt"]["approx"] is True   # a chat keeps one meter per AI
    await ws.send(type="chat.load", id=cid)
    opened = await ws.wait(lambda e: e["type"] == "chat.opened" and e["chat"]["id"] == cid, start=n)
    assert "context" in opened["chat"]                                                  # reopening a chat brings its meters back
