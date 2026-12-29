import json
from typing import cast

from fastapi.testclient import TestClient

from stateful_rules.adapters.http.api import Principal, Secrets, create_app, sign
from stateful_rules.adapters.temporal.activities import reply_token
from stateful_rules.adapters.temporal.runtime import SessionClosedError, SessionNotFoundError, Sessions
from support import CATALOG, Case, key, order

HOOK, REPLY = "h" * 32, "r" * 32
ALL, READ = "a" * 32, "b" * 32
NOW = 1_000_000


class FakeSessions:
    def __init__(self):
        case = Case()
        case.input(order())
        self.case, self.sent = case, []

    async def send_input(self, session_id, name, value, *, event_id=None, sequence=None):
        if session_id == "closed":
            raise SessionClosedError(session_id)
        if session_id == "down":
            msg = "unreachable"
            raise OSError(msg)
        self.sent.append((session_id, name, value))
        return event_id or "generated"

    async def send(self, session_id, event):
        self.sent.append((session_id, event))
        return event.get("id", "generated")

    async def state(self, session_id):
        if session_id != "ord-1":
            raise SessionNotFoundError(session_id)
        return self.case.state

    async def summaries(self, catalog, now):
        return [{"session_id": "ord-1", "goal": None, "rules_version": 1, "pending": [], "lifecycle": 0,
                 "issues": 1, "stuck": ["x"], "eval_failed": False, "frozen": False}]  # fmt: skip


def client():
    sessions = FakeSessions()
    tokens = {
        ALL: Principal("ops", frozenset({"events", "operator", "read"})),
        READ: Principal("ro", frozenset({"read"})),
    }
    app = create_app(cast("Sessions", sessions), CATALOG, Secrets(tokens, HOOK, REPLY), clock=lambda: NOW)
    return TestClient(app), sessions


def bearer(token=ALL):
    return {"Authorization": f"Bearer {token}"}


def webhook(api, body, *, secret=HOOK, at=NOW):
    raw = json.dumps(body).encode()
    headers = {"X-Timestamp": str(at), "X-Signature": sign(secret, at, raw)}
    return api.post("/webhooks/replies", content=raw, headers=headers)


KEY = key("ord-1", "e1")


def reply(instance=KEY, token=None):
    token = token or reply_token(REPLY, instance)
    return {"session_id": "ord-1", "instance": instance, "token": token, "outcome": "applied", "ref": "p1"}


def test_unsigned_or_replayed_webhook_is_rejected():
    api, sessions = client()
    assert api.post("/webhooks/replies", json=reply()).status_code == 422
    assert webhook(api, reply(), secret="x" * 32).status_code == 401
    assert webhook(api, reply(), at=NOW - 301).status_code == 401
    assert webhook(api, reply(token="0" * 64)).status_code == 401
    assert webhook(api, reply(instance="other.e1.payment.o1.1")).status_code == 401
    assert webhook(api, {"nope": 1}).status_code == 422
    assert sessions.sent == []
    first, again = webhook(api, reply()), webhook(api, reply())
    assert first.status_code == 200
    assert first.json() == again.json()  # same event id, processed once


def test_api_requires_token_and_role():
    api, sessions = client()
    body = {"name": "input.order", "value": order()}
    assert api.post("/sessions/o/inputs", json=body).status_code == 401
    assert api.post("/sessions/o/inputs", json=body, headers=bearer(READ)).status_code == 403
    assert api.post("/sessions/o/inputs", json=body, headers=bearer()).status_code == 200
    assert api.post("/sessions/closed/inputs", json=body, headers=bearer()).status_code == 409
    assert api.post("/sessions/down/inputs", json=body, headers=bearer()).status_code == 503
    assert api.post("/sessions/o/inputs", json={**body, "value": {}}, headers=bearer()).status_code == 422
    done = api.post("/sessions/o/operator", json={"kind": "reopen"}, headers=bearer())
    assert done.status_code == 200
    assert sessions.sent[-1][1]["actor"] == "ops"


def test_api_reads_sessions():
    api, _ = client()
    shown = api.get("/sessions/ord-1", headers=bearer(READ)).json()
    assert shown["summary"]["pending"] == ["task.payment"]
    assert shown["facts"]["task"]["payment"]
    assert api.get("/sessions/nope", headers=bearer()).status_code == 404
    task = api.get(f"/sessions/ord-1/tasks/{KEY}", headers=bearer())
    assert task.json()["rule"] == "payment.charge_cleared_order"
    assert api.get("/sessions/ord-1/tasks/none", headers=bearer()).status_code == 404
    assert api.get("/stuck", headers=bearer()).json()[0]["session_id"] == "ord-1"
    assert "sr_sessions_stuck 1" in api.get("/metrics", headers=bearer()).text
