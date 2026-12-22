"""Privacy Guard: keeps sensitive information away from Claude.

Enforced in the backend tool layer, so it cannot be argued around by the model:
  * screenshots / zooms have sensitive windows and fields painted black BEFORE they leave this process
    (banking & payment sites, password managers, mail clients, adult/graphic pages, password fields, e-mail/card text)
  * text results (PowerShell output, UI Automation text) are redacted: e-mail addresses, card numbers, SSNs, IBANs,
    API keys/tokens and `password=...` style values
  * commands that read stored credentials / sensitive files are refused outright
  * any sign-in (password field focused, sign-in window, "Log in" button) always needs the user's approval

Honest limits: pixel-level detection works from window titles/process names and the accessibility tree. Text drawn
inside images, games, remote-desktop sessions or custom-drawn UIs can't be recognised (no OCR), and there is no
pixel-level classifier for graphic imagery - those are caught by window/URL keywords only.
"""
from __future__ import annotations

import re
from typing import Callable, Iterable

from PIL import Image, ImageDraw

from .config import Settings
from .winlist import WinInfo


# ----------------------------------------------------------------------------------- text redaction
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
CARD = re.compile(r"\b(?:\d[ -]?){13,19}\b")
IBAN = re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b")
TOKENS = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b")
SECRET_KV = re.compile(r"(?i)\b(pass(?:word|wd|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization)\b(\s*[:=]\s*|\s+is\s+)(\"[^\"]+\"|'[^']+'|\S+)")


def _luhn(number: str) -> bool:
    total, alt = 0, False
    for d in reversed(number):
        n = int(d)
        if alt:
            n *= 2
            n -= 9 if n > 9 else 0
        total += n
        alt = not alt
    return total % 10 == 0


def redact_text(text: str) -> tuple[str, int]:
    """Returns (redacted text, number of items hidden)."""
    count = 0

    def sub(rx: re.Pattern, repl: str | Callable, s: str) -> str:
        nonlocal count
        new, n = rx.subn(repl, s)
        count += n
        return new

    def card(m: re.Match) -> str:
        nonlocal count
        digits = re.sub(r"\D", "", m.group(0))
        if 13 <= len(digits) <= 19 and _luhn(digits):
            count += 1
            return "[card number hidden]"
        return m.group(0)

    text = sub(TOKENS, "[secret hidden]", text)
    text = sub(SECRET_KV, lambda m: f"{m.group(1)}{m.group(2)}[hidden]", text)
    text = sub(EMAIL, "[email hidden]", text)
    text = sub(SSN, "[SSN hidden]", text)
    text = CARD.sub(card, text)
    text = sub(IBAN, lambda m: "[IBAN hidden]" if re.search(r"\d", m.group(0)) and len(m.group(0).replace(" ", "")) >= 15 else m.group(0), text)
    return text, count


def has_sensitive_text(text: str) -> bool:
    return redact_text(text)[1] > 0


# ----------------------------------------------------------------------------------- window / URL rules
def _wordset(words: Iterable[str]) -> re.Pattern:
    return re.compile(r"(?<![A-Za-z0-9])(?:" + "|".join(re.escape(w) for w in words) + r")(?![A-Za-z0-9])", re.I)


FINANCE = _wordset([
    "bank", "banking", "paypal", "venmo", "cash app", "zelle", "chase", "wells fargo", "bank of america", "citibank", "capital one",
    "american express", "amex", "discover card", "credit union", "fidelity", "charles schwab", "robinhood", "coinbase", "binance",
    "kraken", "metamask", "crypto wallet", "credit card", "debit card", "turbotax", "irs.gov", "experian", "equifax", "transunion",
    "wise.com", "revolut", "monzo", "klarna", "stripe dashboard", "online banking", "account statement", "routing number",
])
PASSWORDS = _wordset([
    "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "nordpass", "proton pass", "roboform", "authy",
    "authenticator", "credential manager", "windows security", "password manager", "passkey", "recovery key", "seed phrase",
])
MAIL = _wordset(["gmail", "outlook", "yahoo mail", "proton mail", "protonmail", "icloud mail", "thunderbird", "mailbird", "inbox", "webmail", "mail -"])
GRAPHIC = _wordset(["porn", "xxx", "nsfw", "onlyfans", "hentai", "gore", "liveleak", "graphic content", "graphic violence", "beheading", "snuff", "explicit content"])
MAIL_EXES = {"outlook.exe", "olk.exe", "hxoutlook.exe", "thunderbird.exe", "mailbird.exe", "em_client.exe"}
PASSWORD_EXES = {"1password.exe", "bitwarden.exe", "keepass.exe", "keepassxc.exe", "lastpass.exe", "dashlane.exe", "nordpass.exe", "authy desktop.exe", "credentialuibroker.exe", "consent.exe"}
LOGIN_WINDOW = _wordset(["sign in", "signin", "log in", "login", "log on", "sign on", "password", "2-step", "two-factor", "verification code", "authenticate", "authentication", "credential", "passkey", "security key", "one-time code"])
SELF_PREFIXES = ("DZA Vector", "DZA OS Agent", "Claude OS Agent")  # current name + the pre-2.0 name (old windows/data folders still count as "us")
SELF_EXES = ("", "dza vector.exe", "dza os agent.exe", "claude os agent.exe", "electron.exe")


def classify_window(title: str, exe: str = "", extra: Iterable[str] = ()) -> str | None:
    """Why this window must be hidden from Claude, or None."""
    e = exe.lower()
    if title.startswith(SELF_PREFIXES) and e in SELF_EXES:  # a web page can fake the title, not the exe
        return None
    if e in PASSWORD_EXES or PASSWORDS.search(title):
        return "password manager / credentials"
    if FINANCE.search(title):
        return "banking / payments"
    if e in MAIL_EXES or MAIL.search(title):
        return "e-mail"
    if GRAPHIC.search(title):
        return "graphic / adult content"
    extra_words = [w.strip() for w in extra if w.strip()]
    if extra_words and _wordset(extra_words).search(title):
        return "blocked by your keyword list"
    return None


def is_login_window(title: str, exe: str = "") -> bool:
    if title.startswith(SELF_PREFIXES) and exe.lower() in SELF_EXES:
        return False
    return bool(LOGIN_WINDOW.search(title))


def url_blocked(url: str, extra: Iterable[str] = ()) -> str | None:
    host_path = re.sub(r"^https?://", "", url.strip(), flags=re.I).replace("/", " ").replace(".", " ").replace("-", " ")
    return classify_window(host_path, "", extra)


# credential / sensitive-file access from PowerShell -> refused outright (not just "ask first")
_PS_BLOCK = [
    (r"\bcmdkey\b|\bvaultcmd\b|\bGet-StoredCredential\b|\bPasswordVault\b|\bConvertFrom-SecureString\b|\bGet-Credential\b", "reads stored Windows credentials"),
    (r"Login Data|Web Data|logins\.json|key[34]\.db|Cookies|Local State|Login State", "reads browser saved passwords / cookies"),
    (r"\.kdbx?\b|\bid_(?:rsa|ed25519|ecdsa)\b|\.ssh[\\/]|\.pem\b|\.pfx\b|wallet\.dat|\.aws[\\/]credentials|\.git-credentials|\bcredentials\.json\b", "reads key files / password databases"),
    (r"\bmimikatz\b|\blsass\b|\bntds\b|reg(?:\.exe)?\s+save\s+hklm\\(?:sam|security|system)|\bsekurlsa\b", "dumps credentials"),
    (r"(?i)(?:Get-Content|\btype\b|\bcat\b|gc|Select-String|sls|Copy-Item|\bcp\b|Compress-Archive)[^\n|;]*(?:password|passwd|bank|statement|tax[_ -]?return|ssn|passport|seed|recovery|private[_-]?key|wallet)", "reads a file that looks like it holds secrets or financial/identity data"),
    (r"(?i)\bGet-ChildItem\s+(?:-Path\s+)?env:|\bdir\s+env:|\bgci\s+env:|\bset\s*\|", "dumps environment variables (may contain secrets)"),
    (r"(?i)\bGet-Clipboard\b", "reads the clipboard (may contain passwords)"),
    (r"(?i)\bOutlook\.Application\b|\bGet-MailMessage\b|\.pst\b|\.ost\b", "reads e-mail"),
]
_PS_BLOCK += [
    (r"(?:DZA|Claude) ?OS ?Agent|ClaudeOSAgent|DZAOSAgent|DZA ?Vector|\bworkspace\.sqlite\b|\bcloud\.json\b", "touches this app's own data folder (settings, chats, tokens)"),
    (r"\.codex\b|\bauth\.json\b", "touches the ChatGPT/Codex sign-in folder (it holds access tokens)"),
    (r"\$env:\s*(?:CLAUDE|ANTHROPIC|OPENAI|CODEX|DZA)|\[Environment\]::GetEnvironmentVariable|\[Environment\]::GetEnvironmentVariables", "reads environment secrets"),
    (r"(?:Set-Content|Add-Content|Out-File|WriteAllText|WriteAllBytes|Clear-Content|\bsc\b|>>?)[^\n]*(?:AppData|\$env:APPDATA|%APPDATA%)", "writes into AppData (where app settings live)"),
    (r"(?:\bfrombase64string\b|-enc(?:odedcommand)?\b|\[char\]\s*\d+\s*\+|\(\s*['\"][^'\"]{1,12}['\"]\s*\+\s*['\"])", "uses obfuscation (encoded or string-built commands) to hide what it does"),
]
_PS_BLOCK_C = [(re.compile(p, re.I), why) for p, why in _PS_BLOCK]  # PowerShell is case-insensitive: so is the filter


def powershell_blocked(command: str) -> str | None:
    for rx, why in _PS_BLOCK_C:
        if rx.search(command):
            return why
    return None


# ----------------------------------------------------------------------------------- image masking
Rect = tuple[int, int, int, int]


def _clip(r: Rect, w: int, h: int) -> Rect | None:
    l, t, rr, b = max(0, r[0]), max(0, r[1]), min(w, r[2]), min(h, r[3])
    return (l, t, rr, b) if rr > l and b > t else None


def _overlap(a: Rect, b: Rect) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


class PrivacyGuard:
    def __init__(self, settings: Callable[[], Settings], windows: Callable[[], list[WinInfo]], text_rects: Callable[[], list[tuple[Rect, str]]] | None = None) -> None:
        self.settings, self.windows, self.text_rects = settings, windows, text_rects

    @property
    def enabled(self) -> bool:
        return self.settings().privacy_guard

    def extra_keywords(self) -> list[str]:
        return [w for w in self.settings().blocked_keywords.replace("\n", ",").split(",") if w.strip()]

    def foreground_window(self) -> WinInfo | None:
        for w in self.windows():
            if w.title and not (w.title.startswith(SELF_PREFIXES) and w.exe.lower() in SELF_EXES):
                return w
        return None

    def foreground_title(self) -> str:
        w = self.foreground_window()
        return w.title if w else ""

    def foreground_block_reason(self) -> str | None:
        """Why the front-most window must not be read through UI Automation either (None = fine)."""
        if not self.enabled:
            return None
        w = self.foreground_window()
        return classify_window(w.title, w.exe, self.extra_keywords()) if w else None

    def mask_image(self, img: Image.Image) -> tuple[Image.Image, list[str]]:
        """Paint sensitive windows (respecting stacking order) and sensitive fields black. Returns (image, reasons)."""
        if not self.enabled:
            return img, []
        wins = self.windows()
        extra = self.extra_keywords()
        w, h = img.size
        blocked = [(win, classify_window(win.title, win.exe, extra)) for win in wins]
        blocked_rects = [(_clip(win.rect, w, h), why) for win, why in blocked if why]
        blocked_rects = [(r, why) for r, why in blocked_rects if r]
        field_rects: list[tuple[Rect, str]] = []
        if self.text_rects:
            try:
                field_rects = [(c, why) for r, why in self.text_rects() if (c := _clip(r, w, h))]
            except Exception:  # noqa: BLE001 - UIA hiccup must never leak a frame; fall through with window masks only
                field_rects = []
        if not blocked_rects and not field_rects:
            return img, []
        original = img
        out = img.copy()
        draw = ImageDraw.Draw(out)
        reasons: list[str] = []
        # Back-to-front: a blocked window is painted black, a normal window ABOVE it restores its own pixels.
        for win in reversed(wins):
            r = _clip(win.rect, w, h)
            if not r:
                continue
            why = classify_window(win.title, win.exe, extra)
            if why:
                draw.rectangle(r, fill=(0, 0, 0))
                draw.text((r[0] + 12, r[1] + 12), "Hidden by Privacy Guard", fill=(120, 120, 120))
                reasons.append(why)
            elif any(_overlap(r, br) for br, _ in blocked_rects):
                out.paste(original.crop(r), r[:2])
        for r, why in field_rects:
            draw.rectangle(r, fill=(0, 0, 0))
            reasons.append(why)
        return out, reasons
