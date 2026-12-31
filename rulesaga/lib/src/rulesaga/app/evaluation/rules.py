"""Rebuilding what the rules conclude and matching the wanted tasks with the existing ones."""

import json
from typing import Any

from pydantic import BaseModel

from rulesaga.app.evaluation.ledger import (
    Ledger,
    blank,
    copy_state,
)
from rulesaga.app.evaluation.ports import Evaluation, EvaluationError, time_left
from rulesaga.app.evaluation.views import State, project
from rulesaga.app.facts.catalog import validate_value
from rulesaga.app.facts.naming import (
    ENGINE_ISSUES,
    InvalidFactError,
    check_item_id,
    fingerprint,
    split_name,
)

MAX_PASSES = 20
DAY_SECONDS = 86_400
GROWTH_BYTES = 200_000  # what one evaluation may add beyond that


class Rules(Ledger):
    """Evaluates a session to convergence."""

    def _evaluate(self, state: State, now: int) -> tuple[State, bool]:
        work = copy_state(state)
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
        # only what the rules settled on: a value may be incomplete while they converge
        self._validate(outputs, timers, tasks)
        work["outputs"], work["timers"] = outputs, timers
        self._seal(work, now)

    def _validate(self, outputs: dict[str, Any], timers: dict[str, Any], tasks: list[dict[str, Any]]) -> None:
        """Check what the rules conclude against the catalog; values are never quoted, they may be personal."""
        for name, output in outputs.items():
            value = output["value"]
            if name.startswith("goal."):
                given = {key: part for key, part in value.items() if key != "priority"}
                self._check(name, self.catalog.goals[name].model, given)
            elif self.catalog.facts[name].keyed:
                for item, part in value["items"].items():
                    self._check(f"{name} item {item}", self.catalog.facts[name].model, part)
            else:
                self._check(name, self.catalog.facts[name].model, value)
        for name, items in timers.items():
            for item, timer in items.items():
                self._check(f"{name} item {item}", None, {key: timer[key] for key in ("seconds", "start_key")})
        for task in tasks:
            model = self.catalog.tasks[task["name"]].params_model
            self._check(f"{task['name']} item {task['item']}", model, task.get("params", {}))

    def _check(self, what: str, model: type[BaseModel] | None, value: Any) -> None:
        try:
            validate_value(model, value)
        except InvalidFactError as error:
            msg = f"{what}: {error}"
            raise EvaluationError(msg) from error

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
        work["instances"][instance_id] = {**blank(), **known, **entry, "looping": looping, "needs": needs}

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
