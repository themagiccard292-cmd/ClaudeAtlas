"""Visible top-level windows, front-to-back (Windows). Used by the Privacy Guard to find windows to hide."""
from __future__ import annotations

import sys
from dataclasses import dataclass


@dataclass(frozen=True)
class WinInfo:
    hwnd: int
    title: str
    rect: tuple[int, int, int, int]  # left, top, right, bottom (physical px)
    exe: str = ""
    pid: int = 0


def list_windows() -> list[WinInfo]:
    """Front-most first. Skips invisible, minimised, cloaked (hidden UWP) and empty windows."""
    if sys.platform != "win32":
        if sys.platform.startswith("linux"):
            from . import xwin

            return xwin.list_windows()
        return []
    import ctypes
    from ctypes import wintypes

    import psutil

    u = ctypes.windll.user32
    try:
        dwm = ctypes.windll.dwmapi
    except OSError:
        dwm = None
    u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u.IsWindowVisible.argtypes = [wintypes.HWND]
    u.IsIconic.argtypes = [wintypes.HWND]
    u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    out: list[WinInfo] = []
    names: dict[int, str] = {}

    def exe_of(pid: int) -> str:
        if pid not in names:
            try:
                names[pid] = psutil.Process(pid).name()
            except Exception:  # noqa: BLE001
                names[pid] = ""
        return names[pid]

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _lparam):
        try:
            if not u.IsWindowVisible(hwnd) or u.IsIconic(hwnd):
                return True
            if dwm is not None:
                cloaked = wintypes.DWORD(0)
                if dwm.DwmGetWindowAttribute(hwnd, 14, ctypes.byref(cloaked), 4) == 0 and cloaked.value:
                    return True
            r = wintypes.RECT()
            u.GetWindowRect(hwnd, ctypes.byref(r))
            if r.right - r.left < 20 or r.bottom - r.top < 20:
                return True
            buf = ctypes.create_unicode_buffer(512)
            u.GetWindowTextW(hwnd, buf, 512)
            pid = wintypes.DWORD(0)
            u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            out.append(WinInfo(int(hwnd or 0), buf.value, (r.left, r.top, r.right, r.bottom), exe_of(pid.value), pid.value))
        except Exception:  # noqa: BLE001
            pass
        return True

    u.EnumWindows(cb, 0)  # EnumWindows walks in Z-order, top-most first
    return out
