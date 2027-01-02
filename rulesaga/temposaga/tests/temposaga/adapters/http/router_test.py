import asyncio
import hashlib
import hmac
import json
import time
from typing import cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk

from support import CATALOG, CONFIG, Case, key, order
from temposaga.adapters.http.router import create_router
from temposaga.adapters.temporal.inbound import Replies
from temposaga.adapters.temporal.operations import GrewError, Operations, RefusedError
from temposaga.adapters.temporal.runtime import (
    SessionBusyError,
    SessionClosedError,
    SessionNotFoundError,
    Sessions,
)
from temposaga.app.saga.contract import ExecutionResult, Status, make_reference

HOOK, REPLY = "h" * 32, "r" * 32
DESK = "task.approval.review"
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

    async def hold(self, task_type, message_id, _result):
        self.sent.append((task_type, message_id))
        return "held"

    async def send(self, session_id, event):
        if session_id == "closed":
            raise SessionClosedError(session_id)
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
    app.include_router(ApprovalDesk((HOOK,)).router(Replies(cast("Sessions", sessions), REPLY)))
    return TestClient(app), sessions, operations


def webhook(api, body, *, secret=HOOK, age=0, path="approval"):
    raw = json.dumps(body).encode()
    at = int(time.time()) - age
    signature = hmac.new(secret.encode(), f"{at}.".encode() + raw, hashlib.sha256).hexdigest()
    headers = {"X-Timestamp": str(at), "X-Signature": signature}
    return api.post(f"/webhooks/{path}", content=raw, headers=headers)


KEY = key("ord-1", "e1")
REVIEW = key("ord-1", "e1", domain="approval.review")


def reply(instance=REVIEW, reference=None, event="d1"):
    reference = make_reference(REPLY, instance) if reference is None else reference
    return {"event_id": event, "reference": reference, "decision": "approved", "approver": "boss"}


def test_a_decision_reaches_the_session_of_its_reference_once():
    api, sessions, _ = mounted()
    first, again = webhook(api, reply()), webhook(api, reply())
    assert (first.status_code, again.status_code) == (200, 200)
    (session_id, event), (_, repeated) = sessions.sent
    assert (session_id, event["instance"], event["status"]) == ("ord-1", REVIEW, "completed")
    assert event["id"] == repeated["id"]  # processed once


def test_unsigned_replayed_or_forged_messages_are_rejected():
    api, sessions, _ = mounted()
    assert api.post("/webhooks/approval", json=reply()).status_code == 401
    assert webhook(api, reply(), secret="x" * 32).status_code == 401
    assert webhook(api, reply(), age=301).status_code == 401
    assert webhook(api, reply(reference=make_reference("x" * 32, REVIEW))).status_code == 401
    other = make_reference(REPLY, REVIEW).replace("ord-1.", "ord-2.")
    assert webhook(api, reply(reference=other)).status_code == 401
    assert webhook(api, reply(), path="nobody").status_code == 404
    assert sessions.sent == []


def test_a_reference_of_another_task_type_is_ignored():
    api, sessions, _ = mounted()
    assert webhook(api, reply(instance=KEY)).status_code == 200
    assert sessions.sent == []


def test_replies_work_without_any_web_framework():
    sessions = FakeSessions()
    replies = Replies(cast("Sessions", sessions), REPLY)
    result = ExecutionResult(Status.COMPLETED, external_id="a1")
    asyncio.run(replies.signal(DESK, make_reference(REPLY, REVIEW), "d1", result))
    asyncio.run(replies.signal(DESK, None, "d2", result))
    (session_id, event), held = sessions.sent
    assert (session_id, event["instance"], held) == ("ord-1", REVIEW, (DESK, "d2"))


def test_a_message_without_reference_is_held():
    api, sessions, _ = mounted()
    assert webhook(api, reply(reference="")).status_code == 200
    assert sessions.sent == [(DESK, "d1")]


def test_a_closed_session_and_an_unreadable_message_are_not_acknowledged():
    api, sessions, _ = mounted()
    closed = make_reference(REPLY, key("closed", "e1", domain="approval.review"))
    assert webhook(api, reply(reference=closed)).status_code == 409
    assert webhook(api, {"nope": 1}).status_code == 503
    assert sessions.sent == []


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


def test_short_reply_secrets_are_refused():
    try:
        Replies(cast("Sessions", None), "x")
    except ValueError:
        return
    msg = "accepted a short secret"
    raise AssertionError(msg)


def test_webhook_stops_reading_at_the_limit_and_takes_any_timestamp_as_a_number():
    api, sessions, _ = mounted()
    assert api.post("/webhooks/approval", content=b"x" * 1_000_001).status_code == 413
    huge = {"X-Timestamp": "9" * 400, "X-Signature": "0"}
    assert api.post("/webhooks/approval", content=b"{}", headers=huge).status_code == 401
    assert sessions.sent == []


def test_busy_session_tells_the_source_to_send_again():
    api, _, _ = mounted()
    answer = api.post("/ops/sessions/busy/inputs", json={"name": "input.order.details", "value": order()})
    assert (answer.status_code, answer.headers["Retry-After"]) == (429, "5")
