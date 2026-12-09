"""X11 window helpers for Linux (the Linux counterparts of the Win32 calls in winlist.py / winfocus.py / screen.py).

Uses python-xlib and the standard EWMH properties (_NET_CLIENT_LIST_STACKING, _NET_WM_NAME, _NET_ACTIVE_WINDOW).
Everything is best-effort: on Wayland-only sessions or without a display it returns empty results instead of raising.
"""
from __future__ import annotations

import logging
import os

log = logging.getLogger(__name__)


def available() -> bool:
    return bool(os.environ.get("DISPLAY"))


def _display():
    from Xlib import display

    return display.Display()


def _prop(win, d, atom: str, kind=0, length: int = 1 << 20):
    try:
        p = win.get_full_property(d.intern_atom(atom), kind, length)
    except Exception:  # noqa: BLE001 - the window may vanish at any moment
        return None
    return p.value if p is not None else None


def _text(v) -> str:
    if v is None:
        return ""
    if isinstance(v, bytes):
        return v.decode("utf-8", "replace")
    return str(v)


def _title(win, d) -> str:
    t = _prop(win, d, "_NET_WM_NAME")
    if t:
        return _text(t)
    t = _prop(win, d, "WM_NAME")
    return _text(t)


def _hidden(win, d) -> bool:
    states = _prop(win, d, "_NET_WM_STATE")
    if states is None:
        return False
    return d.intern_atom("_NET_WM_STATE_HIDDEN") in list(states)  # minimised


def _rect(win, root) -> tuple[int, int, int, int] | None:
    try:
        g = win.get_geometry()
        pos = win.translate_coords(root, 0, 0)  # window origin in root coordinates (reparenting window managers)
        left, top = -pos.x, -pos.y
        return left, top, left + g.width, top + g.height
    except Exception:  # noqa: BLE001
        return None


def list_windows():
    """Visible top-level windows, front-most first, as winlist.WinInfo (hwnd = X window id)."""
    from .winlist import WinInfo

    if not available():
        return []
    try:
        d = _display()
    except Exception as e:  # noqa: BLE001
        log.debug("X11 display unavailable: %s", e)
        return []
    out = []
    try:
        root = d.screen().root
        ids = _prop(root, d, "_NET_CLIENT_LIST_STACKING") or _prop(root, d, "_NET_CLIENT_LIST") or []
        if not len(ids):  # no EWMH window manager: fall back to the mapped children of the root window
            from Xlib import X

            for c in root.query_tree().children:
                try:
                    if c.get_attributes().map_state == X.IsViewable:
                        ids = [*ids, c.id] if isinstance(ids, list) else [c.id]
                except Exception:  # noqa: BLE001
                    continue
        for wid in reversed(list(ids)):  # the stacking list is bottom-to-top
            try:
                w = d.create_resource_object("window", int(wid))
                if _hidden(w, d):
                    continue
                r = _rect(w, root)
                if not r or r[2] - r[0] < 20 or r[3] - r[1] < 20:
                    continue
                pid_v = _prop(w, d, "_NET_WM_PID")
                pid = int(pid_v[0]) if pid_v else 0
                exe = ""
                if pid:
                    try:
                        import psutil

                        exe = psutil.Process(pid).name()
                    except Exception:  # noqa: BLE001
                        exe = ""
                out.append(WinInfo(int(wid), _title(w, d), r, exe, pid))
            except Exception:  # noqa: BLE001
                continue
    finally:
        try:
            d.close()
        except Exception:  # noqa: BLE001
            pass
    return out


def active_window() -> int | None:
    if not available():
        return None
    try:
        d = _display()
    except Exception:  # noqa: BLE001
        return None
    try:
        v = _prop(d.screen().root, d, "_NET_ACTIVE_WINDOW")
        return int(v[0]) if v and int(v[0]) else None
    finally:
        d.close()


def activate(wid: int) -> None:
    """Ask the window manager to focus a window (EWMH _NET_ACTIVE_WINDOW client message)."""
    if not available() or not wid:
        return
    try:
        from Xlib import X
        from Xlib.protocol import event

        d = _display()
    except Exception:  # noqa: BLE001
        return
    try:
        root = d.screen().root
        w = d.create_resource_object("window", int(wid))
        ev = event.ClientMessage(window=w, client_type=d.intern_atom("_NET_ACTIVE_WINDOW"), data=(32, [1, X.CurrentTime, 0, 0, 0]))
        root.send_event(ev, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
        d.flush()
    except Exception as e:  # noqa: BLE001
        log.debug("activate failed: %s", e)
    finally:
        d.close()


def pointer() -> tuple[int, int] | None:
    if not available():
        return None
    try:
        d = _display()
    except Exception:  # noqa: BLE001
        return None
    try:
        q = d.screen().root.query_pointer()
        return int(q.root_x), int(q.root_y)
    except Exception:  # noqa: BLE001
        return None
    finally:
        d.close()


def screen_size() -> tuple[int, int] | None:
    if not available():
        return None
    try:
        d = _display()
    except Exception:  # noqa: BLE001
        return None
    try:
        s = d.screen()
        return int(s.width_in_pixels), int(s.height_in_pixels)
    finally:
        d.close()
