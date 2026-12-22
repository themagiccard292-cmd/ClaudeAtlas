"""Account features built on the encrypted relay (v4.0): agents that run on one computer and control the others.

Two halves live here:
  * the TARGET side - what this computer does when another approved computer of the same account asks it to run a command
    or to use its screen, mouse and keyboard (each switched on separately, both OFF by default, every action still passes
    the Privacy Guard / approval rules, and Esc-Esc or the Stop button on this computer cuts it off at once);
  * the HOST side - syncing the account's agent definitions that are set to run on THIS computer, and answering run/stop/
    message/log requests that other computers send for them.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import threading
import time
import uuid
from typing import Any, Callable

from .agents import DEV, AgentManager, _valid
from .cloud import CloudError, CloudService
from .computers import classify_command, refuse_reason, run_local
from .events import Hub
from .osagent_tools import OsTools
from .safety import ApprovalManager, KillSwitch

log = logging.getLogger("remote")

SCREEN_OPS = {"screenshot", "zoom", "click", "drag", "move_mouse", "scroll", "type_text", "press_keys", "wait", "cursor_position", "batch", "ui_snapshot", "ui_click", "ui_set_text", "ui_read", "focus_window"}
IDLE_RESET_S = 600
STATUS_KEYS = ("enabled", "mode", "last_status", "last_run", "next_run", "runs", "fails", "pending", "running", "phase", "interval_min")


class NullSink:
    """Remote actions are not part of any chat transcript; the action budget and the Privacy Guard still apply."""

    def begin(self, *a: Any) -> str:
        return ""

    def finish(self, *a: Any) -> None:
        return None


def local_agent_id(cloud_id: str) -> str:
    return "c" + cloud_id.replace("-", "")[:7]


class RemoteService:
    def __init__(self, cloud: CloudService, *, hub: Hub, tools: OsTools, approvals: ApprovalManager, kill: KillSwitch, agents: AgentManager, redact: Callable[[str], str] = lambda t: t, runner_active: Callable[[], bool] = lambda: False) -> None:
        self.cloud, self.hub, self.tools, self.approvals, self.kill, self.agents = cloud, hub, tools, approvals, kill, agents
        self.redact, self.runner_active = redact, runner_active
        self.rows: list[dict] = []  # the account's agent definitions (server data), refreshed on every heartbeat
        self._last_use = 0.0
        self._pushed: dict[str, dict] = {}
        self._push_task: asyncio.Task | None = None
        self._sync_lock = asyncio.Lock()
        self._t0 = 0.0
        self._inflight = 0  # remote screen actions running on this computer right now
        self._cmds: set[threading.Event] = set()  # stop flags of remote commands running right now
        self._stopped_at = 0.0
        self.warnings: dict[str, str] = {}  # cloud agent id -> why a changed definition was NOT adopted
        agents.remote = self
        kill.on_trigger(self.on_kill)
        agents.on_publish.append(self._schedule_push)
        agents.on_notify.append(self._forward_notification)
        cloud.on_beat.append(self.on_beat)
        for name, fn in {
            "info": self._h_info, "cmd.run": self._h_cmd, "screen.act": self._h_screen,
            "agent.run": self._h_agent_run, "agent.stop": self._h_agent_stop, "agent.message": self._h_agent_message, "agent.log": self._h_agent_log, "agent.pause": self._h_agent_pause,
            "agents.changed": self._h_agents_changed, "notify": self._h_notify,
        }.items():
            cloud.handlers[name] = fn

    # ------------------------------------------------------------------ helpers
    @property
    def self_id(self) -> str:
        return self.cloud.device_id

    def name_of(self, did: str) -> str:
        r = self.cloud.device_row(did)
        return str(r.get("name")) if r else "another computer"

    def describe(self, dev_cid: str) -> str:
        did = dev_cid[len(DEV):]
        if did == self.self_id:
            return f"- id={dev_cid}  name={self.cloud.st.get('device_name') or 'this computer'}  (the computer you run on; use run_on_computer for commands)"
        r = self.cloud.device_row(did)
        if not r:
            return f"- id={dev_cid}  (no longer linked to the account)"
        state = self.cloud.trust_state(r)
        return f"- id={dev_cid}  name={r.get('name')}  ({r.get('os')}, {'online' if self.cloud.is_online(r) else 'OFFLINE'}{'' if state == 'trusted' else ', NOT APPROVED on your host computer'}; remote shell + screen/mouse/keyboard if its owner allowed it)"

    def _activity(self, sender: str, what: str) -> None:
        self._last_use = time.time()
        self.hub.emit("remote.activity", device=self.name_of(sender), what=what[:120], ts=self._last_use)

    # ---- the person at THIS computer can always cut remote control off (Esc-Esc / Ctrl+Shift+Esc / the banner button)
    BUSY_S = 20

    def busy(self) -> bool:
        """Another computer is (or just was) driving this one: the stop shortcut must work even though no local run is active."""
        return self.cloud.signed_in and (self._inflight > 0 or bool(self._cmds) or time.time() - self._last_use < self.BUSY_S)

    def stop_commands(self) -> None:
        for ev in list(self._cmds):
            ev.set()

    def on_kill(self, reason: str) -> None:
        """KillSwitch callback (any thread)."""
        if not self.busy():
            return
        self.stop_commands()
        loop = self.hub._loop
        if loop is not None and loop.is_running():
            asyncio.run_coroutine_threadsafe(self._cut_off(reason, reset=not self.runner_active()), loop)

    async def stop_now(self, reason: str = "Stop pressed on this computer") -> None:
        """The banner's Stop button: abort what is running and switch remote control off."""
        self.stop_commands()
        if self._inflight and not self.runner_active():
            self.kill.trigger(reason)  # aborts a running batch at its next step; on_kill finishes the job
        await self._cut_off(reason, reset=not self.runner_active())

    async def _cut_off(self, why: str, reset: bool) -> None:
        self._stopped_at = time.time()
        self.stop_commands()
        for _ in range(40):  # let a running screen action unwind (it aborts while the kill switch is set)
            if not self._inflight:
                break
            await asyncio.sleep(0.1)
        if reset:
            self.kill.reset()
        try:
            await self.cloud.set_perms(allow_screen=False, allow_commands=False)
        except CloudError:
            self.cloud.st.set(allow_screen=False, allow_commands=False)
            self.cloud.publish()
        self._last_use = 0.0
        self.hub.emit("notify", title="Remote control switched off", body=f"{why}. Switch it on again in the account menu if you want.", kind="agent")
        self.hub.emit("remote.activity", device="", what="", ts=0)

    def _off_message(self, what: str, setting: str) -> str:
        if time.time() - self._stopped_at < 300:
            return "The person at this computer pressed stop: remote control was switched off. Stop now."
        return f"{what} from your other computers is switched OFF on this computer (Account → “{setting}”)."

    # ------------------------------------------------------------------ TARGET side
    async def _h_info(self, sender: str, p: dict) -> dict:
        c = self.cloud
        return {"name": c.st.get("device_name") or "", "version": __import__("app").__version__, "allow_commands": c.perm("allow_commands"), "allow_screen": c.perm("allow_screen"), "runs_agents": c.perm("runs_agents")}

    async def _h_cmd(self, sender: str, p: dict) -> dict:
        if not self.cloud.perm("allow_commands"):
            raise CloudError(self._off_message("Commands", "Let my other computers run commands here"))
        command = str(p.get("command") or "").strip()
        if not command or len(command) > 4000:
            raise CloudError("Give one command (up to 4000 characters).")
        why = refuse_reason(command)
        if why:
            raise CloudError(f"Refused: this command {why}. It is not allowed, approved or not.")
        who = self.name_of(sender)
        agent = str(p.get("agent") or "an agent")[:60]
        risk = classify_command(command)
        if risk.needs_approval:
            d = await self.approvals.request(risk.category if risk.level != "none" else "shell", f"[{agent} on {who}] wants to run a command on THIS computer" + (f" — {'; '.join(risk.reasons)}" if risk.reasons else ""), command, risk.level if risk.level != "none" else "medium", force=True)
            if not d.approved:
                raise CloudError(f"DENIED by the person at this computer ({d.reason}).")
        self._activity(sender, f"{agent}: running a command")
        timeout = min(300.0, max(1.0, float(p.get("timeout_s") or 60)))
        stopped = threading.Event()
        self._cmds.add(stopped)  # Esc-Esc / the banner's Stop button set this and the command is killed
        try:
            res = await asyncio.to_thread(run_local, command, timeout, stopped)
        finally:
            self._cmds.discard(stopped)
        return {"text": self.redact(res.render()), "ok": not res.timed_out and res.exit_code in (0, None)}

    async def _h_screen(self, sender: str, p: dict) -> dict:
        if not self.cloud.perm("allow_screen"):
            raise CloudError(self._off_message("Screen, mouse and keyboard control", "Let my other computers see and control this screen"))
        op, args = str(p.get("op") or ""), p.get("args") if isinstance(p.get("args"), dict) else {}
        if op not in SCREEN_OPS:
            raise CloudError(f"'{op[:30]}' is not available remotely.")
        if self.runner_active():  # two controllers must never share one mouse
            raise CloudError("The person at this computer is using the agent here right now. Try again later.")
        if self.kill.halted:
            await self._cut_off("Esc-Esc / stop was pressed on this computer", reset=True)
            raise CloudError("The person at this computer pressed the stop shortcut: remote control was switched off. Stop now.")
        agent = str(p.get("agent") or "an agent")[:60]
        self._activity(sender, f"{agent}: {op.replace('_', ' ')}")
        now = time.monotonic()
        if now - self._t0 > IDLE_RESET_S or not self.tools.active:
            self.tools.begin_run()  # a fresh action budget after a quiet period
        self._t0 = now
        self._inflight += 1
        try:
            out = await self.tools.call(op, args)
        finally:
            self._inflight -= 1
        if self.kill.halted and not self.runner_active():
            await self._cut_off("Esc-Esc / stop was pressed on this computer", reset=True)
        res: dict[str, Any] = {"text": self.redact(out.text), "is_error": out.is_error}
        if out.shot is not None:
            res["jpeg"] = base64.b64encode(out.shot.jpeg).decode("ascii")
        return res

    # ------------------------------------------------------------------ calls TO other computers (used by the agent tools)
    async def run_command(self, did: str, command: str, timeout: float, stopped: threading.Event, agent: str = "") -> dict:
        try:
            r = await self.cloud.call(did, "cmd.run", {"command": command, "timeout_s": timeout, "agent": agent}, timeout=timeout + 60)
            return {"text": str(r.get("text") or ""), "ok": bool(r.get("ok"))}
        except CloudError as e:
            return {"text": f"Could not run it on {self.name_of(did)}: {e}", "ok": False}

    async def screen(self, did: str, op: str, args: dict, agent: str = "") -> dict:
        try:
            r = await self.cloud.call(did, "screen.act", {"op": op, "args": args, "agent": agent}, timeout=90)
            return {"text": str(r.get("text") or ""), "is_error": bool(r.get("is_error")), "jpeg": r.get("jpeg") or ""}
        except CloudError as e:
            return {"text": f"{self.name_of(did)}: {e}", "is_error": True, "jpeg": ""}

    # ------------------------------------------------------------------ HOST side: syncing agent definitions
    def _known(self) -> set[str]:
        return {DEV + r["id"] for r in self.cloud.devices}

    async def refresh_rows(self) -> None:
        rows = await self.cloud._rest("GET", "agent_defs", {"select": "id,host_device,data,status,updated_at", "order": "updated_at.asc"})
        self.rows = [r for r in (rows or []) if isinstance(r, dict) and r.get("id")]

    async def on_beat(self) -> None:
        await self.refresh_rows()
        await self.sync_local()
        self.publish_agents()

    def publish_agents(self) -> None:
        self.hub.emit("account.agents", agents=self.agent_view())

    def agent_view(self) -> list[dict]:
        out = []
        for r in self.rows:
            d = {k: v for k, v in (r.get("data") if isinstance(r.get("data"), dict) else {}).items() if k != "_sig"}
            host = r.get("host_device")
            row = self.cloud.device_row(host) if host else None
            status = dict(r.get("status") or {})
            if host == self.self_id:  # this computer hosts it: show the live state, not the last pushed one
                live = self.agents.store.get(local_agent_id(r["id"]))
                sess = self.agents.sessions.get(local_agent_id(r["id"]))
                if live:
                    status = {**status, **{k: live.get(k) for k in ("enabled", "mode", "last_status", "last_run", "next_run", "runs", "fails")}, "running": sess is not None, "phase": sess.phase if sess else "", "pending": len([m for m in live.get("inbox", []) if not m.get("handled")])}
            out.append({**d, "id": r["id"], "host_device": host, "host_name": (row or {}).get("name") or ("(no computer)" if not host else "(removed computer)"), "host_online": bool(row and self.cloud.is_online(row)), "mine": host == self.self_id, "status": status, "warning": self.warnings.get(r["id"], "")})
        return out

    async def sync_local(self) -> None:
        """If this computer hosts account agents: mirror their definitions into the local store (and drop the ones removed or moved)."""
        async with self._sync_lock:
            store, mgr = self.agents.store, self.agents
            hosting = self.cloud.signed_in and self.cloud.perm("runs_agents")
            mine = {r["id"]: r for r in self.rows if hosting and r.get("host_device") == self.self_id}
            known = self._known()
            for a in store.list():
                cid = a.get("cloud_id")
                if cid and cid not in mine:  # moved to another computer / deleted / hosting switched off / signed out
                    mgr.stop_agent(a["id"], "removed from this computer")
                    store.delete(a["id"])
                    self._pushed.pop(cid, None)
            changed = False
            for cid, r in mine.items():
                lid = local_agent_id(cid)
                data = r.get("data") if isinstance(r.get("data"), dict) else {}
                cur = store.get(lid)
                try:
                    new = _valid(data, known)
                except ValueError as e:
                    log.warning("account agent %s is invalid: %s", cid[:8], e)
                    continue
                # Only adopt what this computer or a computer approved on it wrote: the server (or anyone who got into the
                # account without being approved here) must not be able to change what this computer is told to do.
                why = self.cloud.verify_def(cid, self.self_id, data)
                if why:
                    if self.warnings.get(cid) != why:
                        self.warnings[cid] = why
                        log.warning("account agent %s ignored: %s", cid[:8], why)
                        self.hub.emit("notify", title="An agent change was ignored", body=f"“{new['name']}”: {why}. Open the account menu to approve that computer, or edit the agent again from here.", kind="agent")
                    continue
                self.warnings.pop(cid, None)
                if cur and all(cur.get(k) == v for k, v in new.items()) and not any(cur.get(k) and k not in new for k in ("model_ref", "cli_model")):
                    continue
                store.save(new, known, lid if cur else None, new_id=lid, extra={"cloud_id": cid})
                changed = True
            for cid in [c for c in self.warnings if c not in mine]:
                self.warnings.pop(cid, None)
            if changed or hosting:
                mgr.publish(force=changed)

    # ---- status of hosted agents -> server (so other computers can show it)
    def _schedule_push(self) -> None:
        if not self.cloud.signed_in or self._push_task is not None:
            return
        try:
            self._push_task = asyncio.get_running_loop().create_task(self._push_status())
        except RuntimeError:
            self._push_task = None

    async def _push_status(self) -> None:
        try:
            await asyncio.sleep(2.0)  # debounce bursts of changes
            self._push_task = None
            for a in self.agents.view():
                cid = a.get("cloud_id")
                if not cid:
                    continue
                st = {k: a.get(k) for k in STATUS_KEYS}
                if self._pushed.get(cid) == st:
                    continue
                self._pushed[cid] = st
                try:
                    await self.cloud._rest("PATCH", "agent_defs", {"id": f"eq.{cid}"}, {"status": st})
                except CloudError as e:
                    log.info("status push failed: %s", e)
                    self._pushed.pop(cid, None)
            self.publish_agents()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("status push crashed")
        finally:
            self._push_task = None

    # ---- notifications from hosted agents -> the account's other online computers
    def _forward_notification(self, agent: dict, title: str, message: str) -> None:
        if not agent.get("cloud_id") or not self.cloud.signed_in:
            return
        try:
            asyncio.get_running_loop().create_task(self._send_notification(agent["name"], title, message))
        except RuntimeError:
            pass

    async def _send_notification(self, agent: str, title: str, message: str) -> None:
        for r in self.cloud.trusted_rows():
            if self.cloud.is_online(r):
                try:
                    await self.cloud.event(r["id"], "notify", {"agent": agent, "title": title[:80], "message": message[:400]})
                except CloudError:
                    pass

    async def _h_notify(self, sender: str, p: dict) -> dict:
        self.hub.emit("notify", title=f"{str(p.get('agent', 'Agent'))[:40]}: {str(p.get('title', ''))[:60]}", body=str(p.get("message", ""))[:200], kind="agent")
        return {}

    # ---- requests other computers send to the HOST
    def _hosted(self, cloud_id: str) -> str:
        if not self.cloud.perm("runs_agents"):
            raise CloudError("This computer is not set to run your account's agents.")
        lid = local_agent_id(str(cloud_id))
        a = self.agents.store.get(lid)
        if not a or a.get("cloud_id") != cloud_id:
            raise CloudError("That agent does not run on this computer (yet).")
        return lid

    async def _h_agent_run(self, sender: str, p: dict) -> dict:
        err = self.agents.run_now(self._hosted(p.get("id", "")), f"started from {self.name_of(sender)}")
        if err:
            raise CloudError(err)
        return {}

    async def _h_agent_stop(self, sender: str, p: dict) -> dict:
        self.agents.stop_agent(self._hosted(p.get("id", "")), f"stopped from {self.name_of(sender)}")
        return {}

    async def _h_agent_message(self, sender: str, p: dict) -> dict:
        if not self.agents.message(self._hosted(p.get("id", "")), str(p.get("text", ""))[:2000]):
            raise CloudError("Could not send that message.")
        return {}

    async def _h_agent_log(self, sender: str, p: dict) -> dict:
        lid = self._hosted(p.get("id", ""))
        return {"entries": self.agents.store.read_log(lid, 150), "memory": self.agents.store.memory(lid)}

    async def _h_agent_pause(self, sender: str, p: dict) -> dict:
        """Stops the ACCOUNT agents running on this computer (the person's own local agents are not touched)."""
        if not self.cloud.perm("runs_agents"):
            raise CloudError("This computer is not set to run your account's agents.")
        if p.get("paused", True):
            for a in self.agents.store.list():
                if a.get("cloud_id"):
                    self.agents.stop_agent(a["id"], f"stopped from {self.name_of(sender)}")
        return {}

    async def _h_agents_changed(self, sender: str, p: dict) -> dict:
        await self.refresh_rows()
        await self.sync_local()
        self.publish_agents()
        return {}

    # ------------------------------------------------------------------ calls FROM the UI (any computer)
    async def save_agent(self, item: dict, row_id: str | None, host: str | None) -> None:
        if not self.cloud.signed_in:
            raise CloudError("Sign in to create an account agent.")
        data = _valid(item, self._known())
        data["computers"] = [c for c in data["computers"] if c.startswith(DEV)]
        if host and not self.cloud.device_row(host):
            raise CloudError("Pick one of your linked computers to run it.")
        exists = bool(row_id)
        row_id = row_id or str(uuid.uuid4())  # made here (not by the server) so the signature can cover it
        if host:
            data["_sig"] = self.cloud.sign_def(row_id, host, data)  # raises if that computer is not approved here
        body: dict[str, Any] = {"data": data, "host_device": host or None}
        if exists:
            await self.cloud._rest("PATCH", "agent_defs", {"id": f"eq.{row_id}"}, body)
        else:
            await self.cloud._rest("POST", "agent_defs", None, {"id": row_id, **body}, prefer="return=minimal")
        await self._changed(host, row_id)

    async def delete_agent(self, row_id: str) -> None:
        row = next((r for r in self.rows if r["id"] == row_id), None)
        await self.cloud._rest("DELETE", "agent_defs", {"id": f"eq.{row_id}"})
        await self._changed(row.get("host_device") if row else None, None)

    async def _changed(self, host: str | None, row_id: str | None) -> None:
        await self.refresh_rows()
        await self.sync_local()
        self.publish_agents()
        if host and host != self.self_id:  # tell the hosting computer to pick it up now instead of at its next heartbeat
            try:
                await self.cloud.event(host, "agents.changed", {})
            except CloudError:
                pass

    async def control(self, action: str, row_id: str, **kw: Any) -> dict:
        """run / stop / message / log / pause for an account agent - executed locally if this computer is the host, else asked of the host."""
        row = next((r for r in self.rows if r["id"] == row_id), None)
        if not row or not row.get("host_device"):
            raise CloudError("That agent has no computer to run on. Edit it and choose one.")
        host = row["host_device"]
        if host == self.self_id:
            fn = self.cloud.handlers[f"agent.{action}"]
            return await fn(self.self_id, {"id": row_id, **kw})
        return await self.cloud.call(host, f"agent.{action}", {"id": row_id, **kw}, timeout=30)
