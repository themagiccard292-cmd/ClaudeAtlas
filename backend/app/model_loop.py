"""Lets any model from API Providers or Local Models drive the agents and the OS agent.

The desktop app answers one model step at a time (`model.step`: the conversation in, text and tool calls out); this module
runs the tools and asks again until the model is done. The tools are the very same objects Claude and ChatGPT use, so the
approvals, Privacy Guard, budgets and kill switch apply unchanged. API keys stay in the desktop app and are never seen here.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

log = logging.getLogger("model_loop")

STEP_TIMEOUT = 3600.0  # a slow computer may need many minutes for one answer; Stop and the run's own time limit end it sooner
KEEP_SHOTS, MAX_SHOTS = 2, 6  # old screenshots are dropped in batches (not one by one, so prompt caches stay useful)
MAX_TOOL_TEXT = 30_000
MAX_BAD_CALLS = 6  # unusable tool calls in a row before the run is given up
STOPPED = "Stopped by the user before this finished."
_TOO_LONG = re.compile(r"context|too (long|large|many tokens)|maximum.*tokens|exceed", re.I)


def valid_ref(v: Any) -> dict | None:
    """{providerId, modelId, name} of a model in the app, or None."""
    if not isinstance(v, dict):
        return None
    pid, mid = str(v.get("providerId") or "").strip(), str(v.get("modelId") or "").strip()
    if not pid or not mid or len(pid) > 80 or len(mid) > 300:
        return None
    return {"providerId": pid, "modelId": mid, "name": (" ".join(str(v.get("name") or mid).split()))[:120]}


@dataclass
class Loop:
    bridge: Any
    ref: dict
    tools: Any  # OsTools or AgentTools: .call(name, args) -> ToolOutput
    specs: list[dict]
    instructions: str
    turns: list[dict] = field(default_factory=list)
    on_delta: Callable[[str], None] = lambda t: None
    on_text: Callable[[str], None] = lambda t: None
    on_retry: Callable[[], None] = lambda: None  # the text streamed so far for this step will be written again
    on_usage: Callable[[int, int], None] = lambda used, window: None
    grace: float = 8.0  # how long a tool that is already running may take to wind down after Stop

    over: Callable[[], bool] = lambda: False  # the budget is used up: the model gets two more answers to wrap up

    text: str = ""
    steps: int = 0
    _task: asyncio.Future | None = None
    _stopped: bool = False
    _in_tool: bool = False

    def stop(self) -> None:
        """Ends the run. Must be called on the event loop."""
        self._stopped = True
        t = self._task
        if t is None or t.done():
            return
        if self._in_tool:  # the kill switch / stop event makes tools return by themselves; do not wait forever for one that does not
            asyncio.get_running_loop().call_later(self.grace, t.cancel)
        else:
            t.cancel()

    async def _wait(self, coro: Awaitable, tool: bool = False) -> Any:
        """Await something Stop can end. Returns None when it was ended."""
        self._task, self._in_tool = asyncio.ensure_future(coro), tool
        try:
            return await self._task
        except asyncio.CancelledError:
            if self._stopped:
                return None
            self._task.cancel()
            raise
        finally:
            self._task = None

    async def describe(self) -> dict:
        return await self.bridge.call("model", "model.describe", {"ref": self.ref}, timeout=30, what="the app") or {}

    async def _step(self) -> dict | None:
        args = {"ref": self.ref, "instructions": self.instructions, "tools": self.specs, "turns": self.turns}
        return await self._wait(self.bridge.call("model", "model.step", args, timeout=STEP_TIMEOUT, on_delta=self.on_delta, what="the model"))

    async def run(self, prompt: str) -> str:
        """Work on `prompt` until the model is finished. Returns an error text, or '' when it ended normally (or was stopped)."""
        self.turns.append({"role": "user", "text": prompt})
        try:
            return await self._run()
        finally:
            if self.turns and self.turns[-1]["role"] == "user":  # never answered: leave the conversation as it was
                self.turns.pop()

    async def _run(self) -> str:
        bad = extra = 0
        while not self._stopped:
            try:
                r = await self._step()
            except RuntimeError as e:
                if not self.steps or self._stopped:  # the very first answer failed: a wrong key, no credit, a model that does not fit...
                    return "" if self._stopped else str(e)
                # Well into the work: one hiccup must not throw it away.
                if _TOO_LONG.search(str(e)):
                    self._shrink(hard=True)
                else:
                    await self._wait(asyncio.sleep(2))
                if self._stopped:
                    break
                self.on_retry()
                try:
                    r = await self._step()
                except RuntimeError as e2:
                    return str(e2)
            if r is None or self._stopped:
                break
            self.steps += 1
            text, calls, stop = str(r.get("text") or ""), r.get("calls") or [], r.get("stop")
            turn: dict = {"role": "assistant", "text": text}
            if calls:
                turn["calls"] = calls
                if r.get("raw") is not None:
                    turn["raw"] = r["raw"]
            if text.strip():
                self.text = text
                self.on_text(text)
            if text.strip() or calls:
                self.turns.append(turn)
            usage = r.get("usage") or {}
            used, window = int(usage.get("input") or 0) + int(usage.get("output") or 0), int(r.get("context") or 0)
            if used and window:
                self.on_usage(used, window)
            if stop == "refusal":
                return "the model declined to continue with this task."
            if stop == "length":
                return "the model’s answer was cut off because it reached its length limit. Try a model with a larger context, or a smaller task."
            if not calls:
                return "" if text.strip() else "the model gave an empty answer. Try again, or choose another model."
            for c in calls:
                name, invalid = str(c.get("name") or ""), c.get("invalid")
                if self._stopped:
                    self._result(c, STOPPED, error=True)
                    continue
                if invalid or not isinstance(c.get("arguments"), dict):
                    bad += 1
                    self._result(c, f"The arguments of this call were not valid JSON, so nothing was done. Send the call again with one JSON object as its arguments. You sent: {str(invalid)[:300]}", error=True)
                    continue
                out = await self._wait(self.tools.call(name, c["arguments"]), tool=True)
                if out is None:
                    self._result(c, STOPPED, error=True)
                    continue
                bad = bad + 1 if out.is_error and out.text.startswith(("Unknown tool", "You were not given the tool")) else 0
                self._result(c, out.text, error=out.is_error, image=out.shot.jpeg if out.shot is not None else None)
            if bad >= MAX_BAD_CALLS:
                return "this model keeps sending tool calls that can’t be used. Choose a model that is better at using tools."
            if self.over():
                extra += 1
                if extra > 2:
                    return ""
            self._drop_shots()
            if window and used > window * 0.75:
                self._shrink(hard=used > window * 0.88)
        return ""

    def _result(self, call: dict, text: str, error: bool = False, image: bytes | None = None) -> None:
        if len(text) > MAX_TOOL_TEXT:
            text = text[: MAX_TOOL_TEXT // 2] + "\n… (shortened) …\n" + text[-MAX_TOOL_TEXT // 2:]
        t: dict = {"role": "tool", "id": call.get("id"), "name": call.get("name"), "text": text}
        if error:
            t["error"] = True
        if image:
            t["image"] = base64.b64encode(image).decode("ascii")
        self.turns.append(t)

    # ---- keeping the conversation small ------------------------------------------------
    def _edited(self) -> None:
        """Earlier turns changed: provider data that is only valid for the exact original conversation must not be sent again."""
        for t in self.turns:
            if "raw" in t:
                t["stale"] = True

    def _drop_shots(self, force: bool = False) -> None:
        shots = [t for t in self.turns if t.get("image")]
        if len(shots) <= (KEEP_SHOTS if force else MAX_SHOTS):
            return
        for t in shots[:-KEEP_SHOTS]:
            del t["image"]
            t["text"] = f"{t['text']}\n(an older screenshot, no longer shown)"
        self._edited()

    def _shrink(self, hard: bool = False) -> None:
        """The conversation is close to the model's limit: shorten old tool results, then (hard) forget the oldest steps."""
        self._drop_shots(force=True)
        tools = [t for t in self.turns if t["role"] == "tool"]
        for t in tools[:-4]:
            if len(t["text"]) > 500:
                t["text"] = t["text"][:400] + "\n… (shortened to save space)"
        if hard:
            for t in tools[-4:]:
                if len(t["text"]) > 4000:
                    t["text"] = t["text"][:3000] + "\n… (shortened to save space)"
            starts = [i for i, t in enumerate(self.turns) if t["role"] == "assistant"]
            if len(starts) >= 6:  # whole steps only: a tool result without its call is an error for every provider
                last_user = max(i for i, t in enumerate(self.turns) if t["role"] == "user")
                cut = starts[len(starts) // 2]
                keep = [t for t in self.turns[:cut] if t["role"] == "user"] if last_user < cut else [self.turns[0]]
                keep = [dict(keep[0]), *keep[1:]][-3:]
                keep[-1] = {**keep[-1], "text": keep[-1]["text"] + "\n\n(Some earlier steps of this work were removed to save space. Check the current state before you go on.)"}
                self.turns[:cut] = keep
        self._edited()


def forget_raw(turns: list[dict]) -> list[dict]:
    """The same conversation for a different model: another model's private data means nothing to it."""
    return [{k: v for k, v in t.items() if k not in ("raw", "stale")} for t in turns]
