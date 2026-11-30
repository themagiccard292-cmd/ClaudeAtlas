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


# ---- v1.5.1: missed runs, run now, dismiss
from app.scheduler import missed_start  # noqa: E402


def test_missed_only_after_window_and_only_since_creation():
    base = s(created="2026-11-28 10:00")                                         # created Saturday 10:00
    assert missed_start(base, MON.replace(minute=3)) is None                       # still inside its run window
    assert missed_start(base, MON.replace(hour=10)) == MON                         # Monday 09:00 never ran -> missed
    assert missed_start({**base, "last_run": "2026-11-30 09:01"}, MON.replace(hour=10)) is None
    assert missed_start({**base, "enabled": False}, MON.replace(hour=10)) is None
    assert missed_start(s(created="2026-11-30 09:30"), MON.replace(hour=10)) is None   # created after that moment
    assert missed_start(s(), MON.replace(hour=10)) is None                         # legacy entry without 'created': never claims a miss
    # app closed over the weekend: Friday's run is the latest missed occurrence on Sunday
    sun = datetime(2026, 11, 29, 15, 0)
    assert missed_start(s(created="2026-11-20 08:00"), sun) == datetime(2026, 11, 27, 9, 0)


def test_editing_resets_missed_baseline(tmp_path):
    st = ScheduleStore(tmp_path / "s.json")
    item = st.save({"workflow_id": "w", "time": "09:00", "days": [0], "enabled": True})
    first = item["created"]
    again = st.save({"workflow_id": "w", "time": "09:00", "days": [0], "enabled": True}, item["id"])
    assert again["created"] == first                                              # untouched edit keeps the baseline
    st.save({"workflow_id": "w", "time": "09:00", "days": [0], "enabled": False}, item["id"])
    on = st.save({"workflow_id": "w", "time": "09:00", "days": [0], "enabled": True}, item["id"])
    assert on["created"] >= first and st.view(datetime(2036, 1, 1))[0]["missed"] is not None   # far in the future: an occurrence was missed


async def test_run_now_and_dismiss_clear_missed(live_backend, monkeypatch):
    lb = live_backend
    svc = lb.svc
    wf = svc.workflows.save("Backup", "Back up my documents")
    item = svc.schedules.save({"workflow_id": wf["id"], "time": "09:00", "days": [0], "enabled": True})
    raw = svc.schedules.list()
    raw[0]["created"] = "2026-11-23 08:00"
    svc.schedules._write(raw)
    monkeypatch.setenv("FAKE_CLAUDE_SCRIPT", json.dumps([{"say": "done"}]))
    clock = {"now": datetime(2026, 11, 30, 12, 0)}
    svc.scheduler.now = lambda: clock["now"]
    assert svc.schedules.view(clock["now"])[0]["missed"] == "2026-11-30 09:00"

    svc.runner.run = object()                                                       # busy: run_now refuses, flag stays
    assert "busy" in (await svc.scheduler.run_now(item["id"]))
    svc.runner.run = None
    assert svc.schedules.view(clock["now"])[0]["missed"] == "2026-11-30 09:00"
    assert await svc.scheduler.run_now(item["id"]) is None
    await svc.runner.wait_idle(30)
    assert svc.schedules.view(clock["now"])[0]["missed"] is None
    assert "⏰ Backup" in [c["title"] for c in svc.chats.list()]
    assert "no longer exists" in (await svc.scheduler.run_now("nope"))

    clock["now"] = datetime(2026, 12, 7, 12, 0)                                     # next Monday, missed again
    assert svc.schedules.view(clock["now"])[0]["missed"] == "2026-12-07 09:00"
    svc.scheduler.dismiss(item["id"])
    assert svc.schedules.view(clock["now"])[0]["missed"] is None


# ---- v1.5.1: a message typed in another chat never steers the running one
async def test_message_in_other_chat_is_rejected_while_running(live_backend, monkeypatch):
    from test_e2e import Ws
    from websockets.asyncio.client import connect
    lb = live_backend
    monkeypatch.setenv("FAKE_CLAUDE_SCRIPT", json.dumps([{"say": "working"}, {"tool": "wait", "args": {"seconds": 3}}, {"say": "finished"}]))
    ws = Ws(await connect(lb.url, origin=None))
    await ws.send(type="hello")
    await ws.send(type="chat.send", chat_id=None, text="first task")
    opened = await ws.wait(lambda e: e["type"] == "chat.opened")
    await ws.wait(lambda e: e["type"] == "state" and e["state"] == "running")
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=None, text="sneaky second task")       # "New chat" while Claude works
    err = await ws.wait(lambda e: e["type"] == "error", start=n)
    assert "still working" in err["message"] and "Stop" in err["message"]
    n = len(ws.events)
    await ws.send(type="chat.send", chat_id=opened["chat"]["id"], text="steer: use the other app")   # same chat: allowed
    await ws.wait(lambda e: e["type"] == "item" and e["item"].get("role") == "user" and "steer" in (e["item"].get("text") or ""), start=n)
    await ws.send(type="agent.stop")
    await ws.close()


# ---- v1.5.1: diagnostics report is useful and contains no private data
async def test_diagnostics_report_is_redacted(live_backend):
    from pathlib import Path
    from test_e2e import Ws
    from websockets.asyncio.client import connect
    lb = live_backend
    log = lb.svc.paths.logs / "backend.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    home = str(Path.home())
    log.write_text(f"INFO started\nERROR failed opening {home}/secret/file.txt for jane.doe@example.com token=sk-ant-abcdefghijklmnopqrstuv1234567890\nCard 4111 1111 1111 1111\n", encoding="utf-8")
    lb.svc.settings.update({"blocked_keywords": "payroll, secretword"})
    ws = Ws(await connect(lb.url, origin=None))
    await ws.send(type="hello")
    await ws.send(type="diagnostics.get")
    text = (await ws.wait(lambda e: e["type"] == "diagnostics"))["text"]
    assert "diagnostics" in text and "platform:" in text and "settings:" in text and "started" in text
    for private in ("jane.doe@example.com", "sk-ant-abcdefghijklmnopqrstuv1234567890", "4111 1111 1111 1111", "secretword", "payroll", f"{home}/secret"):
        assert private not in text, private
    assert "blocked_keywords=<set>" in text
    await ws.close()


# ---- v1.5.2: a corrupt schedule entry never takes the others (or the connection) down
def test_corrupt_entries_are_ignored(tmp_path):
    path = tmp_path / "s.json"
    good = {"id": "g", "workflow_id": "w", "time": "09:00", "days": [0], "enabled": True, "last_run": None, "created": "2020-01-01 00:00"}
    bad = [{"id": "x"}, {"id": "y", "workflow_id": "w", "time": "bogus", "days": [0], "enabled": True, "created": "nope", "last_run": "garbage"}, "not-a-dict", good]
    path.write_text(json.dumps(bad), encoding="utf-8")
    st = ScheduleStore(path)
    view = st.view(datetime(2026, 11, 30, 12, 0))
    assert [v["id"] for v in view] in (["y", "g"], ["g"])
    assert [v["missed"] for v in view if v["id"] == "g"] == ["2026-11-30 09:00"]
    assert [x["id"] for x in due([x for x in bad if isinstance(x, dict)], MON.replace(second=5))] == ["g"]
