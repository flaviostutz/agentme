"""Connector contract: the only code a project writes to reach an external party."""

from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol, runtime_checkable


class Result(StrEnum):
    """Normalised answer of an external party."""

    ACCEPTED = "accepted"
    APPLIED = "applied"
    NOT_APPLIED = "not_applied"
    NOT_FOUND = "not_found"
    REFUSED = "refused"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class Outcome:
    """What a connector call learned. `final` marks a committed, irreversible effect.

    `detail` is the party's own code or message, kept as evidence for operators: no personal data.
    """

    result: Result
    ref: str | None = None
    data: dict[str, Any] | None = None
    final: bool = False
    detail: str | None = None


@dataclass(frozen=True)
class Effect:
    """One line of a party's own list: the request with this idempotency key as it stands now.

    `result` is `applied` when the effect stands, `accepted` while it is pending and `not_applied`
    when it failed or was cancelled. `undone` marks an effect that was refunded or reversed; its
    result is `not_applied`.
    """

    key: str
    result: Result
    ref: str | None = None
    data: dict[str, Any] | None = None
    undone: bool = False
    detail: str | None = None


@dataclass(frozen=True)
class Context:
    """Everything a connector call may use. `key` is the idempotency key."""

    session_id: str
    instance_id: str
    key: str
    params: dict[str, Any] = field(default_factory=dict)
    ref: str | None = None
    reply_token: str = ""


@runtime_checkable
class Lister(Protocol):
    """Optional extra of a connector whose party can list its effects."""

    async def list_effects(self, since: int) -> list[Effect]:
        """Every effect requested since this time (Unix seconds), complete and without duplicates removed."""
        ...


class Connector(Protocol):
    """Stateless adapter to one external party, one per task type.

    An exception means the outcome is unknown. Its type and message are stored with the session and
    shown in a `call_failed` issue, so messages must carry no secrets or personal data.
    """

    async def request(self, ctx: Context) -> Outcome:
        """Ask for the effect."""
        ...

    async def status(self, ctx: Context) -> Outcome:
        """Report what happened to the request identified by ctx.key."""
        ...

    async def cancel(self, ctx: Context) -> Outcome:
        """Stop a request and report its fate: not_applied when stopped, applied when too late."""
        ...

    async def compensate(self, ctx: Context) -> Outcome:
        """Undo an effect that happened."""
        ...
