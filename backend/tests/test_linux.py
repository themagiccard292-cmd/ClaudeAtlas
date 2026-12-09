"""Linux support (v3.1): prompt note, installers, X11 helpers, pyautogui import guard."""
import importlib.util
import os
import shutil
import subprocess
import sys
import textwrap

import pytest

from app import claude_cli, codex_cli, prompts


def test_prompt_is_unchanged_on_windows_and_has_a_linux_note_on_linux():
    win = prompts.system_prompt("claude", "win32")
    assert "Host note" not in win and win.startswith(prompts.SYSTEM_PROMPT)
    lin = prompts.system_prompt("claude", "linux")
    assert "runs Linux" in lin and "bash" in lin and "ui_snapshot" in lin
    assert prompts.system_prompt("chatgpt", "linux").endswith(prompts.CHATGPT_NOTE)


@pytest.mark.skipif(sys.platform == "win32", reason="linux install path")
def test_linux_installers_use_bash_and_the_vendor_commands():
    assert "claude.ai/install.sh" in claude_cli.INSTALL_COMMAND
    assert claude_cli.CliManager(lambda: "")._install_default() == ["bash", "-lc", claude_cli.INSTALL_COMMAND]
    assert "@openai/codex" in codex_cli.INSTALL_COMMAND and "--prefix" in codex_cli.INSTALL_COMMAND  # no root needed
    assert codex_cli.CodexManager(lambda: "")._install_default()[:2] == ["bash", "-lc"]


def test_automatic_install_is_refused_on_unsupported_platforms(monkeypatch):
    monkeypatch.setattr(sys, "platform", "darwin")
    done = []
    assert claude_cli.CliManager(lambda: "").start_install(lambda s: None, lambda ok, msg: done.append((ok, msg))) is False
    assert done and done[0][0] is False and "Linux" in done[0][1]


def test_importing_pyautogui_cannot_kill_the_backend_when_tkinter_is_missing():
    """mouseinfo calls sys.exit() on Linux without tkinter; the driver must pre-empt that."""
    if importlib.util.find_spec("pyautogui") is None:  # do not import it here: without a display that import itself raises
        pytest.skip("pyautogui not installed")
    code = textwrap.dedent("""
        import sys
        sys.modules['tkinter'] = None            # pretend tkinter is not installed
        from app.input_control import PyAutoGuiDriver
        try:
            PyAutoGuiDriver()
        except SystemExit:
            print('EXITED'); raise
        except Exception as e:                    # no display etc. is fine; sys.exit is not
            print('ok', type(e).__name__)
        else:
            print('ok')
    """)
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60, cwd=os.path.dirname(os.path.dirname(__file__)))
    assert "EXITED" not in r.stdout and r.returncode == 0, r.stdout + r.stderr


@pytest.mark.skipif(sys.platform != "linux" or not shutil.which("xvfb-run"), reason="needs Linux + Xvfb")
def test_x11_window_list_screen_and_pointer_under_xvfb():
    pytest.importorskip("Xlib")
    script = textwrap.dedent("""
        import subprocess, sys, time
        from Xlib import X, display
        d = display.Display(); s = d.screen()
        w = s.root.create_window(100, 80, 400, 300, 0, s.root_depth, X.InputOutput, X.CopyFromParent, background_pixel=s.white_pixel)
        w.set_wm_name('Bank of Test'); w.change_property(d.intern_atom('_NET_WM_NAME'), d.intern_atom('UTF8_STRING'), 8, b'Bank of Test'); w.map(); d.flush()
        from app import dpi, winlist, xwin
        from app.screen import MssScreenDriver
        ws = winlist.list_windows()
        assert any(x.title == 'Bank of Test' and x.rect == (100, 80, 500, 380) for x in ws), ws
        assert dpi.primary_screen_size() == (1024, 768)
        img, l, t = MssScreenDriver().grab(); assert img.size == (1024, 768)
        assert xwin.pointer() is not None
        print('OK')
    """)
    r = subprocess.run(["xvfb-run", "-a", "-s", "-screen 0 1024x768x24", sys.executable, "-c", script], capture_output=True, text=True, timeout=90, cwd=os.path.dirname(os.path.dirname(__file__)))
    assert "OK" in r.stdout, r.stdout + r.stderr


def test_linux_hotkeys_feed_esc_esc_and_ctrl_shift_esc_to_the_kill_switch(monkeypatch):
    """On X11 pynput gives plain on_press/on_release callbacks (no win32 filter): they are mapped to the same key logic."""
    import types

    from app.safety import HotkeyLogic, HotkeyService

    class Key:  # stand-in for pynput.keyboard.Key members
        esc, space, ctrl, ctrl_l, ctrl_r, shift, shift_l, shift_r, alt, alt_l, alt_r, alt_gr = (object() for _ in range(12))

    holder = {}

    class FakeListener:
        def __init__(self, on_press=None, on_release=None, **kw):
            assert "win32_event_filter" not in kw
            holder["press"], holder["release"] = on_press, on_release
            self.daemon = False

        def start(self): pass
        def stop(self): pass

    kb = types.ModuleType("pynput.keyboard"); kb.Listener, kb.Key = FakeListener, Key
    pn = types.ModuleType("pynput"); pn.keyboard = kb
    monkeypatch.setitem(sys.modules, "pynput", pn); monkeypatch.setitem(sys.modules, "pynput.keyboard", kb)
    monkeypatch.setattr(sys, "platform", "linux")
    kills = []
    svc = HotkeyService(HotkeyLogic(lambda r: kills.append(r), lambda: None, lambda: None))
    assert svc.start()
    for _ in range(2):  # Esc, Esc
        holder["press"](Key.esc); holder["release"](Key.esc)
    assert kills == ["Esc Esc"]
    for k in (Key.ctrl_l, Key.shift_r):
        holder["press"](k)
    holder["press"](Key.esc)
    assert kills[-1] == "Ctrl+Shift+Esc"
    holder["press"](object())  # unmapped keys are ignored, not an error
