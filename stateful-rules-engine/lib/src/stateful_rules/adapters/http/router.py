"""HTTP bridge to the operations API, to mount inside your own application.

`create_router` does no authentication: protect it with your own and give `actor`, a FastAPI dependency
that returns who is asking. It runs for every route, so it can also refuse reads. `create_webhook_router`
takes replies of external parties and verifies their signature itself.
"""

import hashlib
import hmac
import json
import logging
import time
from collections.abc import Callable, Coroutine
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import PlainTextResponse
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field, ValidationError

from stateful_rules.adapters.temporal.activities import reply_token
from stateful_rules.adapters.temporal.operations import OPS, ActorRequiredError, Operations, RefusedError
from stateful_rules.adapters.temporal.runtime import (
    SessionBusyError,
    SessionClosedError,
    SessionNotFoundError,
    Sessions,
)
from stateful_rules.app.facts.naming import InvalidFactError

LOG = logging.getLogger(__name__)
MAX_BODY_BYTES = 1_000_000
SIGNATURE_WINDOW_SECONDS = 300
MIN_SECRET_LENGTH = 32
_STATUS = ((ActorRequiredError, 403), (RefusedError, 409), (InvalidFactError, 422))


class _Route(APIRoute):
    """Turns library errors into answers, in whatever application the router is mounted."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handle = super().get_route_handler()

        async def answer(request: Request) -> Response:
            try:
                return await handle(request)
            except HTTPException:
                raise
            except SessionNotFoundError as error:
                raise HTTPException(404, "session not found") from error
            except SessionBusyError as error:
                raise HTTPException(429, "session is busy, send it again later", {"Retry-After": "5"}) from error
            except SessionClosedError as error:
                LOG.warning("event rejected, session closed or unknown: %s", error)
                raise HTTPException(409, "session is closed or unknown") from error
            except Exception as error:
                for kind, status in _STATUS:
                    if isinstance(error, kind):
                        raise HTTPException(status, str(error)) from error
                if type(error).__name__ == "RequestValidationError":
                    raise
                # no traceback: it could carry fact values
                LOG.error("request failed: %s", type(error).__name__)  # noqa: TRY400
                raise HTTPException(503, "not done, try again; give the same event_id for an input") from error

        return answer


class InputBody(BaseModel):
    """A new value of an input fact."""

    name: str
    value: Any
    event_id: str | None = None
    sequence: int | None = None
    tags: dict[str, str] = Field(default_factory=dict)


class ActionBody(BaseModel):
    """An operator action on one session."""

    kind: str
    instance: str = ""
    evidence: str = ""
    text: str = ""
    tags: dict[str, str] | list[str] | None = None


class PreviewBody(BaseModel):
    kind: str
    instance: str = ""


class FilterBody(BaseModel):
    labels: list[str] = Field(default_factory=list)
    goal: str | None = None


class BulkBody(FilterBody):
    kind: str
    confirm_count: int
    text: str = ""
    tags: dict[str, str] | None = None


class StopBody(BaseModel):
    task: str
    ops: list[str] = Field(default_factory=lambda: list(OPS))
    reason: str = ""


class LiftBody(BaseModel):
    task: str
    rate: int
    ops: list[str] = Field(default_factory=lambda: list(OPS))


class ReindexBody(BaseModel):
    rate: int


class ReplyBody(BaseModel):
    """Asynchronous answer of an external party."""

    session_id: str
    instance: str
    token: str
    outcome: Literal["accepted", "applied", "not_applied", "refused"]
    ref: str | None = None
    data: dict[str, Any] | None = None
    final: bool = False
    detail: str | None = None


Labels = Annotated[list[str], Query(alias="label")]


def _reads(router: APIRouter, operations: Operations) -> None:
    @router.get("/sessions")
    async def search(
        labels: Labels = [],  # noqa: B006 - FastAPI copies it
        goal: str | None = None,
        limit: int = 50,
        cursor: str | None = None,
        *,
        running: bool = True,
    ) -> dict[str, Any]:
        return await operations.search(labels, goal, running=running, limit=limit, cursor=cursor)

    @router.get("/counts")
    async def count(labels: Labels = [], goal: str | None = None, *, running: bool = True) -> dict[str, int]:  # noqa: B006
        return {"count": await operations.count(labels, goal, running=running)}

    @router.get("/sessions/{session_id}")
    async def state(session_id: str) -> dict[str, Any]:
        return await operations.state(session_id)

    @router.get("/sessions/{session_id}/history")
    async def history(session_id: str, limit: int = 200, cursor: int = 0) -> dict[str, Any]:
        return await operations.history(session_id, limit=limit, cursor=cursor)

    @router.get("/sessions/{session_id}/export")
    async def export(session_id: str) -> dict[str, Any]:
        return await operations.export(session_id)

    @router.get("/sessions/{session_id}/tasks/{instance_id}")
    async def explain(session_id: str, instance_id: str) -> dict[str, Any]:
        if found := await operations.explain(session_id, instance_id):
            return found
        raise HTTPException(404, "task not found")


def _reports(router: APIRouter, operations: Operations) -> None:
    @router.get("/stops")
    async def stops() -> dict[str, Any]:
        return await operations.stops()

    @router.get("/health/providers")
    async def providers() -> dict[str, Any]:
        return await operations.providers()

    @router.get("/health/system")
    async def system() -> dict[str, Any]:
        return await operations.system()

    @router.get("/impact")
    async def impact(labels: Labels = [], goal: str | None = None) -> dict[str, Any]:  # noqa: B006
        return await operations.impact(labels, goal)

    @router.get("/rejected")
    async def rejected(limit: int = 100) -> list[dict[str, Any]]:
        return await operations.rejected(limit=limit)

    @router.get("/stuck")
    async def stuck() -> list[dict[str, Any]]:
        return await operations.stuck()

    @router.get("/metrics", response_class=PlainTextResponse)
    async def metrics() -> str:
        return await operations.metrics()


def _changes(router: APIRouter, operations: Operations, actor: Callable[..., Any]) -> None:
    Who = Annotated[str, Depends(actor)]  # noqa: N806

    @router.post("/sessions/{session_id}/inputs")
    async def inputs(session_id: str, body: InputBody, who: Who) -> dict[str, str]:
        if not who:
            msg = "every change needs an actor"
            raise ActorRequiredError(msg)
        sent = await operations.send_input(session_id, **body.model_dump())
        return {"event_id": sent}

    @router.post("/sessions/{session_id}/actions")
    async def act(session_id: str, body: ActionBody, who: Who) -> dict[str, str]:
        return {"event_id": await operations.act(session_id, actor=who, **body.model_dump())}

    @router.post("/sessions/{session_id}/preview")
    async def preview(session_id: str, body: PreviewBody) -> dict[str, Any]:
        return await operations.preview(session_id, body.kind, instance=body.instance)

    @router.post("/bulk/preview")
    async def bulk_preview(body: FilterBody) -> dict[str, Any]:
        return await operations.bulk_preview(body.labels, body.goal)

    @router.post("/bulk")
    async def bulk(body: BulkBody, who: Who) -> dict[str, Any]:
        return await operations.bulk(actor=who, **body.model_dump())


def _crisis(router: APIRouter, operations: Operations, actor: Callable[..., Any]) -> None:
    Who = Annotated[str, Depends(actor)]  # noqa: N806

    @router.post("/stops")
    async def stop(body: StopBody, who: Who) -> dict[str, Any]:
        return await operations.stop(body.task, actor=who, ops=body.ops, reason=body.reason)

    @router.post("/stops/lift")
    async def lift(body: LiftBody, who: Who) -> dict[str, Any]:
        return await operations.lift(body.task, actor=who, rate=body.rate, ops=body.ops)

    @router.get("/reindex/preview")
    async def reindex_preview() -> dict[str, Any]:
        return await operations.reindex_preview()

    @router.post("/reindex")
    async def reindex(body: ReindexBody, who: Who) -> dict[str, Any]:
        return await operations.reindex(actor=who, rate=body.rate)


def create_router(operations: Operations, actor: Callable[..., Any]) -> APIRouter:
    """Routes of the operations API. Include it under your own authentication and TLS."""
    router = APIRouter(route_class=_Route, dependencies=[Depends(actor)])
    _reads(router, operations)
    _reports(router, operations)
    _changes(router, operations, actor)
    _crisis(router, operations, actor)
    return router


def sign(secret: str, timestamp: int, body: bytes) -> str:
    """Webhook signature: HMAC-SHA256 of `timestamp.body`."""
    return hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()


async def _body(request: Request) -> bytes:
    """The request body, read no further than the limit: nothing is checked yet."""
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > MAX_BODY_BYTES:
            raise HTTPException(413, "body too large")
    return bytes(raw)


def create_webhook_router(
    sessions: Sessions, *, webhook_secret: str, reply_secret: str, clock: Callable[[], float] = time.time
) -> APIRouter:
    """`POST /webhooks/replies` for external parties. `reply_secret` must equal the one of the activities."""
    if min(len(webhook_secret), len(reply_secret)) < MIN_SECRET_LENGTH:
        msg = f"secrets need at least {MIN_SECRET_LENGTH} characters"
        raise ValueError(msg)
    router = APIRouter(route_class=_Route)

    def verify(raw: bytes, timestamp: int, signature: str) -> ReplyBody:
        expected = sign(webhook_secret, timestamp, raw)
        expired = abs(int(clock()) - timestamp) > SIGNATURE_WINDOW_SECONDS  # whole numbers: any size
        if expired or not hmac.compare_digest(expected.encode(), signature.encode()):
            raise HTTPException(401, "invalid or expired signature")
        try:
            body = ReplyBody.model_validate(json.loads(raw))
        except (ValueError, ValidationError) as error:
            raise HTTPException(422, "invalid body") from error
        instance = body.instance.removesuffix(".undo")
        owns = instance.startswith(f"{body.session_id}.")
        token = reply_token(reply_secret, instance)
        if not owns or not hmac.compare_digest(token.encode(), body.token.encode()):
            raise HTTPException(401, "invalid reply token")
        return body

    @router.post("/webhooks/replies")
    async def replies(
        request: Request, x_timestamp: Annotated[int, Header()], x_signature: Annotated[str, Header()]
    ) -> dict[str, str]:
        raw = await _body(request)
        body = verify(raw, x_timestamp, x_signature)
        event = body.model_dump(exclude={"session_id", "token"})
        # the same body delivered twice has the same id and is processed once
        event |= {"id": hashlib.sha256(raw).hexdigest()[:32], "kind": "outcome", "op": "reply"}
        return {"event_id": await sessions.send(body.session_id, event)}

    return router
