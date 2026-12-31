"""One atomic processing pass: record events, evaluate rules, reconcile tasks, advance sagas.

Pure and deterministic: the only inputs are the state, the events and `now`.
"""

import json
from collections.abc import Collection, Mapping
from typing import Any, NamedTuple

from stateful_rules.app.evaluation import control
from stateful_rules.app.evaluation.bounds import (
    MAX_ACTOR,
    MAX_FULL_REF,
    MAX_NAME,
    MAX_PROBLEM,
    MAX_REF,
    raise_issue,
    short_ref,
)
from stateful_rules.app.evaluation.control import TIMER_WAKE, held_call, thaw, wait_for
from stateful_rules.app.evaluation.ports import Evaluation, EvaluationError, RulesEngine, time_left
from stateful_rules.app.evaluation.views import Instance, State, is_open, issues_of, project
from stateful_rules.app.facts.catalog import Catalog, TaskType, validate_value
from stateful_rules.app.facts.naming import (
    ENGINE_ISSUES,
    INGEST_ISSUES,
    InvalidFactError,
    check_item_id,
    fingerprint,
    split_name,
)
from stateful_rules.app.saga.contract import Result as Outcomes
from stateful_rules.app.saga.step import FAILED, HAPPENED, Step, doubt, kinds, last_of, step_of

Event = dict[str, Any]
Command = dict[str, Any]
Result = dict[str, Any]

MAX_PASSES = 20
DAY_SECONDS = 86_400
# Temporal refuses more than 2 MB for the state together with what travels next to it
HOLD_BYTES = 1_000_000  # a larger state requests no new task
FULL_BYTES = 1_200_000  # a larger state takes no new content, only news about existing tasks
GROWTH_BYTES = 200_000  # what one evaluation may add beyond that
MAX_ORIGINAL = 10_000  # characters of a quarantined event kept for troubleshooting
MAX_SEEN = 5_000  # ids of events kept to recognise a second delivery
RETRY_EVERY = 300  # seconds between attempts to evaluate again
_REPEATABLE = ("accepted", "not_found", "unknown", "cancel_unknown", "undo_accepted")
MAX_ANOMALIES = 20  # per task instance; later ones are only counted
MAX_EVIDENCE = 60  # per task instance; repetitions in the middle are dropped
MAX_DETAIL = 300  # characters of a party's own message
_ID_PARTS = 6  # session, first event, aggregate, name, item, generation with fingerprint
_OPS = ("invoke", "status", "cancel", "compensate", "status_undo", "reply")
_ACTIONS = (Step.INVOKE, Step.CANCEL, Step.COMPENSATE)
_UNDO = {
    "accepted": "undo_accepted",
    "applied": "undo_applied",
    "refused": "undo_refused",
    "not_applied": "undo_refused",
}
# a party took back or changed what it said: an operator may settle even a wanted task
_DOUBTS = {"contradictory_answers", "undone_while_wanted", "reference_reused", "reply_changed"}
_RESULTS = tuple(str(result) for result in Outcomes)
_SENDING = (Step.INVOKE, Step.CANCEL, Step.COMPENSATE)


def _known_outcome(event: Event) -> bool:
    """A party's result, or `not_sent`, which only the engine can know about its own calls."""
    return event.get("outcome") in _RESULTS or (event.get("outcome") == "not_sent" and event.get("op") != "reply")


def new_state(session_id: str) -> State:
    """State of a session before its first event."""
    check_item_id(session_id)
    return {
        "session_id": session_id,
        "first_event": None,
        "facts": {},
        "instances": {},
        "outputs": {},
        "timers": {},
        "issues": {},
        "generations": {},
        "seen": [],
        "goal": None,
        "sealed": False,
        "completed": False,
        "eval_failed": False,
        "paused": None,  # who paused and when: nothing is requested, cancelled or undone
        "blocked": {},  # calls that a stop holds back, by instance
        "released": {},  # stops that this session may pass, by stop
        "wait_since": None,  # since when timers stand still
        "claim": None,
        "notes": [],
        "tags": {},  # given by callers and operators; the catalog's own are read from facts
    }


def _copy(state: State) -> State:
    """States are plain JSON, which copies many times faster this way than with copy.deepcopy."""
    return json.loads(json.dumps(state))


def _blank() -> Instance:
    """Fields of a task instance before anything is known about it."""
    empty: Instance = {"params": {}, "rule": "", "keys": {}, "retired": False, "reason": None, "evidence": []}
    empty["needs"] = []  # task types this one was built on
    return {**empty, "anomalies": [], "attempts": 0, "checked": {}, "ref": None, "repeats": False}


def _said(event: Event) -> dict[str, Any]:
    """The party's own message or the exception of the call, when there is one."""
    detail = event.get("detail")
    said: dict[str, Any] = {"detail": str(detail)[:MAX_DETAIL]} if detail else {}
    return {**said, "raised": True} if event.get("raised") else said


def _add(instance: Instance, kind: str, event: str, now: int, ref: str | None = None, **said: Any) -> None:
    latest = instance["evidence"][-1] if instance["evidence"] else None
    same = latest and latest["kind"] == kind and latest.get("ref") == ref
    if kind in _REPEATABLE and same and latest.get("raised") == said.get("raised"):
        return
    instance["evidence"].append({"kind": kind, "event": event, "at": now, "ref": ref, **said})
    if len(instance["evidence"]) > MAX_EVIDENCE:
        _trim(instance)


def _trim(instance: Instance) -> None:
    """Keep the newest half, and the first and last entry of each kind: steps depend on nothing else."""
    evidence = instance["evidence"]
    first = {e["kind"]: n for n, e in reversed(list(enumerate(evidence)))}
    last = {e["kind"]: n for n, e in enumerate(evidence)}
    kept = {*first.values(), *last.values(), *range(len(evidence) - MAX_EVIDENCE // 2, len(evidence))}
    instance["trimmed"] = instance.get("trimmed", 0) + len(evidence) - len(kept)
    instance["evidence"] = [evidence[n] for n in sorted(kept)]


def _anomaly(instance: Instance, kind: str, event: str, now: int, **detail: Any) -> None:
    """Something a person must look at; the same problem is noted once."""
    known = ({k: v for k, v in a.items() if k not in ("event", "at")} for a in instance["anomalies"])
    if {"kind": kind, **detail} in known:
        return
    if len(instance["anomalies"]) < MAX_ANOMALIES:
        instance["anomalies"].append({"kind": kind, "event": event, "at": now, **detail})
    else:
        instance["suppressed"] = instance.get("suppressed", 0) + 1


class _PoisonError(Exception):
    """One event cannot be recorded. Faults elsewhere are not the event's fault and fail the pass."""

    def __init__(self, event: Any, error: Exception, now: int) -> None:
        super().__init__(type(error).__name__)
        known = event if isinstance(event, dict) else {}
        event_id = str(known.get("id") or f"unnamed-{now}-{len(str(event))}")
        self.event = event
        self.note = {"id": event_id, "kind": "quarantined", "detail": type(error).__name__}
        if len(str(event)) <= MAX_ORIGINAL:
            self.note["original"] = event


class _Index(NamedTuple):
    """What retired instances mean for others: items sent before, items not yet settled, types that must wait."""

    sent: set[tuple[str, str]]
    unsettled: dict[tuple[str, str], set[str]]  # place -> ids that still need cleanup
    awaited: dict[str, set[str]]  # task type -> ids of dependents that must unwind first


class _Given(NamedTuple):
    """What a pass is told besides the state and the events."""

    now: int
    busy: Collection[str]
    stops: Mapping[str, int]
    frozen: bool


class _Turn:
    """What one look at all tasks decides."""

    def __init__(self, state: State, given: _Given, *, hold_requests: bool, retry: bool) -> None:
        self.state, self.given = state, given
        self.hold_requests, self.retry = hold_requests, retry
        self.index = _Index(set(), {}, {})
        self.commands: list[Command] = []
        self.polls: list[Command] = []
        self.wakes: list[int] = []


class Processor:
    """Applies events to a session state with one catalog and one ruleset."""

    def __init__(self, catalog: Catalog, engine: RulesEngine, *, max_state_bytes: int = HOLD_BYTES) -> None:
        check = getattr(engine, "check_build", None)  # engines that are not built from files have none
        if check is not None:
            check(catalog.digest())
        self.catalog = catalog
        self.engine = engine
        self.max_state_bytes = min(max_state_bytes, HOLD_BYTES)
        self.full_bytes = FULL_BYTES

    def process(  # noqa: PLR0913 - the whole interface of a pass
        self,
        state: State,
        events: list[Event],
        now: int,
        *,
        busy: Collection[str] = (),
        frozen: bool = False,
        stops: Mapping[str, int] | None = None,
    ) -> Result:
        """Return the new state, commands to run now, polls to schedule and the next wake time.

        busy: instances with a call in progress; nothing new is decided about them until it ends.
        frozen: send nothing and ask the parties what they know, as needed after restoring a backup.
        stops: calls that must not be made, `<task type>:<op>` to the number of that stop.
        """
        given = _Given(now, busy, stops or {}, frozen)
        while True:
            try:
                return self._process(state, events, given)
            except _PoisonError as poison:  # the given state is untouched: start over without that event
                events = [poison.note if event is poison.event else event for event in events]

    def _process(self, state: State, events: list[Event], given: _Given) -> Result:
        now, frozen = given.now, given.frozen
        lacking = {i["type"] for i in state["instances"].values()} - set(self.catalog.tasks)
        if lacking:
            msg = f"this worker does not know the task types {sorted(lacking)} of the session"
            raise EvaluationError(msg)
        state = _copy(state)
        state["issues"].setdefault(ENGINE_ISSUES, {}).pop("pass_failed", None)
        state["completed"] = False  # an event delivered while completing may reopen work
        retry = any(
            isinstance(e, dict) and e.get("kind") == "retry" and e.get("id") not in state["seen"] for e in events
        )
        self._record_all(state, events, now)
        del state["seen"][:-MAX_SEEN]
        state["frozen_since"] = (state.get("frozen_since") or now) if frozen else None
        # from then on a party may know calls that this state lost: ask before the first send of each task
        state["restored"] = state.get("restored", False) or frozen
        # a stop lifted meanwhile is only seen when the calls are looked at, so timers stay still until then
        if state["paused"]:
            wait_for(state, now)
        elif not state["blocked"]:
            thaw(state, now)
        held = False
        if not state["sealed"]:
            state, held = self._evaluate(state, now)
        over_cap = self._check_size(state)
        turn = _Turn(state, given, hold_requests=held or over_cap, retry=retry)
        self._advance(turn)
        commands, polls, wakes = turn.commands, turn.polls, turn.wakes
        if state["paused"] or state["blocked"]:
            wait_for(state, now)
        else:
            thaw(state, now)
        if state["blocked"]:
            wakes.append(now + TIMER_WAKE)  # in case nobody releases this session
        if held or frozen:
            wakes.append(now + RETRY_EVERY)  # the fault may pass without any new event
        if not state["sealed"] and state["wait_since"] is None:
            wakes += [
                timer["started_at"] + timer["seconds"]
                for items in state["timers"].values()
                for timer in items.values()
                if timer.get("fired_at") is None
            ]
        wakes += self._ages(state)
        self._complete(state, now, wakes)
        future = [wake for wake in wakes if wake > now]
        return {"state": state, "commands": commands, "polls": polls, "wake_at": min(future, default=None)}

    def _record_all(self, state: State, events: list[Event], now: int) -> None:
        for event in events:
            # "check" only asks for a pass; as first event it would change every idempotency key
            try:
                if event["id"] in state["seen"] or event.get("kind") == "check":
                    continue
                # answers of own calls are never delivered twice; a quarantined event may come again after a fix
                if event.get("kind") != "quarantined" and (
                    event.get("kind") != "outcome" or event.get("op") == "reply"
                ):
                    state["seen"].append(event["id"])
                state["first_event"] = state["first_event"] or event["id"]
                self._record(state, event, now)
            except Exception as error:
                raise _PoisonError(event, error, now) from error

    def _fits(self, state: State, value: Any) -> bool:
        return len(json.dumps(state)) + len(json.dumps(value)) <= self.full_bytes

    def _check_size(self, state: State) -> bool:
        """Over the size cap no new task is requested; events are always accepted."""
        engine_issues = state["issues"].setdefault(ENGINE_ISSUES, {})
        engine_issues.pop("state_size", None)
        over = len(json.dumps(state)) > self.max_state_bytes
        if over:
            engine_issues["state_size"] = [{"kind": "state_size_over_cap", "cap": self.max_state_bytes}]
        return over

    # events

    def _task(self, instance: Instance) -> TaskType:
        return self.catalog.tasks[instance["type"]]

    def _record(self, state: State, event: Event, now: int) -> None:
        kind = event.get("kind")
        if kind == "input":
            self._record_input(state, event, now)
        elif kind == "outcome" and event.get("op") in _OPS and _known_outcome(event):
            self._record_outcome(state, event, now)
        elif kind == "release_stop":
            state["released"][str(event["stop"])] = int(event["epoch"])
        elif kind in control.KINDS:
            control.apply(state, event, now, self.catalog)
        elif kind in ("approve", "settle", "resolve", "undo"):
            self._record_operator(state, event, now)
        elif kind == "reopen":
            state["sealed"], state["goal"] = False, None
            state["issues"].get(ENGINE_ISSUES, {}).pop("input_after_seal", None)
            self._audit(state, event, now)
        else:
            kind = "quarantined" if kind == "quarantined" else "unknown_event"
            original = {"original": event["original"]} if "original" in event else {}
            detail = {"kind": kind, "event": event["id"], "at": now, **_said(event), **original}
            raise_issue(state, INGEST_ISSUES, event["id"], detail)

    def _audit(self, record: dict[str, Any], event: Event, now: int) -> None:
        """Remember who decided what, on the session or on a task instance."""
        record["operator"] = control.audited(record, event, now, event.get("instance", ""))

    def _record_input(self, state: State, event: Event, now: int) -> None:
        name, value = event.get("name", ""), event.get("value")
        try:
            self.catalog.validate_input(name, value)
        except InvalidFactError as error:
            detail = {"kind": "invalid_input", "event": event["id"], "detail": str(error)[:MAX_PROBLEM]}
            raise_issue(state, INGEST_ISSUES, event["id"], detail)
            return
        if not self._fits(state, value):
            detail = {
                "kind": "input_not_stored",
                "event": event["id"],
                "name": name[:MAX_NAME],
                "bytes": len(json.dumps(value)),
            }
            raise_issue(state, INGEST_ISSUES, event["id"], detail)
            return
        previous = state["facts"].get(name, {})
        sequence, newest = event.get("sequence"), previous.get("sequence")
        if sequence is not None and newest is not None and sequence <= newest:
            return  # overtaken by a newer value from the same source
        if event.get("tags"):
            control.add_tags(state, event, self.catalog)
        state["facts"][name] = {
            "value": value,
            "version": previous.get("version", 0) + 1,
            "sequence": newest if sequence is None else sequence,
            "source": {"event": event["id"], "at": now},
        }
        if previous.get("value") != value:
            state["repeats"] = {}
        if state["sealed"] and previous.get("value") != value:
            raise_issue(state, ENGINE_ISSUES, "input_after_seal", {"kind": "input_after_seal", "event": event["id"]})

    def _record_outcome(self, state: State, event: Event, now: int) -> None:
        instance_id, op = str(event.get("instance", "")), event["op"]
        if instance_id.endswith(".undo"):
            instance_id, op = instance_id.removesuffix(".undo"), "compensate" if op == "reply" else op
        instance = state["instances"].get(instance_id) or self._adopt(state, instance_id, event, now)
        if instance is None and op != "reply" and event["outcome"] in ("not_found", "unknown"):
            return  # own question about a task that was dropped meanwhile: there is nothing to undo
        full = event.get("ref")
        if isinstance(full, str) and len(full) > MAX_REF:
            event = {**event, "ref": short_ref(full)}
        if instance is None:
            self._report_unknown(state, instance_id, event, now)
            return
        if event.get("ref") != full:
            self._note_cut_ref(instance, str(full), event, now)
        self._record_news(state, instance, op, event, now)

    def _note_cut_ref(self, instance: Instance, full: str, event: Event, now: int) -> None:
        """Show an operator a reference that was too long to store: the connector only gets the short one."""
        noted = any(a["kind"] == "reference_cut" for a in instance["anomalies"])
        if noted or any(e.get("ref") == event["ref"] for e in instance["evidence"]):
            return
        _anomaly(instance, "reference_cut", event["id"], now, ref=event["ref"], full_ref=full[:MAX_FULL_REF])

    def _record_news(self, state: State, instance: Instance, op: str, event: Event, now: int) -> None:
        result, ref, event_id = event["outcome"], event.get("ref"), event["id"]
        if result == "not_sent":
            # no worker took the call, so nothing happened; a status query that was not asked says nothing
            if op in ("invoke", "compensate"):
                _add(instance, "not_sent", event_id, now, ref, **_said(event))
            elif op == "cancel":
                _add(instance, "cancel_unknown", event_id, now, ref, **_said(event))
            return
        if result == "not_found":
            # counted from the end of the call: its request may still be on the way
            sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith(("invoked", "unknown"))]
            if sent and now - sent[-1] < self._task(instance).visibility_delay:
                return
        if op in ("status", "status_undo") and not self._found(instance, op, result, now):
            return
        if op in ("compensate", "status_undo"):
            _add(instance, _UNDO.get(result, result), event_id, now, ref, **_said(event))
            if result == "applied" and not instance["retired"]:
                if event.get("compared") and state.get("frozen_since"):
                    # after a restore: this engine undid it in the time the backup does not know
                    self._retire(state, instance, "undone before the restore", now)
                else:
                    _anomaly(instance, "undone_while_wanted", event_id, now)
        else:
            self._record_answer(state, instance, op, event, now)

    def _report_unknown(self, state: State, instance_id: str, event: Event, now: int) -> None:
        reported = state["issues"].get(INGEST_ISSUES, {}).get(instance_id, [])
        if all(known.get("ref") != event.get("ref") for known in reported):
            told = {"outcome": event["outcome"], "ref": event.get("ref"), "at": now, **_said(event)}
            detail = {"kind": "unknown_instance", "event": event["id"], **told}
            raise_issue(state, INGEST_ISSUES, instance_id, detail)

    def _found(self, instance: Instance, op: str, result: str, now: int) -> bool:
        """Note that the party was asked. After a restore it may know a call this state has no record of."""
        sent = "undo_invoked" if op == "status_undo" else "invoked"
        if result == "unknown":
            return sent in kinds(instance)
        instance["checked"][op] = now
        if sent not in kinds(instance) and result != "not_found":
            _add(instance, sent, "found", now)
        return True

    def _record_answer(self, state: State, instance: Instance, op: str, event: Event, now: int) -> None:
        result, ref, event_id, before = event["outcome"], event.get("ref"), event["id"], kinds(instance)
        if result == "accepted" and op == "invoke" and self._task(instance).mode == "sync":
            _anomaly(instance, "sync_accepted", event_id, now)
        if result == "applied":
            self._record_applied(state, instance, event, now)
        elif op != "cancel" or result in ("not_applied", "not_found"):
            _add(instance, result, event_id, now, ref, **_said(event))
        elif result == "unknown":
            _add(instance, "cancel_unknown", event_id, now, ref, **_said(event))
        if op == "status" and instance["retired"] and before & HAPPENED and before & FAILED:
            fate = {"applied": "confirmed", "accepted": None, "unknown": None}.get(result, "denied")
            if fate:
                _add(instance, fate, event_id, now, ref, **_said(event))
        # whichever came first, because messages overtake each other
        failed = (result in FAILED or result == "not_found") and before & HAPPENED
        happened = result == "applied" and before & FAILED and not before & HAPPENED
        if not instance["retired"] and (failed or happened):
            _anomaly(instance, "contradictory_answers", event_id, now, said=result)
        if op != "cancel":
            instance["ref"] = instance["ref"] or ref

    def _record_applied(self, state: State, instance: Instance, event: Event, now: int) -> None:
        """The effect exists, whoever told it first and even when its reply cannot be read."""
        task, ref, event_id, seen = self._task(instance), event.get("ref"), event["id"], kinds(instance)
        others = {e["ref"] for e in instance["evidence"] if e["kind"] in HAPPENED and e["ref"]} - {ref}
        if ref and others:
            _anomaly(instance, "duplicate_reply", event_id, now, ref=ref, **_said(event))
            return
        if event.get("final") and "final" not in seen:
            _add(instance, "final", event_id, now, ref)
        data = event.get("data")
        if "applied" in seen:
            old = instance.get("reply") or {}
            changed = sorted(k for k in old if isinstance(data, dict) and k in data and data[k] != old[k])
            if changed and not instance["retired"]:
                _anomaly(instance, "reply_changed", event_id, now, ref=ref, fields=changed)
            return
        # the reference of the effect replaces the one of an earlier step, such as an authorisation
        instance["ref"] = ref or instance["ref"]
        if "settled" in seen:
            _anomaly(instance, "effect_after_settlement", event_id, now, ref=ref)
        self._check_reuse(state, instance, event, now)
        problem = self._unreadable(task, event) or (None if self._fits(state, data) else "the session is full")
        if problem:
            _anomaly(instance, "invalid_reply", event_id, now, ref=ref, detail=problem)
            if "applied_invalid" not in seen:
                _add(instance, "applied_invalid", event_id, now, ref, **_said(event))
            return
        _add(instance, "applied", event_id, now, ref, **_said(event))
        instance["reply"] = data or {}

    def _unreadable(self, task: TaskType, event: Event) -> str | None:
        """Why the reply of an effect cannot be used, if so."""
        data = event.get("data")
        if event.get("unreadable"):
            return event["unreadable"]
        if data is not None and len(json.dumps(data)) > task.max_reply_bytes:
            return f"reply larger than {task.max_reply_bytes} bytes"
        try:
            if data is not None or task.reply_model is not None:
                validate_value(task.reply_model, data or {})
        except InvalidFactError as error:
            return str(error)
        return None

    def _check_reuse(self, state: State, instance: Instance, event: Event, now: int) -> None:
        """An effect of an earlier instance does not count for its replacement: it may be undone already."""
        for other in state["instances"].values():
            same = other["id"] != instance["id"] and (other["type"], other["item"]) == (
                instance["type"],
                instance["item"],
            )
            refs = {e["ref"] for e in other["evidence"] if e["kind"] in HAPPENED and e["ref"]} if same else ()
            if event.get("ref") in refs:
                _anomaly(instance, "reference_reused", event["id"], now, ref=event["ref"], other=other["id"])

    def _record_operator(self, state: State, event: Event, now: int) -> None:
        kind, key = event["kind"], event.get("instance", "")
        instance = state["instances"].get(key)
        if instance is None and kind == "resolve":
            for items in state["issues"].values():
                items.pop(key, None)
            self._audit(state, event, now)
        elif instance is None or not self._decide(state, instance, event, now):
            rejected = {
                "kind": f"{kind}_rejected",
                "event": event["id"],
                "actor": str(event.get("actor", ""))[:MAX_ACTOR],
            }
            raise_issue(state, INGEST_ISSUES, event["id"], rejected)
        else:
            self._audit(instance, event, now)

    def _decide(self, state: State, instance: Instance, event: Event, now: int) -> bool:
        """Apply an operator decision to a task instance; False when it does not fit its situation."""
        kind, step, seen = event["kind"], step_of(instance, self._task(instance)), kinds(instance)
        if kind == "undo":
            return self._undo(state, instance, event, now)
        if kind == "approve":
            if step is Step.INVOKE and instance.get("looping"):
                instance["looping"], state["repeats"] = False, {}
                return True
            again = step in (Step.STATUS, Step.STATUS_UNDO, Step.WAIT_APPROVAL) and doubt(
                instance, self._task(instance)
            )
            if step is Step.WAIT_APPROVAL or again:
                _add(instance, "resend" if again else "approved", event["id"], now)
                return True
            return bool(seen & {"approved", "resend"})
        if kind == "settle":
            if not instance["retired"]:
                # rules would ask again in an open session; after the goal nobody else can close it.
                # A party that took back its answer is different: then asking again is what is needed
                doubted = any(a["kind"] in _DOUBTS for a in instance["anomalies"])
                if not doubted and (not state["sealed"] or "applied" in seen):
                    return False
                self._retire(state, instance, "settled by an operator", now)
            _add(instance, "settled", event["id"], now)
        elif step is Step.KEEP:
            instance["resolved"] = True
        elif not instance["retired"] and seen & FAILED and not seen & HAPPENED:
            # accept the failure: rules ask again when the task is still needed
            self._retire(state, instance, "failure resolved by an operator", now)
        instance["anomalies"] = []
        instance.pop("suppressed", None)
        return True

    def _undo(self, state: State, instance: Instance, event: Event, now: int) -> bool:
        """Retire one task of a finished case, so that its effect is compensated like any unwanted one."""
        if instance["retired"] and instance["reason"] == control.UNDONE:
            return True  # asking twice changes nothing
        if control.undo_problem(state, instance, self.catalog):
            return False
        if self._task(instance).compensation == "approval":
            _add(instance, "approved", event["id"], now)  # the operator who asks is the one who approves
        self._retire(state, instance, control.UNDONE, now)
        return True

    # rules

    def _evaluate(self, state: State, now: int) -> tuple[State, bool]:
        work = _copy(state)
        engine_issues = work["issues"].setdefault(ENGINE_ISSUES, {})
        engine_issues.pop("evaluation_failed", None)
        try:
            self._converge(work, now)
            # retiring tasks adds a little to each: that must work in a full session too
            if len(json.dumps(work)) > self.full_bytes + GROWTH_BYTES:
                msg = f"tasks and conclusions of the rules need more than {self.full_bytes} bytes"
                raise EvaluationError(msg)  # noqa: TRY301
        except Exception as error:  # noqa: BLE001 - malformed rule outputs must not block the session
            state["eval_failed"] = True
            # other errors may quote fact values, so only their type is kept
            text = str(error) if isinstance(error, EvaluationError) else type(error).__name__
            detail = {"kind": "evaluation_failed", "detail": text}
            state["issues"].setdefault(ENGINE_ISSUES, {})["evaluation_failed"] = [detail]
            return state, True
        work["eval_failed"] = False
        return work, False

    def _converge(self, work: State, now: int) -> None:
        for _ in range(MAX_PASSES):
            outputs, timers, tasks = self._fixpoint(work, now)
            if not self._reconcile(work, project(work, self.catalog, outputs, timers), tasks, now):
                break
        else:
            msg = "tasks did not converge"
            raise EvaluationError(msg)
        work["outputs"], work["timers"] = outputs, timers
        self._seal(work, now)

    def _fixpoint(self, work: State, now: int) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
        outputs: dict[str, Any] = {}
        timers: dict[str, Any] = {}
        for _ in range(MAX_PASSES):
            result = self._evaluate_once(project(work, self.catalog, outputs, timers))
            new_outputs, new_timers = self._collect(work, result.emits, now)
            if new_outputs == outputs and new_timers == timers:
                return outputs, timers, result.tasks
            outputs, timers = new_outputs, new_timers
        msg = "rule outputs did not converge"
        raise EvaluationError(msg)

    def _evaluate_once(self, facts: dict[str, Any]) -> Evaluation:
        """One evaluation, unless the pass has no time left for it."""
        self._in_time()
        try:
            return self.engine.evaluate(facts)
        except EvaluationError:
            self._in_time()  # it was cut short by the pass, which is what has to be reported
            raise

    def _in_time(self) -> None:
        left = time_left()
        if left is not None and left <= 0:
            msg = "the pass ran out of time: the rules take too long for the facts of this session"
            raise EvaluationError(msg)

    def _goal_value(self, name: str, given: Any) -> dict[str, Any]:
        """The aspects a rule gives a goal, with its priority."""
        if not isinstance(given, dict):
            msg = f"the value of {name} must be an object with its attributes"
            raise EvaluationError(msg)
        return {**given, "priority": self.catalog.goals[name].priority}

    def _collect(self, work: State, emits: list[dict[str, Any]], now: int) -> tuple[dict[str, Any], dict[str, Any]]:
        clock = now if work["wait_since"] is None else work["wait_since"]  # timers stand still while waiting
        outputs: dict[str, Any] = {}
        timers: dict[str, Any] = {}
        for emit in sorted(emits, key=lambda e: json.dumps(e, sort_keys=True)):
            name, value, item = emit["name"], emit.get("value", True), emit.get("item")
            item = None if item is None else check_item_id(str(item))
            fact_type = name.split(".", 1)[0]
            declared = self.catalog.goals if fact_type == "goal" else self.catalog.facts
            if fact_type not in ("derived", "goal", "alarm", "timer") or name not in declared:
                msg = f"rules may not produce {name}"
                raise EvaluationError(msg)
            if fact_type == "goal":
                value = self._goal_value(name, emit.get("value", {}))
            if fact_type == "timer":
                key = "session" if item is None else item
                old = work["timers"].get(name, {}).get(key)
                same = old is not None and old["start_key"] == value["start_key"]
                started = old["started_at"] if same else now
                fired = old.get("fired_at") if same else None
                if fired is None and clock >= started + value["seconds"]:
                    fired = now
                timer = {"seconds": value["seconds"], "start_key": value["start_key"]}
                timer |= {"started_at": started, "fired_at": fired}
                if timers.setdefault(name, {}).setdefault(key, timer) != timer:
                    msg = f"conflicting values for {name} item {key}"
                    raise EvaluationError(msg)
                continue
            if item is None:
                if name in outputs and outputs[name]["value"] != value:
                    msg = f"conflicting values for {name}"
                    raise EvaluationError(msg)
                rules = {emit["rule"], *outputs.get(name, {}).get("rules", [])}
                outputs[name] = {"value": value, "rules": sorted(rules)}
                continue
            output = outputs.setdefault(name, {"value": {"items": {}}, "rules": []})
            output["rules"] = sorted({emit["rule"], *output["rules"]})
            items = output["value"]["items"]
            if item in items and items[item] != value:
                msg = f"conflicting values for {name} item {item}"
                raise EvaluationError(msg)
            items[item] = value
        return outputs, timers

    def _reconcile(self, work: State, facts: dict[str, Any], tasks: list[dict[str, Any]], now: int) -> bool:
        wanted: dict[tuple[str, str], dict[str, Any]] = {}
        for task in tasks:
            name, item = task["name"], str(task["item"])
            if name not in self.catalog.tasks:
                msg = f"undeclared task type: {name}"
                raise EvaluationError(msg)
            entry = {"params": task.get("params", {}), "rule": task["rule"]}
            if wanted.setdefault((name, item), entry)["params"] != entry["params"]:
                msg = f"conflicting params for {name} item {item}"
                raise EvaluationError(msg)
        live = {(i["type"], i["item"]): i for i in work["instances"].values() if not i["retired"]}
        changed = False
        for (name, item), entry in sorted(wanted.items()):
            keys = {path: self._read(facts, path, item) for path in self.catalog.tasks[name].key_facts}
            current = live.get((name, item))
            if current:  # kept up to date while wanted; a retired instance keeps what it was built on
                current["needs"] = list(self.engine.depends_on.get(name, []))
            if current and current["keys"] == keys and current["params"] == entry["params"]:
                continue
            if current:
                self._retire(work, current, "key facts changed", now)
            self._create(work, name, item, {**entry, "keys": keys}, now)
            changed = True
        for key, current in live.items():
            if key not in wanted:
                self._retire(work, current, "no longer wanted", now)
                changed = True
        return changed

    def _read(self, facts: dict[str, Any], path: str, item: str) -> Any:
        parts = path.replace("{item}", item).split(".")
        try:
            value: Any = facts[parts[0]][parts[1]][parts[2]]["value"]
            for part in parts[3:]:
                value = value[part]
        except (KeyError, TypeError) as error:
            msg = f"key fact not available: {path}"
            raise EvaluationError(msg) from error
        return value

    def _create(self, work: State, name: str, item: str, entry: dict[str, Any], now: int) -> None:
        try:
            check_item_id(item)
        except InvalidFactError as error:
            raise EvaluationError(str(error)) from error
        counter = f"{name}|{item}"
        generation = work["generations"].get(counter, 0) + 1
        work["generations"][counter] = generation
        # first event id keeps idempotency keys unique when a session id is reused
        suffix = f"{generation}-{fingerprint(entry['params'])}"
        parts = (work["session_id"], str(work["first_event"]), split_name(name)[1], item, suffix)
        instance_id = ".".join(parts)
        known = {"id": instance_id, "type": name, "item": item, "gen": generation, "created_at": now}
        # rules that react to the outcome of their own task would send and undo it forever
        recent = [at for at in work.setdefault("repeats", {}).get(counter, []) if at > now - DAY_SECONDS]
        looping = len(recent) >= self.catalog.tasks[name].max_repeats
        if work["paused"]:
            looping = False  # nothing is sent, so tasks replaced meanwhile are no loop
        else:
            work["repeats"][counter] = [*recent, now][-self.catalog.tasks[name].max_repeats :]
        needs = list(self.engine.depends_on.get(name, []))
        work["instances"][instance_id] = {**_blank(), **known, **entry, "looping": looping, "needs": needs}

    def _adopt(self, state: State, instance_id: str, event: Event, now: int) -> Instance | None:
        """Take up an effect of this session that its state lost, which happens after restoring a backup.

        It comes back as retired: it is undone like any unwanted effect, until then nothing else is
        sent for the same item, and its key is never used again.
        """
        parts = instance_id.split(".")
        if event["outcome"] not in ("applied", "accepted", *FAILED) or len(parts) != _ID_PARTS:
            return None
        session, first, aggregate, short, item, suffix = parts
        generation, name = suffix.split("-")[0], f"task.{aggregate}.{short}"
        mine = (session, first) == (state["session_id"], state["first_event"])
        if not mine or name not in self.catalog.tasks or not generation.isdigit():
            return None
        counter = f"{name}|{item}"
        state["generations"][counter] = max(state["generations"].get(counter, 0), int(generation))
        known = {"id": instance_id, "type": name, "item": item, "gen": int(generation), "created_at": now}
        instance = {**_blank(), **known, "retired": True, "retired_at": now, "reason": "found again after it was lost"}
        instance["needs"] = list(self.engine.depends_on.get(name, []))
        _add(instance, "invoked", "found", now)
        state["instances"][instance_id] = instance
        return instance

    def _retire(self, work: State, instance: Instance, reason: str, now: int) -> None:
        if work.get("restored") and "invoked" not in kinds(instance) and "status" not in instance["checked"]:
            _add(instance, "invoked", "assumed", now)  # may have been sent after the backup: ask first
        if "invoked" not in kinds(instance):
            del work["instances"][instance["id"]]  # never left the engine
            return
        instance.update(retired=True, reason=reason, retired_at=now)

    def _seal(self, work: State, now: int) -> None:
        goals = sorted(
            (name for name in work["outputs"] if name.startswith("goal.")),
            key=lambda name: (self.catalog.goals[name].priority is None, self.catalog.goals[name].priority or 0, name),
        )
        if not goals:
            return
        if beaten := goals[1:]:  # the lowest priority number wins; the others are only remembered
            work["outputs"][goals[0]]["value"]["overrode"] = beaten
            for name in beaten:
                del work["outputs"][name]
        keeps = self.catalog.goals[goals[0]].keeps
        for instance in list(work["instances"].values()):
            if not instance["retired"] and instance["type"] not in keeps:
                self._retire(work, instance, f"{goals[0]} reached", now)
        work["goal"], work["sealed"] = goals[0], True

    # sagas

    def _index(self, state: State, busy: Collection[str]) -> _Index:
        """Look at the retired instances once: comparing each task with all others takes minutes for thousands."""
        index = _Index(set(), {}, {})
        for old in state["instances"].values():
            if not old["retired"]:
                continue
            place, seen = (old["type"], old["item"]), kinds(old)
            if "invoked" in seen and (seen & HAPPENED or not seen & FAILED):
                index.sent.add(place)
            if old["id"] in busy or is_open(old, self.catalog):
                index.unsettled.setdefault(place, set()).add(old["id"])
                task = self._task(old)
                if task.effect == "mutating" and not task.allows_upstream_undo_first:
                    for needed in old["needs"]:
                        index.awaited.setdefault(needed, set()).add(old["id"])
        return index

    def _settle(self, instance: Instance, index: _Index) -> None:
        """A cancel just sent may be all a task needed: what waited for it may go on in the same pass."""
        if instance["retired"] and not is_open(instance, self.catalog):
            for ids in (*index.unsettled.values(), *index.awaited.values()):
                ids.discard(instance["id"])

    def _blocked(self, instance: Instance, step: Step, index: _Index) -> bool:
        if step is Step.INVOKE:
            # a looping task is shown as an issue until an operator approves or an input changes;
            # a replacement waits until the previous instance is settled
            return bool(instance.get("looping") or index.unsettled.get((instance["type"], instance["item"])))
        return bool(index.awaited.get(instance["type"]))  # dependents unwind first; irreversible ones never block

    def _advance(self, turn: _Turn) -> None:
        """Decide for every task whether to ask about it, send something or wait."""
        state = turn.state
        state["blocked"] = {}
        turn.index = self._index(state, turn.given.busy)
        for instance in list(state["instances"].values()):
            if "invoked" not in kinds(instance):
                instance["repeats"] = (instance["type"], instance["item"]) in turn.index.sent
            step = step_of(instance, self._task(instance))
            since = state["frozen_since"]
            undo = step in (Step.STATUS_UNDO, Step.COMPENSATE)
            checked = instance["checked"].get("status_undo" if undo else "status", -1)
            ask = since is not None or (state["restored"] and step is not Step.CANCEL and checked < 0)
            asks = step in (Step.STATUS, Step.STATUS_UNDO) or (ask and step in _SENDING)
            if asks and self._task(instance).supports_status:
                self._poll(turn, instance, step)
            elif step in _SENDING and self._may_send(turn, instance, step):
                self._send(turn, instance, step)

    def _may_send(self, turn: _Turn, instance: Instance, step: Step) -> bool:
        """Nothing is sent for a paused session, a running call or a task that must wait for another."""
        busy = instance["id"] in turn.given.busy
        return not (turn.state["paused"] or busy or self._blocked(instance, step, turn.index))

    def _poll(self, turn: _Turn, instance: Instance, step: Step) -> None:
        """Schedule the question of what happened to a call."""
        state, now = turn.state, turn.given.now
        if held_call(state, instance, "status", turn.given.stops):
            return
        task = self._task(instance)
        sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith("invoked")]
        undo = step in (Step.STATUS_UNDO, Step.COMPENSATE)
        query, since = "status_undo" if undo else "status", state["frozen_since"]
        checked = instance["checked"].get(query, -1)
        due = (
            now
            if turn.retry or since == now or (step in _SENDING and checked < 0)
            else max(now, (sent[-1] if sent else now) + int(task.poll_every))
        )
        command = self._command(state, instance, query, undo=undo)
        # an answer from before the latest send says nothing about it, so it is never "unchanged"
        sends = ("invoked", "cancel_invoked", "undo_invoked", "not_sent", "resend")
        latest = last_of(instance, (*_REPEATABLE, *sends))
        if checked < (since or 0):
            latest = None  # the first answer after a restore is always recorded
        schedule = {"due": due, "every": int(task.poll_every), "last": latest, "now": turn.retry or since == now}
        if passes := state["released"].get(f"{instance['type']}:status"):
            schedule["released"] = passes
        del command["params"]  # added when it runs; the state holds them already
        turn.polls.append({**command, **schedule})

    def _send(self, turn: _Turn, instance: Instance, step: Step) -> None:
        """Request, cancel or undo, unless it must wait or a stop forbids it."""
        state, now = turn.state, turn.given.now
        if step is Step.INVOKE:
            task = self._task(instance)
            sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith("invoked")]
            not_before = instance["created_at"] + int(task.dispatch_delay)
            if instance["attempts"]:
                not_before = max(not_before, sent[-1] + task.resend_delay(instance["attempts"]))
            approved = last_of(instance, ("invoked", "resend")) == "resend"  # an operator asked for it now
            if turn.hold_requests or (now < not_before and not (turn.retry or approved)):
                turn.wakes.append(not_before)
                return
        if held_call(state, instance, str(step), turn.given.stops):
            return
        if step is Step.INVOKE:
            instance["attempts"] += 1
            _add(instance, "invoked", f"send-{instance['attempts']}", now)
            turn.commands.append(self._command(state, instance, "invoke"))
            return
        undo = step is Step.COMPENSATE
        if undo:
            instance["undo_attempts"] = instance.get("undo_attempts", 0) + 1
        kind = "undo_invoked" if undo else "cancel_invoked"
        _add(instance, kind, f"{kind}-{len(instance['evidence'])}", now)
        turn.commands.append(self._command(state, instance, str(step), undo=undo))
        self._settle(instance, turn.index)

    def upcoming(
        self, state: State, now: int, *, events: Collection[Event] = (), stops: Mapping[str, int] | None = None
    ) -> list[Command]:
        """Calls a pass would make after these operator events, on a copy; the rules are not evaluated."""
        work = {**new_state(state["session_id"]), **_copy(state)}
        for event in events:
            self._record(work, event, now)
        retry = any(event.get("kind") == "retry" for event in events)
        turn = _Turn(work, _Given(now, (), stops or {}, frozen=False), hold_requests=work["eval_failed"], retry=retry)
        self._advance(turn)
        return [*turn.commands, *turn.polls]

    def _ages(self, state: State) -> list[int]:
        """When a task or cleanup gets older than its type allows, so that it is noticed."""
        times = []
        for instance in state["instances"].values():
            age = int(self.catalog.tasks[instance["type"]].max_age) + 1
            if instance["retired"]:
                if is_open(instance, self.catalog):
                    times.append(instance["retired_at"] + age)
            elif "applied" not in kinds(instance):
                times.append(instance["created_at"] + age)
        return times

    def _command(self, state: State, instance: Instance, op: str, *, undo: bool = False) -> Command:
        return {
            "op": op,
            "item": instance["item"],
            "settings": self._task(instance).activity_settings(op),
            "session_id": state["session_id"],
            "instance": instance["id"],
            "type": instance["type"],
            "params": instance["params"],
            "ref": instance.get("ref"),
            "key": f"{instance['id']}.undo" if undo else instance["id"],
            "seq": len(instance["evidence"]),
        }

    def _complete(self, state: State, now: int, wakes: list[int]) -> None:
        if state["paused"] or not state["sealed"] or issues_of(state, self.catalog):
            return
        closes = now
        for instance in state["instances"].values():
            if instance["retired"]:
                if is_open(instance, self.catalog):
                    return
            elif "applied" not in kinds(instance):
                return
            window = int(self.catalog.tasks[instance["type"]].late_window or 0)
            if instance["evidence"]:
                closes = max(closes, instance["evidence"][-1]["at"] + window)
        if closes <= now:
            state["completed"] = True
        else:
            wakes.append(closes)
