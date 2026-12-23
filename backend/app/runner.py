"""Orchestrates an agent run: spawns `claude -p` (Claude Pro login) or `codex exec` (ChatGPT login) per chat,
relays its event stream to the UI, records the transcript, and implements stop / pause / voice-interrupt
(kill + resume)."""
from __future__ import annotations

import asyncio
import json
import logging
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from .claude_cli import CliManager, build_run_argv, parse_stream_line, sanitized_env
from .codex_cli import TOKEN_ENV, build_codex_argv, codex_window, parse_codex_line, sanitized_env as codex_env
from .config import Paths, SettingsStore
from .events import Hub
from .history import ChatStore
from .model_loop import Loop, forget_raw, valid_ref
from .osagent_tools import SERVER_NAME, TOOL_SPECS, OsTools, allowed_tool_names
from .procutil import kill_tree, popen_flags
from .prompts import LIVE_NOTE, system_prompt
from .safety import ApprovalManager, KillSwitch
from .screen import Shot

log = logging.getLogger("runner")


@dataclass
class Run:
    chat: dict
    provider: str = "claude"
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:10])
    proc: subprocess.Popen | None = None
    loop: Loop | None = None  # used instead of `proc` when a model from the app does the work
    model: str = ""  # that model's name
    session_id: str | None = None
    stop_reason: str = ""
    user_stopped: bool = False
    pending_interrupt: str | None = None
    final_text: str = ""
    failed: str = ""
    resume_failed: bool = False
    original_prompt: str = ""
    last_warning: str = ""
    steps: int = 0  # finished tool calls in the current turn (ChatGPT context estimate)
    ctx_window: int = 0
    heard: list[str] = field(default_factory=list)  # spoken words the AI has not been told yet
    live: bool = False  # its instructions explain live voice, so words can be passed on without restarting it
    auto_title: bool = False
    interrupt_item: str = ""  # what the transcript still has to show of the interruption (spoken words are there already)
    said: tuple[str, str] | None = None  # (sentence id, transcript item) of the sentence being spoken
    started: float = field(default_factory=time.time)


def write_private(path: Path, text: str) -> None:
    """Write a small file readable only by the current user (0600 where the OS supports it)."""
    import os

    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)


def _clip_args(args: dict) -> dict:
    out = {}
    for k, v in (args or {}).items():
        if isinstance(v, str) and len(v) > 600:
            v = v[:600] + f"… (+{len(v) - 600} chars)"
        elif isinstance(v, list):
            v = json.loads(json.dumps(v, default=str)[:1500]) if len(json.dumps(v, default=str)) <= 1500 else f"[{len(v)} items]"
        out[k] = v
    return out


AIS = ("claude", "chatgpt", "other")


class AgentRunner:
    def __init__(
        self,
        *,
        hub: Hub,
        settings: SettingsStore,
        chats: ChatStore,
        tools: OsTools,
        kill: KillSwitch,
        approvals: ApprovalManager,
        paths: Paths,
        cli: CliManager,
        mcp_url: Callable[[], str],
        mcp_token: str,
        codex: CliManager | None = None,
        bridge: Any = None,
    ) -> None:
        self.hub, self.settings, self.chats, self.tools = hub, settings, chats, tools
        self.kill, self.approvals, self.paths, self.cli = kill, approvals, paths, cli
        self.mcp_url, self.mcp_token = mcp_url, mcp_token
        self.codex = codex
        self.bridge = bridge
        self._kept: dict[str, tuple[str, int, list[dict]]] = {}  # chat -> (model, transcript length, conversation) for models without a session of their own
        self.run: Run | None = None
        self.state = "idle"
        self.on_finished: Callable[[str, str, str], None] | None = None  # (chat_id, status, final_text)
        self._task: asyncio.Task | None = None
        self._stream_item: dict | None = None
        self._lines: asyncio.Queue | None = None  # the CLI's unread output lines of the run in progress
        self._closed_stream: dict | None = None  # a streamed message a tool call interrupted before its final text arrived
        self._tool_items: dict[str, str] = {}
        self._last_save = 0.0
        self._loop: asyncio.AbstractEventLoop | None = None
        kill.on_trigger(self._on_kill_threadsafe)
        tools.on_over_budget = self._budget_stop
        tools.heard, tools.hold, tools.talking = self._take_heard, self._sentence_end, lambda: self.speaking
        self.live_code = uuid.uuid4().hex[:8]
        self._speaking_until = 0.0

    # ------------------------------------------------------------------ work while the user speaks (live_voice.py)
    @property
    def speaking(self) -> bool:
        return time.monotonic() < self._speaking_until

    def set_speaking(self, on: bool) -> None:
        self._speaking_until = time.monotonic() + 20 if on else 0.0  # renewed with every bit of speech; never holds for long if the UI goes away

    def _take_heard(self) -> str:
        run = self.run
        if not run or not run.heard:
            return ""
        text, run.heard = " ".join(run.heard), []
        return f"[Live voice {self.live_code}] {'The user is still talking' if self.speaking else 'The user has finished the sentence'}. New words: {text}"

    async def _sentence_end(self) -> str:
        while self.speaking:
            await self.kill.agate()
            await asyncio.sleep(0.05)
        await self.kill.agate()
        return self._take_heard()

    async def add_words(self, uid: str, text: str, shown: str) -> bool:
        """Words spoken while a run is in progress. False = this run can't take them that way (interrupt it instead)."""
        run = self.run
        if not run or run.user_stopped or run.pending_interrupt or not run.live:
            return False
        run.heard.append(text)
        self.show_words(uid, shown)
        return True

    def show_words(self, uid: str, shown: str) -> None:
        run = self.run
        if not run:
            return
        if run.said and run.said[0] == uid:
            self._patch_item(run.said[1], text=shown)
            if run.auto_title:
                run.chat["title"] = self._title(shown)
                self.hub.emit("chats", chats=self.chats.list())
        else:
            run.auto_title = False
            run.said = (uid, self._add_item({"role": "user", "text": shown})["id"])

    @staticmethod
    def _title(text: str) -> str:
        flat = " ".join(text.split())
        return (flat[:48].rstrip() + "…" if len(flat) > 50 else flat) or "New chat"

    # ------------------------------------------------------------------ public API
    @property
    def active(self) -> bool:
        return self.run is not None

    async def send(self, chat_id: str | None, text: str, provider: str | None = None, spoken: str | None = None) -> dict:
        text = text.strip()
        if not text:
            return {"ok": False, "error": "empty message"}
        self._loop = asyncio.get_running_loop()
        if self.run:  # steer a run in progress (e.g. typed or spoken interruption)
            await self.interrupt_with(text)
            return {"ok": True, "chat_id": self.run.chat["id"], "injected": True}
        chat = (self.chats.get(chat_id) if chat_id else None) or self.chats.create(provider=provider or self.settings.value.provider)
        self._task = asyncio.create_task(self._main(chat, text, provider, spoken))
        return {"ok": True, "chat_id": chat["id"], "injected": False}

    async def stop(self, reason: str = "Stopped by you") -> None:
        run = self.run
        if not run:
            return
        run.user_stopped = True
        run.stop_reason = reason
        run.pending_interrupt = None
        self.kill.trigger(reason)  # -> _on_kill: halts input threads, ends the CLI process

    def pause(self) -> None:
        if self.run and self.state == "running":
            self.kill.pause()
            self._set_state("paused")

    def resume(self) -> None:
        if self.run and self.state == "paused":
            self.kill.resume()
            self._set_state("running")

    async def interrupt_with(self, text: str, said: tuple[str, str] | None = None) -> None:
        """New instruction mid-run: abort the current CLI process and continue the same session."""
        run = self.run
        if not run or run.user_stopped:  # a message that arrives after Stop must NOT restart the run
            return
        run.pending_interrupt = " ".join([*run.heard, text])
        run.heard = []
        run.interrupt_item = "" if said else text
        if said:
            self.show_words(*said)
        self.kill.resume()
        self.kill.trigger("interrupted")  # releases anything waiting in the pause gate / approvals

    async def wait_idle(self, timeout: float = 30.0) -> None:
        if self._task:
            await asyncio.wait_for(asyncio.shield(self._task), timeout)

    # ------------------------------------------------------------------ kill handling
    def _on_kill_threadsafe(self, reason: str) -> None:
        loop = self._loop
        if loop and not loop.is_closed():
            loop.call_soon_threadsafe(self._on_kill, reason)

    def _on_kill(self, reason: str) -> None:
        run = self.run
        if not run:
            return
        if not run.pending_interrupt:
            run.user_stopped = True
            run.stop_reason = run.stop_reason or reason
            self.hub.emit("kill", reason=reason, chat_id=run.chat["id"])
        self.approvals.cancel_all(f"stopped ({reason})")
        self._terminate(reason)

    def _budget_stop(self) -> None:
        run = self.run
        if run:
            run.user_stopped = True
            run.stop_reason = "the per-run action limit was reached (raise it in Settings → Safety)"
        self._terminate("action budget exhausted")

    def _terminate(self, why: str) -> None:
        run = self.run
        if run and run.loop:
            run.loop.stop()
        proc = run.proc if run else None
        if proc and proc.poll() is None:
            log.info("terminating %s process (%s)", self.run.provider if self.run else "agent", why)
            threading.Thread(target=kill_tree, args=(proc.pid,), daemon=True).start()

    # ------------------------------------------------------------------ state / transcript helpers
    def _set_state(self, state: str, **extra: Any) -> None:
        self.state = state
        chat_id = self.run.chat["id"] if self.run else None
        self.hub.emit("state", state=state, chat_id=chat_id, provider=self.run.provider if self.run else None, **extra)

    def _add_item(self, item: dict) -> dict:
        chat = self.run.chat if self.run else None
        if chat is None:
            return item
        item.setdefault("id", uuid.uuid4().hex[:10])
        item.setdefault("ts", time.time())
        if item.get("role") == "assistant" and self.run:
            item.setdefault("provider", self.run.provider)
            if self.run.model:
                item.setdefault("model", self.run.model)
        chat["items"].append(item)
        self.hub.emit("item", chat_id=chat["id"], item=item)
        self._save()
        return item

    def _patch_item(self, item_id: str, **patch: Any) -> None:
        chat = self.run.chat if self.run else None
        if chat is None:
            return
        for it in reversed(chat["items"]):
            if it["id"] == item_id:
                it.update(patch)
                break
        self.hub.emit("item.update", chat_id=chat["id"], id=item_id, patch=patch)
        self._save()

    def _note(self, text: str, level: str = "info") -> None:
        self._add_item({"role": "system", "level": level, "text": text})

    def _save(self, force: bool = False) -> None:
        if self.run and (force or time.monotonic() - self._last_save > 1.5):
            try:
                self.chats.save(self.run.chat)
            except OSError:  # a locked file must not kill the run; the next save retries
                log.warning("could not save chat", exc_info=True)
                return
            self._last_save = time.monotonic()

    async def flush_stream(self, timeout: float = 0.25) -> None:
        """Wait (briefly) until every output line the AI has already written has been processed, so that its
        message lands in the transcript before the action it announces."""
        q = self._lines
        end = time.monotonic() + timeout
        while q is not None and not q.empty() and time.monotonic() < end:
            await asyncio.sleep(0.005)
        await asyncio.sleep(0)

    # ------------------------------------------------------------------ ActionSink (called by OsTools)
    def begin(self, tool: str, args: dict, summary: str, kind: str) -> str:
        # The AI's tool call can reach us BEFORE we have read the final "assistant" event of the message it just streamed
        # (stdout and the MCP request race). Close that message here, and remember it so the late final text updates it
        # instead of being added as a duplicate with the typing cursor stuck on the original.
        if self._stream_item is not None:
            self._patch_item(self._stream_item["id"], streaming=False)
            self._closed_stream = self._stream_item
        self._stream_item = None
        item = self._add_item({"role": "action", "tool": tool, "summary": summary, "kind": kind, "status": "running", "input": _clip_args(args)})
        return item["id"]

    def finish(self, action_id: str, ok: bool, output: str, shot: Shot | None, coord: tuple[int, int] | None, detail: str) -> None:
        patch: dict[str, Any] = {"status": "done" if ok else "error", "output": output[:1500]}
        if detail:
            patch["detail"] = detail
        if shot is not None and self.run:
            patch["shot"] = self.chats.save_shot(self.run.chat["id"], shot.thumb)
            patch["shot_size"] = [shot.width, shot.height]
        if coord:
            patch["coord"] = list(coord)
        self._patch_item(action_id, **patch)

    # ------------------------------------------------------------------ main loop
    # per-provider session ids: a Claude session can never be resumed by Codex (or the reverse)
    @staticmethod
    def _sid(chat: dict, provider: str) -> str | None:
        return chat.get("session_id") if provider == "claude" else (chat.get("sessions") or {}).get(provider)

    @staticmethod
    def _set_sid(chat: dict, provider: str, sid: str | None) -> None:
        if provider == "claude":
            chat["session_id"] = sid
        else:
            chat.setdefault("sessions", {})[provider] = sid

    async def _main(self, chat: dict, text: str, provider: str | None = None, spoken: str | None = None) -> None:
        provider = provider if provider in AIS else (chat.get("provider") or self.settings.value.provider)
        if provider not in AIS:
            provider = "claude"
        chat["provider"] = provider  # the chat now belongs to the AI that is answering (switching is allowed between messages)
        run = Run(chat=chat, provider=provider, original_prompt=text, live=self.settings.value.live_voice)
        self.run = run
        self.kill.reset()
        self.tools.begin_run()
        self._set_state("running")
        first = self._add_item({"role": "user", "text": text})
        if chat.get("title", "New chat") == "New chat":
            chat["title"] = self._title(text)
            run.auto_title = bool(spoken)
            self.hub.emit("chats", chats=self.chats.list())
        status = "done"
        try:
            if spoken:  # the sentence is not finished: `spoken` is its id
                run.said = (spoken, first["id"])
                text = f"{text} …\n\n[The user is still talking. More words follow with your tool results; start with what is already clear.]"
            prompt, resume = text, self._sid(chat, provider)
            if provider == "other" and self._conversation(chat, 1):
                resume = chat["id"]
            if resume is None and any(it.get("role") in ("user", "assistant") and it.get("text") for it in chat["items"][:-1]):
                prompt = self._context_prompt(chat, text)  # this AI has not seen the earlier messages of this chat yet
            retried = False
            while True:
                await self._one_process(run, prompt, resume)
                while self.speaking and not (run.failed or run.resume_failed or run.user_stopped or run.pending_interrupt):
                    await asyncio.sleep(0.05)  # done before the user had finished talking
                if run.pending_interrupt:
                    new = run.pending_interrupt
                    run.pending_interrupt = None
                    run.stop_reason = ""
                    self.kill.reset()
                    self._note("Interrupted — following your new instruction.")
                    if run.interrupt_item:
                        self._add_item({"role": "user", "text": run.interrupt_item})
                    resume = run.session_id or self._sid(chat, provider)
                    prompt = (
                        f"[The user interrupted what you were doing.] Their new instruction: {new}\n"
                        "Take a fresh screenshot first: the screen may have changed since your last action."
                        if resume
                        else f"Original task: {run.original_prompt}\n[The user interrupted:] {new}\nTake a fresh screenshot first."
                    )
                    run.original_prompt = run.original_prompt if resume else new
                    continue
                if run.resume_failed and not retried:
                    retried = True
                    run.resume_failed = run.failed = ""
                    self._set_sid(chat, provider, None)
                    prompt = self._context_prompt(chat, text)
                    resume = None
                    continue
                if run.heard and not run.failed and not run.user_stopped:  # it finished before hearing everything
                    more, run.heard = " ".join(run.heard), []
                    resume = run.session_id or self._sid(chat, provider)
                    if provider == "other" and chat["id"] in self._kept:  # the transcript grew by these words only
                        key, _, turns = self._kept[chat["id"]]
                        self._kept[chat["id"]] = (key, len(chat["items"]), turns)
                    prompt = f"[The user went on talking while you worked.] They added: {more}" if resume else self._context_prompt(chat, more)
                    continue
                break
            if run.user_stopped:
                status = "stopped"
                self._note(f"Stopped: {run.stop_reason or 'by you'}.")
            elif run.failed:
                status = "error"
        except asyncio.CancelledError:
            status = "stopped"
            raise
        except Exception as e:  # noqa: BLE001
            log.exception("run crashed")
            status = "error"
            self._note(f"Unexpected error: {type(e).__name__}: {e}", "error")
        finally:
            self.tools.end_run()
            self.approvals.cancel_all("run ended")
            self._save(force=True)
            final = run.final_text
            self.run = None
            self.kill.reset()
            self._set_state("idle")
            self.hub.emit("run.finished", chat_id=chat["id"], status=status)
            self.hub.emit("chats", chats=self.chats.list())
            if self.on_finished:
                try:
                    self.on_finished(chat["id"], status, final)
                except Exception:  # noqa: BLE001
                    log.exception("on_finished failed")

    @staticmethod
    def _context_prompt(chat: dict, new_text: str) -> str:
        lines = []
        for it in chat["items"][:-1][-24:]:
            if it.get("role") in ("user", "assistant") and it.get("text"):
                lines.append(f"{it['role'].upper()}: {it['text'][:600]}")
        history = "\n".join(lines)
        return (f"Earlier in this conversation:\n{history}\n\n" if history else "") + f"User's new message: {new_text}"

    # ------------------------------------------------------------------ one CLI process
    def _conversation(self, chat: dict, new: int = 0) -> list[dict] | None:
        """What a model from the app remembers of this chat, unless another AI answered in between (or the app restarted).
        `new` = messages of the user added to the transcript since."""
        kept = self._kept.get(chat["id"])
        if not kept or any(it.get("role") in ("user", "assistant") for it in chat["items"][kept[1]: len(chat["items"]) - new]):
            return None
        return kept[2]

    async def _one_model(self, run: Run, prompt: str) -> None:
        """The run on a model from API Providers / Local Models (instead of a CLI process). Same tools, approvals and limits."""
        chat = run.chat
        ref = valid_ref(self.settings.value.other_model.model_dump()) if self.settings.value.other_model else None
        if not ref or self.bridge is None:
            run.failed = "No model chosen."
            self._note("Choose a model for the OS Agent first: pick “Other” under the message box, then a model.", "error")
            return
        run.model = chat["model"] = ref["name"]
        key = f"{ref['providerId']}\n{ref['modelId']}"
        kept = self._kept.get(chat["id"])
        turns = self._conversation(chat, 1) or []
        if kept and kept[0] != key:
            turns = forget_raw(turns)
        err = ""
        loop = Loop(
            self.bridge, ref, self.tools, TOOL_SPECS, "", turns=turns,
            on_delta=lambda t: self._handle(run, {"kind": "text_delta", "text": t}),
            on_text=lambda t: self._handle(run, {"kind": "assistant_text", "text": t}),
            on_retry=self._restart_stream,
            on_usage=lambda used, window: self._emit_context(run, used, window, approx=False),
        )
        try:
            info = await loop.describe()
            if not info.get("tools", True):
                raise RuntimeError(f"{ref['name']} can’t use tools, so it can’t control the computer. Choose another model.")
            loop.instructions = system_prompt("other", sys.platform, images=bool(info.get("images")))
            run.live = self.settings.value.live_voice
            if run.live:
                loop.instructions += LIVE_NOTE.format(code=self.live_code)
            run.loop = loop
            if run.user_stopped or run.pending_interrupt or self.kill.halted:
                return
            err = await loop.run(prompt)
        except RuntimeError as e:
            err = str(e)
        finally:
            run.loop = None
            if self._stream_item is not None:  # stopped or failed in the middle of a sentence
                self._patch_item(self._stream_item["id"], streaming=False)
            self._stream_item = self._closed_stream = None
            if loop.steps:
                self._kept.pop(chat["id"], None)
                self._kept[chat["id"]] = (key, len(chat["items"]), loop.turns)
                while len(self._kept) > 4:  # screenshots are big: remember only the chats used last
                    self._kept.pop(next(iter(self._kept)))
            run.session_id = chat["id"] if self._conversation(chat) else None
        if err and not run.user_stopped and not run.pending_interrupt:
            run.failed = err
            self._note(f"{ref['name']}: {err}"[:700], "error")

    def _restart_stream(self) -> None:
        if self._stream_item is not None:
            self._stream_item["text"] = ""
            self._patch_item(self._stream_item["id"], text="")

    async def _one_process(self, run: Run, prompt: str, resume: str | None) -> None:
        if run.provider == "other":
            return await self._one_model(run, prompt)
        chat = run.chat
        gpt = run.provider == "chatgpt"
        mgr = self.codex if gpt else self.cli
        product, who = ("Codex (ChatGPT)", "ChatGPT") if gpt else ("Claude Code", "Claude")
        status_event = "codex.status" if gpt else "auth.status"
        if mgr is None:
            run.failed = f"{product} is not available."
            self._note(f"{product} is not available in this build.", "error")
            return
        info = await asyncio.to_thread(mgr.info)
        if not info:
            run.failed = f"{product} is not installed."
            self._note(
                "ChatGPT Codex (the `codex` CLI) was not found. Open Settings → Accounts to install it and sign in with your ChatGPT account." if gpt
                else "Claude Code (the `claude` CLI) was not found. Install it and sign in with your Claude Pro account.", "error")
            self.hub.emit(status_event, **mgr.auth_event(await asyncio.to_thread(mgr.auth, True)))
            return
        auth = await asyncio.to_thread(mgr.auth)
        if not auth.subscription_ok:
            run.failed = auth.message or "Not signed in."
            self._note(auth.message or f"Not signed in with a {'ChatGPT' if gpt else 'Claude'} subscription.", "error")
            self.hub.emit(status_event, **mgr.auth_event(auth))
            return

        cfg = self.settings.value
        rt = self.paths.runtime
        run.live = cfg.live_voice
        live = LIVE_NOTE.format(code=self.live_code) if run.live else ""
        if gpt and resume and live:
            prompt += live  # a resumed ChatGPT session may keep the instructions it started with
        if gpt:
            # The MCP URL carries no secret; the bearer token travels in a child-only environment variable (never on the command line).
            argv = build_codex_argv(info, server_name=SERVER_NAME, mcp_url=self.mcp_url(), workspace=self.paths.workspace, instructions=system_prompt("chatgpt", sys.platform) + live, model=cfg.chatgpt_model, effort=cfg.chatgpt_effort, resume_id=resume)
            env = codex_env({TOKEN_ENV: self.mcp_token})
            parse = parse_codex_line
        else:
            mcp_cfg = rt / "mcp.json"
            # Literal URL + token (not ${VAR} placeholders): robust across CLI versions. The token is random per
            # app launch, only valid for this backend process, and the file lives in the user's private AppData.
            write_private(mcp_cfg, json.dumps({"mcpServers": {SERVER_NAME: {"type": "http", "url": self.mcp_url(), "headers": {"Authorization": f"Bearer {self.mcp_token}"}}}}))
            sp_file = rt / "system-prompt.txt"
            sp_text = system_prompt("claude", sys.platform) + live
            sp_file.write_text(sp_text, encoding="utf-8")
            allowed = allowed_tool_names() + ["WebSearch", "WebFetch"]
            argv = build_run_argv(info, mcp_config=mcp_cfg, allowed_tools=allowed, system_prompt=sp_text, prompt_file=sp_file, model=cfg.model, effort=cfg.effort, resume_id=resume)
            env = sanitized_env()
            parse = parse_stream_line
        log.info("spawning (%s): %s", run.provider, " ".join(argv[:6]) + " ...")

        if run.user_stopped or self.kill.halted:  # Stop/kill arrived while we were checking the CLI/auth: don't start it at all
            return
        try:
            proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=str(self.paths.workspace), env=env, **popen_flags())
        except OSError as e:
            run.failed = str(e)
            self._note(f"Could not start {product}: {e}", "error")
            return
        run.proc = proc
        loop = asyncio.get_running_loop()
        q: asyncio.Queue[str | None] = asyncio.Queue()
        self._lines = q
        stderr_lines: list[str] = []

        def put(v: str | None) -> None:
            try:
                loop.call_soon_threadsafe(q.put_nowait, v)
            except RuntimeError:
                pass

        def read_out() -> None:
            assert proc.stdout
            for raw in iter(proc.stdout.readline, b""):
                put(raw.decode("utf-8", "replace"))
            put(None)

        def read_err() -> None:
            assert proc.stderr
            for raw in iter(proc.stderr.readline, b""):
                stderr_lines.append(raw.decode("utf-8", "replace").rstrip())
                del stderr_lines[:-40]

        threading.Thread(target=read_out, daemon=True).start()
        threading.Thread(target=read_err, daemon=True).start()

        def feed() -> None:
            try:
                assert proc.stdin
                proc.stdin.write(prompt.encode("utf-8"))
                proc.stdin.close()
            except OSError:
                pass

        await asyncio.to_thread(feed)
        got_result = False
        try:
            while True:
                line = await q.get()
                if line is None:
                    break
                for ev in parse(line):
                    got_result = self._handle(run, ev) or got_result
        finally:
            if proc.poll() is None:
                await asyncio.to_thread(kill_tree, proc.pid)
            rc = await asyncio.to_thread(proc.wait)
            self._stream_item = None
            self._closed_stream = None
            self._lines = None
        if run.session_id and self._sid(chat, run.provider) != run.session_id:
            self._set_sid(chat, run.provider, run.session_id)
        interrupted = bool(run.pending_interrupt) or run.user_stopped
        if not got_result and not interrupted:
            if gpt and run.failed:
                return  # already reported (e.g. a forbidden built-in tool was stopped)
            tail = " ".join(stderr_lines[-6:]).strip()
            if "No conversation found" in tail or "No conversation found" in run.failed or (gpt and resume):
                run.resume_failed = True  # the saved session is gone / not resumable: retry once with the chat history as context
                return
            run.failed = run.last_warning or tail or f"{product} exited unexpectedly (code {rc})."
            self._note(f"{product} stopped unexpectedly: {run.failed[:400]}" + self._model_hint(run, run.failed), "error")

    # ------------------------------------------------------------------ event handling
    def _handle(self, run: Run, ev: dict) -> bool:
        kind = ev["kind"]
        if kind == "init":
            run.session_id = ev.get("session_id") or run.session_id
            servers = {s.get("name"): s.get("status") for s in ev.get("mcp_servers", []) if isinstance(s, dict)}
            status = servers.get(SERVER_NAME)
            if status is not None and status != "connected":
                run.failed = f"OS bridge status: {status}"
                self._note(f"Claude Code could not connect to this app's OS-control bridge (status: {status}). {json.dumps(ev.get('errors'))[:300]}", "error")
                self._terminate("mcp not connected")
        elif kind == "usage":  # Claude: size of the conversation as of this request
            known = ((run.chat.get("context") or {}).get("claude") or {}).get("window")
            self._emit_context(run, ev["used"], run.ctx_window or known or self.CLAUDE_DEFAULT_WINDOW, approx=False)
        elif kind == "step":
            run.steps += 1
        elif kind == "forbidden":
            # ChatGPT reached for Codex's own shell / file tools. They are switched off; if one still ran it would bypass approvals + Privacy Guard.
            run.failed = "ChatGPT tried to use a built-in command tool, which is not allowed."
            self._note(f"Stopped: ChatGPT tried to use Codex's built-in {ev.get('what', 'tool').replace('_', ' ')} instead of this app's guarded tools.", "error")
            self._terminate("forbidden built-in tool")
        elif kind == "mcp_failed":
            self._note(f"A tool call failed: {ev.get('tool')}: {ev.get('error')}", "error")
        elif kind == "warning":
            run.last_warning = ev.get("text", "")
        elif kind == "text_delta":
            if self._stream_item is None:
                self._closed_stream = None  # a new message starts: the interrupted one is complete
                self._stream_item = self._add_item({"role": "assistant", "text": "", "streaming": True})
            self._stream_item["text"] += ev["text"]
            self.hub.emit("item.update", chat_id=run.chat["id"], id=self._stream_item["id"], patch={"text": self._stream_item["text"]})
        elif kind == "assistant_text":
            item = self._stream_item or self._closed_stream
            if item is not None:
                self._patch_item(item["id"], text=ev["text"], streaming=False)
            else:
                self._add_item({"role": "assistant", "text": ev["text"]})
            self._stream_item = self._closed_stream = None
            run.final_text = ev["text"]
        elif kind == "tool_use":
            name = ev["name"]
            if not name.startswith(f"mcp__{SERVER_NAME}__"):  # our own tools are reported by OsTools itself
                summary = {"WebSearch": "Web search", "WebFetch": "Fetch web page"}.get(name, name)
                arg = ev["input"].get("query") or ev["input"].get("url") or ""
                item = self._add_item({"role": "action", "tool": name, "summary": f"{summary}: {str(arg)[:80]}", "kind": "web", "status": "running", "input": _clip_args(ev["input"])})
                self._tool_items[ev["id"]] = item["id"]
        elif kind == "tool_result":
            item_id = self._tool_items.pop(ev.get("tool_use_id"), None)
            if item_id:
                self._patch_item(item_id, status="error" if ev["is_error"] else "done", output=ev["text"][:800])
        elif kind == "result":
            run.session_id = ev.get("session_id") or run.session_id
            if run.provider == "claude" and ev.get("context_window"):
                run.ctx_window = int(ev["context_window"])  # the model's real window, as reported by Claude Code
                info = (run.chat.get("context") or {}).get("claude")
                if info:
                    self._emit_context(run, info["used"], run.ctx_window, approx=False)
            elif run.provider == "chatgpt" and isinstance(ev.get("usage"), dict):
                u = ev["usage"]
                # Codex reports TOTAL tokens for the turn, and every tool call re-sends the conversation, so the per-request
                # size is roughly total / requests. It is an estimate (hence the "~" in the UI).
                requests = 1 + run.steps
                used = round(int(u.get("input_tokens") or 0) / requests) + int(u.get("output_tokens") or 0)
                self._emit_context(run, used, codex_window(self.settings.value.chatgpt_model), approx=True)
                run.steps = 0
            if not ev["ok"]:
                self._on_result_error(run, ev["text"] or ev.get("subtype") or "error")
            elif ev["text"] and not run.final_text:
                self._add_item({"role": "assistant", "text": ev["text"]})
                run.final_text = ev["text"]
            self.hub.emit("usage", chat_id=run.chat["id"], turns=ev.get("turns"), duration_ms=ev.get("duration_ms"))
            return True
        return False

    def _model_hint(self, run: Run, text: str) -> str:
        """ChatGPT only: when the failure looks like 'that model is not available to you', say what to do about it."""
        import re

        model = self.settings.value.chatgpt_model
        if run.provider != "chatgpt" or not model:
            return ""
        low = text.lower()
        if "model" in low and re.search(r"not (available|supported|found|enabled)|does not exist|unknown model|no access|do not have access|don't have access|unsupported", low):
            return f" The model “{model}” may not be available on your ChatGPT plan (or needs a newer Codex). Pick another model from the model menu in the prompt bar, or choose Default."
        return ""

    CLAUDE_DEFAULT_WINDOW = 200_000

    def _emit_context(self, run: Run, used: int, window: int, approx: bool) -> None:
        """Remember (per chat, per AI) and announce how full the model's context window is."""
        window = max(1, int(window))
        used = max(0, int(used))
        info = {"used": used, "window": window, "approx": approx}
        run.chat.setdefault("context", {})[run.provider] = info
        self.hub.emit("context", chat_id=run.chat["id"], provider=run.provider, percent=min(100, round(used * 100 / window)), **info)

    def _on_result_error(self, run: Run, text: str) -> None:
        low = text.lower()
        if "no conversation found" in low:
            run.resume_failed = True
            run.failed = text
            return
        run.failed = text
        gpt = run.provider == "chatgpt"
        who, product, usage_hint = ("ChatGPT", "Codex", "chatgpt.com/codex/settings/usage") if gpt else ("Claude", "Claude Code", "claude.ai/settings/usage")
        mgr = (self.codex if gpt else self.cli)
        if "limit" in low and any(w in low for w in ("reached", "resets", "exceeded", "usage")):
            msg = f"You've reached your {who} plan's usage limit: {text}. Wait for the limit to reset, or check your usage at {usage_hint}."
        elif "login" in low or "authenticat" in low or "401" in low or "oauth" in low or "sign in" in low:
            if mgr:
                mgr.invalidate()
            msg = f"{product} says you need to sign in again: {text}"
        else:
            msg = f"{product} reported an error: {text}"
        self._note((msg[:480] + self._model_hint(run, text))[:700], "error")
