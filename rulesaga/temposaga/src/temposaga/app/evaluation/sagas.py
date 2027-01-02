"""Deciding for every task whether to ask about it, send something or wait."""

from collections.abc import Collection, Mapping
from typing import NamedTuple

from temposaga.app.evaluation.calls import setting_of, slim_call
from temposaga.app.evaluation.control import held_call
from temposaga.app.evaluation.ledger import (
    REPEATABLE,
    Command,
    Ledger,
    add_evidence,
)
from temposaga.app.evaluation.views import Instance, State, is_open
from temposaga.app.saga.step import FAILED, HAPPENED, Step, kinds, last_of, step_of

_SENDING = (Step.SUBMIT, Step.CANCEL, Step.COMPENSATE)


class _Index(NamedTuple):
    """What retired instances mean for others: items sent before, items not yet settled, types that must wait."""

    sent: set[tuple[str, str]]
    unsettled: dict[tuple[str, str], set[str]]  # place -> ids that still need cleanup
    awaited: dict[str, set[str]]  # task type -> ids of dependents that must unwind first


class Given(NamedTuple):
    """What a pass is told besides the state and the events."""

    now: int
    busy: Collection[str]
    stops: Mapping[str, int]
    frozen: bool


class Turn:
    """What one look at all tasks decides."""

    def __init__(self, state: State, given: Given, *, hold_requests: bool, retry: bool, acted: bool) -> None:
        self.state, self.given = state, given
        self.hold_requests, self.retry = hold_requests, retry
        self.acted = acted  # an operator did something: ask the parties at once
        self.index = _Index(set(), {}, {})
        self.commands: list[Command] = []
        self.polls: list[Command] = []
        self.wakes: list[int] = []
        self.settings: dict[str, dict] = {}  # activity settings of the calls, by `<task type>:<op>`


class Sagas(Ledger):
    """Advances the task instances."""

    def _index(self, state: State, busy: Collection[str]) -> _Index:
        """Look at the retired instances once: comparing each task with all others takes minutes for thousands."""
        index = _Index(set(), {}, {})
        for old in state["instances"].values():
            if not old["retired"]:
                continue
            place, seen = (old["type"], old["item"]), kinds(old)
            if "submitted" in seen and (seen & HAPPENED or not seen & FAILED):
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
        if step is Step.SUBMIT:
            # a looping task is shown as an issue until an operator approves or an input changes;
            # a replacement waits until the previous instance is settled
            return bool(instance.get("looping") or index.unsettled.get((instance["type"], instance["item"])))
        return bool(index.awaited.get(instance["type"]))  # dependents unwind first; irreversible ones never block

    def _advance(self, turn: Turn) -> None:
        """Decide for every task whether to ask about it, send something or wait."""
        state = turn.state
        state["blocked"] = {}
        turn.index = self._index(state, turn.given.busy)
        for instance in list(state["instances"].values()):
            if "submitted" not in kinds(instance):
                instance["repeats"] = (instance["type"], instance["item"]) in turn.index.sent
            step = step_of(instance, self._task(instance))
            since = state["frozen_since"]
            undo = step in (Step.POLL_UNDO, Step.COMPENSATE)
            checked = instance["checked"].get("poll_undo" if undo else "poll", -1)
            ask = since is not None or (state["restored"] and step is not Step.CANCEL and checked < 0)
            asks = step in (Step.POLL, Step.POLL_UNDO) or (ask and step in _SENDING)
            if asks and self._task(instance).supports_poll:
                self._poll(turn, instance, step)
            elif step in _SENDING and self._may_send(turn, instance, step):
                self._send(turn, instance, step)

    def _may_send(self, turn: Turn, instance: Instance, step: Step) -> bool:
        """Nothing is sent for a paused session, a running call or a task that must wait for another."""
        busy = instance["id"] in turn.given.busy
        return not (turn.state["paused"] or busy or self._blocked(instance, step, turn.index))

    def _poll(self, turn: Turn, instance: Instance, step: Step) -> None:
        """Schedule the question of what happened to a call."""
        state, now = turn.state, turn.given.now
        if held_call(state, instance, "poll", turn.given.stops):
            return
        task = self._task(instance)
        sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith("submitted")]
        undo = step in (Step.POLL_UNDO, Step.COMPENSATE)
        query, since = "poll_undo" if undo else "poll", state["frozen_since"]
        checked = instance["checked"].get(query, -1)
        due = (
            now
            if turn.acted or since == now or (step in _SENDING and checked < 0)
            else max(now, (sent[-1] if sent else now) + int(task.poll_every))
        )
        command = self._call(turn, instance, query)
        # an answer from before the latest send says nothing about it, so it is never "unchanged"
        sends = ("submitted", "cancel_invoked", "undo_submitted", "not_sent", "resend")
        latest = last_of(instance, (*REPEATABLE, *sends))
        if checked < (since or 0):
            latest = None  # the first answer after a restore is always recorded
        schedule = {"due": due, "every": int(task.poll_every), "last": latest, "now": turn.acted or since == now}
        # how the loop slows down while nothing is learned; `seen` grows with every new piece of evidence
        schedule |= {"backoff": task.poll_backoff, "max": int(task.poll_limit())}
        schedule["seen"] = len(instance["evidence"]) + instance.get("trimmed", 0)
        if passes := state["released"].get(f"{instance['type']}:status"):
            schedule["released"] = passes
        turn.polls.append({**command, **schedule})

    def _send(self, turn: Turn, instance: Instance, step: Step) -> None:
        """Request, cancel or undo, unless it must wait or a stop forbids it."""
        state, now = turn.state, turn.given.now
        if step is Step.SUBMIT:
            task = self._task(instance)
            sent = [e["at"] for e in instance["evidence"] if e["kind"].endswith("submitted")]
            not_before = instance["created_at"] + int(task.dispatch_delay)
            if instance["attempts"]:
                not_before = max(not_before, sent[-1] + task.resend_delay(instance["attempts"]))
            approved = last_of(instance, ("submitted", "resend")) == "resend"  # an operator asked for it now
            if turn.hold_requests or (now < not_before and not (turn.retry or approved)):
                turn.wakes.append(not_before)
                return
        if held_call(state, instance, str(step), turn.given.stops):
            return
        if step is Step.SUBMIT:
            instance["attempts"] += 1
            add_evidence(instance, "submitted", f"send-{instance['attempts']}", now)
            turn.commands.append(self._call(turn, instance, "submit"))
            return
        undo = step is Step.COMPENSATE
        if undo:
            instance["undo_attempts"] = instance.get("undo_attempts", 0) + 1
        kind = "undo_submitted" if undo else "cancel_invoked"
        add_evidence(instance, kind, f"{kind}-{len(instance['evidence'])}", now)
        turn.commands.append(self._call(turn, instance, str(step)))
        self._settle(instance, turn.index)

    def _ages(self, state: State) -> list[int]:
        """When a task or cleanup gets older than its type allows, so that it is noticed."""
        times = []
        for instance in state["instances"].values():
            age = int(self.catalog.tasks[instance["type"]].max_age) + 1
            if instance["retired"]:
                if is_open(instance, self.catalog):
                    times.append(instance["retired_at"] + age)
            elif "completed" not in kinds(instance):
                times.append(instance["created_at"] + age)
        return times

    def _call(self, turn: Turn, instance: Instance, op: str) -> Command:
        call = slim_call(instance, op)
        turn.settings[setting_of(call)] = self._task(instance).activity_settings(op)
        return call
