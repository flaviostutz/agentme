"""Activities: rule processing and connector calls."""

import asyncio
import hashlib
import hmac
import json
import logging
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from temporalio import activity

from stateful_rules.app.evaluation.bounds import MAX_FULL_REF, clean
from stateful_rules.app.evaluation.processor import Processor, new_state
from stateful_rules.app.operations.labels import labels
from stateful_rules.app.saga.contract import Connector, Context, Outcome, Result

if TYPE_CHECKING:
    from stateful_rules.adapters.temporal.control import Stops

LOG = logging.getLogger(__name__)


def reply_token(secret: str, instance_id: str) -> str:
    """Token an external party must echo to reply about one instance."""
    return hmac.new(secret.encode(), instance_id.encode(), hashlib.sha256).hexdigest()


def _plain(answer: Outcome, max_bytes: int) -> dict[str, Any]:
    """The answer in a form that can be stored, whatever a connector took over from its party.

    An effect must not get lost because its reply cannot be stored: it is reported as unreadable.
    """
    data, unreadable = answer.data, None
    try:
        text = json.dumps(data, allow_nan=False)
        data = json.loads(text)
        if len(text) > max_bytes:
            unreadable = f"reply larger than {max_bytes} bytes"
        elif data is not None and not isinstance(data, dict):
            unreadable = "reply is not an object"
    except (TypeError, ValueError, RecursionError) as error:
        unreadable = f"reply is not JSON: {type(error).__name__}"
    plain = {
        "outcome": str(Result(answer.result)),
        "ref": None if answer.ref is None else str(answer.ref)[:MAX_FULL_REF],
        "data": None if unreadable else data,
        "final": bool(answer.final),
    }
    if answer.detail:
        plain["detail"] = str(answer.detail)[:300]
    return clean({**plain, "unreadable": unreadable} if unreadable else plain)


class Activities:
    """Activities bound to one catalog, ruleset and set of connectors.

    Start workers with `frozen=True` after restoring Temporal from a backup: parties are asked
    for the status of every task, and nothing is sent until workers start without it.
    """

    def __init__(
        self, processor: Processor, connectors: Mapping[str, Connector], secret: str, *, frozen: bool = False
    ) -> None:
        missing = sorted(set(processor.catalog.tasks) - set(connectors))
        if missing:
            msg = f"no connector for task types {missing}"
            raise ValueError(msg)
        self.processor = processor
        self.connectors = connectors
        self.secret = secret
        self.frozen = frozen
        self.stops: Stops | None = None  # set by `worker`, which has the client

    def _run(  # noqa: PLR0913, PLR0917 - runs in a thread with the arguments of the activity
        self,
        session_id: str,
        state: dict[str, Any] | None,
        events: list[dict[str, Any]],
        now: int,
        busy: list[str],
        stops: dict[str, int],
    ) -> dict[str, Any]:
        result = self.processor.process(
            state or new_state(session_id), events, now, busy=busy, frozen=self.frozen, stops=stops
        )
        try:
            inputs = getattr(self.processor.engine, "inputs", ())
            result["labels"] = labels(result["state"], self.processor.catalog, now, inputs=inputs)
        except Exception as error:  # noqa: BLE001 - searching must not stop the session
            LOG.warning("no labels for %s: %s", session_id, type(error).__name__)
            result["labels"] = ["status:labels_failed"]
        return result

    @activity.defn(name="process")
    async def process(
        self, session_id: str, state: dict[str, Any] | None, events: list[dict[str, Any]], now: int, busy: list[str]
    ) -> dict[str, Any]:
        """Run one processing pass."""
        releases = {e["stop"]: e["epoch"] for e in events if isinstance(e, dict) and e.get("kind") == "release_stop"}
        stops = await self.stops.read(releases) if self.stops else {}
        # in a thread: a long evaluation must not delay connector calls into a timeout
        return await asyncio.to_thread(self._run, session_id, state, events, now, busy, stops)

    async def _stopped(self, command: dict[str, Any]) -> bool:
        if self.stops is None:
            return False
        stop = f"{command['type']}:status"
        epoch = (await self.stops.read()).get(stop)
        return epoch is not None and command.get("released") != epoch

    @activity.defn(name="execute")
    async def execute(self, command: dict[str, Any]) -> dict[str, Any]:
        """Call the connector of one command and normalise the answer."""
        connector = self.connectors[command["type"]]
        op = "status" if command["op"] == "status_undo" else command["op"]
        if self.frozen and op == "cancel":
            return {"outcome": str(Result.UNKNOWN)}
        if self.frozen:
            op = "status"  # a send planned before the backup may have happened after it
        if op == "status" and command["op"] in ("status", "status_undo") and await self._stopped(command):
            return {"outcome": "held"}
        ctx = Context(
            session_id=command["session_id"],
            instance_id=command["instance"],
            key=command["key"],
            params=command["params"],
            ref=command["ref"],
            reply_token=reply_token(self.secret, command["instance"]),
        )
        try:
            answer = await getattr(connector, op)(ctx)
            return _plain(answer, self.processor.catalog.tasks[command["type"]].max_reply_bytes)
        except Exception as error:  # noqa: BLE001 - any failure means the outcome is unknown
            LOG.warning("connector %s %s failed: %s", command["type"], op, type(error).__name__)
            cause = f"{type(error).__name__}: {error}"[:300]  # stored with the session and shown in the issue
            return clean({"outcome": str(Result.UNKNOWN), "detail": cause, "raised": True})
