"""Paths + persisted settings. No secrets are stored anywhere: authentication is handled
entirely by the user's own `claude` CLI (Claude Pro login); this app never sees a token."""
from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, ValidationError, field_validator

from . import APP_DIR_NAME


def default_data_dir() -> Path:
    if sys.platform == "win32":
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / APP_DIR_NAME
    return Path.home() / ".local" / "share" / APP_DIR_NAME


HEX = r"^#[0-9a-fA-F]{6}$"
FONT = r"^[A-Za-z0-9 _.-]{0,60}$"
Hex = Annotated[str, StringConstraints(pattern=HEX)]
ColorKey = Literal["bg", "soft", "card", "hover", "line", "ink", "muted", "accent", "bubble", "ok", "warn", "danger", "claude", "gpt"]


class Look(BaseModel):
    """Everything the Customize menu adds (v4.1). It lives under its own key, so an older version simply ignores it:
    putting new values into the old `surface` field would make 4.0.0 reject the whole settings file after a rollback."""
    palette: Literal["graphite", "warm", "plum", "tide", "cool", "neutral", "contrast"] = "graphite"
    light: dict[ColorKey, Hex] = {}  # colours changed by hand, per mode
    dark: dict[ColorKey, Hex] = {}
    tint: Literal["chatgpt", "both", "off"] = "chatgpt"  # when the app's accent follows the AI in use
    zoom: int = Field(100, ge=80, le=150)
    ui_font: str = Field("", pattern=FONT)
    head_font: str = Field("", pattern=FONT)
    chat_font: str = Field("", pattern=FONT)
    code_font: str = Field("", pattern=FONT)
    chat_size: float = Field(14.5, ge=11, le=24)
    chat_leading: float = Field(1.65, ge=1.2, le=2.2)
    roundness: int = Field(100, ge=0, le=200)
    shadows: bool = True
    sidebar_width: int = Field(284, ge=230, le=420)
    chat_width: int = Field(760, ge=560, le=1400)
    motion: Literal["full", "calm", "off"] = "full"
    bubbles: bool = True
    marks: bool = True
    voice_controls: bool = True
    glow_width: int = Field(100, ge=25, le=300)
    glow_strength: int = Field(100, ge=20, le=150)
    cursor_size: int = Field(26, ge=16, le=64)
    cursor_color: str = Field("", pattern=r"^(#[0-9a-fA-F]{6})?$")
    hud_scale: int = Field(100, ge=80, le=150)


class SavedTheme(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9-]{1,40}$")
    name: str = Field(min_length=1, max_length=40)
    theme: Literal["light", "dark", "system"] = "system"
    accent: str = Field("", pattern=r"^(#[0-9a-fA-F]{6})?$")
    density: Literal["comfortable", "compact"] = "comfortable"
    glow_color: str = Field("", pattern=r"^(#[0-9a-fA-F]{6})?$")
    hud_position: Literal["bottom", "top"] = "bottom"
    screen_glow: bool = True
    agent_cursor: bool = True
    hud_enabled: bool = True
    look: Look = Look()


class OtherModel(BaseModel):
    providerId: str = Field(min_length=1, max_length=80)
    modelId: str = Field(min_length=1, max_length=300)
    name: str = Field("", max_length=120)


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
    provider: Literal["claude", "chatgpt", "other"] = "claude"  # other = a model from API Providers / Local Models
    other_model: OtherModel | None = None  # which one; its key (if any) stays in the desktop app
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
    # --- appearance (v4.1): everything the Customize menu can change
    look: Look = Look()
    themes: list[SavedTheme] = Field(default_factory=list, max_length=40)
    # --- appearance (v1.5). surface, font_scale and chat_font are replaced by `look`; they stay for a rollback to 4.0
    accent: str = ""  # "" = the theme's own accent, else "#RRGGBB"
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
    live_voice: bool = False  # start working while the user is still speaking
    wake_word_enabled: bool = False
    wake_word: str = "hey claude"


def migrate_look(raw: dict) -> dict:
    """The look of a 4.0 (or older) settings file. Anyone who chose an accent or style keeps it; an untouched look becomes Graphite."""
    surface, accent = raw.get("surface", "warm"), raw.get("accent", "")
    look: dict = {}
    if surface != "warm" or accent:
        look["palette"] = surface
    zoom = {"small": 92, "large": 112, "xlarge": 125}.get(raw.get("font_scale"))
    if zoom:
        look["zoom"] = zoom
    if raw.get("chat_font") == "serif":
        look.update(chat_font="Newsreader Variable", chat_size=15.5, chat_leading=1.6)
    return look


def to_file(s: Settings) -> dict:
    """4.0 throws the whole file away when it meets a `provider` it does not know, so "other" is stored beside a value it accepts
    (someone may go back to it)."""
    d = s.model_dump()
    if d["provider"] == "other":
        d.update(provider="claude", provider_now="other")
    return d


def settings_from(raw: object) -> Settings:
    """Read a settings file. One bad value (hand-edited, or written by a newer version) falls back to its default
    instead of throwing every other setting away."""
    if not isinstance(raw, dict):
        return Settings()
    raw = dict(raw)
    if raw.get("provider_now") == "other":
        raw["provider"] = "other"
    if "look" not in raw:
        raw["look"] = migrate_look(raw)
    for _ in range(200):
        try:
            return Settings.model_validate(raw)
        except ValidationError as e:
            for err in e.errors():
                loc = [p for p in err["loc"] if p != "[key]"]
                box = raw
                if loc[0] == "look" and len(loc) > 1 and isinstance(raw.get("look"), dict):
                    box = raw["look"] = dict(raw["look"])
                    loc = loc[1:]
                box.pop(loc[0], None)
    return Settings()


class SettingsStore:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.Lock()
        self.value = Settings()
        self.load()

    def load(self) -> None:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raw = None
        self.value = settings_from(raw)

    def update(self, patch: dict) -> Settings:
        """Merge ``patch`` into the settings; unknown/invalid keys are rejected as a whole."""
        with self._lock:
            merged = {**self.value.model_dump(), **{k: v for k, v in patch.items() if k in Settings.model_fields}}
            self.value = Settings.model_validate(merged)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(to_file(self.value), indent=2), encoding="utf-8")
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
