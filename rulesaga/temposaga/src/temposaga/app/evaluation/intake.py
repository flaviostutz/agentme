"""Recording events into a session state."""

import json
from typing import Any

from regosaga import (
    ENGINE_ISSUES,
    INGEST_ISSUES,
    InvalidFactError,
)
from temposaga.app.evaluation import control
from temposaga.app.evaluation.bounds import (
    MAX_ACTOR,
    MAX_FULL_REF,
    MAX_NAME,
    MAX_PROBLEM,
    MAX_REF,
    raise_issue,
    short_ref,
)
from temposaga.app.evaluation.ledger import (
    Event,
    Ledger,
    add_anomaly,
    add_evidence,
    blank,
    said,
)
from temposaga.app.evaluation.views import Instance, State
from temposaga.app.facts.catalog import TaskType, validate_value
from temposaga.app.saga.contract import Status as Statuses
from temposaga.app.saga.step import FAILED, HAPPENED, Step, doubt, kinds, partial_wanted, step_of

MAX_ORIGINAL = 10_000  # characters of a quarantined event kept for troubleshooting
_ID_PARTS = 6  # session, first event, aggregate, name, item, generation with fingerprint
_OPS = ("submit", "poll", "cancel", "compensate", "poll_undo", "reply")
_UNDO = {
    "pending": "undo_pending",
    "completed": "undo_completed",
    "partial": "undo_partial",
    "refused": "undo_refused",
    "no_effect": "undo_refused",
}
# a party took back or changed what it said: an operator may settle even a wanted task
_DOUBTS = {"contradictory_answers", "undone_while_wanted", "reference_reused", "reply_changed"}
_RESULTS = tuple(str(result) for result in Statuses)


def _known_outcome(event: Event) -> bool:
    """A party's result, or `not_sent`, which only the engine can know about its own calls."""
    return event.get("status") in _RESULTS or (event.get("status") == "not_sent" and event.get("op") != "reply")


class PoisonError(Exception):
    """One event cannot be recorded. Faults elsewhere are not the event's fault and fail the pass."""

    def __init__(self, event: Any, error: Exception, now: int) -> None:
        super().__init__(type(error).__name__)
        known = event if isinstance(event, dict) else {}
        event_id = str(known.get("id") or f"unnamed-{now}-{len(str(event))}")
        self.event = event
        self.note = {"id": event_id, "kind": "quarantined", "detail": type(error).__name__}
        if len(str(event)) <= MAX_ORIGINAL:
            self.note["original"] = event


class Intake(Ledger):
    """Turns events into evidence, facts and issues."""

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
                raise PoisonError(event, error, now) from error

    def _fits(self, state: State, value: Any) -> bool:
        return len(json.dumps(state)) + len(json.dumps(value)) <= self.full_bytes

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
            detail = {"kind": kind, "event": event["id"], "at": now, **said(event), **original}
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
        if instance is None and op != "reply" and event["status"] in ("not_found", "unknown"):
            return  # own question about a task that was dropped meanwhile: there is nothing to undo
        full = event.get("external_id")
        if isinstance(full, str) and len(full) > MAX_REF:
            event = {**event, "external_id": short_ref(full)}
        if instance is None:
            self._report_unknown(state, instance_id, event, now)
            return
        if event.get("external_id") != full:
            self._note_cut_ref(instance, str(full), event, now)
        self._record_news(state, instance, op, event, now)

    def _note_cut_ref(self, instance: Instance, full: str, event: Event, now: int) -> None:
        """Show an operator a reference that was too long to store: the connector only gets the short one."""
        noted = any(a["kind"] == "reference_cut" for a in instance["anomalies"])
        if noted or any(e.get("external_id") == event["external_id"] for e in instance["evidence"]):
            return
        add_anomaly(
            instance,
            "reference_cut",
            event["id"],
            now,
            external_id=event["external_id"],
            full_external_id=full[:MAX_FULL_REF],
        )

    def _record_news(self, state: State, instance: Instance, op: str, event: Event, now: int) -> None:
        result, external_id, event_id = event["status"], event.get("external_id"), event["id"]
        if result == "not_sent":
            # no worker took the call, so nothing happened; a poll that was not asked says nothing
            if op in ("submit", "compensate"):
                add_evidence(instance, "not_sent", event_id, now, external_id, **said(event))
            elif op == "cancel":
                add_evidence(instance, "cancel_unknown", event_id, now, external_id, **said(event))
            return
        if result == "not_found":
            # counted from the end of the call: its request may still be on the way
            sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith(("submitted", "unknown"))]
            if sent and now - sent[-1] < self._task(instance).visibility_delay:
                return
        if op in ("poll", "poll_undo") and not self._found(instance, op, result, now):
            return
        if op in ("compensate", "poll_undo"):
            add_evidence(instance, _UNDO.get(result, result), event_id, now, external_id, **said(event))
            if result in ("completed", "partial") and not instance["retired"]:
                if event.get("compared") and state.get("frozen_since"):
                    # after a restore: this engine undid it in the time the backup does not know
                    self._retire(state, instance, "undone before the restore", now)
                else:
                    add_anomaly(instance, "undone_while_wanted", event_id, now)
        else:
            self._record_answer(state, instance, op, event, now)

    def _report_unknown(self, state: State, instance_id: str, event: Event, now: int) -> None:
        reported = state["issues"].get(INGEST_ISSUES, {}).get(instance_id, [])
        if all(known.get("external_id") != event.get("external_id") for known in reported):
            told = {"status": event["status"], "external_id": event.get("external_id"), "at": now, **said(event)}
            detail = {"kind": "unknown_instance", "event": event["id"], **told}
            raise_issue(state, INGEST_ISSUES, instance_id, detail)

    def _found(self, instance: Instance, op: str, result: str, now: int) -> bool:
        """Note that the party was asked. After a restore it may know a call this state has no record of."""
        sent = "undo_submitted" if op == "poll_undo" else "submitted"
        if result == "unknown":
            return sent in kinds(instance)
        instance["checked"][op] = now
        if sent not in kinds(instance) and result != "not_found":
            add_evidence(instance, sent, "found", now)
        return True

    def _record_answer(self, state: State, instance: Instance, op: str, event: Event, now: int) -> None:
        result, external_id, event_id, before = event["status"], event.get("external_id"), event["id"], kinds(instance)
        if result == "pending" and op == "submit" and self._task(instance).mode == "sync":
            add_anomaly(instance, "sync_accepted", event_id, now)
        if result in ("completed", "partial"):
            self._record_applied(state, instance, event, now)
        elif op != "cancel" or result in ("no_effect", "not_found"):
            add_evidence(instance, result, event_id, now, external_id, **said(event))
        elif result == "unknown":
            add_evidence(instance, "cancel_unknown", event_id, now, external_id, **said(event))
        if op == "poll" and instance["retired"] and before & HAPPENED and before & FAILED:
            fate = {"completed": "confirmed", "partial": "confirmed", "pending": None, "unknown": None}.get(
                result, "denied"
            )
            if fate:
                add_evidence(instance, fate, event_id, now, external_id, **said(event))
        # whichever came first, because messages overtake each other
        failed = (result in FAILED or result == "not_found") and before & HAPPENED
        happened = result in ("completed", "partial") and before & FAILED and not before & HAPPENED
        if not instance["retired"] and (failed or happened):
            add_anomaly(instance, "contradictory_answers", event_id, now, said=result)
        if op != "cancel":
            instance["external_id"] = instance["external_id"] or external_id

    def _record_applied(self, state: State, instance: Instance, event: Event, now: int) -> None:
        """The effect exists, whoever told it first and even when its reply cannot be read."""
        task, external_id, event_id, seen = self._task(instance), event.get("external_id"), event["id"], kinds(instance)
        others = {e["external_id"] for e in instance["evidence"] if e["kind"] in HAPPENED and e["external_id"]} - {
            external_id
        }
        if external_id and others:
            add_anomaly(instance, "duplicate_reply", event_id, now, external_id=external_id, **said(event))
            return
        if event.get("final") and "final" not in seen:
            add_evidence(instance, "final", event_id, now, external_id)
        data = event.get("output")
        said_now = event["status"]
        if seen & {"completed", "partial"}:
            if said_now not in seen and not instance["retired"]:
                add_anomaly(instance, "contradictory_answers", event_id, now, said=said_now)
            old = instance.get("reply") or {}
            changed = sorted(k for k in old if isinstance(data, dict) and k in data and data[k] != old[k])
            if changed and not instance["retired"]:
                add_anomaly(instance, "reply_changed", event_id, now, external_id=external_id, fields=changed)
            return
        # the reference of the effect replaces the one of an earlier step, such as an authorisation
        instance["external_id"] = external_id or instance["external_id"]
        if "settled" in seen:
            add_anomaly(instance, "effect_after_settlement", event_id, now, external_id=external_id)
        self._check_reuse(state, instance, event, now)
        problem = self._unreadable(task, event) or (None if self._fits(state, data) else "the session is full")
        if problem:
            add_anomaly(instance, "invalid_reply", event_id, now, external_id=external_id, detail=problem)
            if "completed_invalid" not in seen:
                add_evidence(instance, "completed_invalid", event_id, now, external_id, **said(event))
            return
        add_evidence(instance, said_now, event_id, now, external_id, **said(event))
        instance["reply"] = data or {}
        if said_now == "partial" and not instance["retired"]:
            # hidden from rules: nothing may treat a part as the whole until an operator decided
            add_anomaly(instance, "partial_effect", event_id, now, external_id=external_id)

    def _unreadable(self, task: TaskType, event: Event) -> str | None:
        """Why the reply of an effect cannot be used, if so."""
        data = event.get("output")
        if event.get("unreadable"):
            return event["unreadable"]
        if data is not None and len(json.dumps(data)) > task.max_reply_bytes:
            return f"reply larger than {task.max_reply_bytes} bytes"
        try:
            if data is not None or task.reply_model is not None:
                validate_value(task.reply_model, data or {}, unknown=True)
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
            refs = (
                {e["external_id"] for e in other["evidence"] if e["kind"] in HAPPENED and e["external_id"]}
                if same
                else ()
            )
            if event.get("external_id") in refs:
                add_anomaly(
                    instance, "reference_reused", event["id"], now, external_id=event["external_id"], other=other["id"]
                )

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
            return self._approve(state, instance, event, now)
        if kind == "settle":
            if not instance["retired"]:
                # rules would ask again in an open session; after the goal nobody else can close it.
                # A party that took back its answer is different: then asking again is what is needed
                doubted = any(a["kind"] in _DOUBTS for a in instance["anomalies"])
                if not doubted and (not state["sealed"] or "completed" in seen):
                    return False
                self._retire(state, instance, "settled by an operator", now)
            add_evidence(instance, "settled", event["id"], now)
        elif step is Step.KEEP:
            instance["resolved"] = True
        elif not instance["retired"] and seen & FAILED and not seen & HAPPENED:
            # accept the failure: rules ask again when the task is still needed
            self._retire(state, instance, "failure resolved by an operator", now)
        # a part that is still wanted stays visible until it is accepted or undone
        keep = partial_wanted(instance)
        instance["anomalies"] = [a for a in instance["anomalies"] if keep and a["kind"] == "partial_effect"]
        instance.pop("suppressed", None)
        return True

    def _approve(self, state: State, instance: Instance, event: Event, now: int) -> bool:
        """Apply an operator approval; False when nothing is waiting for one."""
        if partial_wanted(instance):
            # the operator accepts the part: its reply is given to the rules
            add_evidence(instance, "completed", event["id"], now, instance["external_id"])
            instance["anomalies"] = [a for a in instance["anomalies"] if a["kind"] != "partial_effect"]
            return True
        step, seen = step_of(instance, self._task(instance)), kinds(instance)
        if step is Step.SUBMIT and instance.get("looping"):
            instance["looping"], state["repeats"] = False, {}
            return True
        again = step in (Step.POLL, Step.POLL_UNDO, Step.WAIT_APPROVAL) and doubt(instance, self._task(instance))
        if step is Step.WAIT_APPROVAL or again:
            add_evidence(instance, "resend" if again else "approved", event["id"], now)
            return True
        return bool(seen & {"approved", "resend"})

    def _undo(self, state: State, instance: Instance, event: Event, now: int) -> bool:
        """Retire one task of a finished case, so that its effect is compensated like any unwanted one."""
        if instance["retired"] and instance["reason"] == control.UNDONE:
            return True  # asking twice changes nothing
        if control.undo_problem(state, instance, self.catalog):
            return False
        if self._task(instance).compensation == "approval":
            add_evidence(instance, "approved", event["id"], now)  # the operator who asks is the one who approves
        self._retire(state, instance, control.UNDONE, now)
        return True

    def _adopt(self, state: State, instance_id: str, event: Event, now: int) -> Instance | None:
        """Take up an effect of this session that its state lost, which happens after restoring a backup.

        It comes back as retired: it is undone like any unwanted effect, until then nothing else is
        sent for the same item, and its key is never used again.
        """
        parts = instance_id.split(".")
        if event["status"] not in ("completed", "partial", "pending", *FAILED) or len(parts) != _ID_PARTS:
            return None
        session, first, aggregate, short, item, suffix = parts
        generation, name = suffix.split("-")[0], f"task.{aggregate}.{short}"
        mine = (session, first) == (state["session_id"], state["first_event"])
        if not mine or name not in self.catalog.tasks or not generation.isdigit():
            return None
        counter = f"{name}|{item}"
        state["generations"][counter] = max(state["generations"].get(counter, 0), int(generation))
        known = {"id": instance_id, "type": name, "item": item, "gen": int(generation), "created_at": now}
        instance = {**blank(), **known, "retired": True, "retired_at": now, "reason": "found again after it was lost"}
        instance["needs"] = list(self.engine.depends_on.get(name, []))
        add_evidence(instance, "submitted", "found", now)
        state["instances"][instance_id] = instance
        return instance
