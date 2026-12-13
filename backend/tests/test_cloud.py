"""Optional account (v4.0): PKCE sign-in, device registry + approval, the end-to-end encrypted relay, replay/forgery protection."""
from __future__ import annotations

import asyncio
import json
import os
import stat
import sys
import urllib.parse
import urllib.request

import pytest

from app.cloud import CloudError, CloudService, derive_key, fingerprint, new_keypair, seal, unseal
from fake_supabase import FakeSupabase


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def browser_login(svc: CloudService, fake: FakeSupabase) -> str:
    """Plays the user's browser: opens the authorize URL and returns the ?code= it is redirected back with."""
    url = svc.begin_login("http://127.0.0.1:5555")
    opener = urllib.request.build_opener(_NoRedirect)
    try:
        opener.open(url)
    except urllib.error.HTTPError as e:  # 302 surfaces as an error because we do not follow it
        loc = e.headers["Location"]
    q = urllib.parse.parse_qs(urllib.parse.urlparse(loc).query)
    assert loc.startswith("http://127.0.0.1:5555/auth/callback?")
    return q["code"][0]


@pytest.fixture
def fake():
    f = FakeSupabase()
    f.add_user("u1", "dean@example.com")
    f.add_user("u2", "mallory@example.com")
    yield f
    f.close()


def make(tmp_path, fake, name, sub=None) -> CloudService:
    p = tmp_path / (sub or name)
    p.mkdir(exist_ok=True)
    s = CloudService(p / "cloud.json", url=fake.url, key="sb_publishable_test")
    s.st.set(device_name=name)
    return s


async def sign_in(svc: CloudService, fake: FakeSupabase, user="u1") -> None:
    fake.next_user = user
    await svc.finish_login(browser_login(svc, fake))


async def link_pair(tmp_path, fake):
    """Two computers of the same account, each approving the other (the normal 'approve on both' flow)."""
    a, b = make(tmp_path, fake, "desktop"), make(tmp_path, fake, "laptop")
    await sign_in(a, fake)
    await sign_in(b, fake)
    await a.refresh_devices()
    await b.refresh_devices()
    a.trust(b.device_id)
    b.trust(a.device_id)
    return a, b


# --------------------------------------------------------------------------- crypto
def test_key_agreement_and_aead():
    pa, pua = new_keypair()
    pb, pub = new_keypair()
    ka, kb = derive_key(pa, pub, "A", "B"), derive_key(pb, pua, "B", "A")
    assert ka == kb and len(ka) == 32
    blob = seal(ka, {"m": "hi"}, "A>B")
    assert unseal(kb, blob, "A>B") == {"m": "hi"}
    with pytest.raises(Exception):
        unseal(kb, blob, "A>C")  # bound to sender>receiver
    with pytest.raises(Exception):
        unseal(derive_key(new_keypair()[0], pua, "B", "A"), blob, "A>B")  # a third party cannot read it
    tampered = blob[:-2] + ("AA" if not blob.endswith("AA") else "BB")
    with pytest.raises(Exception):
        unseal(kb, tampered, "A>B")
    assert len(fingerprint(pua)) == 19


# --------------------------------------------------------------------------- sign in
async def test_google_pkce_sign_in_registers_device(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    assert not a.signed_in and a.status()["signed_in"] is False
    await sign_in(a, fake)
    st = a.status()
    assert st["signed_in"] and st["user"]["email"] == "dean@example.com" and st["user"]["name"] == "Dean"
    assert [d["name"] for d in st["devices"]] == ["desktop"] and st["devices"][0]["is_self"]
    assert fake.tables["devices"][0]["public_key"] == a.pub  # only the PUBLIC key is uploaded
    assert a.st.get("priv") not in json.dumps(fake.tables)


async def test_sign_in_needs_a_pending_login_and_the_right_code(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    with pytest.raises(CloudError):
        await a.finish_login("somecode")  # no sign-in was started
    a.begin_login("http://127.0.0.1:5555")
    with pytest.raises(CloudError):
        await a.finish_login("code-from-an-attacker")  # PKCE: a code that this app did not ask for is refused
    assert not a.signed_in
    with pytest.raises(CloudError):
        await a.finish_login("bad code!")


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX permissions")
async def test_account_file_is_private_and_sign_out_forgets_everything(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    await sign_in(a, fake)
    await a.set_perms(allow_commands=True, allow_screen=True, runs_agents=True)
    path = tmp_path / "desktop" / "cloud.json"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert a.perm("allow_screen") and a.perm("runs_agents")
    key = a.pub
    await a.logout()
    assert not a.signed_in and not a.perm("allow_screen") and not a.perm("runs_agents") and a.trusted() == {}
    assert a.pub == key  # the device key is kept
    assert "refresh_token" not in json.loads(path.read_text())


async def test_refresh_token_is_rotated_and_persisted(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    await sign_in(a, fake)
    old = a.st.get("refresh_token")
    a._exp = 0  # force a refresh
    await a.refresh_devices()
    assert a.st.get("refresh_token") != old
    b = CloudService(tmp_path / "desktop" / "cloud.json", url=fake.url, key="k")  # a restart: only the file survives
    assert b.signed_in
    await b.refresh_devices()
    assert [d["name"] for d in b.status()["devices"]] == ["desktop"]


async def test_revoked_session_signs_out_instead_of_crashing(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    await sign_in(a, fake)
    a._exp = 0
    fake.revoke_refresh = True
    with pytest.raises(CloudError):
        await a.refresh_devices()
    assert not a.signed_in and "ended" in a.status()["notice"]


async def test_removed_device_signs_itself_out(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    await a.remove_device(b.device_id)
    await b.refresh_devices()
    assert not b.signed_in and "removed" in b.status()["notice"]


async def test_other_account_cannot_see_or_reach_devices(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    m = make(tmp_path, fake, "mallory-pc")
    await sign_in(a, fake)
    await sign_in(m, fake, "u2")
    assert [d["name"] for d in m.status()["devices"]] == ["mallory-pc"]
    assert m.device_row(a.device_id) is None
    # even a hand-made request that targets someone else's device is refused by the (RLS-mimicking) server
    with pytest.raises(CloudError):
        await m._rest("POST", "relay", None, {"from_device": m.device_id, "to_device": a.device_id, "payload": "x"})


# --------------------------------------------------------------------------- relay
async def test_encrypted_call_round_trip(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    seen = {}

    @b.on("echo")
    async def echo(sender, p):
        seen["from"] = sender
        return {"you_said": p["text"], "n": 2}

    t = asyncio.create_task(a.call(b.device_id, "echo", {"text": "secret screenshot text"}, timeout=5))
    for _ in range(40):
        await asyncio.sleep(0.05)
        await b.poll_once()
        await a.poll_once()
        if t.done():
            break
    assert await t == {"you_said": "secret screenshot text", "n": 2}
    assert seen["from"] == a.device_id
    wire = json.dumps(fake.tables["relay"])  # whatever is still on the server...
    assert "secret screenshot text" not in wire
    assert fake.tables["relay"] == []  # ...and rows are deleted once read


async def test_server_only_ever_sees_ciphertext(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    await a.event(b.device_id, "ping", {"text": "very private words"})
    row = fake.tables["relay"][0]
    assert "very private words" not in row["payload"] and "ping" not in row["payload"]
    assert row["from_device"] == a.device_id and row["to_device"] == b.device_id


async def test_unapproved_device_is_ignored(tmp_path, fake):
    a, b = make(tmp_path, fake, "desktop"), make(tmp_path, fake, "laptop")
    await sign_in(a, fake)
    await sign_in(b, fake)
    await a.refresh_devices()
    await b.refresh_devices()
    hits = []

    async def x(s, p):
        hits.append(1)
        return {}

    b.handlers["x"] = x
    with pytest.raises(CloudError):
        await a.call(b.device_id, "x", {}, timeout=1)  # a has not approved b: refuses to talk
    # a hand-forged message from a (key derived with b's registered key, but never approved on b)
    a.st.set(trusted={b.device_id: b.pub})
    await a.event(b.device_id, "x", {})
    await b.poll_once()  # b never approved a
    await asyncio.sleep(0.1)
    assert hits == []  # not approved on b -> dropped without running anything


async def test_replayed_and_stale_messages_are_dropped(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    hits = []

    @b.on("count")
    async def count(s, p):
        hits.append(1)
        return {}

    await a.event(b.device_id, "count", {})
    payload = fake.tables["relay"][0]["payload"]
    await b.poll_once()
    await asyncio.sleep(0.1)
    assert hits == [1]
    # the attacker re-inserts the very same ciphertext
    await a._rest("POST", "relay", None, {"from_device": a.device_id, "to_device": b.device_id, "payload": payload})
    await b.poll_once()
    await asyncio.sleep(0.1)
    assert hits == [1]
    # a message whose timestamp is far in the past is refused too
    key = a._key_for(b.device_id)
    old = seal(key, {"v": 1, "id": "oldid", "ts": a.now() - 3600, "t": "evt", "m": "count", "p": {}}, f"{a.device_id}>{b.device_id}")
    await a._rest("POST", "relay", None, {"from_device": a.device_id, "to_device": b.device_id, "payload": old})
    await b.poll_once()
    await asyncio.sleep(0.1)
    assert hits == [1]


async def test_only_the_asked_computer_may_answer(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    c = make(tmp_path, fake, "tablet")
    await sign_in(c, fake)
    await a.refresh_devices()
    await c.refresh_devices()
    a.trust(c.device_id)
    c.trust(a.device_id)

    @b.on("slow")
    async def slow(s, p):
        await asyncio.sleep(10)
        return {}

    t = asyncio.create_task(a.call(b.device_id, "slow", {}, timeout=2))
    await asyncio.sleep(0.2)
    rid = next(iter(a._pending_calls))
    # c (also trusted by a, but NOT the one asked) tries to answer with the request id it never saw
    await c._send(a.device_id, {"t": "res", "re": rid, "ok": True, "r": {"forged": True}})
    await a.poll_once()
    with pytest.raises(CloudError):
        await t  # times out: the forged answer was ignored
    assert "forged" not in str(a._pending_calls)


async def test_key_change_requires_new_approval(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    assert a.trust_state(a.device_row(b.device_id)) == "trusted"
    for r in fake.tables["devices"]:  # the server (or an intruder) swaps the public key of b
        if r["id"] == b.device_id:
            r["public_key"] = new_keypair()[1]
    await a.refresh_devices()
    assert a.trust_state(a.device_row(b.device_id)) == "changed"
    with pytest.raises(CloudError):
        await a.call(b.device_id, "x", {}, timeout=1)


async def test_offline_computer_fails_fast(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    for r in fake.tables["devices"]:
        if r["id"] == b.device_id:
            r["last_seen"] = "2020-01-01T00:00:00Z"
    await a.refresh_devices()
    with pytest.raises(CloudError, match="offline"):
        await a.call(b.device_id, "x", {}, timeout=1)


async def test_handler_errors_come_back_as_errors(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)

    @b.on("boom")
    async def boom(s, p):
        raise CloudError("not allowed here")

    t = asyncio.create_task(a.call(b.device_id, "boom", {}, timeout=5))
    for _ in range(40):
        await asyncio.sleep(0.05)
        await b.poll_once()
        await a.poll_once()
        if t.done():
            break
    with pytest.raises(CloudError, match="not allowed here"):
        await t
    t = asyncio.create_task(a.call(b.device_id, "nope", {}, timeout=5))
    for _ in range(40):
        await asyncio.sleep(0.05)
        await b.poll_once()
        await a.poll_once()
        if t.done():
            break
    with pytest.raises(CloudError, match="unknown request"):
        await t


async def test_background_loops_deliver_calls(tmp_path, fake):
    a, b = await link_pair(tmp_path, fake)
    a.start()
    b.start()

    @b.on("hello")
    async def hello(s, p):
        return {"hi": p["n"] + 1}

    try:
        assert await a.call(b.device_id, "hello", {"n": 41}, timeout=15) == {"hi": 42}
    finally:
        await a.stop()
        await b.stop()


async def test_sign_in_is_refused_politely_when_google_is_not_switched_on(tmp_path, fake):
    a = make(tmp_path, fake, "desktop")
    await a.check_ready()  # switched on: fine
    fake.google_enabled = False
    with pytest.raises(CloudError, match="isn't switched on"):
        await a.check_ready()
