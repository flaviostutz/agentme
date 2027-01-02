"""Asking the rules what they conclude and matching the wanted tasks with the existing ones."""

import json
import logging
import time
from typing import Any

from regosaga import (
    ENGINE_ISSUES,
    EngineBusyError,
    EvaluationError,
    InvalidFactError,
    Result,
    RulesEngine,
    check_conclusions,
    check_item_id,
    evaluate,
    fact_of,
    facts_of_type,
    fingerprint,
    get_fact,
    split_name,
)
from temposaga.app.evaluation.ledger import Ledger, blank, copy_state
from temposaga.app.evaluation.views import State, project
from temposaga.app.facts.catalog import MAX_RULE_TAGS, TAG_TASK, is_rule_tag
from temposaga.app.facts.metrics import MAX_RULE_SERIES, METRIC_TASK, rule_metric

MAX_PASSES = 20
DAY_SECONDS = 86_400
GROWTH_BYTES = 200_000  # what one evaluation may add beyond that
LOG = logging.getLogger(__name__)


class Rules(Ledger):
    """Evaluates a session to convergence."""

    def _evaluate(
        self, state: State, now: int, engine: RulesEngine, figures: dict[str, int] | None = None
    ) -> tuple[State, bool]:
        """Converge a copy of the state; `figures` gets `ms` and `rounds` of a successful evaluation."""
        started = time.perf_counter()
        work = copy_state(state)
        engine_issues = work["issues"].setdefault(ENGINE_ISSUES, {})
        engine_issues.pop("rule_eval_failed", None)
        try:
            rounds = self._converge(work, now, engine)
            # retiring tasks adds a little to each: that must work in a full session too
            if len(json.dumps(work)) > self.full_bytes + GROWTH_BYTES:
                msg = f"tasks and conclusions of the rules need more than {self.full_bytes} bytes"
                raise EvaluationError(msg)  # noqa: TRY301
        except EngineBusyError:
            raise  # not a fault of the rules: the pass fails and runs again
        except Exception as error:  # noqa: BLE001 - malformed rule outputs must not block the session
            state["eval_failed"] = True
            # other errors may quote fact values, so only their type is kept
            text = str(error) if isinstance(error, EvaluationError) else type(error).__name__
            detail = {"kind": "rule_eval_failed", "detail": text}
            state["issues"].setdefault(ENGINE_ISSUES, {})["rule_eval_failed"] = [detail]
            return state, True
        work["eval_failed"] = False
        if figures is not None:
            figures.update(ms=int((time.perf_counter() - started) * 1000), rounds=rounds)
        return work, False

    def _converge(self, work: State, now: int, engine: RulesEngine) -> int:
        """Returns the most rounds one evaluation needed."""
        clock = now if work["wait_since"] is None else work["wait_since"]  # timers stand still while waiting
        rounds = 0
        for _ in range(MAX_PASSES):
            # facts were checked when they arrived.
            # Only what the rules settle on is checked: a value may be incomplete while tasks are created
            result = evaluate(
                engine,
                self.catalog,
                project(work, self.catalog, {}, work["timers"]),
                clock,
                check_given=False,
                check_outputs=False,
            )
            rounds = max(rounds, result.rounds)
            outputs, timers, tasks = _conclusions(result)
            if not self._reconcile(work, project(work, self.catalog, outputs, timers), tasks, now):
                break
        else:
            msg = "tasks did not converge"
            raise EvaluationError(msg)
        wanted = {(task["name"], task["item"]): task for task in tasks}
        check_conclusions(self.catalog, outputs, timers, wanted)
        work["outputs"], work["timers"] = outputs, timers
        work["rule_tags"] = _rule_tags(result.signals, work["session_id"])
        counted = work.get("goal_counted")  # a session counts its rule metrics once, at its first goal
        work["rule_metrics"] = [] if counted else _rule_metrics(result.signals, work["session_id"])
        self._seal(work, now)
        return rounds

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
            value: Any = get_fact(facts, fact_of(path))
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
        work["instances"][instance_id] = {**blank(), **known, **entry, "looping": looping, "needs": needs}

    def _seal(self, work: State, now: int) -> None:
        goals = [name for name in work["outputs"] if name.startswith("goal.")]  # the rules leave one
        if not goals:
            return
        keeps = self.catalog.goals[goals[0]].keeps
        for instance in list(work["instances"].values()):
            if not instance["retired"] and instance["type"] not in keeps:
                self._retire(work, instance, f"{goals[0]} reached", now)
        work["goal"], work["sealed"] = goals[0], True


def _rule_tags(signals: tuple[dict[str, Any], ...], session_id: str) -> list[str]:
    """The tags rules want now. A bad one is left out with a warning, never a failed evaluation."""
    asked = [signal.get("params") for signal in signals if signal["name"] == TAG_TASK]
    given = [params.get("tag") if isinstance(params, dict) else None for params in asked]
    good = sorted({str(tag) for tag in given if is_rule_tag(tag)})
    # never quote a value: it may come from a fact
    if skipped := sum(1 for tag in given if not is_rule_tag(tag)):
        LOG.warning("%s: %d rule tag(s) skipped, not a subject:name", session_id, skipped)
    if len(good) > MAX_RULE_TAGS:
        LOG.warning("%s: %d rule tag(s) over the limit of %d left out", session_id, len(good), MAX_RULE_TAGS)
    return good[:MAX_RULE_TAGS]


def _rule_metrics(signals: tuple[dict[str, Any], ...], session_id: str) -> list[list[Any]]:
    """The counters rules want now, as `[name, description, value, attributes]`, one per series.

    One value counts per name, item and attributes: that of the last rule id. The items of a series are summed.
    A bad one is left out with a warning, never a failed evaluation.
    """
    latest, skipped = {}, 0
    for signal in sorted(signals, key=lambda s: str(s.get("rule"))):
        if signal["name"] != METRIC_TASK:
            continue
        metric = rule_metric(signal.get("params"))
        if metric is None:
            skipped += 1
        else:
            latest[metric.name, metric.attributes, str(signal.get("item", ""))] = metric
    series: dict[tuple[str, tuple], list[Any]] = {}
    for key, metric in sorted(latest.items()):
        entry = series.setdefault(key[:2], [metric.name, metric.description, 0, dict(metric.attributes)])
        entry[2] += metric.value
    # never quote a value: it may come from a fact
    if skipped:
        LOG.warning("%s: %d rule metric(s) skipped, params cannot be used", session_id, skipped)
    if len(series) > MAX_RULE_SERIES:
        LOG.warning("%s: %d metric series over the limit of %d left out", session_id, len(series), MAX_RULE_SERIES)
    return [entry for _, entry in sorted(series.items())][:MAX_RULE_SERIES]


def _conclusions(result: Result) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]]]:
    """What an evaluation says, as the session state keeps it: outputs, timers and wanted tasks."""
    outputs = {name: {"value": get_fact(result.facts, name), **source} for name, source in result.sources.items()}
    timers = {
        name: {item: {"fired_at": None, **timer} for item, timer in items.items()}
        for name, items in facts_of_type(result.facts, "timer")
    }
    tasks = [
        {"name": name, "item": item, **task}
        for name, items in facts_of_type(result.facts, "task")
        for item, task in items.items()
    ]
    return outputs, timers, tasks
