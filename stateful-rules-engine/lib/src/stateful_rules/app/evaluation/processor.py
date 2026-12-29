"""One atomic processing pass: record events, evaluate rules, reconcile tasks, advance sagas.

Pure and deterministic: the only inputs are the state, the events and `now`.
"""

import json
from collections.abc import Collection
from typing import Any, NamedTuple

from stateful_rules.app.evaluation.ports import EvaluationError, RulesEngine
from stateful_rules.app.evaluation.views import Instance, State, is_open, issues_of, project
from stateful_rules.app.facts.catalog import GOAL_FIELDS, Catalog, TaskType, validate_value
from stateful_rules.app.facts.naming import InvalidFactError, check_item_id, fingerprint, split_name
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
_ID_PARTS = 5  # session, first event, domain, item, generation with fingerprint
_OPS = ("request", "status", "cancel", "compensate", "status_undo", "reply")
_ACTIONS = (Step.REQUEST, Step.CANCEL, Step.COMPENSATE)
_UNDO = {
    "accepted": "undo_accepted",
    "applied": "undo_applied",
    "refused": "undo_refused",
    "not_applied": "undo_refused",
}
# a party took back or changed what it said: an operator may settle even a wanted task
_DOUBTS = {"contradictory_answers", "undone_while_wanted", "reference_reused", "reply_changed"}
_RESULTS = tuple(str(result) for result in Outcomes)


def new_state(session_id: str) -> State:
    """State of a session before its first event."""
    check_item_id(session_id)
    return {
        "session_id": session_id,
        "first_event": None,
        "rules": None,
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
        "schema": None,  # version of the stored data, taken from the first worker
        "held": [],  # events waiting until the stored data can be brought to the worker's schema
    }


def _copy(state: State) -> State:
    """States are plain JSON, which copies many times faster this way than with copy.deepcopy."""
    return json.loads(json.dumps(state))


def _raise_issue(state: State, name: str, key: str, event: dict[str, Any]) -> None:
    events = state["issues"].setdefault(name, {}).setdefault(key, [])
    if event not in events:
        events.append(event)


def _blank() -> Instance:
    """Fields of a task instance before anything is known about it."""
    empty: Instance = {"params": {}, "rule": "", "keys": {}, "retired": False, "reason": None, "evidence": []}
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


class Processor:
    """Applies events to a session state with one catalog and one ruleset."""

    def __init__(self, catalog: Catalog, engine: RulesEngine, *, max_state_bytes: int = HOLD_BYTES) -> None:
        self.catalog = catalog
        self.engine = engine
        self.max_state_bytes = min(max_state_bytes, HOLD_BYTES)
        self.full_bytes = FULL_BYTES

    def process(
        self, state: State, events: list[Event], now: int, *, busy: Collection[str] = (), frozen: bool = False
    ) -> Result:
        """Return the new state, commands to run now, polls to schedule and the next wake time.

        busy: instances with a call in progress; nothing new is decided about them until it ends.
        frozen: send nothing and ask the parties what they know, as needed after restoring a backup.
        """
        events = [*state.get("held", []), *events]
        state = {**state, "held": []}
        while True:
            try:
                return self._process(state, events, now, busy, frozen=frozen)
            except _PoisonError as poison:  # the given state is untouched: start over without that event
                events = [poison.note if event is poison.event else event for event in events]

    def _process(self, state: State, events: list[Event], now: int, busy: Collection[str], *, frozen: bool) -> Result:
        lacking = {i["type"] for i in state["instances"].values()} - set(self.catalog.tasks)
        if lacking:
            msg = f"this worker does not know the task types {sorted(lacking)} of the session"
            raise EvaluationError(msg)
        # stored data is upgraded first, so a change of shape is not mistaken for a change of value
        state, failure = self._migrate(_copy(state))
        state["issues"].setdefault("issue.engine", {}).pop("pass_failed", None)
        state["completed"] = False  # an event delivered while completing may reopen work
        if failure:
            return self._hold(state, events, now, failure)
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
        del state["seen"][:-MAX_SEEN]
        state["frozen_since"] = (state.get("frozen_since") or now) if frozen else None
        # from then on a party may know calls that this state lost: ask before the first send of each task
        state["restored"] = state.get("restored", False) or frozen
        held = False
        if not state["sealed"]:
            state, held = self._evaluate(state, now)
        over_cap = self._check_size(state)
        commands, polls, wakes = self._advance(state, now, busy, hold_requests=held or over_cap)
        if held or frozen:
            wakes.append(now + RETRY_EVERY)  # a new deployment may fix it without any new event
        if not state["sealed"]:
            wakes += [
                timer["started_at"] + timer["seconds"]
                for items in state["timers"].values()
                for timer in items.values()
                if timer.get("fired_at") is None
            ]
        self._complete(state, now, wakes)
        future = [wake for wake in wakes if wake > now]
        return {"state": state, "commands": commands, "polls": polls, "wake_at": min(future, default=None)}

    def _fits(self, state: State, value: Any) -> bool:
        return len(json.dumps(state)) + len(json.dumps(value)) <= self.full_bytes

    def _check_size(self, state: State) -> bool:
        """Over the size cap no new task is requested; events are always accepted."""
        engine_issues = state["issues"].setdefault("issue.engine", {})
        engine_issues.pop("state_size", None)
        over = len(json.dumps(state)) > self.max_state_bytes
        if over:
            engine_issues["state_size"] = [{"kind": "state_size_over_cap", "cap": self.max_state_bytes}]
        return over

    # events

    def _hold(self, state: State, events: list[Event], now: int, failure: str) -> Result:
        """Apply nothing while the stored data has another schema than this worker: keep the events."""
        for event in events:
            check = isinstance(event, dict) and event.get("kind") == "check"
            if not check and event not in state["held"]:
                state["held"].append(event)
        detail = {"kind": "migration_failed", "detail": failure, "held": len(state["held"])}
        detail |= {"session_schema": state["schema"], "worker_schema": self.catalog.schema_version}
        state["issues"]["issue.engine"]["migration_failed"] = [detail]
        if len(json.dumps(state)) > self.full_bytes:
            msg = f"the events waiting for a migration need more than {self.full_bytes} bytes"
            raise EvaluationError(msg)  # they stay queued outside the state
        return {"state": state, "commands": [], "polls": [], "wake_at": now + RETRY_EVERY}

    def _migrate(self, state: State) -> tuple[State, str]:
        """Bring all stored data to the worker's schema, or none of it; returns why it could not."""
        state["issues"].setdefault("issue.engine", {}).pop("migration_failed", None)
        stored, target = state.get("schema"), self.catalog.schema_version
        if stored is None and (state["facts"] or state["instances"]):
            stored = 1
        if stored is None or stored == target:
            state["schema"] = target
            return state, ""
        state["schema"] = stored
        if stored > target:
            return state, f"the session has schema {stored}, newer than the {target} of this worker"
        try:
            return self._upgrade(state, stored, target), ""
        except InvalidFactError as error:  # our own messages hold names only
            return state, str(error)
        except Exception as error:  # noqa: BLE001 - project migration code may raise anything
            return state, f"a migration failed: {type(error).__name__}"

    def _upgrade(self, state: State, stored: int, target: int) -> State:
        work, changed = _copy(state), set()
        for version in range(stored, target):
            if version not in self.catalog.migrations:
                msg = f"no migration from schema {version}"
                raise InvalidFactError(msg)
            for name, step in self.catalog.migrations[version].items():
                kind, domain = split_name(name)
                changed.add(name)
                if kind == "input" and name in work["facts"]:
                    value = step(work["facts"][name]["value"])
                    if value is None:
                        del work["facts"][name]
                    else:
                        work["facts"][name]["value"] = value
                if kind == "goal" and work["sealed"] and name in work["outputs"]:
                    value = work["outputs"][name]["value"]
                    own = {key: value.pop(key) for key in GOAL_FIELDS if key in value}
                    work["outputs"][name]["value"] = {**(step(value) or {}), **own}
                for instance in work["instances"].values():
                    if kind == "reply" and instance["type"] == f"task.{domain}" and "reply" in instance:
                        instance["reply"] = step(instance["reply"])
        self._check_stored(work)
        self._rebase_keys(state, work, changed)
        work["schema"] = target
        return work

    def _check_stored(self, state: State) -> None:
        """Every stored value fits its model, whether or not a migration touched it."""
        stored = [(name, envelope["value"]) for name, envelope in state["facts"].items()]
        stored += [
            (f"reply.{split_name(i['type'])[1]}", i["reply"]) for i in state["instances"].values() if "reply" in i
        ]
        if state["sealed"]:
            stored += [
                (name, {key: v for key, v in output["value"].items() if key not in GOAL_FIELDS})
                for name, output in state["outputs"].items()
                if name.startswith("goal.")
            ]
        for name, value in stored:
            kind, domain = split_name(name)
            declared = self.catalog.tasks.get(f"task.{domain}") if kind == "reply" else None
            declared = declared or (self.catalog.goals if kind == "goal" else self.catalog.facts).get(name)
            if declared is None:
                msg = f"{name} is stored but no longer declared"
                raise InvalidFactError(msg)
            try:
                validate_value(getattr(declared, "reply_model" if kind == "reply" else "model"), value)
            except InvalidFactError as error:
                msg = f"{name}: {error}"
                raise InvalidFactError(msg) from error

    def _task(self, instance: Instance) -> TaskType:
        return self.catalog.tasks[instance["type"]]

    def _rebase_keys(self, before: State, after: State, migrated: set[str]) -> None:
        """Re-read the migrated key values of tasks that were up to date; the others must still retire."""
        old = project(before, self.catalog, before["outputs"], before["timers"])
        new = project(after, self.catalog, after["outputs"], after["timers"])

        def touched(path: str) -> bool:
            return ".".join(path.split(".")[:2]) in migrated

        for instance in after["instances"].values():
            keys, item = instance["keys"], instance["item"]
            if instance["retired"] or any(touched(p) and self._read(old, p, item) != v for p, v in keys.items()):
                continue
            paths = self._task(instance).key_facts
            kept = {p: v for p, v in keys.items() if p in paths and not touched(p)}
            instance["keys"] = kept | {p: self._read(new, p, item) for p in paths if touched(p)}

    def _record(self, state: State, event: Event, now: int) -> None:
        kind = event.get("kind")
        if kind == "input":
            self._record_input(state, event, now)
        elif kind == "outcome" and event.get("op") in _OPS and event.get("outcome") in _RESULTS:
            self._record_outcome(state, event, now)
        elif kind in ("approve", "settle", "resolve"):
            self._record_operator(state, event, now)
        elif kind == "reopen":
            state["sealed"], state["goal"] = False, None
            state["issues"].get("issue.engine", {}).pop("input_after_seal", None)
            self._audit(state, event, now)
        else:
            kind = "quarantined" if kind == "quarantined" else "unknown_event"
            original = {"original": event["original"]} if "original" in event else {}
            detail = {"kind": kind, "event": event["id"], "at": now, **_said(event), **original}
            _raise_issue(state, "issue.ingest", event["id"], detail)

    def _audit(self, record: dict[str, Any], event: Event, now: int) -> None:
        """Remember who decided what, on the session or on a task instance."""
        entry = {"kind": event["kind"], "at": now, "actor": event.get("actor", ""), "evidence": event.get("evidence")}
        record.setdefault("operator", []).append({**entry, "target": event.get("instance", "")})

    def _record_input(self, state: State, event: Event, now: int) -> None:
        name, value = event.get("name", ""), event.get("value")
        try:
            self.catalog.validate_input(name, value)
        except InvalidFactError as error:
            detail = {"kind": "invalid_input", "event": event["id"], "detail": str(error)}
            _raise_issue(state, "issue.ingest", event["id"], detail)
            return
        if not self._fits(state, value):
            detail = {"kind": "input_not_stored", "event": event["id"], "name": name, "bytes": len(json.dumps(value))}
            _raise_issue(state, "issue.ingest", event["id"], detail)
            return
        previous = state["facts"].get(name, {})
        sequence, newest = event.get("sequence"), previous.get("sequence")
        if sequence is not None and newest is not None and sequence <= newest:
            return  # overtaken by a newer value from the same source
        state["facts"][name] = {
            "value": value,
            "version": previous.get("version", 0) + 1,
            "sequence": newest if sequence is None else sequence,
            "source": {"event": event["id"], "at": now},
        }
        if previous.get("value") != value:
            state["repeats"] = {}
        if state["sealed"] and previous.get("value") != value:
            _raise_issue(state, "issue.engine", "input_after_seal", {"kind": "input_after_seal", "event": event["id"]})

    def _record_outcome(self, state: State, event: Event, now: int) -> None:
        instance_id, op = str(event.get("instance", "")), event["op"]
        if instance_id.endswith(".undo"):
            instance_id, op = instance_id.removesuffix(".undo"), "compensate" if op == "reply" else op
        instance = state["instances"].get(instance_id) or self._adopt(state, instance_id, event, now)
        if instance is None and op != "reply" and event["outcome"] in ("not_found", "unknown"):
            return  # own question about a task that was dropped meanwhile: there is nothing to undo
        if instance is None:
            self._report_unknown(state, instance_id, event, now)
            return
        self._record_news(state, instance, op, event, now)

    def _record_news(self, state: State, instance: Instance, op: str, event: Event, now: int) -> None:
        result, ref, event_id = event["outcome"], event.get("ref"), event["id"]
        if result == "not_found":
            # counted from the end of the call: its request may still be on the way
            sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith(("requested", "unknown"))]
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
        reported = state["issues"].get("issue.ingest", {}).get(instance_id, [])
        if all(known.get("ref") != event.get("ref") for known in reported):
            told = {"outcome": event["outcome"], "ref": event.get("ref"), "at": now, **_said(event)}
            detail = {"kind": "unknown_instance", "event": event["id"], **told}
            _raise_issue(state, "issue.ingest", instance_id, detail)

    def _found(self, instance: Instance, op: str, result: str, now: int) -> bool:
        """Note that the party was asked. After a restore it may know a call this state has no record of."""
        sent = "undo_requested" if op == "status_undo" else "requested"
        if result == "unknown":
            return sent in kinds(instance)
        instance["checked"][op] = now
        if sent not in kinds(instance) and result != "not_found":
            _add(instance, sent, "found", now)
        return True

    def _record_answer(self, state: State, instance: Instance, op: str, event: Event, now: int) -> None:
        result, ref, event_id, before = event["outcome"], event.get("ref"), event["id"], kinds(instance)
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
            rejected = {"kind": f"{kind}_rejected", "event": event["id"], "actor": event.get("actor", "")}
            _raise_issue(state, "issue.ingest", event["id"], rejected)
        else:
            self._audit(instance, event, now)

    def _decide(self, state: State, instance: Instance, event: Event, now: int) -> bool:
        """Apply an operator decision to a task instance; False when it does not fit its situation."""
        kind, step, seen = event["kind"], step_of(instance, self._task(instance)), kinds(instance)
        if kind == "approve":
            if step is Step.REQUEST and instance.get("looping"):
                instance["looping"], state["repeats"] = False, {}
                return True
            again = step in (Step.STATUS, Step.STATUS_UNDO) and doubt(instance, self._task(instance))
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

    # rules

    def _evaluate(self, state: State, now: int) -> tuple[State, bool]:
        pinned = state["rules"]
        state["issues"].setdefault("issue.engine", {}).pop("rules_mismatch", None)
        mine = (self.engine.version, self.engine.digest)
        if pinned and (mine[0] < pinned["version"] or (mine[0] == pinned["version"] and mine[1] != pinned["hash"])):
            # an older worker, or other rules under the same version, never touch the session
            detail = {"kind": "rules_mismatch", "session": pinned, "worker": {"version": mine[0], "hash": mine[1]}}
            state["issues"]["issue.engine"]["rules_mismatch"] = [detail]
            return state, True
        work = _copy(state)
        engine_issues = work["issues"].setdefault("issue.engine", {})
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
            state["issues"].setdefault("issue.engine", {})["evaluation_failed"] = [detail]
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
        work["rules"] = {"version": self.engine.version, "hash": self.engine.digest}
        self._seal(work, now)

    def _fixpoint(self, work: State, now: int) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
        outputs: dict[str, Any] = {}
        timers: dict[str, Any] = {}
        for _ in range(MAX_PASSES):
            result = self.engine.evaluate(project(work, self.catalog, outputs, timers))
            new_outputs, new_timers = self._collect(work, result.emits, now)
            if new_outputs == outputs and new_timers == timers:
                return outputs, timers, result.tasks
            outputs, timers = new_outputs, new_timers
        msg = "rule outputs did not converge"
        raise EvaluationError(msg)

    def _goal_value(self, name: str, given: Any) -> dict[str, Any]:
        """The aspects a rule gives a goal, with its priority."""
        if not isinstance(given, dict):
            msg = f"the value of {name} must be an object with its attributes"
            raise EvaluationError(msg)
        return {**given, "priority": self.catalog.goals[name].priority}

    def _collect(self, work: State, emits: list[dict[str, Any]], now: int) -> tuple[dict[str, Any], dict[str, Any]]:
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
                if fired is None and now >= started + value["seconds"]:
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
            value: Any = facts[parts[0]][parts[1]]["value"]
            for part in parts[2:]:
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
        work["repeats"][counter] = [*recent, now][-self.catalog.tasks[name].max_repeats :]
        work["instances"][instance_id] = {**_blank(), **known, **entry, "looping": looping}

    def _adopt(self, state: State, instance_id: str, event: Event, now: int) -> Instance | None:
        """Take up an effect of this session that its state lost, which happens after restoring a backup.

        It comes back as retired: it is undone like any unwanted effect, until then nothing else is
        sent for the same item, and its key is never used again.
        """
        parts = instance_id.split(".")
        if event["outcome"] not in ("applied", "accepted", *FAILED) or len(parts) != _ID_PARTS:
            return None
        session, first, domain, item, suffix = parts
        generation, name = suffix.split("-")[0], f"task.{domain}"
        mine = (session, first) == (state["session_id"], state["first_event"])
        if not mine or name not in self.catalog.tasks or not generation.isdigit():
            return None
        counter = f"{name}|{item}"
        state["generations"][counter] = max(state["generations"].get(counter, 0), int(generation))
        known = {"id": instance_id, "type": name, "item": item, "gen": int(generation), "created_at": now}
        instance = {**_blank(), **known, "retired": True, "retired_at": now, "reason": "found again after it was lost"}
        _add(instance, "requested", "found", now)
        state["instances"][instance_id] = instance
        return instance

    def _retire(self, work: State, instance: Instance, reason: str, now: int) -> None:
        if work.get("restored") and "requested" not in kinds(instance) and "status" not in instance["checked"]:
            _add(instance, "requested", "assumed", now)  # may have been sent after the backup: ask first
        if "requested" not in kinds(instance):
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
            if "requested" in seen and (seen & HAPPENED or not seen & FAILED):
                index.sent.add(place)
            if old["id"] in busy or is_open(old, self.catalog):
                index.unsettled.setdefault(place, set()).add(old["id"])
                if self._task(old).effect == "mutating":
                    for needed in self._task(old).depends_on:
                        index.awaited.setdefault(needed, set()).add(old["id"])
        return index

    def _settle(self, instance: Instance, index: _Index) -> None:
        """A cancel just sent may be all a task needed: what waited for it may go on in the same pass."""
        if instance["retired"] and not is_open(instance, self.catalog):
            for ids in (*index.unsettled.values(), *index.awaited.values()):
                ids.discard(instance["id"])

    def _blocked(self, instance: Instance, step: Step, index: _Index) -> bool:
        if step is Step.REQUEST:
            # a looping task is shown as an issue until an operator approves or an input changes;
            # a replacement waits until the previous instance is settled
            return bool(instance.get("looping") or index.unsettled.get((instance["type"], instance["item"])))
        return bool(index.awaited.get(instance["type"]))  # dependents unwind first; irreversible ones never block

    def _advance(
        self, state: State, now: int, busy: Collection[str], *, hold_requests: bool
    ) -> tuple[list[Command], list[Command], list[int]]:
        commands: list[Command] = []
        polls: list[Command] = []
        wakes: list[int] = []
        index = self._index(state, busy)
        for instance in list(state["instances"].values()):
            task = self._task(instance)
            if "requested" not in kinds(instance):
                instance["repeats"] = (instance["type"], instance["item"]) in index.sent
            step = step_of(instance, task)
            sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith("requested")]
            undo = step in (Step.STATUS_UNDO, Step.COMPENSATE)
            query, since = "status_undo" if undo else "status", state["frozen_since"]
            checked = instance["checked"].get(query, -1)
            ask = since is not None or (state["restored"] and step is not Step.CANCEL and checked < 0)
            if step in (Step.STATUS, Step.STATUS_UNDO) or (ask and step in _ACTIONS):
                due = (
                    now
                    if since == now or (step in _ACTIONS and checked < 0)
                    else max(now, (sent[-1] if sent else now) + int(task.poll_every))
                )
                command = self._command(state, instance, query, undo=undo)
                # an answer from before the latest send says nothing about it, so it is never "unchanged"
                sends = ("requested", "cancel_requested", "undo_requested", "resend")
                latest = last_of(instance, (*_REPEATABLE, *sends))
                if checked < (since or 0):
                    latest = None  # the first answer after a restore is always recorded
                schedule = {"due": due, "every": int(task.poll_every), "last": latest, "now": since == now}
                del command["params"]  # added when it runs; the state holds them already
                polls.append({**command, **schedule})
                continue
            if step not in _ACTIONS or instance["id"] in busy or self._blocked(instance, step, index):
                continue
            if step is Step.REQUEST:
                not_before = instance["created_at"] + int(task.dispatch_delay)
                if instance["attempts"]:
                    not_before = max(not_before, sent[-1] + int(task.poll_every))
                if hold_requests or now < not_before:
                    wakes.append(not_before)
                    continue
                instance["attempts"] += 1
                _add(instance, "requested", f"send-{instance['attempts']}", now)
                commands.append(self._command(state, instance, "request"))
                continue
            undo = step is Step.COMPENSATE
            if undo:
                instance["undo_attempts"] = instance.get("undo_attempts", 0) + 1
            kind = "undo_requested" if undo else "cancel_requested"
            _add(instance, kind, f"{kind}-{len(instance['evidence'])}", now)
            commands.append(self._command(state, instance, str(step), undo=undo))
            self._settle(instance, index)
        return commands, polls, wakes

    def _command(self, state: State, instance: Instance, op: str, *, undo: bool = False) -> Command:
        return {
            "op": op,
            "session_id": state["session_id"],
            "instance": instance["id"],
            "type": instance["type"],
            "params": instance["params"],
            "ref": instance.get("ref"),
            "key": f"{instance['id']}.undo" if undo else instance["id"],
            "seq": len(instance["evidence"]),
        }

    def _complete(self, state: State, now: int, wakes: list[int]) -> None:
        if not state["sealed"] or issues_of(state, self.catalog):
            return
        closes = now
        for instance in state["instances"].values():
            if instance["retired"]:
                if is_open(instance, self.catalog):
                    return
            elif "applied" not in kinds(instance):
                return
            window = int(self.catalog.tasks[instance["type"]].late_window)
            if instance["evidence"]:
                closes = max(closes, instance["evidence"][-1]["at"] + window)
        if closes <= now:
            state["completed"] = True
        else:
            wakes.append(closes)
