"""Authenticated HTTP API and signed webhook for sessions."""

import hashlib
import hmac
import json
import logging
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Annotated, Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ValidationError

from stateful_rules.adapters.temporal.activities import reply_token
from stateful_rules.adapters.temporal.runtime import SessionClosedError, SessionNotFoundError, Sessions
from stateful_rules.app.evaluation import monitor
from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.facts.naming import InvalidFactError

LOG = logging.getLogger(__name__)
MAX_BODY_BYTES = 1_000_000
SIGNATURE_WINDOW_SECONDS = 300
MIN_SECRET_LENGTH = 32


@dataclass(frozen=True)
class Secrets:
    """From the deployment's secret store. `reply` must equal the one given to the activities."""

    tokens: Mapping[str, Any]
    webhook: str
    reply: str


@dataclass(frozen=True)
class Principal:
    """Caller identified by a bearer token. Roles: `events`, `operator`, `read`."""

    actor: str
    roles: frozenset[str]


class InputBody(BaseModel):
    """A new value of an input fact."""

    name: str
    value: Any
    event_id: str | None = None
    sequence: int | None = None


class OperatorBody(BaseModel):
    """A human decision about a session."""

    kind: Literal["approve", "settle", "resolve", "reopen"]
    instance: str = ""
    evidence: str = ""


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


def sign(secret: str, timestamp: int, body: bytes) -> str:
    """Webhook signature: HMAC-SHA256 of `timestamp.body`."""
    return hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()


async def _deliver(send: Callable[[], Awaitable[str]]) -> dict[str, str]:
    try:
        return {"event_id": await send()}
    except SessionClosedError as error:
        LOG.warning("event rejected, session closed or unknown: %s", error)
        raise HTTPException(409, "session is closed or unknown") from error
    except InvalidFactError as error:
        raise HTTPException(422, str(error)) from error
    except Exception as error:
        # no traceback: it could carry fact values
        LOG.error("event delivery failed: %s", type(error).__name__)  # noqa: TRY400
        raise HTTPException(503, "not delivered, retry with the same event_id") from error


class _Api:
    def __init__(self, sessions: Sessions, catalog: Catalog, secrets: Secrets, clock: Callable[[], float]) -> None:
        self.sessions = sessions
        self.catalog = catalog
        self.secrets = secrets
        self.clock = clock

    def require(self, role: str) -> Callable[..., Principal]:
        def check(authorization: Annotated[str, Header()] = "") -> Principal:
            given = authorization.removeprefix("Bearer ").encode()
            for token, principal in self.secrets.tokens.items():
                if hmac.compare_digest(token.encode(), given):
                    if role in principal.roles:
                        return principal
                    raise HTTPException(403, "role not allowed")
            raise HTTPException(401, "unknown token")

        return check

    async def state_of(self, session_id: str) -> dict[str, Any]:
        try:
            return await self.sessions.state(session_id)
        except SessionNotFoundError as error:
            raise HTTPException(404, "session not found") from error
        except InvalidFactError as error:
            raise HTTPException(422, str(error)) from error

    async def inputs(self, session_id: str, body: InputBody) -> dict[str, str]:
        try:
            self.catalog.validate_input(body.name, body.value)
        except InvalidFactError as error:
            raise HTTPException(422, str(error)) from error
        send = self.sessions.send_input
        event_id, sequence = body.event_id, body.sequence
        return await _deliver(lambda: send(session_id, body.name, body.value, event_id=event_id, sequence=sequence))

    def verify_reply(self, raw: bytes, timestamp: int, signature: str) -> ReplyBody:
        if len(raw) > MAX_BODY_BYTES:
            raise HTTPException(413, "body too large")
        expected = sign(self.secrets.webhook, timestamp, raw)
        expired = abs(self.clock() - timestamp) > SIGNATURE_WINDOW_SECONDS
        if expired or not hmac.compare_digest(expected.encode(), signature.encode()):
            raise HTTPException(401, "invalid or expired signature")
        try:
            body = ReplyBody.model_validate(json.loads(raw))
        except (ValueError, ValidationError) as error:
            raise HTTPException(422, "invalid body") from error
        instance = body.instance.removesuffix(".undo")
        owns = instance.startswith(f"{body.session_id}.")
        token = reply_token(self.secrets.reply, instance)
        if not owns or not hmac.compare_digest(token.encode(), body.token.encode()):
            raise HTTPException(401, "invalid reply token")
        return body

    async def replies(
        self,
        request: Request,
        x_timestamp: Annotated[int, Header()],
        x_signature: Annotated[str, Header()],
    ) -> dict[str, str]:
        raw = await request.body()
        body = self.verify_reply(raw, x_timestamp, x_signature)
        event = body.model_dump(exclude={"session_id", "token"})
        # the same body delivered twice has the same id and is processed once
        event |= {"id": hashlib.sha256(raw).hexdigest()[:32], "kind": "outcome", "op": "reply"}
        return await _deliver(lambda: self.sessions.send(body.session_id, event))

    async def show(self, session_id: str) -> dict[str, Any]:
        state = await self.state_of(session_id)
        summary = monitor.summary(state, self.catalog, int(self.clock()))
        return {"summary": summary, "facts": monitor.facts_of(state, self.catalog)}

    async def explain(self, session_id: str, instance_id: str) -> dict[str, Any]:
        found = monitor.explain(await self.state_of(session_id), self.catalog, instance_id)
        if not found:
            raise HTTPException(404, "task not found")
        return found

    async def stuck(self) -> list[dict[str, Any]]:
        return [s for s in await self.sessions.summaries(self.catalog, int(self.clock())) if s["stuck"]]

    async def metrics(self) -> str:
        return monitor.metrics(await self.sessions.summaries(self.catalog, int(self.clock())))


def create_app(
    sessions: Sessions, catalog: Catalog, secrets: Secrets, *, clock: Callable[[], float] = time.time
) -> FastAPI:
    """Build the API."""
    if any(len(value) < MIN_SECRET_LENGTH for value in (secrets.webhook, secrets.reply, *secrets.tokens)):
        msg = f"secrets and tokens need at least {MIN_SECRET_LENGTH} characters"
        raise ValueError(msg)
    api = _Api(sessions, catalog, secrets, clock)
    app = FastAPI(title="stateful-rules")
    events = [Depends(api.require("events"))]
    read = [Depends(api.require("read"))]

    @app.post("/sessions/{session_id}/operator")
    async def operator(
        session_id: str, body: OperatorBody, who: Annotated[Principal, Depends(api.require("operator"))]
    ) -> dict[str, str]:
        event = {**body.model_dump(), "actor": who.actor}
        return await _deliver(lambda: sessions.send(session_id, event))

    app.post("/sessions/{session_id}/inputs", dependencies=events)(api.inputs)
    app.post("/webhooks/replies")(api.replies)
    app.get("/sessions/{session_id}", dependencies=read)(api.show)
    app.get("/sessions/{session_id}/tasks/{instance_id}", dependencies=read)(api.explain)
    app.get("/stuck", dependencies=read)(api.stuck)
    app.get("/metrics", dependencies=read, response_class=PlainTextResponse)(api.metrics)
    return app
