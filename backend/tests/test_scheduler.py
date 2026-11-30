"""Scheduled workflows + appearance settings validation."""
from __future__ import annotations

import json
from datetime import datetime

import pytest

from app.config import Settings, SettingsStore
from app.scheduler import ScheduleStore, due

MON = datetime(2026, 11, 30, 9, 0, 0)  # a Monday (weekday 0)


def s(**kw):
    return {"id": "a", "workflow_id": "w", "time": "09:00", "days": [0, 1, 2, 3, 4], "enabled": True, "last_run": None, **kw}


def test_due_fires_inside_the_window_only():
    assert due([s()], MON.replace(minute=0, second=5))
    assert due([s()], MON.replace(minute=4, second=59))
    assert not due([s()], MON.replace(minute=5, second=0))          # window is 5 minutes
    assert not due([s()], MON.replace(hour=8, minute=59))             # not yet
    assert not due([s()], datetime(2026, 11, 29, 9, 0, 5))            # Sunday: not a chosen day
    assert not due([s(enabled=False)], MON.replace(second=5))
    assert due([s(time="23:58")], datetime(2026, 11, 30, 23, 59, 0))


def test_due_never_double_fires_the_same_day():
    assert not due([s(last_run="2026-11-30 09:00")], MON.replace(minute=2))
    assert due([s(last_run="2026-11-29 09:00")], MON.replace(minute=2))   # yesterday's run does not count


def test_store_validates_and_persists(tmp_path):
    st = ScheduleStore(tmp_path / "sch.json")
    item = st.save({"workflow_id": "w1", "time": "07:30", "days": [4, 0, 0, 2], "enabled": True})
    assert item["days"] == [0, 2, 4] and ScheduleStore(tmp_path / "sch.json").list()[0]["time"] == "07:30"
    for bad in ({"workflow_id": "w", "time": "25:00", "days": [0]}, {"workflow_id": "w", "time": "9:00", "days": [0]}, {"workflow_id": "w", "time": "09:00", "days": []}, {"time": "09:00", "days": [0]}):
        with pytest.raises(ValueError):
            st.save(bad)
    st.mark_run(item["id"], MON)
    again = st.save({"workflow_id": "w1", "time": "07:30", "days": [0, 2, 4], "enabled": False}, item["id"])
    assert again["last_run"] == "2026-11-30 09:00" and again["enabled"] is False        # editing keeps run history...
    moved = st.save({"workflow_id": "w1", "time": "08:00", "days": [0, 2, 4]}, item["id"])
    assert moved["last_run"] is None                                                      # ...unless the time changed
    st.delete(item["id"])
    assert st.list() == []


@pytest.mark.parametrize("patch", [{"accent": "#d97757"}, {"accent": ""}, {"glow_color": "#00FF88"}, {"surface": "cool"}, {"font_scale": "xlarge"}, {"chat_font": "serif"}, {"density": "compact"}, {"hud_position": "top"}])
def test_appearance_settings_accept_valid_values(patch, tmp_path):
    st = SettingsStore(tmp_path / "s.json")
    st.update(patch)
    assert all(st.value.model_dump()[k] == (v.upper() if k in ("accent", "glow_color") else v) for k, v in patch.items())


@pytest.mark.parametrize("patch", [{"accent": "red"}, {"accent": "#12345"}, {"glow_color": "javascript:alert(1)"}, {"surface": "neon"}, {"font_scale": "huge"}, {"hud_position": "left"}])
def test_appearance_settings_reject_bad_values(patch, tmp_path):
    st = SettingsStore(tmp_path / "s.json")
    with pytest.raises(Exception):
        st.update(patch)
    assert st.value == Settings()  # nothing half-applied


# ---- through the real server
async def test_scheduler_fires_a_workflow_once_and_skips_when_busy(live_backend, monkeypatch):
    import asyncio
    lb = live_backend
    svc = lb.svc
    wf = svc.workflows.save("Morning check", "Open the calculator")
    svc.schedules.save({"workflow_id": wf["id"], "time": "09:00", "days": [0], "enabled": True})
    monkeypatch.setenv("FAKE_CLAUDE_SCRIPT", json.dumps([{"say": "done"}]))
    clock = {"now": MON.replace(minute=1)}
    svc.scheduler.now = lambda: clock["now"]

    svc.runner.run = object()  # pretend a run is active: must be deferred, not interrupted
    assert await svc.scheduler.tick() == []
    svc.runner.run = None

    fired = await svc.scheduler.tick()
    assert len(fired) == 1
    await svc.runner.wait_idle(30)
    call = json.loads((lb.tmp / "claude-calls.jsonl").read_text().splitlines()[0])
    assert call["prompt"] == "Open the calculator"
    titles = [c["title"] for c in svc.chats.list()]
    assert "⏰ Morning check" in titles
    assert await svc.scheduler.tick() == []                      # same minute again: already ran today
    assert svc.schedules.list()[0]["last_run"] == "2026-11-30 09:01"
    clock["now"] = MON.replace(hour=11)
    assert await svc.scheduler.tick() == []                      # missed windows are skipped, never run late


async def test_schedules_over_the_websocket(live_backend):
    import asyncio
    from test_e2e import Ws
    from websockets.asyncio.client import connect
    lb = live_backend
    ws = Ws(await connect(lb.url, origin=None))
    await ws.send(type="hello")
    await ws.send(type="workflows.save", name="Backup", prompt="Back up my documents")
    wf = (await ws.wait(lambda e: e["type"] == "workflows" and e["workflows"]))["workflows"][0]
    n = len(ws.events)
    await ws.send(type="schedules.save", workflow_id=wf["id"], time="21:15", days=[0, 6])
    got = await ws.wait(lambda e: e["type"] == "schedules" and e["schedules"], start=n)
    assert got["schedules"][0]["time"] == "21:15" and got["schedules"][0]["days"] == [0, 6]
    n = len(ws.events)
    await ws.send(type="schedules.save", workflow_id=wf["id"], time="99:99", days=[0])
    err = await ws.wait(lambda e: e["type"] == "error", start=n)
    assert "Invalid schedule" in err["message"]
    n = len(ws.events)
    await ws.send(type="workflows.delete", id=wf["id"])                      # deleting a workflow removes its schedules
    await ws.wait(lambda e: e["type"] == "schedules" and e["schedules"] == [], start=n)
    await ws.close()
