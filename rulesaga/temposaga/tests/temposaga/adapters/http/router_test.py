import json
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from support import CATALOG, CONFIG, Case, key, order
from temposaga.adapters.http.router import create_router, create_webhook_router, sign
from temposaga.adapters.temporal.activities import reply_token
from temposaga.adapters.temporal.operations import GrewError, Operations, RefusedError
from temposaga.adapters.temporal.runtime import (
    SessionBusyError,
    SessionClosedError,
    SessionNotFoundError,
    Sessions,
)

HOOK, REPLY = "h" * 32, "r" * 32
NOW = 1_000_000


class FakeSessions:
    def __init__(self):
        case = Case()
        case.input(order())
        self.case, self.sent = case, []

    async def send_input(self, session_id, name, value, *, event_id=None, **_more):
        if session_id == "busy":
            raise SessionBusyError(session_id)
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

    async def build_id_of(self, _session_id):
        return None  # unversioned, so inputs are checked against this catalog

    async def state(self, session_id):
        if session_id != "ord-1":
            raise SessionNotFoundError(session_id)
        return self.case.state


def mounted(actor: str = "ops"):
    """An application that mounts both routers, as a host application does."""
    sessions = FakeSessions()
    operations = Operations(cast("object", None), CATALOG, CONFIG, inputs=(), clock=lambda: NOW)  # ty: ignore[invalid-argument-type]
    operations.sessions = cast("Sessions", sessions)

    async def who() -> str:
        return actor

    app = FastAPI()
    app.include_router(create_router(operations, who), prefix="/ops")
    hooks = create_webhook_router(
        cast("Sessions", sessions), webhook_secret=HOOK, reply_secret=REPLY, clock=lambda: NOW
    )
    app.include_router(hooks)
    return TestClient(app), sessions, operations


def webhook(api, body, *, secret=HOOK, at=NOW):
    raw = json.dumps(body).encode()
    headers = {"X-Timestamp": str(at), "X-Signature": sign(secret, at, raw)}
    return api.post("/webhooks/replies", content=raw, headers=headers)


KEY = key("ord-1", "e1")


def reply(instance=KEY, token=None):
    token = token or reply_token(REPLY, instance)
    return {"session_id": "ord-1", "instance": instance, "token": token, "status": "completed", "external_id": "p1"}


def test_unsigned_or_replayed_webhook_is_rejected():
    api, sessions, _ = mounted()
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


def test_action_without_an_actor_is_refused():
    api, sessions, _ = mounted(actor="")
    body = {"name": "input.order.details", "value": order()}
    assert api.post("/ops/sessions/o/inputs", json=body).status_code == 403
    assert api.post("/ops/sessions/o/actions", json={"kind": "pause"}).status_code == 403
    assert api.post("/ops/stops", json={"task": "task.payment.charge"}).status_code == 403
    assert api.post("/ops/bulk", json={"kind": "pause", "confirm_count": 1}).status_code == 403
    assert sessions.sent == []


def test_library_errors_become_answers_in_any_application():
    api, sessions, _ = mounted()
    body = {"name": "input.order.details", "value": order()}
    assert api.post("/ops/sessions/o/inputs", json=body).status_code == 200
    assert api.post("/ops/sessions/closed/inputs", json=body).status_code == 409
    assert api.post("/ops/sessions/down/inputs", json=body).status_code == 503
    assert api.post("/ops/sessions/o/inputs", json={**body, "value": {}}).status_code == 422
    assert api.post("/ops/sessions/o/actions", json={"kind": "destroy"}).status_code == 409
    done = api.post("/ops/sessions/o/actions", json={"kind": "reopen"})
    assert done.status_code == 200
    assert sessions.sent[-1][1]["actor"] == "ops"
    assert api.get("/ops/sessions/nope/tasks/x").status_code == 404
    assert api.get(f"/ops/sessions/ord-1/tasks/{KEY}").json()["rule"] == "payment.charge_cleared_order"
    assert api.get("/ops/sessions/ord-1/tasks/none").status_code == 404


def test_bulk_approve_and_a_grown_match_are_refused():
    api, _, operations = mounted()
    assert api.post("/ops/bulk", json={"kind": "approve", "confirm_count": 1}).status_code == 409

    async def grown(**_given):
        raise GrewError(30, 2)

    operations.bulk = grown
    refused = api.post("/ops/bulk", json={"kind": "pause", "confirm_count": 2})
    assert refused.status_code == 409
    assert "30 sessions match" in refused.json()["detail"]
    assert issubclass(GrewError, RefusedError)


def test_short_webhook_secrets_are_refused():
    try:
        create_webhook_router(cast("Sessions", None), webhook_secret="x", reply_secret=REPLY)
    except ValueError:
        return
    msg = "accepted a short secret"
    raise AssertionError(msg)


def test_webhook_stops_reading_at_the_limit_and_takes_any_timestamp_as_a_number():
    api, sessions, _ = mounted()
    headers = {"X-Timestamp": str(NOW), "X-Signature": "0"}
    assert api.post("/webhooks/replies", content=b"x" * 1_000_001, headers=headers).status_code == 413
    huge = {"X-Timestamp": "9" * 400, "X-Signature": "0"}
    assert api.post("/webhooks/replies", content=b"{}", headers=huge).status_code == 401
    assert sessions.sent == []


def test_busy_session_tells_the_source_to_send_again():
    api, _, _ = mounted()
    answer = api.post("/ops/sessions/busy/inputs", json={"name": "input.order.details", "value": order()})
    assert (answer.status_code, answer.headers["Retry-After"]) == (429, "5")
