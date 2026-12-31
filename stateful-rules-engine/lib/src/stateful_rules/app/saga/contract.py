"""Connector contract: the only code a project writes to reach an external party."""

from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol, runtime_checkable

MAX_NOTES = 20  # per call
NOTE_CHARS = 200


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
    notes: list[str] = field(default_factory=list, compare=False)
    heartbeat: Callable[[], None] | None = field(default=None, compare=False)

    def note(self, text: str) -> None:
        """Add a line to the log of this call, kept in the history. No personal data and no secrets."""
        if len(self.notes) < MAX_NOTES:
            self.notes.append(str(text)[:NOTE_CHARS])
        if self.heartbeat:
            self.heartbeat()


@runtime_checkable
class Lister(Protocol):
    """Optional extra of a connector whose party can list its effects."""

    async def list_effects(self, since: int) -> list[Effect]:
        """Every effect requested since this time (Unix seconds), complete and without duplicates removed."""
        ...


class Connector(Protocol):
    """Stateless adapter to one external party, one per task type.

    Only `invoke` is always needed. The task type declares which of these it also has, each
    `async def <name>(self, ctx: Context) -> Outcome`:

    - `status`: report what happened to the call identified by ctx.key.
    - `cancel`: stop a pending call and report its fate: not_applied when stopped, applied when too late.
    - `compensate`: undo an effect that happened.

    Without `status`, a call with an unknown outcome is invoked again with the same key.

    An exception means the outcome is unknown. Its type and message are stored with the session and
    shown in a `call_failed` issue, so messages must carry no secrets or personal data.
    """

    async def invoke(self, ctx: Context) -> Outcome:
        """Ask for the effect or the answer."""
        ...
