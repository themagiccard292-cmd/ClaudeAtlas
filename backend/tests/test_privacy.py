"""Privacy Guard: redaction, window rules, image masking, credential-command blocking."""
from __future__ import annotations

import pytest
from PIL import Image

from app.config import Settings
from app.privacy import PrivacyGuard, classify_window, is_login_window, powershell_blocked, redact_text, url_blocked
from app.winlist import WinInfo


# ---------------------------------------------------------------- text redaction
@pytest.mark.parametrize("text,gone", [
    ("contact jane.doe@example.com now", "jane.doe@example.com"),
    ("card 4111 1111 1111 1111 ok", "4111 1111 1111 1111"),
    ("card 4111-1111-1111-1111", "4111-1111-1111-1111"),
    ("ssn 123-45-6789", "123-45-6789"),
    ("password: hunter2", "hunter2"),
    ("pwd = 'my secret pass'", "my secret pass"),
    ("key sk-ant-abcdefghijklmnopqrstuvwx", "sk-ant-abcdefghijklmnopqrstuvwx"),
    ("token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
    ("iban GB82 WEST 1234 5698 7654 32", "GB82 WEST 1234 5698 7654 32"),
])
def test_sensitive_values_are_redacted(text, gone):
    out, n = redact_text(text)
    assert gone not in out and n >= 1 and "hidden" in out


@pytest.mark.parametrize("text", ["Order number 1234567890123", "version 10.0.19045.5555", "Notepad - notes.txt", "total: 4111 1111 1111 1112"])  # last: fails Luhn
def test_normal_text_is_left_alone(text):
    assert redact_text(text) == (text, 0)


# ---------------------------------------------------------------- window rules
@pytest.mark.parametrize("title,exe,expect", [
    ("Chase - Sign in", "chrome.exe", "banking / payments"),
    ("PayPal: Send money", "msedge.exe", "banking / payments"),
    ("Bitwarden", "Bitwarden.exe", "password manager / credentials"),
    ("Vault - 1Password", "", "password manager / credentials"),
    ("Inbox (3) - jane@x.com - Gmail", "chrome.exe", "e-mail"),
    ("Re: lunch - Outlook", "olk.exe", "e-mail"),
    ("anything", "OUTLOOK.EXE", "e-mail"),
    ("some NSFW thing", "firefox.exe", "graphic / adult content"),
    ("My Bank Statement.pdf", "AcroRd32.exe", "banking / payments"),
    ("Windows Security", "", "password manager / credentials"),
])
def test_sensitive_windows_are_classified(title, exe, expect):
    assert classify_window(title, exe) == expect


@pytest.mark.parametrize("title", ["Untitled - Notepad", "Purchase order.docx - Word", "Claude OS Agent", "Claude OS Agent HUD", "Chasen the dog", "Banker's Hours - Wikipedia", "Calculator"])
def test_normal_windows_are_not_blocked(title):
    assert classify_window(title) is None  # word boundaries: 'purchase' != 'chase', 'banker' != 'bank'


def test_user_keywords_extend_the_list():
    assert classify_window("Project Falcon - Slack", "", ["falcon"]) == "blocked by your keyword list"
    assert classify_window("Project Falcon - Slack") is None


@pytest.mark.parametrize("title,expect", [("Sign in to your account", True), ("Log in - GitHub", True), ("Enter verification code", True), ("Notepad", False), ("Claude OS Agent - login", False)])
def test_login_window_detection(title, expect):
    assert is_login_window(title) is expect


def test_url_rules():
    assert url_blocked("https://www.chase.com/personal") == "banking / payments"
    assert url_blocked("https://mail.google.com/mail/u/0/#inbox") == "e-mail"
    assert url_blocked("https://example.com/docs") is None


# ---------------------------------------------------------------- credential-reading commands
@pytest.mark.parametrize("cmd", [
    "cmdkey /list", r"Get-Content $env:LOCALAPPDATA\Google\Chrome\User Data\Default\Login Data", "cat ~/.ssh/id_rsa", "copy C:\\vault.kdbx D:\\",
    "Get-Credential", "Get-Content C:\\Users\\me\\Documents\\bank_statement.pdf", "Get-ChildItem env:", "Get-Clipboard", "rundll32 lsass.dmp mimikatz",
    "$cred | ConvertFrom-SecureString",
])
def test_credential_access_is_blocked(cmd):
    assert powershell_blocked(cmd)


@pytest.mark.parametrize("cmd", ["Get-ChildItem C:\\Users\\me\\Downloads", "Start-Process notepad", "Get-Process | Sort CPU", "Get-Content notes.txt", "Write-Output password-strength"])
def test_ordinary_commands_are_allowed(cmd):
    assert powershell_blocked(cmd) is None


# ---------------------------------------------------------------- image masking
def guard(wins, **kw):
    st = Settings(**kw)
    return PrivacyGuard(lambda: st, lambda: wins, kw.pop("text_rects", None))


def px(img, x, y):
    return img.getpixel((x, y))[:3]


def test_blocked_window_is_painted_black_and_others_untouched():
    img = Image.new("RGB", (800, 600), (200, 50, 50))
    g = guard([WinInfo(1, "Chase - Sign in", (100, 100, 500, 400)), WinInfo(2, "Desktop", (0, 0, 800, 600))])
    out, reasons = g.mask_image(img)
    assert px(out, 300, 250) == (0, 0, 0) and px(out, 10, 10) == (200, 50, 50) and reasons == ["banking / payments"]
    assert px(img, 300, 250) == (200, 50, 50)  # the source image is not modified


def test_window_stacking_order_is_respected():
    img = Image.new("RGB", (800, 600), (200, 50, 50))
    # Notepad (front) overlaps the bank window (behind): the overlap must stay visible, the rest hidden
    wins = [WinInfo(1, "Notepad", (300, 200, 700, 500)), WinInfo(2, "Chase", (100, 100, 500, 400))]
    out, _ = guard(wins).mask_image(img)
    assert px(out, 150, 150) == (0, 0, 0)          # bank-only area: hidden
    assert px(out, 400, 300) == (200, 50, 50)      # overlap: Notepad is on top, visible
    assert px(out, 600, 450) == (200, 50, 50)      # notepad-only area


def test_password_field_and_sensitive_text_rects_are_masked():
    img = Image.new("RGB", (800, 600), (10, 200, 10))
    st = Settings()
    g = PrivacyGuard(lambda: st, lambda: [WinInfo(1, "Some app", (0, 0, 800, 600))], lambda: [((50, 50, 250, 80), "password field")])
    out, reasons = g.mask_image(img)
    assert px(out, 100, 60) == (0, 0, 0) and px(out, 400, 400) == (10, 200, 10) and reasons == ["password field"]


def test_disabled_guard_changes_nothing_and_clean_screens_pass_through():
    img = Image.new("RGB", (100, 100), (1, 2, 3))
    off = PrivacyGuard(lambda: Settings(privacy_guard=False), lambda: [WinInfo(1, "Chase", (0, 0, 100, 100))])
    assert off.mask_image(img) == (img, [])
    clean = guard([WinInfo(1, "Notepad", (0, 0, 100, 100))])
    assert clean.mask_image(img) == (img, [])


def test_a_failing_field_scanner_never_leaks_the_window_masks():
    img = Image.new("RGB", (400, 300), (9, 9, 9))
    st = Settings()

    def boom():
        raise RuntimeError("uia died")

    g = PrivacyGuard(lambda: st, lambda: [WinInfo(1, "Bitwarden", (0, 0, 200, 200), "Bitwarden.exe")], boom)
    out, reasons = g.mask_image(img)
    assert px(out, 50, 50) == (0, 0, 0) and reasons
