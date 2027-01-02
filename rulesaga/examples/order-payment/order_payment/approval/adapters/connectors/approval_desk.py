"""Connector of the approval aggregate: an in-memory stand-in for a human task list.

One class for both directions: the calls to the desk, and the route that takes its decisions.
"""

import hashlib
import hmac
import json
import time
from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, Request, Response

from temposaga.adapters.http.router import read_body, webhook_router
from temposaga.adapters.temporal.inbound import Replies
from temposaga.app.saga.contract import Context, ExecutionResult, Status

WINDOW_SECONDS = 300


class ApprovalDesk:
    """A list of decisions to be taken by people. A pending task is `accepted`."""

    def __init__(self, webhook_secrets: Sequence[str] = ()) -> None:
        """Give two webhook secrets while one replaces the other. Without any, no webhook is taken."""
        self.webhook_secrets = tuple(webhook_secrets)
        self.tasks: dict[str, dict[str, Any] | None] = {}
        self.references: dict[str, str] = {}  # the desk keeps it with the task and sends it back

    async def submit(self, ctx: Context) -> ExecutionResult:
        self.tasks.setdefault(ctx.key, None)
        self.references[ctx.key] = ctx.reference
        return ExecutionResult(Status.PENDING, external_id=ctx.key)

    async def poll(self, ctx: Context) -> ExecutionResult:
        if ctx.key not in self.tasks:
            return ExecutionResult(Status.NOT_FOUND)
        decision = self.tasks[ctx.key]
        if decision is None:
            return ExecutionResult(Status.PENDING, external_id=ctx.key)
        return ExecutionResult(Status.COMPLETED, external_id=ctx.key, output=decision)

    async def cancel(self, ctx: Context) -> ExecutionResult:
        self.tasks.pop(ctx.key, None)
        return ExecutionResult(Status.NO_EFFECT, external_id=ctx.key)

    async def compensate(self, ctx: Context) -> ExecutionResult:
        return ExecutionResult(Status.COMPLETED, external_id=ctx.key)

    def router(self, replies: Replies) -> APIRouter:
        """`POST /webhooks/approval`: `{"event_id", "reference", "decision", "approver"}`.

        Signed as `X-Signature`, the HMAC-SHA256 of `X-Timestamp.body`.
        """
        router = webhook_router()

        @router.post("/webhooks/approval")
        async def approval_webhook(request: Request) -> Response:
            body = await read_body(request)
            if not self._signed(request.headers.get("x-timestamp", ""), request.headers.get("x-signature", ""), body):
                return Response(status_code=401)
            sent = json.loads(body)
            reference = sent.get("reference")
            # the external id is the one `submit` answered with: the key of the request
            external_id = reference.rpartition("~")[0] if reference else None
            decision = {"decision": sent["decision"], "approver": sent["approver"]}
            result = ExecutionResult(Status.COMPLETED, external_id=external_id, output=decision)
            await replies.signal("task.approval.review", reference, sent["event_id"], result)
            return Response(status_code=200)  # only now: the workflow has it

        return router

    def _signed(self, timestamp: str, signature: str, body: bytes) -> bool:
        if not timestamp.isdecimal() or abs(int(time.time()) - int(timestamp)) > WINDOW_SECONDS:
            return False
        signed = timestamp.encode() + b"." + body
        expected = [hmac.new(s.encode(), signed, hashlib.sha256).hexdigest().encode() for s in self.webhook_secrets]
        return any(hmac.compare_digest(one, signature.encode()) for one in expected)

    def decide(self, key: str, decision: str, approver: str) -> None:
        """A person approves or rejects."""
        self.tasks[key] = {"decision": decision, "approver": approver}
