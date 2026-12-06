"""Paths + persisted settings. No secrets are stored anywhere: authentication is handled
entirely by the user's own `claude` CLI (Claude Pro login); this app never sees a token."""
from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

from . import APP_DIR_NAME


def default_data_dir() -> Path:
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / APP_DIR_NAME
    return Path.home() / ".local" / "share" / APP_DIR_NAME


class Settings(BaseModel):
    @field_validator("accent", "glow_color", mode="before")
    @classmethod
    def _hex_or_empty(cls, v):
        import re

        if v in ("", None):
            return ""
        if not isinstance(v, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", v):
            raise ValueError("colour must be empty or #RRGGBB")
        return v.upper()

    @field_validator("chatgpt_model", mode="before")
    @classmethod
    def _model_name(cls, v):
        import re

        v = (v or "").strip()
        if v and not re.fullmatch(r"[A-Za-z0-9._:/-]{1,80}", v):
            raise ValueError("model name may only contain letters, digits and . _ : / -")
        return v

    @field_validator("live_view", mode="before")
    @classmethod
    def _migrate_live_view(cls, v):
        return "off" if v == "floating" else v  # the floating live window was removed in 1.2.2

    # --- appearance
    theme: Literal["light", "dark", "system"] = "system"
    # --- provider: which AI drives new chats (each chat remembers its own)
    provider: Literal["claude", "chatgpt"] = "claude"
    # --- ChatGPT (OpenAI Codex CLI, signed in with a ChatGPT plan)
    codex_path: str = ""  # empty = auto-detect
    chatgpt_model: str = ""  # "" = Codex default
    chatgpt_effort: Literal["", "low", "medium", "high"] = ""
    # --- Claude Code (Pro login)
    claude_path: str = ""  # empty = auto-detect
    model: str = ""  # "", "opus", "sonnet", "haiku" or a full model name
    effort: Literal["", "low", "medium", "high", "xhigh", "max"] = ""
    # --- OS control
    approval_mode: Literal["smart", "all", "never"] = "smart"
    screenshot_max_edge: int = Field(1280, ge=640, le=1568)
    jpeg_quality: int = Field(72, ge=40, le=95)
    auto_screenshot: bool = True  # return a fresh screenshot after every mutating action
    settle_ms: int = Field(350, ge=0, le=3000)
    max_actions: int = Field(150, ge=5, le=1000)
    human_mouse: bool = True
    privacy_guard: bool = True  # hide sensitive windows/fields/text from Claude; sign-ins always need approval
    blocked_keywords: str = ""  # extra comma-separated window/URL words to hide
    draw_cursor: bool = True
    hud_enabled: bool = True
    minimize_mode: Literal["auto", "always", "never"] = "auto"  # shrink the app window while Claude works: only if it is in the way / always / never
    # --- appearance (v1.5)
    accent: str = ""  # "" = default terracotta, else "#RRGGBB"
    surface: Literal["warm", "cool", "neutral", "contrast"] = "warm"
    font_scale: Literal["small", "medium", "large", "xlarge"] = "medium"
    chat_font: Literal["sans", "serif"] = "sans"
    density: Literal["comfortable", "compact"] = "comfortable"
    glow_color: str = ""  # "" = orange, else "#RRGGBB"
    hud_position: Literal["bottom", "top"] = "bottom"
    notifications: bool = True
    # --- always-on agents (v3.0)
    agents_enabled: bool = True
    agents_max_concurrent: int = Field(2, ge=1, le=6)
    agent_run_minutes: int = Field(15, ge=2, le=60)
    # --- live view (v1.1)
    live_view: Literal["panel", "off"] = "off"
    live_fps: int = Field(10, ge=2, le=20)
    live_width: int = Field(960, ge=480, le=1920)
    live_quality: int = Field(55, ge=30, le=90)
    screen_glow: bool = True  # orange glow around the screen while Claude is working
    agent_cursor: bool = True  # draw Claude's cursor + click ripples on the real desktop
    # --- voice (100% local / keyless)
    speak_responses: bool = False
    stt_model: str = "base.en"
    stt_language: str = "en"
    tts_voice: str = "en-US-AriaNeural"
    tts_rate: str = "+0%"
    hands_free: bool = False
    wake_word_enabled: bool = False
    wake_word: str = "hey claude"


class SettingsStore:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self.value = Settings()
        self.load()

    def load(self) -> None:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            self.value = Settings.model_validate(raw)
        except (FileNotFoundError, json.JSONDecodeError, ValidationError):
            self.value = Settings()

    def update(self, patch: dict) -> Settings:
        """Merge ``patch`` into the settings; unknown/invalid keys are rejected as a whole."""
        with self._lock:
            merged = {**self.value.model_dump(), **{k: v for k, v in patch.items() if k in Settings.model_fields}}
            self.value = Settings.model_validate(merged)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.value.model_dump(), indent=2), encoding="utf-8")
            os.replace(tmp, self.path)
            return self.value


class Paths:
    """All on-disk locations under the AppData data dir."""

    def __init__(self, root: Path):
        self.root = root
        self.settings = root / "settings.json"
        self.chats = root / "chats"
        self.shots = root / "shots"
        self.workflows = root / "workflows.json"
        self.runtime = root / "runtime"
        self.workspace = root / "workspace"  # neutral cwd for the claude CLI
        self.models = root / "models"  # faster-whisper model cache
        self.logs = root / "logs"

    def ensure(self) -> "Paths":
        for p in (self.root, self.chats, self.shots, self.runtime, self.workspace, self.models, self.logs):
            p.mkdir(parents=True, exist_ok=True)
        return self
