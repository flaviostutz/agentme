"""Connector contract: the only code a project writes to reach an external party."""

from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any, Protocol, runtime_checkable

MAX_NOTES = 20  # per call
NOTE_CHARS = 200


class Status(StrEnum):
    """State of one request at an external party, per agentme-edr-134."""

    PENDING = "pending"
    COMPLETED = "completed"
    PARTIAL = "partial"  # part of the effect happened and no more will
    REFUSED = "refused"
    NO_EFFECT = "no_effect"
    NOT_FOUND = "not_found"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class ExecutionResult:
    """What a connector call learned. `final` marks a committed, irreversible effect.

    `detail` is the party's own code or message, kept as evidence for operators: no personal data.
    """

    status: Status
    external_id: str | None = None
    output: dict[str, Any] | None = None
    final: bool = False
    detail: str | None = None


@dataclass(frozen=True)
class Effect:
    """One line of a party's own list: the request with this idempotency key as it stands now.

    `status` is `completed` or `partial` when the effect stands, `pending` while it is not finished and
    `no_effect` when it failed or was cancelled. `undone` marks an effect that was refunded or reversed;
    its status is `no_effect`.
    """

    key: str
    status: Status
    external_id: str | None = None
    output: dict[str, Any] | None = None
    undone: bool = False
    detail: str | None = None


@dataclass(frozen=True)
class Context:
    """Everything a connector call may use. `key` is the idempotency key."""

    session_id: str
    instance_id: str
    key: str
    params: dict[str, Any] = field(default_factory=dict)
    external_id: str | None = None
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

    The interface of agentme-edr-134. Only `submit` is always needed. The task type declares which of
    these it also has, each `async def <name>(self, ctx: Context) -> ExecutionResult`:

    - `poll`: report what happened to the request identified by ctx.key.
    - `cancel`: stop a pending request and report its fate: no_effect when stopped, completed or partial
      when too late. A cancel the party rejects reports the current state, never refused.
    - `compensate`: undo an effect that happened, under its own key.

    Without `poll`, a request with an unknown outcome is submitted again with the same key.

    An exception means the outcome is unknown. Its type and message are stored with the session and
    shown in a `call_failed` issue, so messages must carry no secrets or personal data.
    """

    async def submit(self, ctx: Context) -> ExecutionResult:
        """Ask for the effect or the answer."""
        ...
