"""One atomic processing pass: record events, evaluate rules, reconcile tasks, advance sagas.

Pure and deterministic: the only inputs are the state, the events and `now`.
"""

import json
import logging
from collections.abc import Collection, Mapping
from typing import Any

from regosaga import (
    ENGINE_ISSUES,
    EvaluationError,
    RulesEngine,
    check_item_id,
)
from temposaga.app.evaluation import metrics
from temposaga.app.evaluation.calls import fill_call
from temposaga.app.evaluation.control import TIMER_WAKE, thaw, wait_for
from temposaga.app.evaluation.data import DataStore, Loader, data_changes
from temposaga.app.evaluation.intake import Intake, PoisonError
from temposaga.app.evaluation.ledger import (
    Command,
    Event,
    copy_state,
)
from temposaga.app.evaluation.rules import Rules
from temposaga.app.evaluation.sagas import Given, Sagas, Turn
from temposaga.app.evaluation.views import State, is_open, issues_of
from temposaga.app.facts.catalog import Catalog
from temposaga.app.facts.metrics import Record
from temposaga.app.saga.step import kinds

Status = dict[str, Any]

# Temporal refuses more than 2 MB for the state together with what travels next to it
HOLD_BYTES = 1_000_000  # a larger state requests no new task

FULL_BYTES = 1_200_000  # a larger state takes no new content, only news about existing tasks
MAX_SEEN = 5_000  # ids of events kept to recognise a second delivery
RETRY_EVERY = 300  # seconds between attempts to evaluate again
# what an operator does that may change what a party would answer, or asks to look now
_ACTIONS = ("retry", "resume", "approve", "settle", "resolve", "undo", "reopen", "release_stop")
LOG = logging.getLogger(__name__)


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
        "rule_tags": [],  # what rules want the session to be found by, while they want it
        "rule_metrics": [],  # what rules want counted at the first goal, while they want it
    }


class Processor(Intake, Rules, Sagas):
    """Applies events to a session state with one catalog and one ruleset."""

    def __init__(
        self, catalog: Catalog, engine: RulesEngine, *, max_state_bytes: int = HOLD_BYTES, data: Loader | None = None
    ) -> None:
        """Take the catalog, the rules and, optionally, where their data comes from.

        data: returns the data of the rules and its version, which grows with every change; called now and when
        a session was evaluated with a newer one. Leave it out when the engine already has all its data.

        Raises `RuntimeError` when the data does not match the data models.
        """
        check = getattr(engine, "check_build", None)  # engines that are not built from files have none
        if check is not None:
            check(catalog.digest())
        self.catalog = catalog
        self.engine = engine
        self.max_state_bytes = min(max_state_bytes, HOLD_BYTES)
        self.full_bytes = FULL_BYTES
        self.data = DataStore(catalog, engine, data)

    def process(  # noqa: PLR0913 - the whole interface of a pass
        self,
        state: State,
        events: list[Event],
        now: int,
        *,
        busy: Collection[str] = (),
        frozen: bool = False,
        stops: Mapping[str, int] | None = None,
    ) -> Status:
        """Return the new state, commands to run now, polls to schedule, the next wake time and metric records.

        busy: instances with a call in progress; nothing new is decided about them until it ends.
        frozen: send nothing and ask the parties what they know, as needed after restoring a backup.
        stops: calls that must not be made, `<task type>:<op>` to the number of that stop.
        """
        given = Given(now, busy, stops or {}, frozen)
        while True:
            try:
                return self._process(state, events, given)
            except PoisonError as poison:  # the given state is untouched: start over without that event
                events = [poison.note if event is poison.event else event for event in events]

    def _process(self, state: State, events: list[Event], given: Given) -> Status:
        now, frozen = given.now, given.frozen
        lacking = {i["type"] for i in state["instances"].values()} - set(self.catalog.tasks)
        if lacking:
            msg = f"this worker does not know the task types {sorted(lacking)} of the session"
            raise EvaluationError(msg)
        before, state = state, copy_state(state)
        state["issues"].setdefault(ENGINE_ISSUES, {}).pop("rule_activity_failed", None)
        state["completed"] = False  # an event delivered while completing may reopen work
        new = {e.get("kind") for e in events if isinstance(e, dict) and e.get("id") not in state["seen"]}
        retry, acted = "retry" in new, bool(new & set(_ACTIONS))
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
        held, record = False, []
        figures: dict[str, int] = {}
        if not state["sealed"]:
            loaded = self.data.at_least((state.get("data") or {}).get("version", 0))
            # without a loader the engine is the only one there is
            engine = loaded.engine if self.data.loader else self.engine
            state, held = self._evaluate(state, now, engine, figures)
            if not held and self.data.current.digests:
                record = data_changes(state.get("data"), loaded)
                state["data"] = {"version": loaded.version, "facts": loaded.digests}
        records = self._milestones(before, state, now)
        over_cap = self._check_size(state)
        turn = Turn(state, given, hold_requests=held or over_cap, retry=retry, acted=acted)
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
        records += self._measures(before, state, events, now, figures)
        found = {"state": state, "commands": commands, "polls": polls, "settings": turn.settings, "metrics": records}
        found |= {"record": record} if record else {}
        return {**found, "wake_at": min(future, default=None)}

    def _milestones(self, before: State, state: State, now: int) -> list[Record]:
        """Start and first goal of a session, each noted in the state so that it counts once.

        Sessions that only hold late or unmatched events start sealed and count neither.
        """
        records: list[Record] = []
        if not before["first_event"] and not before["sealed"] and state["first_event"]:
            state["started_at"] = now
            records.append(["workflow_start_total", 1, {}])
        if state["goal"] and "started_at" in state and not state.get("goal_counted"):
            state["goal_counted"] = True
            labels = {"goal": state["goal"]}
            records.append(["workflow_goal_total", 1, labels])
            records.append(["workflow_goal_duration", max(0, now - state["started_at"]), labels])
            records += [[name, value, labels_, text] for name, text, value, labels_ in state.get("rule_metrics", [])]
            state["rule_metrics"] = []
        return records

    def _measures(
        self, before: State, state: State, events: list[Event], now: int, figures: dict[str, int]
    ) -> list[Record]:
        """What the pass did, for monitoring; a fault here is logged and never fails the pass."""
        try:
            records = metrics.derive(self.catalog, before, state, events, now)
            if figures:
                records.append(["rule_eval_duration", figures["ms"], {}])
                records.append(["rule_eval_rounds_total", figures["rounds"], {}])
            records.append(["ruleset_facts_size", len(self.catalog.facts), {}])
            if (count := getattr(self.engine, "rule_count", None)) is not None:
                records.append(["ruleset_rules_size", count, {}])
        except Exception as error:  # noqa: BLE001 - metrics must not stop the session
            LOG.warning("no metrics for %s: %s", state["session_id"], type(error).__name__)
            return []
        return records

    def _check_size(self, state: State) -> bool:
        """Over the size cap no new task is requested; events are always accepted."""
        engine_issues = state["issues"].setdefault(ENGINE_ISSUES, {})
        engine_issues.pop("state_size", None)
        over = len(json.dumps(state)) > self.max_state_bytes
        if over:
            engine_issues["state_size"] = [{"kind": "state_size_over_cap", "cap": self.max_state_bytes}]
        return over

    def upcoming(
        self, state: State, now: int, *, events: Collection[Event] = (), stops: Mapping[str, int] | None = None
    ) -> list[Command]:
        """Calls a pass would make after these operator events, on a copy; the rules are not evaluated."""
        work = {**new_state(state["session_id"]), **copy_state(state)}
        for event in events:
            self._record(work, event, now)
        new = {event.get("kind") for event in events}
        given = Given(now, (), stops or {}, frozen=False)
        turn = Turn(
            work, given, hold_requests=work["eval_failed"], retry="retry" in new, acted=bool(new & set(_ACTIONS))
        )
        self._advance(turn)
        return [fill_call(call, work, turn.settings) for call in (*turn.commands, *turn.polls)]

    def _complete(self, state: State, now: int, wakes: list[int]) -> None:
        if state["paused"] or not state["sealed"] or issues_of(state, self.catalog):
            return
        closes = now
        for instance in state["instances"].values():
            if instance["retired"]:
                if is_open(instance, self.catalog):
                    return
            elif "completed" not in kinds(instance):
                return
            window = int(self.catalog.tasks[instance["type"]].late_window or 0)
            if instance["evidence"]:
                closes = max(closes, instance["evidence"][-1]["at"] + window)
        if closes <= now:
            state["completed"] = True
        else:
            wakes.append(closes)
