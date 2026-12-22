"""The Customize menu's settings: nobody loses their look on update, and one bad value never wipes the others."""
import json

import pytest

from app.config import Look, Settings, SettingsStore


def load(tmp_path, data):
    f = tmp_path / "settings.json"
    f.write_text(json.dumps(data) if not isinstance(data, str) else data, encoding="utf-8")
    s = SettingsStore(f)
    return s


OLD = {"theme": "dark", "accent": "", "surface": "warm", "font_scale": "medium", "chat_font": "sans", "provider": "chatgpt"}


def test_untouched_old_look_becomes_graphite(tmp_path):
    v = load(tmp_path, OLD).value
    assert v.look == Look() and v.look.palette == "graphite" and v.theme == "dark" and v.provider == "chatgpt"


@pytest.mark.parametrize("change,palette", [({"accent": "#3B82C4"}, "warm"), ({"surface": "cool"}, "cool"), ({"surface": "contrast", "accent": "#D6537A"}, "contrast")])
def test_a_chosen_look_is_kept(tmp_path, change, palette):
    v = load(tmp_path, {**OLD, **change}).value
    assert v.look.palette == palette and v.accent == change.get("accent", "")


def test_text_choices_carry_over(tmp_path):
    v = load(tmp_path, {**OLD, "font_scale": "large", "chat_font": "serif"}).value
    assert v.look.zoom == 112 and v.look.chat_font == "Newsreader Variable" and v.look.palette == "graphite"


def test_migration_runs_once(tmp_path):
    s = load(tmp_path, {**OLD, "surface": "cool"})
    s.update({"look": {**s.value.look.model_dump(), "palette": "graphite"}})
    again = SettingsStore(tmp_path / "settings.json")
    assert again.value.look.palette == "graphite"


def test_one_bad_value_does_not_reset_the_rest(tmp_path):
    v = load(tmp_path, {**OLD, "look": {"palette": "from-the-future", "zoom": 120, "light": {"bg": "red"}}, "density": "nope"}).value
    assert v.theme == "dark" and v.look.zoom == 120 and v.look.palette == "graphite" and v.look.light == {} and v.density == "comfortable"


@pytest.mark.parametrize("junk", ["", "[]", "{not json", "null"])
def test_unreadable_file_starts_with_defaults(tmp_path, junk):
    assert load(tmp_path, junk).value == Settings()


@pytest.mark.parametrize("bad", [{"light": {"bg": "url(x)"}}, {"light": {"--x": "#000000"}}, {"ui_font": 'a"; }'}, {"zoom": 900}, {"cursor_color": "red"}])
def test_unsafe_values_are_refused(tmp_path, bad):
    s = load(tmp_path, OLD)
    with pytest.raises(ValueError):
        s.update({"look": bad})


def test_old_versions_still_accept_the_file(tmp_path):
    """4.0.0 checks surface/font_scale/chat_font strictly; they must keep old values after new-style changes."""
    s = load(tmp_path, OLD)
    s.update({"look": {"palette": "plum"}})
    d = json.loads((tmp_path / "settings.json").read_text())
    assert (d["surface"], d["font_scale"], d["chat_font"]) == ("warm", "medium", "sans")
    s.update({"provider": "other", "other_model": {"providerId": "p", "modelId": "m"}})  # 4.0 only knows claude and chatgpt
    assert json.loads((tmp_path / "settings.json").read_text())["provider"] == "claude"
    s.load()
    assert s.value.provider == "other" and s.value.other_model.modelId == "m"
    s.update({"provider": "chatgpt"})
    s.load()
    assert s.value.provider == "chatgpt"
