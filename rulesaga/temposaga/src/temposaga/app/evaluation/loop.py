"""What a session waits for and which calls may run, without any runtime.

The workflow and the dry runs drive the same object, so both behave alike. It runs inside
workflow code: changing decisions here changes how recorded histories replay.
"""

import json
import math
from typing import Any

from regosaga import ENGINE_ISSUES
from temposaga.app.evaluation.calls import Call, fill_call

BATCH_BYTES = 400_000  # events of one pass, which travel next to the state; also the largest event
RETRY_SECONDS = 300  # wait after a pass that failed several times
BATCH_SECONDS = 1  # answers of parallel calls are processed together
CALLS_LIMIT = 500  # calls one session runs at once, until a pass says otherwise
# outcome of a poll -> evidence it repeats
_SAME = {"pending": ("pending", "undo_pending"), "not_found": ("not_found",), "unknown": ("unknown",)}


class SessionLoop:
    """Inbox, polls and running calls of one session. At most one call runs per task instance."""

    def __init__(self, start: dict[str, Any]) -> None:
        self.state: dict[str, Any] | None = start.get("state")
        self.polls: dict[str, Call] = start.get("polls", {})
        self.settings: dict[str, dict[str, Any]] = start.get("settings", {})  # of the calls, by task type and op
        self.wake_at: int | None = start.get("wake_at")
        self.count: int = start.get("count", 0)
        self.inbox: list[dict[str, Any]] = start.get("inbox", [])
        self.metric_labels: dict[str, str] = start.get("metric_labels", {})  # of the last pass
        self.running: dict[str, Call] = {}
        # recorded with each pass: it decides which activities are scheduled, so a replay must see the same
        self.calls_limit: int = start.get("calls_limit", CALLS_LIMIT)
        self.changes = 0  # grows on everything that may end a wait
        self._process_at: int | None = 0 if self.inbox else None
        self._hold_until = 0
        self._passing = False

    def carried(self) -> dict[str, Any]:
        """What the next run of the session needs."""
        kept = {"state": self.state, "polls": self.polls, "wake_at": self.wake_at, "count": self.count}
        kept |= {"metric_labels": self.metric_labels}
        return {**kept, "inbox": self.inbox, "settings": self.settings, "calls_limit": self.calls_limit}

    def receive(self, event: dict[str, Any]) -> None:
        """An event from outside is processed at once, even while calls are running."""
        self.inbox.append(event)
        if event.get("kind") == "retry":
            self._hold_until = 0
        self._process_at = 0
        self.changes += 1

    def finish(self, call: Call, outcome: dict[str, Any], now: int) -> None:
        """Take the answer of a call; an unchanged status is not worth a pass."""
        del self.running[call["instance"]]
        self.changes += 1
        self.count += 1
        poll = self.polls.get(_key(call)) if "due" in call else None
        if outcome["status"] == "held":
            # a stop forbids asking: a pass notes it, and nothing was learned about the task
            if poll is not None:
                poll["due"] = now + poll["every"]
            self.inbox.append({"id": f"{_key(call)}:{self.count}", "kind": "check"})
            self._process_at = now
            return
        if poll is not None:
            # a running pass may have postponed work on this task until now: it needs another pass
            same = poll["last"] in _SAME.get(outcome["status"], ()) and not self._first_ref(call, outcome)
            unchanged = same and not self._passing
            if unchanged:
                poll["every"] = min(math.ceil(poll["every"] * poll["backoff"]), poll["max"])
            poll["due"] = now + poll["every"]
            if unchanged:
                return
        event = {"id": f"{_key(call)}:{self.count}", "kind": "outcome", "instance": call["instance"], "op": call["op"]}
        self.inbox.append({**outcome, **event})
        if self._process_at is None:
            self._process_at = now + BATCH_SECONDS

    def _first_ref(self, call: Call, outcome: dict[str, Any]) -> bool:
        """A party's reference the session does not hold yet: a later cancel or undo needs it."""
        known = self.state["instances"].get(call["instance"]) if self.state else None
        return (
            call["op"] == "poll"
            and bool(outcome.get("external_id"))
            and known is not None
            and not known.get("external_id")
        )

    def start_polls(self, now: int) -> list[Call]:
        """Status queries to run now."""
        due = [p for p in self.polls.values() if p["due"] <= now and p["instance"] not in self.running]
        return self._start([fill_call(poll, self.state or {}, self.settings) for poll in due])

    def ready(self, now: int) -> bool:
        """Tell whether a processing pass must run now."""
        if now < self._hold_until:
            return False
        if self.inbox and (not self.running or now >= (self._process_at or 0)):
            return True
        return self.wake_at is not None and self.wake_at <= now

    def take(self) -> list[dict[str, Any]]:
        """Events for the next pass: the oldest ones, as many as may travel with the state."""
        count, size = 0, 0
        for event in self.inbox:
            size += len(json.dumps(event))
            if count and size > BATCH_BYTES:
                break
            count += 1
        events, self.inbox = self.inbox[:count], self.inbox[count:]
        self._process_at, self._passing = 0 if self.inbox else None, True
        return events

    def failed(self, events: list[dict[str, Any]], empty: dict[str, Any], detail: str, now: int) -> None:
        """A pass failed for good: keep its events, make it visible as an issue and try again later."""
        self.inbox, self._process_at, self._passing = [*events, *self.inbox], 0, False
        self.state = self.state or empty
        problem = {"kind": "rule_activity_failed", "at": now, "detail": detail}
        self.state["issues"].setdefault(ENGINE_ISSUES, {})["rule_activity_failed"] = [problem]
        self.state["completed"] = False
        self._hold_until = now + RETRY_SECONDS
        self.changes += 1

    def unrecorded(self, name: str) -> None:
        """No worker could give the value of a data fact to the history: say so in the state."""
        data = (self.state or {}).get("data")
        if data is not None:
            data["unrecorded"] = sorted({*data.get("unrecorded", []), name})

    def may_renew(self) -> bool:
        """The history can be cut here: waiting events travel along, running calls cannot."""
        return not self.running and len(json.dumps(self.inbox)) < BATCH_BYTES // 2

    def absorb(self, result: dict[str, Any], now: int) -> list[Call]:
        """Store the result of a pass; return the calls to start."""
        self.state, self.wake_at, self._passing, self._hold_until = result["state"], result["wake_at"], False, 0
        polls = {}
        for poll in result["polls"]:
            polls[_key(poll)] = _scheduled(poll, self.polls.get(_key(poll)), now)
        self.polls = polls
        self.settings |= result.get("settings", {})
        self.calls_limit = result.get("calls_per_session", self.calls_limit)
        return self._start([fill_call(call, result["state"], self.settings) for call in result["commands"]])

    def idle(self) -> bool:
        """Nothing is running or waiting to be processed."""
        return not self.inbox and not self.running

    def finished(self) -> bool:
        """The session completed and may close."""
        return self.idle() and self.state is not None and self.state["completed"]

    def deadline(self) -> int | None:
        """When to look again if nothing arrives."""
        if self._hold_until:
            polls = [p["due"] for p in self.polls.values() if p["instance"] not in self.running]
            return min([self._hold_until, *polls])
        times = [p["due"] for p in self.polls.values() if p["instance"] not in self.running]
        times += [self.wake_at] if self.wake_at is not None else []
        times += [self._process_at] if self._process_at is not None else []
        return min(times, default=None)

    def _start(self, calls: list[Call]) -> list[Call]:
        self.running |= {call["instance"]: call for call in calls}
        return calls


def _scheduled(poll: Call, old: Call | None, now: int) -> Call:
    """When to ask next: a query that goes on keeps its time and its pace until there is news."""
    if old is None or poll["now"]:
        return {**poll, "due": max(poll["due"], now + 1)}
    if (old["seen"], old["last"]) != (poll["seen"], poll["last"]):
        return {**poll, "due": min(old["due"], now + poll["every"])}
    return {**poll, "due": old["due"], "every": old["every"]}


def _key(call: Call) -> str:
    return f"{call['instance']}:{call['op']}"
