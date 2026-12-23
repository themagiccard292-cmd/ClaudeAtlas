"""FastAPI app: authenticated WebSocket API for the Electron UI + the local MCP bridge for Claude Code."""
from __future__ import annotations

import asyncio
import base64
import contextlib
import hmac
import json
import logging
import os
import sys
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from fastapi import FastAPI, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse

from . import __version__
from .claude_cli import CliManager
from .codex_cli import CodexManager
from .config import Paths, SettingsStore
from .events import Client, Hub
from .history import ChatStore, WorkflowStore
from .hudshield import HudShield
from .input_control import InputController, InputDriver, ToolError
from .live import LiveStreamer
from .privacy import PrivacyGuard
from .agents import AgentManager, AgentStore, BrowserBridge
from .computers import ComputerStore
try:  # the optional account needs the `cryptography` package: if it is missing or broken the app must still start without it
    from .cloud import CloudError, CloudService
    from .remote import NullSink, RemoteService
except Exception as _e:  # noqa: BLE001
    logging.getLogger("server").warning("DZA account features unavailable: %s", _e)

    class CloudError(Exception):  # type: ignore[no-redef]
        pass

    CloudService = RemoteService = NullSink = None  # type: ignore[assignment,misc]
from .diagnostics import build_report
from .scheduler import ScheduleStore, Scheduler
from .safety import parse_voice_decision
from .winlist import list_windows
from .mcp_server import McpHandler, mount_agent_mcp, mount_mcp
from .osagent_tools import OsTools
from .runner import AgentRunner
from .safety import ApprovalManager, HotkeyLogic, HotkeyService, KillSwitch
from .screen import ScreenCapturer, ScreenDriver
from .uia import UiaBackend, UiaService, make_default_backend
from .live_voice import LiveVoice, is_correction, is_stop
from .voice import SpeechToText, strip_wake_word, stt_error_message, tts_chunks

log = logging.getLogger("server")

ALLOWED_ORIGINS = {None, "null", "file://", "http://localhost:5173", "http://127.0.0.1:5173"}


class UnavailableDriver:
    """Stand-in used when the Windows drivers fail to initialise: every use raises a clear ToolError."""

    def __init__(self, reason: str) -> None:
        self.reason = reason

    def __getattr__(self, name: str):
        if name.startswith("__"):
            raise AttributeError(name)

        def fail(*a, **k):
            raise ToolError(self.reason)

        return fail


@dataclass
class Drivers:
    """Platform drivers; tests inject fakes, production uses the Windows implementations."""

    input: InputDriver | None = None
    screen: ScreenDriver | None = None
    uia: UiaBackend | None = None
    open_url: Callable[[str], None] | None = None
    windows: Callable[[], list] | None = None
    hotkeys: bool = True


@dataclass
class Services:
    paths: Paths
    settings: SettingsStore
    hub: Hub
    kill: KillSwitch
    approvals: ApprovalManager
    chats: ChatStore
    workflows: WorkflowStore
    controller: InputController
    screen: ScreenCapturer
    uia: UiaService
    tools: OsTools
    runner: AgentRunner
    cli: CliManager
    stt: SpeechToText
    live: LiveStreamer
    schedules: ScheduleStore
    scheduler: Scheduler
    mcp: McpHandler
    ws_token: str
    mcp_token: str
    hotkeys: HotkeyService | None = None
    port: int = 0
    os_errors: list[str] = field(default_factory=list)
    hotkeys_ok: bool = False
    codex: CliManager | None = None
    agents: AgentManager | None = None
    computers: ComputerStore | None = None
    bridge: BrowserBridge | None = None
    cloud: CloudService | None = None
    remote: RemoteService | None = None
    tts_task: asyncio.Task | None = None
    voice_paused: bool = False
    talk: LiveVoice = field(default_factory=LiveVoice)


def create_services(data_dir: Path, *, ws_token: str, mcp_token: str, drivers: Drivers | None = None, port: int = 0) -> Services:
    drivers = drivers or Drivers()
    paths = Paths(data_dir).ensure()
    settings = SettingsStore(paths.settings)
    hub = Hub()
    kill = KillSwitch()
    from . import winfocus

    approvals = ApprovalManager(hub.emit, kill, mode=lambda: settings.value.approval_mode, focus_capture=winfocus.foreground, focus_restore=winfocus.restore)
    chats, workflows = ChatStore(paths.chats, paths.shots), WorkflowStore(paths.workflows)

    os_errors: list[str] = []
    input_driver = drivers.input
    if input_driver is None:
        try:
            from .input_control import PyAutoGuiDriver

            input_driver = PyAutoGuiDriver()
        except Exception as e:  # noqa: BLE001 - keep the app (and its UI) alive; runs will explain the problem
            log.error("input control unavailable: %s", e)
            os_errors.append(f"Mouse/keyboard control unavailable: {e}")
            input_driver = UnavailableDriver(os_errors[-1])
    screen_driver = drivers.screen
    if screen_driver is None:
        try:
            from .screen import MssScreenDriver

            if sys.platform.startswith("linux") and not os.environ.get("DISPLAY"):
                raise RuntimeError("no X11 display found - screen control needs a desktop session (log in with an X11 session; Wayland is not supported)")
            if sys.platform not in ("win32", "linux"):
                raise RuntimeError("screen capture is only supported on Windows and Linux (X11)")
            screen_driver = MssScreenDriver()
            if os.environ.get("XDG_SESSION_TYPE", "").lower() == "wayland":
                os_errors.append("Wayland session detected: screenshots and mouse/keyboard control may not work. Log out and choose an X11 session for full control.")
        except Exception as e:  # noqa: BLE001
            log.error("screen capture unavailable: %s", e)
            os_errors.append(f"Screen capture unavailable: {e}")
            screen_driver = UnavailableDriver(os_errors[-1])
    uia_backend = drivers.uia if drivers.uia is not None else make_default_backend()

    last_move = [0.0]

    def observe(ev: dict) -> None:
        """Pointer/keyboard activity -> normalised `agent.cursor` event (drives the live view + on-screen cursor)."""
        import time as _t

        kind = ev["kind"]
        now = _t.monotonic()
        if kind == "move":
            if now - last_move[0] < 0.022:  # ~45 Hz is plenty for smooth interpolation
                return
            last_move[0] = now
        try:
            w, h = input_driver.size()
        except Exception:  # noqa: BLE001
            return
        payload = {k: v for k, v in ev.items() if k not in ("x", "y")}
        hub.emit_threadsafe("agent.cursor", fx=round(ev["x"] / w, 5), fy=round(ev["y"] / h, 5), **payload)

    controller = InputController(input_driver, kill, shield=HudShield(), human_mouse=lambda: settings.value.human_mouse, observer=observe)
    def field_rects():
        if not uia.available:
            return []
        try:
            return uia.call_sync(uia.sensitive_rects, timeout=0.8)
        except Exception:  # noqa: BLE001
            return []

    guard = PrivacyGuard(lambda: settings.value, drivers.windows or list_windows, field_rects)
    screen = ScreenCapturer(screen_driver, max_edge=lambda: settings.value.screenshot_max_edge, quality=lambda: settings.value.jpeg_quality, draw_cursor=lambda: settings.value.draw_cursor, masker=guard.mask_image)
    uia = UiaService(uia_backend, to_model=lambda x, y: screen.to_model(x, y, input_driver.size()))
    cli = CliManager(lambda: settings.value.claude_path)
    codex = CodexManager(lambda: settings.value.codex_path)

    # The runner is the ActionSink; create tools with a forwarding sink to break the cycle.
    class _Sink:
        runner: AgentRunner | None = None

        def begin(self, *a):
            return self.runner.begin(*a)  # type: ignore[union-attr]

        def finish(self, *a):
            return self.runner.finish(*a)  # type: ignore[union-attr]

        async def flush(self):
            return await self.runner.flush_stream()  # type: ignore[union-attr]

    sink = _Sink()
    tools = OsTools(controller, screen, uia, kill, approvals, lambda: settings.value, sink, cwd=str(Path.home()), open_url_fn=drivers.open_url, privacy=guard)
    bridge = BrowserBridge(hub)
    runner = AgentRunner(hub=hub, settings=settings, chats=chats, tools=tools, kill=kill, approvals=approvals, paths=paths, cli=cli, codex=codex, bridge=bridge, mcp_url=lambda: f"http://127.0.0.1:{svc_port()}/mcp", mcp_token=mcp_token)
    sink.runner = runner
    stt = SpeechToText(paths.models, lambda: settings.value.stt_model, lambda: settings.value.stt_language)
    live = LiveStreamer(hub, screen_driver.grab, lambda: settings.value)
    schedules = ScheduleStore(paths.root / "schedules.json")
    scheduler = Scheduler(schedules, workflows, chats, runner, hub)
    scheduler.default_provider = lambda: settings.value.provider

    holder: dict[str, int] = {"port": port}

    def svc_port() -> int:
        return holder["port"]

    from .privacy import classify_window, is_login_window, redact_text, url_blocked

    def privacy_reason(url: str, title: str) -> str | None:
        """Why a web page must be hidden from an agent (None = fine)."""
        if not guard.enabled:
            return None
        extra = guard.extra_keywords()
        return url_blocked(url, extra) or (classify_window(title, "", extra) if title else None)

    computers = ComputerStore(paths.root / "computers.json")
    agents = AgentManager(
        hub=hub, settings=settings, paths=paths, store=AgentStore(paths.root / "agents"), computers=computers, approvals=approvals, bridge=bridge, cli=cli, codex=codex,
        mcp_url=lambda aid: f"http://127.0.0.1:{svc_port()}/mcp/agent/{aid}", privacy_reason=privacy_reason,
        redact=lambda t: redact_text(t)[0] if guard.enabled else t, is_login=lambda t: bool(guard.enabled and t and is_login_window(t)),
    )
    kill.on_trigger(agents.stop_all_threadsafe)  # Esc-Esc / Ctrl+Shift+Esc also stops every agent

    # Optional DZA account (v4.0): idle unless the user signs in. Remote actions use their own OsTools (same drivers, Privacy Guard
    # and approvals) with no chat transcript, and share the main tools' lock so two controllers never move the mouse at once.
    cloud = remote = None
    if CloudService is not None:
        cloud = CloudService(paths.root / "cloud.json", emit=hub.emit)
        remote_tools = OsTools(controller, screen, uia, kill, approvals, lambda: settings.value, NullSink(), cwd=str(Path.home()), open_url_fn=drivers.open_url, privacy=guard)
        remote_tools._lock = tools._lock
        remote_tools.begin_run()
        remote = RemoteService(cloud, hub=hub, tools=remote_tools, approvals=approvals, kill=kill, agents=agents, redact=lambda t: redact_text(t)[0] if guard.enabled else t, runner_active=lambda: runner.active)

    svc = Services(paths, settings, hub, kill, approvals, chats, workflows, controller, screen, uia, tools, runner, cli, stt, live, schedules, scheduler, McpHandler(tools), ws_token, mcp_token, port=port, os_errors=os_errors, codex=codex, agents=agents, computers=computers, bridge=bridge, cloud=cloud, remote=remote)
    svc._port_holder = holder  # type: ignore[attr-defined]

    if drivers.hotkeys:
        svc.hotkeys = HotkeyService(build_hotkey_logic(hub, kill, runner, remote))
    return svc


def build_hotkey_logic(hub: Hub, kill: KillSwitch, runner: Any, remote: Any) -> HotkeyLogic:
    """The stop shortcut works while the agent runs here AND while another computer of the account is driving this one."""
    def engaged() -> bool:
        return bool(runner.active or (remote is not None and remote.busy()))

    return HotkeyLogic(
        on_kill=lambda reason: kill.trigger(reason) if engaged() else None,
        on_ptt_down=lambda: hub.emit_threadsafe("hotkey", name="ptt_down"),
        on_ptt_up=lambda: hub.emit_threadsafe("hotkey", name="ptt_up"),
        armed=engaged,
    )


def set_port(svc: Services, port: int) -> None:
    svc.port = port
    svc._port_holder["port"] = port  # type: ignore[attr-defined]


def origin_ok(origin: str | None) -> bool:
    return origin in ALLOWED_ORIGINS


def create_app(svc: Services) -> FastAPI:
    hub = svc.hub

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        hub.bind_loop(asyncio.get_running_loop())
        svc.runner._loop = asyncio.get_running_loop()
        svc.live.start()
        svc.scheduler.start()
        if svc.agents:
            svc.agents.start()
        if svc.cloud:
            svc.cloud.start()
        if svc.hotkeys:
            svc.hotkeys_ok = await asyncio.to_thread(svc.hotkeys.start)
        svc.runner.on_finished = lambda chat_id, status, text: _maybe_speak(svc, chat_id, status, text)
        yield
        await svc.runner.stop("app closing")
        await svc.live.stop()
        await svc.scheduler.stop()
        if svc.agents:
            await svc.agents.stop()
        if svc.cloud:
            await svc.cloud.stop()
        if svc.hotkeys:
            svc.hotkeys.stop()
        with contextlib.suppress(OSError):  # the per-launch MCP token must not outlive this process
            (svc.paths.runtime / "mcp.json").unlink()

    app = FastAPI(title="DZA Vector backend", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    mount_mcp(app, svc.mcp, svc.mcp_token)
    if svc.agents:
        mount_agent_mcp(app, svc.agents)

    @app.get("/health")
    async def health() -> dict:
        return {"ok": True, "version": __version__, "platform": sys.platform}

    @app.get("/auth/callback")
    async def auth_callback(code: str = "", error_description: str = "", error: str = "") -> Response:
        """Where the browser lands after Google sign-in (loopback only). It can only finish a sign-in this app started (PKCE)."""
        page = "<!doctype html><meta charset=utf-8><title>DZA Vector</title><body style='font-family:system-ui;background:#1f1d1a;color:#eee;display:grid;place-items:center;height:100vh;margin:0'><div style='text-align:center'><h2>{h}</h2><p>{p}</p></div>"
        if not svc.cloud:
            return Response(page.format(h="Not available", p="This build has no account support."), media_type="text/html", status_code=404)
        try:
            if error or error_description:
                raise CloudError(error_description or error)
            await svc.cloud.finish_login(code)
        except CloudError as e:
            svc.cloud.cancel_login()
            svc.cloud.error = str(e)
            svc.cloud.publish()
            from html import escape

            return Response(page.format(h="Sign-in did not finish", p=escape(str(e))[:300] + "<br>Close this tab and try again in the app."), media_type="text/html", status_code=400)
        return Response(page.format(h="You are signed in ✓", p="You can close this tab and go back to DZA Vector."), media_type="text/html")

    @app.get("/shots/{chat_id}/{name}")
    async def shots(chat_id: str, name: str, token: str = "") -> Response:
        if not hmac.compare_digest(token.encode(), svc.ws_token.encode()):
            return Response(status_code=401)
        p = svc.chats.shot_path(chat_id, name)
        if not p:
            return Response(status_code=404)
        return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket) -> None:
        token = ws.query_params.get("token", "")
        if not hmac.compare_digest(token.encode(), svc.ws_token.encode()) or not origin_ok(ws.headers.get("origin")):
            await ws.close(code=4401)
            return
        await ws.accept()
        client = await hub.add(ws)
        try:
            while True:
                raw = await ws.receive_text()
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                try:
                    await dispatch(svc, client, msg)
                except Exception as e:  # noqa: BLE001
                    log.exception("handler %s failed", msg.get("type"))
                    hub.send_to(client, "error", message=f"{msg.get('type')}: {e}")
        except WebSocketDisconnect:
            pass
        finally:
            if svc.bridge:
                svc.bridge.detach(client)
            await hub.remove(client)

    return app


# ----------------------------------------------------------------------------------------
# message dispatch
# ----------------------------------------------------------------------------------------
def screen_info(svc: Services) -> dict:
    try:
        w, h = svc.controller.d.size()
        s = svc.screen.scale_for(w, h)
        return {"width": w, "height": h, "scale": round(s, 4), "shot_width": round(w * s), "shot_height": round(h * s)}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


def manager_for(svc: Services, which: str) -> CliManager | None:
    return svc.codex if which == "chatgpt" else svc.cli


async def refresh_auth(svc: Services, force: bool = False, which: str = "claude") -> None:
    mgr = manager_for(svc, which)
    if mgr is None:
        return
    a = await asyncio.to_thread(mgr.auth, force)
    if which == "chatgpt":
        svc.hub.emit("codex.status", **mgr.auth_event(a))
    else:
        svc.hub.emit("auth.status", **a.to_event())  # unchanged shape for Claude


async def dispatch(svc: Services, client: Client, msg: dict) -> None:
    hub, runner = svc.hub, svc.runner
    t = msg.get("type")

    if t == "hello":
        hub.send_to(client, "ready", version=__version__, platform=sys.platform, screen=screen_info(svc), uia=svc.uia.available, stt=SpeechToText.available()[0], hotkeys=svc.hotkeys_ok, os_errors=svc.os_errors)
        hub.send_to(client, "settings", settings=svc.settings.value.model_dump())
        hub.send_to(client, "chats", chats=svc.chats.list())
        hub.send_to(client, "workflows", workflows=svc.workflows.list())
        hub.send_to(client, "schedules", schedules=svc.schedules.view(svc.scheduler.now()))
        if svc.agents and svc.computers:
            hub.send_to(client, "computers", computers=svc.computers.view())
            hub.send_to(client, "agents", agents=svc.agents.view(), paused=svc.agents.paused, browser_ready=bool(svc.bridge and svc.bridge.connected))
        if svc.cloud:
            hub.send_to(client, "account", **svc.cloud.status())
            if svc.remote and svc.cloud.signed_in:
                hub.send_to(client, "account.agents", agents=svc.remote.agent_view())
        hub.send_to(client, "state", state=runner.state, chat_id=runner.run.chat["id"] if runner.run else None)
        for p in svc.approvals.pending():
            hub.send_to(client, "approval.request", **p)
        asyncio.create_task(refresh_auth(svc))
        asyncio.create_task(refresh_auth(svc, False, "chatgpt"))

    elif t in ("auth.status", "auth.login", "auth.install", "auth.cancel", "auth.logout"):
        which = "chatgpt" if msg.get("which") == "chatgpt" else "claude"
        mgr = manager_for(svc, which)
        if mgr is None:
            return
        if t == "auth.status":
            await refresh_auth(svc, bool(msg.get("force")), which)
        elif t == "auth.login":
            def on_url(url: str) -> None:
                hub.emit_threadsafe("auth.login.url", url=url, which=which)

            def on_done(ok: bool, detail: str) -> None:
                mgr.invalidate()
                hub.emit_threadsafe("auth.login.done", ok=ok, detail=detail, which=which)
                loop = hub._loop
                if loop:
                    asyncio.run_coroutine_threadsafe(refresh_auth(svc, True, which), loop)

            started = await asyncio.to_thread(mgr.start_login, on_url, on_done)
            hub.send_to(client, "auth.login.started", started=started, which=which)
            if not started:
                await refresh_auth(svc, True, which)  # CLI missing -> status explains how to install it
        elif t == "auth.install":
            def on_line(line: str) -> None:
                hub.emit_threadsafe("auth.install.line", line=line[:300], which=which)

            def on_done(ok: bool, detail: str) -> None:
                hub.emit_threadsafe("auth.install.done", ok=ok, detail=detail, which=which)
                loop = hub._loop
                if loop:
                    asyncio.run_coroutine_threadsafe(refresh_auth(svc, True, which), loop)

            started = await asyncio.to_thread(mgr.start_install, on_line, on_done)
            hub.send_to(client, "auth.install.started", started=started, which=which)
        elif t == "auth.cancel":
            mgr.cancel_login()
        elif t == "auth.logout":
            await asyncio.to_thread(mgr.logout)
            await refresh_auth(svc, True, which)

    elif t == "settings.set":
        try:
            s = svc.settings.update(msg.get("patch") or {})
        except Exception as e:  # noqa: BLE001
            hub.send_to(client, "error", message=f"Invalid settings: {e}")
            return
        hub.emit("settings", settings=s.model_dump())
        patch = msg.get("patch") or {}
        if "claude_path" in patch:
            await asyncio.to_thread(svc.cli.info, True)  # probing runs the CLI: never block the event loop
            await refresh_auth(svc, True)
        if "codex_path" in patch and svc.codex is not None:
            await asyncio.to_thread(svc.codex.info, True)
            await refresh_auth(svc, True, "chatgpt")

    elif t == "chats.list":
        hub.send_to(client, "chats", chats=svc.chats.list())

    elif t == "chat.load":
        chat = svc.chats.get(str(msg.get("id", "")))
        if chat:
            hub.send_to(client, "chat.opened", chat=chat)

    elif t == "chat.delete":
        if not (runner.run and runner.run.chat["id"] == msg.get("id")):
            svc.chats.delete(str(msg.get("id", "")))
            hub.emit("chats", chats=svc.chats.list())

    elif t == "chat.rename":
        svc.chats.rename(str(msg.get("id", "")), str(msg.get("title", "")))
        hub.emit("chats", chats=svc.chats.list())

    elif t == "chat.send":
        text = str(msg.get("text", "")).strip()
        if not text:
            return
        if runner.active:
            running = runner.run.chat["id"]
            if msg.get("chat_id") != running:
                # Typing in a new/other chat must never silently steer a run that belongs to another conversation.
                title = (svc.chats.get(running) or {}).get("title", "another chat")
                hub.send_to(client, "error", message=f"The AI is still working in “{title}”. Open that chat to steer it, press Stop, or wait until it finishes before starting a new chat.")
                return
            await runner.send(None, text)
            return
        provider = msg.get("provider") if msg.get("provider") in ("claude", "chatgpt", "other") else None
        chat = (svc.chats.get(msg["chat_id"]) if msg.get("chat_id") else None) or svc.chats.create(provider=provider or svc.settings.value.provider)
        hub.emit("chat.opened", chat=chat)
        await runner.send(chat["id"], text, provider)

    elif t == "agent.stop":
        await runner.stop("Stopped by you")
    elif t == "agent.pause":
        runner.pause()
    elif t == "agent.resume":
        runner.resume()

    elif t == "approval.respond":
        svc.approvals.resolve(str(msg.get("id")), bool(msg.get("approved")), via=str(msg.get("via", "ui")))

    elif t == "workflows.list":
        hub.send_to(client, "workflows", workflows=svc.workflows.list())
    elif t == "workflows.save":
        svc.workflows.save(str(msg.get("name", "")), str(msg.get("prompt", "")), msg.get("id"))
        hub.emit("workflows", workflows=svc.workflows.list())
    elif t == "schedules.save":
        try:
            svc.schedules.save({k: msg.get(k) for k in ("workflow_id", "time", "days", "enabled")} | {"enabled": msg.get("enabled", True)}, msg.get("id"))
        except (ValueError, TypeError) as e:
            hub.send_to(client, "error", message=f"Invalid schedule: {e}")
            return
        svc.scheduler.publish(force=True)
    elif t == "schedules.delete":
        svc.schedules.delete(str(msg.get("id", "")))
        svc.scheduler.publish(force=True)
    elif t == "schedules.run_now":
        err = await svc.scheduler.run_now(str(msg.get("id", "")))
        if err:
            hub.send_to(client, "error", message=err)
    elif t == "schedules.dismiss":
        svc.scheduler.dismiss(str(msg.get("id", "")))
    elif t == "diagnostics.get":
        auth = await asyncio.to_thread(svc.cli.auth)  # probes the Claude CLI: never on the event loop
        codex_auth = (await asyncio.to_thread(svc.codex.auth)).to_event() if svc.codex else None
        text = await asyncio.to_thread(
            build_report, ready={"screen": screen_info(svc), "uia": svc.uia.available, "stt": SpeechToText.available()[0], "hotkeys": svc.hotkeys_ok, "os_errors": svc.os_errors},
            settings=svc.settings.value.model_dump(), auth=auth.to_event(), schedules=svc.schedules.view(svc.scheduler.now()), workflows=len(svc.workflows.list()), chats=len(svc.chats.list()),
            log_file=svc.paths.logs / "backend.log", extra_private=(auth.email.split("@")[0] if auth.email else "",), codex=codex_auth,
        )
        hub.send_to(client, "diagnostics", text=text)
    elif t == "browser.host":  # the desktop app announces it can host the agents' browsers
        if svc.bridge:
            svc.bridge.attach(client)
            svc.agents.publish(force=True)
    elif t == "browser.delta":
        if svc.bridge:
            svc.bridge.delta(msg)
    elif t == "browser.response":
        if svc.bridge:
            svc.bridge.deliver(msg)
    elif t == "computers.save":
        try:
            svc.computers.save({k: msg.get(k) for k in ("name", "host", "user", "port", "key_path", "os")}, msg.get("id"))
        except ValueError as e:
            hub.send_to(client, "error", message=f"Computer: {e}")
            return
        hub.emit("computers", computers=svc.computers.view())
    elif t == "computers.delete":
        cid = str(msg.get("id", ""))
        svc.computers.delete(cid)
        for a in svc.agents.store.list():  # an agent must not keep access to a removed machine
            if cid in a.get("computers", []):
                svc.agents.store.update(a["id"], computers=[c for c in a["computers"] if c != cid])
        hub.emit("computers", computers=svc.computers.view())
        svc.agents.publish(force=True)
    elif t == "computers.test":
        c = svc.computers.get(str(msg.get("id", "")))
        if not c or c["kind"] == "local":
            hub.send_to(client, "computers.test", id=msg.get("id"), ok=bool(c), detail="This PC is always available." if c else "Unknown computer.")
        else:
            from .computers import run_ssh

            res = await asyncio.to_thread(run_ssh, c, "echo dza-ok", 20.0, __import__("threading").Event())
            ok = res.exit_code == 0 and "dza-ok" in res.output
            hub.send_to(client, "computers.test", id=msg.get("id"), ok=ok, detail="Connected." if ok else (res.output.strip()[-300:] or "Could not connect (is the SSH key set up for this computer?)."))
    elif t == "agents.save":
        known = {c["id"] for c in svc.computers.view()} | (svc.remote._known() if svc.remote else set())
        try:
            svc.agents.store.save({k: msg.get(k) for k in ("name", "role", "provider", "model_ref", "cli_model", "mode", "interval_min", "enabled", "browser", "computers", "autonomy")}, known, msg.get("id"))
        except ValueError as e:
            hub.send_to(client, "error", message=f"Agent: {e}")
            return
        svc.agents.publish(force=True)
    elif t == "agents.delete":
        aid = str(msg.get("id", ""))
        svc.agents.stop_agent(aid, "deleted")
        svc.agents.store.delete(aid)
        if svc.bridge and svc.bridge.connected:
            try:
                await svc.bridge.call(aid, "destroy", {}, timeout=10)
            except Exception:  # noqa: BLE001
                pass
        svc.agents.publish(force=True)
    elif t == "agents.run":
        err = svc.agents.run_now(str(msg.get("id", "")))
        if err:
            hub.send_to(client, "error", message=err)
    elif t == "agents.stop":
        svc.agents.stop_agent(str(msg.get("id", "")))
    elif t == "agents.stop_all":
        svc.agents.stop_all()
    elif t == "agents.pause":
        svc.agents.set_paused(bool(msg.get("paused", True)))
    elif t == "agents.message":
        if not svc.agents.message(str(msg.get("id", "")), str(msg.get("text", ""))):
            hub.send_to(client, "error", message="Could not send that message.")
    elif t == "agents.log":
        aid = str(msg.get("id", ""))
        hub.send_to(client, "agents.log", agent_id=aid, entries=svc.agents.store.read_log(aid), memory=svc.agents.store.memory(aid))
    elif t == "agents.memory":
        svc.agents.store.set_memory(str(msg.get("id", "")), str(msg.get("text", "")))
        svc.agents.publish(force=True)
    elif t == "agents.browser":  # show the agent's own browser window (to sign in, or just to watch)
        if svc.bridge and svc.bridge.connected:
            try:
                await svc.bridge.call(str(msg.get("id", "")), "show", {"name": (svc.agents.store.get(str(msg.get("id", ""))) or {}).get("name", "")}, timeout=15)
            except Exception as e:  # noqa: BLE001
                hub.send_to(client, "error", message=f"Browser: {e}")
        else:
            hub.send_to(client, "error", message="The agent browser is part of the desktop app.")
    elif t.startswith("account.") or t.startswith("cloud."):
        await account_dispatch(svc, client, t, msg)
    elif t == "workflows.delete":
        svc.schedules.delete_for_workflow(str(msg.get("id", "")))
        svc.scheduler.publish(force=True)
        svc.workflows.delete(str(msg.get("id", "")))
        hub.emit("workflows", workflows=svc.workflows.list())
    elif t == "workflows.run":
        wf = svc.workflows.get(str(msg.get("id", "")))
        if wf and not runner.active:
            svc.workflows.touch(wf["id"])
            chat = svc.chats.create(wf["name"], provider=svc.settings.value.provider)
            hub.emit("chat.opened", chat=chat)
            hub.emit("workflows", workflows=svc.workflows.list())
            await runner.send(chat["id"], wf["prompt"])

    elif t == "voice.speech_start":
        _cancel_tts(svc)
        if svc.settings.value.live_voice:
            runner.set_speaking(True)  # keep working while the user talks
        elif runner.active and runner.state == "running":
            runner.pause()
            svc.voice_paused = True
    elif t == "voice.speech_cancel":
        runner.set_speaking(False)
        if svc.voice_paused:
            svc.voice_paused = False
            runner.resume()
    elif t == "voice.prepare":
        asyncio.create_task(prepare_stt(svc))
    elif t == "voice.partial":
        asyncio.create_task(handle_partial(svc, msg))
    elif t == "voice.utterance":
        asyncio.create_task(handle_utterance(svc, msg))
    elif t == "tts.speak":
        _start_tts(svc, str(msg.get("text", "")))
    elif t == "tts.cancel":
        _cancel_tts(svc)

    elif t == "live.subscribe":
        client.live = True
    elif t == "live.unsubscribe":
        client.live = False

    elif t == "screen.info":
        hub.send_to(client, "screen.info", **screen_info(svc))


async def account_dispatch(svc: Services, client: Client, t: str, msg: dict) -> None:
    """Optional DZA account: sign-in, linked computers, account agents. Everything here is a no-op until the user signs in."""
    hub, cloud, remote = svc.hub, svc.cloud, svc.remote
    if cloud is None or remote is None:
        return
    try:
        if t == "account.status":
            hub.send_to(client, "account", **cloud.status())
            if cloud.signed_in:
                hub.send_to(client, "account.agents", agents=remote.agent_view())
        elif t == "account.login":
            try:
                await cloud.check_ready()  # say so here (not in a raw JSON error page in the browser) when Google sign-in is not switched on yet
            except CloudError as e:
                cloud.error = str(e)
                cloud.publish()
                return
            hub.send_to(client, "account.login.url", url=cloud.begin_login(f"http://127.0.0.1:{svc.port}"))
        elif t == "remote.stop":
            await remote.stop_now("Stop pressed")
        elif t == "account.cancel_login":
            cloud.cancel_login()
        elif t == "account.logout":
            await cloud.logout()
            await remote.sync_local()  # account agents leave this computer with the account
            remote.rows = []
            hub.emit("account.agents", agents=[])
        elif t == "account.refresh":
            await cloud.heartbeat()
            await remote.on_beat()
        elif t == "account.set":
            patch = {k: msg[k] for k in ("allow_commands", "allow_screen", "runs_agents", "device_name") if k in msg}
            await cloud.set_perms(**patch)
            if "runs_agents" in patch:
                await remote.sync_local()
                remote.publish_agents()
        elif t == "account.trust":
            cloud.trust(str(msg.get("id", "")))
        elif t == "account.untrust":
            cloud.untrust(str(msg.get("id", "")))
        elif t == "account.remove_device":
            await cloud.remove_device(str(msg.get("id", "")))
        elif t == "cloud.agents.save":
            await remote.save_agent({k: msg.get(k) for k in ("name", "role", "provider", "model_ref", "cli_model", "mode", "interval_min", "enabled", "browser", "computers", "autonomy")}, msg.get("id") or None, msg.get("host") or None)
        elif t == "cloud.agents.delete":
            await remote.delete_agent(str(msg.get("id", "")))
        elif t in ("cloud.agents.run", "cloud.agents.stop", "cloud.agents.message", "cloud.agents.pause"):
            kw = {"text": str(msg.get("text", ""))} if t.endswith("message") else {"paused": bool(msg.get("paused", True))} if t.endswith("pause") else {}
            rid = str(msg.get("id", ""))
            await remote.control(t.rsplit(".", 1)[1], rid, **kw)
            if not t.endswith("pause"):  # show the effect right away (the activity log of the computer that runs it)
                await asyncio.sleep(0.4)
                out = await remote.control("log", rid)
                hub.send_to(client, "cloud.agents.log", agent_id=rid, entries=out.get("entries", []), memory=out.get("memory", ""))
        elif t == "cloud.agents.log":
            rid = str(msg.get("id", ""))
            out = await remote.control("log", rid)
            hub.send_to(client, "cloud.agents.log", agent_id=rid, entries=out.get("entries", []), memory=out.get("memory", ""))
    except (CloudError, ValueError) as e:
        hub.send_to(client, "error", message=f"Account: {e}")
        cloud.publish()


# ----------------------------------------------------------------------------------------
# voice
# ----------------------------------------------------------------------------------------
async def prepare_stt(svc: Services) -> None:
    """Load the speech model in the background (first use downloads it) and report progress to the UI."""
    hub = svc.hub
    ok, why = SpeechToText.available()
    if not ok:
        hub.emit("voice.model", state="error", message=why)
        return
    if svc.stt.loaded():
        hub.emit("voice.model", state="ready", message="")
        return
    hub.emit("voice.model", state="loading", message="Preparing speech recognition (the first time downloads the model)…")
    try:
        await asyncio.to_thread(svc.stt.preload)
        hub.emit("voice.model", state="ready", message="")
    except Exception as e:  # noqa: BLE001
        log.exception("speech model failed to load")
        hub.emit("voice.model", state="error", message=stt_error_message(e))


async def handle_utterance(svc: Services, msg: dict) -> None:
    hub, runner = svc.hub, svc.runner
    mode = msg.get("mode", "ptt")
    uid = str(msg.get("id") or "") if svc.settings.value.live_voice else ""
    if uid:
        runner.set_speaking(True)  # until the whole sentence is known
    said = svc.talk.close(uid) if uid else None

    def release() -> None:
        runner.set_speaking(False)
        if svc.voice_paused:
            svc.voice_paused = False
            runner.resume()

    ok, why = SpeechToText.available()
    if not ok:
        hub.emit("voice.error", message=why)
        release()
        return
    try:
        wav = base64.b64decode(msg.get("audio_b64", ""))
        hub.emit("voice.status", state="transcribing")
        if not svc.stt.loaded():
            hub.emit("voice.model", state="loading", message="Preparing speech recognition (the first time downloads the model)…")
        async with svc.talk.lock:
            text = await asyncio.to_thread(svc.stt.transcribe, wav)
        hub.emit("voice.model", state="ready", message="")
    except Exception as e:  # noqa: BLE001
        log.exception("transcription failed")
        hub.emit("voice.model", state="error", message="")
        hub.emit("voice.error", message=stt_error_message(e))
        release()
        return
    finally:
        hub.emit("voice.status", state="idle")

    if not text:
        hub.emit("voice.transcript", text="", ignored=True)
        release()
        return

    # 1) a spoken yes/no answers a pending approval prompt
    if svc.approvals.pending() and not (said and said.said):
        decision = svc.approvals.resolve_by_voice(text, allow_approve=(mode == "ptt"))
        hub.emit("voice.transcript", text=text, approval=decision)
        if decision is not None:
            release()
            return
        if parse_voice_decision(text) is True:  # heard a "yes", but it may not approve this request
            hub.emit("voice.error", message="For safety, risky and sign-in requests can only be approved with the button or Ctrl+Alt+Y, and spoken approvals only work with push-to-talk.")
            release()
            return

    # 2) hands-free wake word
    cfg = svc.settings.value
    if mode == "vad" and cfg.wake_word_enabled:
        rest = strip_wake_word(text, cfg.wake_word)
        if rest is None:
            hub.emit("voice.transcript", text=text, ignored=True, reason="wake word not heard")
            release()
            return
        text = rest
        if not text:
            hub.emit("voice.transcript", text="", ignored=True, reason="wake word only")
            release()
            return

    hub.emit("voice.transcript", text=text, final=True)
    if said is not None and await finish_sentence(svc, said, text):
        return
    runner.set_speaking(False)
    svc.voice_paused = False
    if runner.active:
        await runner.send(None, text)  # voice interruption: abort the current step and follow the new instruction
    else:
        chat = (svc.chats.get(msg["chat_id"]) if msg.get("chat_id") else None) or svc.chats.create(provider=_spoken_to(msg) or svc.settings.value.provider)
        hub.emit("chat.opened", chat=chat)
        await runner.send(chat["id"], text, _spoken_to(msg))


def _spoken_to(msg: dict) -> str | None:
    """The AI chosen in the window when the user spoke."""
    return msg["provider"] if msg.get("provider") in ("claude", "chatgpt", "other") else None


async def handle_partial(svc: Services, msg: dict) -> None:
    """Work while I speak: the sentence so far. Starts the task, or passes the new words on, once they are certain."""
    hub, runner, cfg, uid = svc.hub, svc.runner, svc.settings.value, str(msg.get("id") or "")
    try:
        if not cfg.live_voice or not uid or uid in svc.talk.done or not SpeechToText.available()[0] or not svc.stt.loaded():
            return
        runner.set_speaking(True)
        async with svc.talk.lock:
            text = await asyncio.to_thread(svc.stt.transcribe, base64.b64decode(msg.get("audio_b64", "")))
        u = svc.talk.get(uid)
        if not text or u is None:  # nothing yet, or the sentence ended meanwhile
            return
        if runner.active:
            u.joined = True
        elif u.joined:
            return
        if msg.get("mode") == "vad" and cfg.wake_word_enabled:
            text = strip_wake_word(text, cfg.wake_word) or ""
            if not text:
                return
        hub.emit("voice.heard", text=text)
        if svc.approvals.pending():  # this may be the answer to a question: wait for all of it
            return
        new = u.hear(text, bool(msg.get("pause")), runner.active)
        if not new:
            return
        if runner.active and is_correction(new):
            u.holding = True
            if runner.state == "running":
                runner.pause()  # nothing more happens until the whole correction is known
                svc.voice_paused = True
            return
        if runner.active:
            if not await runner.add_words(uid, new, " ".join([*u.said, new])):
                u.holding = True  # e.g. started before live voice was switched on: interrupt it when the sentence is complete
                return
        else:
            chat = (svc.chats.get(msg["chat_id"]) if msg.get("chat_id") else None) or svc.chats.create(provider=_spoken_to(msg) or cfg.provider)
            hub.emit("chat.opened", chat=chat)
            await runner.send(chat["id"], new, _spoken_to(msg), spoken=uid)
            u.joined = True
        u.said += new.split()
    except Exception:  # noqa: BLE001 - the complete sentence is still handled
        log.exception("live transcription failed")
    finally:
        hub.emit("voice.partial_done", id=uid)


async def finish_sentence(svc: Services, said: Any, text: str) -> bool:
    """The whole sentence is known. Returns False if it should be handled like any other spoken message."""
    runner = svc.runner
    if not runner.active and not said.joined:
        return False
    rest, changed = said.rest(text)

    def carry_on() -> None:
        runner.set_speaking(False)
        if svc.voice_paused:
            svc.voice_paused = False
            runner.resume()

    if runner.active and is_stop(text):
        svc.voice_paused = False
        runner.set_speaking(False)
        await runner.stop()
        return True
    if not runner.active:  # stopped by the user while they were talking: the rest of that sentence must not start it again
        carry_on()
        return True
    if said.said:
        runner.show_words(said.id, text)
    if not rest:
        carry_on()
        return True
    if changed:
        rest = f"(some of it was misheard before; the whole sentence is:) {rest}"
    if svc.approvals.pending() or is_correction(rest) or not await runner.add_words(said.id, rest, text):
        svc.voice_paused = False
        runner.set_speaking(False)
        if said.said and not changed:
            rest = f"{rest}\n(The whole sentence was: {text})"  # “cancel” alone could also be the end of “... and click cancel”
        await runner.interrupt_with(rest, said=(said.id, text))
        return True
    carry_on()
    return True


def _cancel_tts(svc: Services) -> None:
    if svc.tts_task and not svc.tts_task.done():
        svc.tts_task.cancel()
    svc.hub.emit("tts.stop")


def _start_tts(svc: Services, text: str) -> None:
    _cancel_tts(svc)
    if not text.strip():
        return
    cfg = svc.settings.value

    async def run() -> None:
        try:
            async for seq, audio, last in tts_chunks(text, cfg.tts_voice, cfg.tts_rate):
                svc.hub.emit("tts.chunk", seq=seq, last=last, mime="audio/mpeg", audio_b64=base64.b64encode(audio).decode("ascii"))
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            svc.hub.emit("voice.error", message=f"Text-to-speech failed: {e}")

    svc.tts_task = asyncio.create_task(run())


def _maybe_speak(svc: Services, chat_id: str, status: str, text: str) -> None:
    if status == "done" and text and svc.settings.value.speak_responses:
        _start_tts(svc, text)
