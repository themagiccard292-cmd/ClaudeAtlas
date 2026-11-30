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

    def save(self, item: dict, sid: str | None = None) -> dict:
        data = _valid(item)
        with self._lock:
            items = self.list()
            cur = next((s for s in items if s["id"] == sid), None) if sid else None
            if cur:
                changed = (data["time"], data["days"]) != (cur.get("time"), cur.get("days"))
                cur.update(data)
                if changed:
                    cur["last_run"] = None
            else:
                cur = {"id": uuid.uuid4().hex[:10], **data, "last_run": None}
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
        if not s.get("enabled", True) or now.weekday() not in s.get("days", []):
            continue
        h, m = map(int, s["time"].split(":"))
        start = now.replace(hour=h, minute=m, second=0, microsecond=0)
        if not (start <= now < start + timedelta(minutes=window_min)):
            continue
        last = s.get("last_run")
        if last and datetime.strptime(last, "%Y-%m-%d %H:%M") >= start:
            continue
        out.append(s)
    return out


class Scheduler:
    def __init__(self, store: ScheduleStore, workflows, chats, runner, hub, now: Callable[[], datetime] = datetime.now):
        self.store, self.workflows, self.chats, self.runner, self.hub, self.now = store, workflows, chats, runner, hub, now
        self._task: asyncio.Task | None = None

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
            self.store.mark_run(s["id"], now)
            self.workflows.touch(wf["id"])
            chat = self.chats.create(f"⏰ {wf['name']}")
            self.hub.emit("chat.opened", chat=chat)
            self.hub.emit("schedules", schedules=self.store.list())
            self.hub.emit("notify", title="Scheduled task starting", body=wf["name"], kind="schedule")
            await self.runner.send(chat["id"], wf["prompt"])
            fired.append(s["id"])
            break  # one run at a time
        return fired
