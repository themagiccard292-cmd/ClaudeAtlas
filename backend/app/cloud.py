"""Optional DZA account (v4.0): Google sign-in, linked computers and an end-to-end encrypted relay between them.

Everything here is OPTIONAL: nothing in the app needs an account, and with no account this module does nothing (no
network, no background tasks beyond an idle check).

Backend: a free Supabase project (Auth with Google, Postgres with row-level security - see backend/cloud/schema.sql). The
project URL and *publishable* key below are public by design (they ship in every client); the database refuses anything
that is not the signed-in user's own rows.

What the server can see: your Google email/name, the names of your computers, their public keys, the agent definitions
(name + job text) and WHEN encrypted messages are sent. It can NOT read what computers say to each other: commands, their
output, screenshots, mouse/keyboard actions, agent notes and logs travel only inside messages encrypted on one computer and
decrypted on the other (X25519 key agreement + AES-256-GCM). A computer only accepts messages from computers the user
approved on that computer (the key is pinned at approval time, so the server cannot swap it).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from . import __version__

log = logging.getLogger("cloud")

# Public by design (like a Firebase web key): protected by row-level security, not by secrecy.
DEFAULT_URL = "https://moqtuklvzwrxsgrljlqd.supabase.co"
DEFAULT_KEY = "sb_publishable_HjnPDZgTyxpGZoSXqyMKpA_-lyrsB9z"

ONLINE_S = 150  # a computer that sent a heartbeat within this many seconds counts as online
BEAT_S = 40
FAST_POLL_S = 0.8
SLOW_POLL_S = 5.0
FAST_WINDOW_S = 90
MAX_SKEW_S = 300  # messages older / newer than this are refused (replay protection together with the id cache)
MAX_ROW_CHARS = 1_900_000


class CloudError(Exception):
    """A problem the user can be told about."""


# ----------------------------------------------------------------------------------
# crypto
# ----------------------------------------------------------------------------------
def b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode("ascii").rstrip("=")


def b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def new_keypair() -> tuple[str, str]:
    priv = X25519PrivateKey.generate()
    return (
        b64e(priv.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption())),
        b64e(priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)),
    )


def fingerprint(pub_b64: str) -> str:
    """Short, comparable code shown on both computers when approving (e.g. 'A1B2-C3D4-E5F6-0718')."""
    h = hashlib.sha256(b64d(pub_b64)).hexdigest()[:16].upper()
    return "-".join(h[i : i + 4] for i in range(0, 16, 4))


def derive_key(priv_b64: str, peer_pub_b64: str, id_a: str, id_b: str) -> bytes:
    shared = X25519PrivateKey.from_private_bytes(b64d(priv_b64)).exchange(X25519PublicKey.from_public_bytes(b64d(peer_pub_b64)))
    info = b"dza-relay-v1|" + "|".join(sorted((id_a, id_b))).encode()
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(shared)


def seal(key: bytes, obj: dict, aad: str) -> str:
    nonce = os.urandom(12)
    return b64e(nonce + AESGCM(key).encrypt(nonce, json.dumps(obj, separators=(",", ":")).encode(), aad.encode()))


def unseal(key: bytes, payload: str, aad: str) -> dict:
    raw = b64d(payload)
    if len(raw) < 28:
        raise ValueError("message too short")
    out = json.loads(AESGCM(key).decrypt(raw[:12], raw[12:], aad.encode()))
    if not isinstance(out, dict):
        raise ValueError("bad message")
    return out


def pkce_pair() -> tuple[str, str]:
    verifier = b64e(secrets.token_bytes(48))
    return verifier, b64e(hashlib.sha256(verifier.encode()).digest())


# ----------------------------------------------------------------------------------
# tiny HTTP client (no extra dependency)
# ----------------------------------------------------------------------------------
def http_json(method: str, url: str, headers: dict[str, str], body: Any = None, timeout: float = 20.0) -> tuple[int, Any]:
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", "User-Agent": f"DZA-OS-Agent/{__version__}", **headers})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise CloudError(f"Could not reach the account server ({reason}). Check your internet connection.") from None
    try:
        parsed = json.loads(raw) if raw else None
    except json.JSONDecodeError:
        parsed = None
    return status, parsed


def _err_text(body: Any, status: int) -> str:
    if isinstance(body, dict):
        for k in ("msg", "message", "error_description", "error", "hint"):
            if body.get(k):
                return str(body[k])[:300]
    return f"server answered {status}"


def local_os() -> str:
    return "windows" if sys.platform == "win32" else "mac" if sys.platform == "darwin" else "linux"


# ----------------------------------------------------------------------------------
# persisted state
# ----------------------------------------------------------------------------------
class CloudState:
    """cloud.json in the data folder (0600). The refresh token is the only credential; Google's password is never seen."""

    def __init__(self, path: Path) -> None:
        self.path, self._lock = path, threading.Lock()
        self.d: dict[str, Any] = {}
        try:
            self.d = json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError, OSError):
            self.d = {}
        if not isinstance(self.d, dict):
            self.d = {}
        if not (self.d.get("priv") and self.d.get("pub")):
            self.d["priv"], self.d["pub"] = new_keypair()
            self.save()

    def get(self, k: str, default: Any = None) -> Any:
        return self.d.get(k, default)

    def set(self, **kv: Any) -> None:
        self.d.update(kv)
        self.save()

    def sign_out(self) -> None:
        """Forget the account AND every permission: the next account starts from the safe defaults. The device key stays."""
        keep = {k: self.d[k] for k in ("priv", "pub") if k in self.d}
        self.d = keep
        self.save()

    def save(self) -> None:
        with self._lock:
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.path.with_suffix(".tmp")
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    f.write(json.dumps(self.d, indent=2))
                os.replace(tmp, self.path)
            except OSError:
                log.exception("could not save the account file")


Handler = Callable[[str, dict], Awaitable[dict]]


class CloudService:
    def __init__(self, state_path: Path, emit: Callable[..., None] = lambda *a, **k: None, *, url: str | None = None, key: str | None = None, now: Callable[[], float] = time.time) -> None:
        self.url = (url or os.environ.get("DZA_SUPABASE_URL") or DEFAULT_URL).rstrip("/")
        self.key = key or os.environ.get("DZA_SUPABASE_KEY") or DEFAULT_KEY
        self.st = CloudState(state_path)
        self.emit, self.now = emit, now
        self.handlers: dict[str, Handler] = {}
        self.devices: list[dict] = []  # last known device rows (server data)
        self.error = ""
        self.notice = ""
        self.busy = False
        self.on_change: list[Callable[[], None]] = []
        self.on_beat: list[Callable[[], Awaitable[None]]] = []  # run after every heartbeat (agent sync etc.)
        self._access = ""
        self._exp = 0.0
        self._refresh_lock: asyncio.Lock | None = None
        self._pending_login: dict[str, Any] | None = None
        self._pending_calls: dict[str, tuple[asyncio.Future, str]] = {}
        self._seen: dict[str, float] = {}
        self._fast_until = 0.0
        self._wake: asyncio.Event | None = None
        self._tasks: list[asyncio.Task] = []
        self._sem: asyncio.Semaphore | None = None
        self._handler_tasks: set[asyncio.Task] = set()

    # ------------------------------------------------------------------ basics
    @property
    def signed_in(self) -> bool:
        return bool(self.st.get("refresh_token") and self.st.get("device_id"))

    @property
    def device_id(self) -> str:
        return str(self.st.get("device_id") or "")

    @property
    def pub(self) -> str:
        return str(self.st.get("pub"))

    def perm(self, name: str) -> bool:
        return bool(self.signed_in and self.st.get(name, False))

    def on(self, method: str) -> Callable[[Handler], Handler]:
        def deco(fn: Handler) -> Handler:
            self.handlers[method] = fn
            return fn

        return deco

    def trusted(self) -> dict[str, str]:
        t = self.st.get("trusted")
        return t if isinstance(t, dict) else {}

    def trust_state(self, row: dict) -> str:
        if row.get("id") == self.device_id:
            return "self"
        pinned = self.trusted().get(row.get("id"))
        if not pinned:
            return "pending"
        return "trusted" if pinned == row.get("public_key") else "changed"

    def trusted_rows(self) -> list[dict]:
        return [r for r in self.devices if self.trust_state(r) == "trusted"]

    def device_row(self, did: str) -> dict | None:
        return next((r for r in self.devices if r.get("id") == did), None)

    def is_online(self, row: dict) -> bool:
        if row.get("id") == self.device_id:
            return True
        try:
            import datetime as _dt

            ts = _dt.datetime.fromisoformat(str(row.get("last_seen")).replace("Z", "+00:00")).timestamp()
        except (ValueError, TypeError):
            return False
        return self.now() - ts < ONLINE_S

    def status(self) -> dict:
        u = self.st.get("user") or {}
        rows = []
        for r in sorted(self.devices, key=lambda r: (r.get("id") != self.device_id, str(r.get("name", "")).lower())):
            rows.append({"id": r["id"], "name": r.get("name", ""), "os": r.get("os", ""), "runs_agents": bool(r.get("runs_agents")), "online": self.is_online(r), "last_seen": r.get("last_seen"), "trust": self.trust_state(r), "fingerprint": fingerprint(r["public_key"]) if r.get("public_key") else "", "is_self": r.get("id") == self.device_id})
        return {
            "configured": bool(self.url and self.key),
            "signed_in": self.signed_in,
            "user": {"email": u.get("email", ""), "name": u.get("name", ""), "avatar": u.get("avatar", "")} if self.signed_in else None,
            "device_id": self.device_id,
            "device_name": self.st.get("device_name") or "",
            "fingerprint": fingerprint(self.pub),
            "devices": rows,
            "allow_commands": self.perm("allow_commands"),
            "allow_screen": self.perm("allow_screen"),
            "runs_agents": self.perm("runs_agents"),
            "error": self.error,
            "notice": self.notice,
            "busy": self.busy,
            "login_pending": self._pending_login is not None,
        }

    def publish(self) -> None:
        self.emit("account", **self.status())
        for cb in list(self.on_change):
            try:
                cb()
            except Exception:  # noqa: BLE001
                log.exception("account change callback failed")

    # ------------------------------------------------------------------ sign in (Google, PKCE)
    def begin_login(self, redirect_base: str) -> str:
        """Returns the page to open in the user's own browser. Google never sees this app, only Supabase does."""
        verifier, challenge = pkce_pair()
        redirect = redirect_base.rstrip("/") + "/auth/callback"
        self._pending_login = {"verifier": verifier, "redirect": redirect, "ts": self.now()}
        q = urllib.parse.urlencode({"provider": "google", "redirect_to": redirect, "code_challenge": challenge, "code_challenge_method": "s256"})
        self.error = ""
        self.publish()
        return f"{self.url}/auth/v1/authorize?{q}"

    async def check_ready(self) -> None:
        """Before opening the browser: is Google sign-in switched on for this project? (Otherwise the person sees a raw JSON error page.)"""
        status, body = await asyncio.to_thread(http_json, "GET", f"{self.url}/auth/v1/settings", {"apikey": self.key})
        if status == 200 and isinstance(body, dict):
            ext = body.get("external")
            if isinstance(ext, dict) and ext.get("google") is False:
                raise CloudError("Account sign-in isn't switched on yet (Google sign-in is not enabled on the account server). Everything else in the app works without an account.")
        elif status >= 500 or status in (402, 403, 404):
            raise CloudError("The account server is not available right now (it may be paused). Everything else in the app works without an account.")

    def cancel_login(self) -> None:
        self._pending_login = None
        self.publish()

    async def finish_login(self, code: str) -> None:
        p = self._pending_login
        if not p or self.now() - p["ts"] > 900:
            self._pending_login = None
            raise CloudError("No sign-in is waiting. Press “Sign in with Google” in the app again.")
        if not re.fullmatch(r"[A-Za-z0-9._~-]{4,2048}", code or ""):
            raise CloudError("The sign-in answer was not valid.")
        self.busy = True
        self.publish()
        try:
            status, body = await asyncio.to_thread(http_json, "POST", f"{self.url}/auth/v1/token?grant_type=pkce", {"apikey": self.key}, {"auth_code": code, "code_verifier": p["verifier"]})
            if status != 200 or not isinstance(body, dict) or not body.get("access_token"):
                raise CloudError(f"Sign-in failed: {_err_text(body, status)}")
            self._pending_login = None
            await self._adopt_session(body)
            await self._ensure_device()
            await self.refresh_devices()
        finally:
            self.busy = False
            self.publish()

    async def _adopt_session(self, body: dict) -> None:
        user = body.get("user") or {}
        meta = user.get("user_metadata") or {}
        old = (self.st.get("user") or {}).get("id")
        if old and user.get("id") and old != user["id"]:
            self.st.sign_out()  # a different account: nothing of the previous one (trust, permissions) carries over
        self._access = str(body["access_token"])
        self._exp = self.now() + float(body.get("expires_in") or 3600)
        self.st.set(refresh_token=str(body.get("refresh_token") or self.st.get("refresh_token") or ""), user={"id": user.get("id", ""), "email": user.get("email", ""), "name": meta.get("full_name") or meta.get("name") or "", "avatar": meta.get("avatar_url") or meta.get("picture") or ""})

    async def _token(self) -> str:
        if not self.st.get("refresh_token"):
            raise CloudError("You are not signed in.")
        if self._access and self.now() < self._exp - 60:
            return self._access
        if self._refresh_lock is None:
            self._refresh_lock = asyncio.Lock()
        async with self._refresh_lock:
            if self._access and self.now() < self._exp - 60:
                return self._access
            status, body = await asyncio.to_thread(http_json, "POST", f"{self.url}/auth/v1/token?grant_type=refresh_token", {"apikey": self.key}, {"refresh_token": self.st.get("refresh_token")})
            if status in (400, 401, 403):  # the session was revoked / expired: sign out here, keep the app working
                await self.logout(notice="Your account session ended. Sign in again to keep using your linked computers.", forget_remote=False)
                raise CloudError("Your account session ended. Sign in again.")
            if status != 200 or not isinstance(body, dict) or not body.get("access_token"):
                raise CloudError(f"Could not refresh the session: {_err_text(body, status)}")
            await self._adopt_session(body)
            return self._access

    async def logout(self, notice: str = "", forget_remote: bool = True) -> None:
        """Sign out of this computer only. Other computers stay linked until removed from the device list."""
        if forget_remote and self.signed_in and self.device_id:
            try:
                await self._rest("PATCH", "devices", {"id": f"eq.{self.device_id}"}, {"runs_agents": False})
            except CloudError:
                pass
        for fut, _ in list(self._pending_calls.values()):
            if not fut.done():
                fut.set_exception(CloudError("signed out"))
        self._access, self._exp = "", 0.0
        self.st.sign_out()
        self.devices = []
        self.error = ""
        self.notice = notice
        self.publish()

    # ------------------------------------------------------------------ REST helper
    async def _rest(self, method: str, table: str, query: dict[str, str] | None = None, body: Any = None, prefer: str = "") -> Any:
        token = await self._token()
        qs = ("?" + urllib.parse.urlencode(query, safe="().,*:")) if query else ""
        headers = {"apikey": self.key, "Authorization": f"Bearer {token}"}
        if prefer:
            headers["Prefer"] = prefer
        status, out = await asyncio.to_thread(http_json, method, f"{self.url}/rest/v1/{table}{qs}", headers, body)
        if status == 401:
            self._access, self._exp = "", 0.0  # token rejected: refresh once and retry
            token = await self._token()
            headers["Authorization"] = f"Bearer {token}"
            status, out = await asyncio.to_thread(http_json, method, f"{self.url}/rest/v1/{table}{qs}", headers, body)
        if status >= 300:
            raise CloudError(_err_text(out, status))
        return out

    # ------------------------------------------------------------------ devices
    async def _ensure_device(self) -> None:
        name = str(self.st.get("device_name") or socket.gethostname() or "My computer")[:60]
        did = self.st.get("device_id")
        if did:
            rows = await self._rest("GET", "devices", {"id": f"eq.{did}", "select": "id,public_key"})
            if rows and rows[0].get("public_key") == self.pub:
                return
        rows = await self._rest("POST", "devices", None, {"name": name, "os": local_os(), "public_key": self.pub}, prefer="return=representation")
        if not rows:
            raise CloudError("Could not register this computer.")
        self.st.set(device_id=rows[0]["id"], device_name=name)

    async def refresh_devices(self) -> None:
        rows = await self._rest("GET", "devices", {"select": "id,name,os,public_key,runs_agents,last_seen", "order": "created_at.asc"})
        self.devices = [r for r in (rows or []) if isinstance(r, dict) and r.get("id")]
        if self.device_id and not any(r["id"] == self.device_id for r in self.devices):
            await self.logout(notice="This computer was removed from your account.", forget_remote=False)
            return
        mine = self.device_row(self.device_id)
        if mine and bool(mine.get("runs_agents")) != bool(self.st.get("runs_agents")):
            await self._rest("PATCH", "devices", {"id": f"eq.{self.device_id}"}, {"runs_agents": bool(self.st.get("runs_agents"))})
        self.publish()

    async def heartbeat(self) -> None:
        iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(self.now()))
        await self._rest("PATCH", "devices", {"id": f"eq.{self.device_id}"}, {"last_seen": iso})
        await self.refresh_devices()

    async def set_perms(self, **kw: Any) -> None:
        patch: dict[str, Any] = {}
        for k in ("allow_commands", "allow_screen", "runs_agents"):
            if k in kw:
                patch[k] = bool(kw[k])
        if "device_name" in kw:
            name = str(kw["device_name"]).strip()[:60]
            if not name:
                raise CloudError("Give this computer a name.")
            patch["device_name"] = name
        self.st.set(**patch)
        if self.signed_in:
            server: dict[str, Any] = {}
            if "runs_agents" in patch:
                server["runs_agents"] = patch["runs_agents"]
            if "device_name" in patch:
                server["name"] = patch["device_name"]
            if server:
                await self._rest("PATCH", "devices", {"id": f"eq.{self.device_id}"}, server)
            await self.refresh_devices()
        else:
            self.publish()

    def trust(self, did: str) -> None:
        row = self.device_row(did)
        if not row or did == self.device_id:
            raise CloudError("Unknown computer.")
        t = dict(self.trusted())
        t[did] = row["public_key"]
        self.st.set(trusted=t)
        self._fast_until = self.now() + FAST_WINDOW_S
        self.publish()
        self._poke()

    def untrust(self, did: str) -> None:
        t = {k: v for k, v in self.trusted().items() if k != did}
        self.st.set(trusted=t)
        self.publish()

    async def remove_device(self, did: str) -> None:
        if did == self.device_id:
            raise CloudError("Use “Sign out” to remove this computer.")
        await self._rest("DELETE", "devices", {"id": f"eq.{did}"})
        self.untrust(did)
        await self.refresh_devices()

    # ------------------------------------------------------------------ signed agent definitions
    # The server stores agent definitions (RLS only checks "same account"), so anyone who gets into the account - a stolen Google
    # password used from an unapproved computer, a leaked refresh token, the database host - could rewrite what an agent does.
    # Therefore the computer that RUNS an agent only adopts a definition that carries a MAC made by itself or by a computer it
    # approved (the MAC key comes from the approved, pinned public keys, which the server cannot forge).
    def _def_key(self, peer: str) -> bytes | None:
        if peer == self.device_id:
            pub = self.pub
        else:
            row = self.device_row(peer)
            pinned = self.trusted().get(peer)
            if not row or not pinned or pinned != row.get("public_key"):
                return None
            pub = pinned
        k = derive_key(str(self.st.get("priv")), pub, self.device_id, peer)
        return hmac.new(k, b"dza-agentdef-subkey-v1", hashlib.sha256).digest()

    @staticmethod
    def _def_message(row_id: str, host: str, data: dict) -> bytes:
        body = json.dumps({k: v for k, v in data.items() if k != "_sig"}, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
        return f"dza-agentdef-v1\x00{row_id}\x00{host}\x00{body}".encode()

    def sign_def(self, row_id: str, host: str, data: dict) -> dict:
        """Signature for an agent definition that is meant to run on ``host`` (this computer signs; the host verifies)."""
        key = self._def_key(host)
        if key is None:
            raise CloudError("Approve that computer on this computer first (Account → Your computers), then choose it to run the agent.")
        return {"by": self.device_id, "mac": b64e(hmac.new(key, self._def_message(row_id, host, data), hashlib.sha256).digest())}

    def verify_def(self, row_id: str, host: str, data: dict) -> str:
        """'' when the definition was written by this computer or by one approved on it, else why it is not accepted."""
        sig = data.get("_sig")
        if not isinstance(sig, dict) or not isinstance(sig.get("by"), str) or not isinstance(sig.get("mac"), str):
            return "it was not written by one of your approved computers"
        key = self._def_key(sig["by"])
        if key is None:
            return "it was last changed from a computer that is not approved on this computer"
        try:
            want = hmac.new(key, self._def_message(row_id, host, data), hashlib.sha256).digest()
            if hmac.compare_digest(want, b64d(sig["mac"])):
                return ""
        except Exception:  # noqa: BLE001
            pass
        return "its signature does not match (it was changed on the server)"

    # ------------------------------------------------------------------ relay
    def _key_for(self, did: str) -> bytes:
        pinned = self.trusted().get(did)
        if not pinned:
            raise CloudError("That computer is not approved on this computer.")
        return derive_key(str(self.st.get("priv")), pinned, self.device_id, did)

    def _poke(self) -> None:
        self._fast_until = self.now() + FAST_WINDOW_S
        if self._wake is not None:
            self._wake.set()

    async def _send(self, to: str, msg: dict) -> None:
        key = self._key_for(to)
        msg = {"v": 1, "id": uuid.uuid4().hex, "ts": self.now(), **msg}
        payload = seal(key, msg, f"{self.device_id}>{to}")
        if len(payload) > MAX_ROW_CHARS:
            raise CloudError("The message is too large to send.")
        await self._rest("POST", "relay", None, {"from_device": self.device_id, "to_device": to, "payload": payload}, prefer="return=minimal")
        self._poke()

    async def call(self, to: str, method: str, params: dict | None = None, timeout: float = 30.0) -> dict:
        """Ask another approved computer to do something and wait for its answer (end-to-end encrypted)."""
        row = self.device_row(to)
        if not self.signed_in:
            raise CloudError("Sign in to use your linked computers.")
        if not row:
            raise CloudError("That computer is no longer linked to your account.")
        if self.trust_state(row) != "trusted":
            raise CloudError(f"“{row.get('name', 'that computer')}” is not approved on this computer yet (Account → approve it).")
        if not self.is_online(row):
            raise CloudError(f"“{row.get('name', 'that computer')}” is offline (it must be switched on with DZA OS Agent running).")
        rid = uuid.uuid4().hex
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending_calls[rid] = (fut, to)
        try:
            await self._send(to, {"t": "req", "id": rid, "m": method, "p": params or {}})
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            raise CloudError(f"“{row.get('name', 'that computer')}” did not answer in {int(timeout)} s.") from None
        finally:
            self._pending_calls.pop(rid, None)

    async def event(self, to: str, method: str, params: dict | None = None) -> None:
        """Fire-and-forget message (no answer expected)."""
        await self._send(to, {"t": "evt", "m": method, "p": params or {}})

    async def poll_once(self) -> int:
        """Fetch, delete and process the messages addressed to this computer. Returns how many were processed."""
        rows = await self._rest("GET", "relay", {"to_device": f"eq.{self.device_id}", "order": "id.asc", "limit": "25", "select": "id,from_device,payload"})
        if not rows:
            return 0
        ids = ",".join(str(int(r["id"])) for r in rows)
        try:
            await self._rest("DELETE", "relay", {"id": f"in.({ids})"})  # delete first: a message is handled at most once
        except CloudError:
            log.warning("could not delete relay rows; they will expire on their own")
        self._poke()
        n = 0
        for r in rows:
            try:
                n += int(await self._receive(str(r["from_device"]), str(r["payload"])))
            except Exception:  # noqa: BLE001
                log.exception("relay message failed")
        return n

    async def _receive(self, sender: str, payload: str) -> bool:
        row = self.device_row(sender)
        if not row or self.trust_state(row) != "trusted":
            log.info("dropped a message from a computer that is not approved here (%s)", sender[:8])
            return False
        try:
            msg = unseal(self._key_for(sender), payload, f"{sender}>{self.device_id}")
        except Exception:  # noqa: BLE001 - wrong key / tampered / garbage
            log.warning("dropped a message that failed to decrypt")
            return False
        now = self.now()
        ts, mid = msg.get("ts"), str(msg.get("id") or "")
        if not isinstance(ts, (int, float)) or abs(now - ts) > MAX_SKEW_S or not mid:
            log.warning("dropped a stale or malformed message (check that both computers' clocks are right)")
            return False
        self._seen = {k: v for k, v in self._seen.items() if now - v < MAX_SKEW_S * 2}
        if mid in self._seen:
            log.warning("dropped a replayed message")
            return False
        self._seen[mid] = now
        kind = msg.get("t")
        if kind == "res":
            pending = self._pending_calls.get(str(msg.get("re")))
            if pending and pending[1] == sender and not pending[0].done():  # only the computer that was asked may answer
                if msg.get("ok"):
                    pending[0].set_result(msg.get("r") if isinstance(msg.get("r"), dict) else {})
                else:
                    pending[0].set_exception(CloudError(str(msg.get("e") or "the other computer reported an error")[:400]))
            return True
        if kind in ("req", "evt"):
            t = asyncio.create_task(self._handle(sender, msg))
            self._handler_tasks.add(t)
            t.add_done_callback(self._handler_tasks.discard)
            return True
        return False

    async def _handle(self, sender: str, msg: dict) -> None:
        if self._sem is None:
            self._sem = asyncio.Semaphore(6)
        method = str(msg.get("m") or "")
        fn = self.handlers.get(method)
        params = msg.get("p") if isinstance(msg.get("p"), dict) else {}
        reply: dict[str, Any] = {"t": "res", "re": msg.get("id")}
        async with self._sem:
            if fn is None:
                reply.update(ok=False, e=f"unknown request '{method[:40]}'")
            else:
                try:
                    reply.update(ok=True, r=await asyncio.wait_for(fn(sender, params), 600))
                except CloudError as e:
                    reply.update(ok=False, e=str(e))
                except asyncio.CancelledError:
                    raise
                except Exception as e:  # noqa: BLE001
                    log.exception("handler %s failed", method)
                    reply.update(ok=False, e=f"{type(e).__name__}: {e}"[:300])
        if msg.get("t") == "req":
            try:
                await self._send(sender, reply)
            except CloudError as e:
                log.warning("could not send the answer: %s", e)

    # ------------------------------------------------------------------ background loops
    def start(self) -> None:
        if self._tasks:
            return
        self._wake = asyncio.Event()
        self._tasks = [asyncio.create_task(self._beat_loop(), name="cloud-beat"), asyncio.create_task(self._poll_loop(), name="cloud-poll")]

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        for t in list(self._handler_tasks):
            t.cancel()
        await asyncio.gather(*self._tasks, *self._handler_tasks, return_exceptions=True)
        self._tasks = []

    async def _beat_loop(self) -> None:
        while True:
            if self.signed_in:
                try:
                    await self.heartbeat()
                    for cb in list(self.on_beat):
                        if self.signed_in:
                            await cb()
                    if self.error:
                        self.error = ""
                        self.publish()
                except CloudError as e:
                    if str(e) != self.error:
                        self.error = str(e)
                        self.publish()
                except Exception:  # noqa: BLE001
                    log.exception("heartbeat failed")
            await asyncio.sleep(BEAT_S)

    async def _poll_loop(self) -> None:
        assert self._wake is not None
        while True:
            fast = self.now() < self._fast_until
            if self.signed_in and self.trusted_rows():
                try:
                    if await self.poll_once():
                        self._fast_until = self.now() + FAST_WINDOW_S
                except CloudError as e:
                    log.info("relay poll: %s", e)
                    await asyncio.sleep(3)
                except Exception:  # noqa: BLE001
                    log.exception("relay poll failed")
                    await asyncio.sleep(3)
            else:
                fast = False
            try:
                await asyncio.wait_for(self._wake.wait(), FAST_POLL_S if fast else SLOW_POLL_S)
            except asyncio.TimeoutError:
                pass
            self._wake.clear()
