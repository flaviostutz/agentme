"""From what an external party answered to the session that asked.

A connector receives its party's messages itself: it verifies and reads them, then gives `Replies` the
reference it had sent along. It needs no web framework: an HTTP route, a queue consumer or a function
can all use it.
"""

import hashlib
import logging

from temposaga.adapters.temporal.runtime import Sessions
from temposaga.app.saga.contract import ExecutionResult, Status, read_reference

LOG = logging.getLogger(__name__)
MIN_SECRET_LENGTH = 32
_ID_PARTS = 6  # session, first event, aggregate, name, item, generation with fingerprint
# what a party can say about a request; only the engine can find a request missing or in doubt
_REPORTABLE = (Status.PENDING, Status.COMPLETED, Status.PARTIAL, Status.NO_EFFECT, Status.REFUSED)


class InvalidReferenceError(Exception):
    """A message carries a reference that was not made with this secret, or was changed."""


def _task_of(instance: str) -> str:
    parts = instance.split(".")
    return f"task.{parts[2]}.{parts[3]}" if len(parts) == _ID_PARTS else ""


class Replies:
    """Takes the answers of external parties to the sessions that asked for them."""

    def __init__(self, sessions: Sessions, reply_secret: str) -> None:
        """`reply_secret` is the one of the activities, which signed the references."""
        if len(reply_secret) < MIN_SECRET_LENGTH:
            msg = f"secrets need at least {MIN_SECRET_LENGTH} characters"
            raise ValueError(msg)
        self.sessions = sessions
        self._secret = reply_secret

    async def signal(
        self,
        task_type: str,
        reference: str | None,
        event_id: str,
        result: ExecutionResult,
        *,
        undo: bool = False,
    ) -> None:
        """Signal the workflow of the reference with what the party said.

        `reference` is what the party sent back; without one the message is held for an operator. `event_id`
        is the party's id of the message, so that a redelivery counts once. Set `undo` when the party undid
        a request on its own, such as a refund made in its dashboard, and `reference` is that of the request.

        Returns once the message was taken: answer the party with success only then. A reference of another
        task type is ignored. Raises InvalidReferenceError, and what `Sessions.send` raises.
        """
        if not reference:
            LOG.warning("message for %s held: it matches no request", task_type)
            await self.sessions.hold(task_type, event_id, result)
            return
        key = read_reference(self._secret, reference)
        if key is None:
            msg = f"invalid reference in a message for {task_type}"
            raise InvalidReferenceError(msg)
        instance = key.removesuffix(".undo")
        if _task_of(instance) != task_type or result.status not in _REPORTABLE:
            LOG.info("message for %s ignored: %s", task_type, result.status)
            return
        target = f"{instance}.undo" if undo or key.endswith(".undo") else instance
        # the same message delivered twice has the same id and is processed once
        event = {
            "id": hashlib.sha256(f"{task_type}|{event_id}|{target}".encode()).hexdigest()[:32],
            "kind": "outcome",
            "op": "reply",
            "instance": target,
            "status": str(result.status),
            "external_id": result.external_id,
            "output": result.output,
            "final": result.final,
            "detail": result.detail,
        }
        # the session id is the workflow id: it holds no dots, so it is the first part
        await self.sessions.send(instance.split(".")[0], event)
