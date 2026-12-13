"""A tiny in-process stand-in for the parts of Supabase the app uses (GoTrue PKCE + PostgREST with per-user row filtering).

It mimics the row-level-security rules of backend/cloud/schema.sql (those were verified against the real database):
every row belongs to the user whose token made the request, and relay rows may only connect two of that user's devices.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from app.cloud import b64e


class FakeSupabase:
    def __init__(self) -> None:
        self.users: dict[str, dict] = {}
        self.tables: dict[str, list[dict]] = {"devices": [], "agent_defs": [], "relay": []}
        self.codes: dict[str, tuple[str, str]] = {}  # code -> (challenge, user_id)
        self.refresh: dict[str, str] = {}  # refresh token -> user id
        self.next_user = "u1"
        self.revoke_refresh = False
        self.relay_seq = 0
        self.requests: list[tuple[str, str]] = []
        self.google_enabled = True
        self.lock = threading.Lock()
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()

    def add_user(self, uid: str, email: str) -> None:
        self.users[uid] = {"id": uid, "email": email, "user_metadata": {"full_name": email.split("@")[0].title()}}

    # ------------------------------------------------------------------ http
    def _handler(self):
        fake = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):  # silence
                pass

            def _send(self, status: int, body=None, headers: dict | None = None) -> None:
                raw = b"" if body is None else json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(raw)

            def _body(self):
                n = int(self.headers.get("Content-Length") or 0)
                return json.loads(self.rfile.read(n)) if n else None

            def do_GET(self):
                self._route("GET")

            def do_POST(self):
                self._route("POST")

            def do_PATCH(self):
                self._route("PATCH")

            def do_DELETE(self):
                self._route("DELETE")

            def _route(self, method: str):
                u = urlparse(self.path)
                q = {k: v[0] for k, v in parse_qs(u.query, keep_blank_values=True).items()}
                with fake.lock:
                    fake.requests.append((method, u.path))
                    try:
                        if u.path == "/auth/v1/settings":
                            return self._send(200, {"external": {"google": fake.google_enabled, "email": False}})
                        if u.path == "/auth/v1/authorize":
                            return fake._authorize(self, q)
                        if u.path == "/auth/v1/token":
                            return fake._token(self, q, self._body())
                        if u.path.startswith("/rest/v1/"):
                            return fake._rest(self, method, u.path.rsplit("/", 1)[1], q, self._body() if method in ("POST", "PATCH") else None)
                    except Exception as e:  # noqa: BLE001
                        return self._send(500, {"message": f"fake server error: {e!r}"})
                self._send(404, {"message": "not found"})

        return H

    def _authorize(self, h, q) -> None:
        code = "code" + uuid.uuid4().hex[:12]
        self.codes[code] = (q.get("code_challenge", ""), self.next_user)
        h._send(302, None, {"Location": f"{q['redirect_to']}?code={code}"})

    def _token(self, h, q, body) -> None:
        grant = q.get("grant_type")
        if grant == "pkce":
            ch, uid = self.codes.pop(body.get("auth_code", ""), ("", ""))
            verifier = body.get("code_verifier", "")
            if not uid or b64e(hashlib.sha256(verifier.encode()).digest()) != ch:
                return h._send(400, {"error": "invalid_grant", "error_description": "code verifier mismatch"})
        elif grant == "refresh_token":
            uid = self.refresh.pop(body.get("refresh_token", ""), "")
            if not uid or self.revoke_refresh:
                return h._send(400, {"error": "invalid_grant", "error_description": "Invalid Refresh Token"})
        else:
            return h._send(400, {"error": "unsupported_grant_type"})
        user = self.users[uid]
        refresh = "rt" + uuid.uuid4().hex
        self.refresh[refresh] = uid
        h._send(200, {"access_token": f"at.{uid}.{time.time_ns()}", "refresh_token": refresh, "expires_in": 3600, "token_type": "bearer", "user": user})

    def _uid(self, h) -> str | None:
        parts = h.headers.get("Authorization", "").removeprefix("Bearer ").split(".")
        return parts[1] if len(parts) == 3 and parts[0] == "at" and parts[1] in self.users else None

    @staticmethod
    def _match(row: dict, q: dict) -> bool:
        for col, cond in q.items():
            if col in ("select", "order", "limit"):
                continue
            op, _, val = cond.partition(".")
            cur = str(row.get(col))
            if op == "eq" and cur != val:
                return False
            if op == "in" and cur not in val.strip("()").split(","):
                return False
        return True

    def _rest(self, h, method: str, table: str, q: dict, body) -> None:
        uid = self._uid(h)
        if not uid:
            return h._send(401, {"message": "JWT expired or missing"})
        if table not in self.tables:
            return h._send(404, {"message": "no such table"})
        rows = self.tables[table]
        mine = [r for r in rows if r["user_id"] == uid]
        sel = [r for r in mine if self._match(r, q)]
        if method == "GET":
            if "order" in q:
                col, _, d = q["order"].partition(".")
                sel.sort(key=lambda r: str(r.get(col) or ""), reverse=d == "desc")
            if "limit" in q:
                sel = sel[: int(q["limit"])]
            return h._send(200, sel)
        if method == "DELETE":
            for r in sel:
                rows.remove(r)
                if table == "devices":  # cascade
                    for t in ("relay",):
                        self.tables[t] = [x for x in self.tables[t] if r["id"] not in (x["from_device"], x["to_device"])]
            return h._send(204)
        if method == "PATCH":
            for r in sel:
                r.update({k: v for k, v in body.items() if k not in ("id", "user_id")})
            return h._send(200, sel)
        if method == "POST":
            row = dict(body)
            row["user_id"] = uid
            row.setdefault("created_at", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
            if table == "devices":
                row["id"] = str(uuid.uuid4())
                row.setdefault("runs_agents", False)
                row["last_seen"] = row["created_at"]
            elif table == "agent_defs":
                row["id"] = body.get("id") or str(uuid.uuid4())
                row.setdefault("status", {})
                if row.get("host_device") and not any(d["id"] == row["host_device"] for d in self.tables["devices"] if d["user_id"] == uid):
                    return h._send(403, {"message": 'new row violates row-level security policy for table "agent_defs"'})
            elif table == "relay":
                mine_ids = {d["id"] for d in self.tables["devices"] if d["user_id"] == uid}
                if row.get("from_device") not in mine_ids or row.get("to_device") not in mine_ids:
                    return h._send(403, {"message": 'new row violates row-level security policy for table "relay"'})
                self.relay_seq += 1
                row["id"] = self.relay_seq
            rows.append(row)
            return h._send(201, [row] if "representation" in h.headers.get("Prefer", "") else None)
        h._send(405, {"message": "method"})
