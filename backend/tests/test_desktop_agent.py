from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.desktop_agent import catalog, checked_arguments, desktop_run
from app.runner import Run
from app.safety import KillSwitch


def test_text_models_get_window_tools_without_shell_or_pixel_controls():
    tools = catalog(SimpleNamespace(uia=SimpleNamespace(available=True)), images=False)
    names = {tool["name"] for tool in tools}
    assert "ui_snapshot" in names
    assert "powershell" not in names
    assert "screenshot" not in names
    keyboard = next(tool for tool in tools if tool["name"] == "press_keys")
    assert checked_arguments(keyboard, {"keys": "tab"}) == {"keys": "tab"}
    with pytest.raises(ValueError):
        checked_arguments(keyboard, {"keys": "win+r"})
    with pytest.raises(ValueError):
        checked_arguments(keyboard, {"keys": "tab", "repeat": True})


async def test_desktop_model_denial_prevents_dispatched_input():
    step = AsyncMock(return_value={
        "calls": [{"id": "tool1", "name": "focus_window", "arguments": {"title": "Test app"}}],
    })
    approvals = SimpleNamespace(request=AsyncMock(return_value=SimpleNamespace(approved=False)))
    tools = SimpleNamespace(privacy=SimpleNamespace(enabled=True), uia=SimpleNamespace(available=True),
                            approvals=approvals, count=0, kill=KillSwitch(),
                            settings=lambda: SimpleNamespace(max_actions=10),
                            _describe=lambda *_: ("Focus Test app", "uia"), call=AsyncMock())
    run = Run(chat={}, model_ref={"providerId": "device", "modelId": "model"})
    await desktop_run(run, "Focus Test app", tools, step, lambda _: None)
    assert "denied" in run.failed
    approvals.request.assert_awaited_once()
    assert approvals.request.await_args.kwargs["force"]
    tools.call.assert_not_called()
