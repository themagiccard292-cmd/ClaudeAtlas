"""Scheduled workflows (v1.5): run a saved workflow at a set time on chosen days while the app is open.

Safety: unattended runs still go through approvals/Privacy Guard (an unanswered approval is denied after 4 minutes).
A schedule only fires within a short window after its time (default 5 min) and never interrupts a run in progress -
if the PC was off or Claude was busy, that day's run is skipped instead of surprising you later.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import threading
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Callable

log = logging.getLogger("scheduler")
_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
WINDOW_MIN = 5


def latest_start(s: dict, now: datetime) -> datetime | None:
    """The most recent scheduled moment (within the last 7 days) at or before ``now``."""
    h, m = map(int, s["time"].split(":"))
    for back in range(8):
        day = now - timedelta(days=back)
        if day.weekday() in s.get("days", []):
            start = day.replace(hour=h, minute=m, second=0, microsecond=0)
            if start <= now:
                return start
    return None


def missed_start(s: dict, now: datetime, window_min: int = WINDOW_MIN) -> datetime | None:
    """The last scheduled moment that never ran (app closed, PC off or Claude busy), if it is still unacknowledged.
    Moments from before the schedule was created or last edited never count."""
    try:
        if not s.get("enabled", True) or not s.get("created"):
            return None
        start = latest_start(s, now)
        if start is None or start + timedelta(minutes=window_min) > now:
            return None  # nothing yet, or still inside its run window
        if start < datetime.strptime(s["created"], "%Y-%m-%d %H:%M"):
            return None
        last = s.get("last_run")
        if last and datetime.strptime(last, "%Y-%m-%d %H:%M") >= start:
            return None
        return start
    except (KeyError, ValueError, TypeError, AttributeError):
        return None  # corrupt entry: report nothing rather than break the whole list


def _valid(item: dict) -> dict:
    t = str(item.get("time", ""))
    if not _TIME.match(t):
        raise ValueError("time must be HH:MM (24-hour)")
    days = sorted({int(d) for d in item.get("days", []) if 0 <= int(d) <= 6})
    if not days:
        raise ValueError("choose at least one day")
    if not item.get("workflow_id"):
        raise ValueError("workflow_id is required")
    return {"workflow_id": str(item["workflow_id"]), "time": t, "days": days, "enabled": bool(item.get("enabled", True))}


class ScheduleStore:
    def __init__(self, path: Path):
        self.path, self._lock = path, threading.Lock()

    def list(self) -> list[dict]:
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
            return d if isinstance(d, list) else []
        except (FileNotFoundError, json.JSONDecodeError):
            return []

    def _write(self, items: list[dict]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(items, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def view(self, now: datetime) -> list[dict]:
        """Schedules as sent to the UI: each with ``missed`` = 'YYYY-MM-DD HH:MM' of an unrun occurrence, or None."""
        out = []
        for s in self.list():
            if not isinstance(s, dict) or not all(k in s for k in ("id", "workflow_id", "time", "days")):
                continue  # ignore malformed entries (hand-edited file)
            m = missed_start(s, now)
            out.append({**s, "missed": m.strftime("%Y-%m-%d %H:%M") if m else None})
        return out

    def save(self, item: dict, sid: str | None = None) -> dict:
        data = _valid(item)
        now = datetime.now().strftime("%Y-%m-%d %H:%M")
        with self._lock:
            items = self.list()
            cur = next((s for s in items if s["id"] == sid), None) if sid else None
            if cur:
                moved = (data["time"], data["days"]) != (cur.get("time"), cur.get("days"))
                reenabled = data["enabled"] and not cur.get("enabled", True)
                cur.update(data)
                if moved:
                    cur["last_run"] = None  # a new time is a fresh start: yesterday's run says nothing about it
                if moved or reenabled:
                    cur["created"] = now  # occurrences before this edit are never reported as missed
            else:
                cur = {"id": uuid.uuid4().hex[:10], **data, "last_run": None, "created": now}
                items.append(cur)
            self._write(items)
            return cur

    def delete(self, sid: str) -> None:
        with self._lock:
            self._write([s for s in self.list() if s["id"] != sid])

    def delete_for_workflow(self, workflow_id: str) -> None:
        with self._lock:
            self._write([s for s in self.list() if s["workflow_id"] != workflow_id])

    def mark_run(self, sid: str, when: datetime) -> None:
        with self._lock:
            items = self.list()
            for s in items:
                if s["id"] == sid:
                    s["last_run"] = when.strftime("%Y-%m-%d %H:%M")
            self._write(items)


def due(schedules: list[dict], now: datetime, window_min: int = WINDOW_MIN) -> list[dict]:
    """Schedules that should fire right now: enabled, today is a chosen day, now is within [time, time+window),
    and not already run today at/after that time."""
    out = []
    for s in schedules:
        try:  # one hand-edited / corrupt entry must never stop the others from running
            if not s.get("enabled", True) or now.weekday() not in s.get("days", []):
                continue
            h, m = map(int, s["time"].split(":"))
            start = now.replace(hour=h, minute=m, second=0, microsecond=0)
            if not (start <= now < start + timedelta(minutes=window_min)):
                continue
            last = s.get("last_run")
            if last and datetime.strptime(last, "%Y-%m-%d %H:%M") >= start:
                continue
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
        out.append(s)
    return out


class Scheduler:
    def __init__(self, store: ScheduleStore, workflows, chats, runner, hub, now: Callable[[], datetime] = datetime.now):
        self.store, self.workflows, self.chats, self.runner, self.hub, self.now = store, workflows, chats, runner, hub, now
        self._task: asyncio.Task | None = None
        self._sig: list | None = None
        self.default_provider: Callable[[], str] = lambda: "claude"  # set by the server to the user's chosen AI

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._loop(), name="scheduler")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
            self._task = None

    async def _loop(self) -> None:
        while True:
            try:
                await self.tick()
            except Exception:  # noqa: BLE001 - a scheduler bug must never take the backend down
                log.exception("scheduler tick failed")
            await asyncio.sleep(20)

    def publish(self, force: bool = False) -> None:
        """Tell the UI about the schedules (with their 'missed' flags) when something changed."""
        view = self.store.view(self.now())
        sig = [(v["id"], v["last_run"], v["enabled"], v["missed"]) for v in view]
        if force or sig != self._sig:
            self._sig = sig
            self.hub.emit("schedules", schedules=view)

    async def _start(self, s: dict, wf: dict, now: datetime, title: str) -> None:
        self.store.mark_run(s["id"], now)
        self.workflows.touch(wf["id"])
        chat = self.chats.create(f"⏰ {wf['name']}", provider=self.default_provider())
        self.hub.emit("chat.opened", chat=chat)
        self.publish(force=True)
        self.hub.emit("notify", title=title, body=wf["name"], kind="schedule")
        await self.runner.send(chat["id"], wf["prompt"])

    async def run_now(self, sid: str) -> str | None:
        """Run a schedule's workflow immediately (also clears its 'missed' flag). Returns an error message or None."""
        s = next((x for x in self.store.list() if x["id"] == sid), None)
        wf = self.workflows.get(s["workflow_id"]) if s else None
        if not s or not wf:
            return "That schedule no longer exists."
        if self.runner.active:
            return "Claude is busy right now — try again when the current task has finished."
        await self._start(s, wf, self.now(), "Task starting")
        return None

    def dismiss(self, sid: str) -> None:
        """Acknowledge a missed run without running it."""
        if any(x["id"] == sid for x in self.store.list()):
            self.store.mark_run(sid, self.now())
            self.publish(force=True)

    async def tick(self) -> list[str]:
        """Fire everything due right now. Returns the schedule ids that started a run."""
        now = self.now()
        fired: list[str] = []
        for s in due(self.store.list(), now):
            if self.runner.active:  # never interrupt a run; try again next tick (still inside the window)
                continue
            wf = self.workflows.get(s["workflow_id"])
            if not wf:
                continue
            await self._start(s, wf, now, "Scheduled task starting")
            fired.append(s["id"])
            break  # one run at a time
        self.publish()
        return fired
