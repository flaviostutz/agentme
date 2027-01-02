"""Rules run in rounds until no fact changes: facts in, facts out, nothing kept and nothing done.

Every evaluation starts from the facts somebody else wrote (`input`, `reply`, `task`, `lifecycle`, `issue`) and
rebuilds what rules conclude. Earlier `derived`, `goal` and `alarm` facts are only used to tell what changed;
earlier `timer` facts also say since when each timer runs.
"""

import json
from typing import Any, NamedTuple

from pydantic import BaseModel

from regosaga.app.evaluation.ports import EngineBusyError, Evaluation, EvaluationError, RulesEngine, time_left
from regosaga.app.facts.catalog import Catalog, validate_value
from regosaga.app.facts.naming import (
    DOCUMENT_TYPES,
    RULE_WRITABLE,
    InvalidFactError,
    check_item_id,
    facts_of_type,
    put_fact,
    split_name,
)

MAX_ROUNDS = 20
_REBUILT = tuple(kind for kind in RULE_WRITABLE if kind != "task")  # what rules conclude

Facts = dict[str, Any]


class Result(NamedTuple):
    """What the rules say about some facts.

    facts: the facts given, with every `derived`, `goal`, `alarm` and `timer` fact rebuilt, and under `task` the
        tasks wanted now as `{params, rule}`: not the records that were given. Data is not in it.
    sources: by fact name, the `rules` that produced each derived, goal and alarm fact.
    added / updated / removed: what differs from the facts given, as `type.aggregate.name`, with `[item]` for
        facts with items. A task is updated when its params differ.
    rounds: how often the rules ran until nothing changed.
    signals: the `task` outputs that name a signal of the catalog.
    """

    facts: Facts
    sources: dict[str, dict[str, Any]]
    added: list[str]
    updated: list[str]
    removed: list[str]
    rounds: int
    # what rules asked of the signals of the catalog, as given: nothing of it is checked or among the facts
    signals: tuple[dict[str, Any], ...] = ()


def evaluate(  # noqa: PLR0913 - the whole interface of an evaluation
    engine: RulesEngine,
    catalog: Catalog,
    facts: Facts,
    now: int,
    max_rounds: int = MAX_ROUNDS,
    *,
    check_given: bool = True,
    check_outputs: bool = True,
) -> Result:
    """Run the rules until no fact changes.

    facts: as rules read them under `input`: inputs as `facts[aggregate][name]`, every other type as
        `facts[type][aggregate][name]`, facts with items as `{item: value}`.
    now: time in epoch seconds, which timers are measured with. Rules cannot read it.
    check_given: a caller that checks each fact with the catalog when it arrives skips the second check here,
        which would repeat it on every evaluation and fail the whole evaluation for one bad fact.
    check_outputs: a caller that evaluates again with more task facts may check only what it settles on, with
        `check_conclusions`, since a value may be incomplete until then.
    """
    try:
        _check_call(now, max_rounds)
        if check_given:
            check_facts(catalog, facts)
        outputs, timers, tasks, rounds = _converge(engine, catalog, facts, now, max_rounds)
        signals = tuple(task for task in tasks if task["name"] in catalog.signals)
        wanted = _wanted(catalog, [task for task in tasks if task["name"] not in catalog.signals])
        if check_outputs:
            check_conclusions(catalog, outputs, timers, wanted)
        _pick_goal(catalog, outputs)
        result = _document(facts, outputs, timers, wanted)
        sources = {name: {"rules": output["rules"]} for name, output in sorted(outputs.items())}
        return Result(result, sources, *_changes(catalog, facts, result), rounds, signals)
    except (EvaluationError, EngineBusyError):
        raise
    except Exception as error:
        # other errors may quote fact values, so only their type is kept
        raise EvaluationError(type(error).__name__) from error


def _check_call(now: int, max_rounds: int) -> None:
    for name, value, least in (("now", now, 0), ("max_rounds", max_rounds, 1)):
        if not isinstance(value, int) or isinstance(value, bool) or value < least:
            msg = f"{name} must be a whole number of at least {least}"
            raise EvaluationError(msg)


def check_facts(catalog: Catalog, facts: Facts) -> None:
    """Check the facts that others wrote against the catalog; values are never quoted."""
    if "data" in facts:
        msg = "data is given when the Ruleset is created, not to eval"
        raise EvaluationError(msg)
    known = {*DOCUMENT_TYPES, *(split_name(name)[1].split(".")[0] for name in catalog.facts)}
    if unknown := sorted(set(facts) - known):
        msg = f"unknown fact types or aggregates: {unknown}"
        raise EvaluationError(msg)
    for name, value in facts_of_type(facts, "input"):
        try:
            catalog.validate_input(name, value)
        except InvalidFactError as error:
            msg = f"{name}: {error}"
            raise EvaluationError(msg) from error
    for name, items in facts_of_type(facts, "reply"):
        task = catalog.tasks.get(f"task.{split_name(name)[1]}")
        if task is None:
            msg = f"reply of an undeclared task: {name}"
            raise EvaluationError(msg)
        for item, value in items.items():
            _check(f"{name} item {item}", task.reply_model, value, unknown=True)


def check_conclusions(
    catalog: Catalog,
    outputs: dict[str, Any],
    timers: dict[str, Any],
    tasks: dict[tuple[str, str], dict[str, Any]],
) -> None:
    """Check what the rules conclude against the catalog; values are never quoted, they may be personal.

    outputs: `{name: {"value": ...}}` of derived, goal and alarm facts; timers: `{name: {item: timer}}`;
    tasks: `{(task type, item): {"params": ...}}`.
    """
    for name, output in outputs.items():
        value = output["value"]
        if name.startswith("goal."):
            given = {key: part for key, part in value.items() if key not in ("priority", "overrode")}
            _check(name, catalog.goals[name].model, given)
        elif catalog.facts[name].keyed:
            for item, part in value.items():
                _check(f"{name} item {item}", catalog.facts[name].model, part)
        else:
            _check(name, catalog.facts[name].model, value)
    for name, items in timers.items():
        for item, timer in items.items():
            _check(f"{name} item {item}", None, {key: timer[key] for key in ("seconds", "start_key")})
    for (name, item), task in tasks.items():
        _check(f"{name} item {item}", catalog.tasks[name].params_model, task.get("params", {}))


def _check(what: str, model: type[BaseModel] | None, value: Any, *, unknown: bool = False) -> None:
    try:
        validate_value(model, value, unknown=unknown)
    except InvalidFactError as error:
        msg = f"{what}: {error}"
        raise EvaluationError(msg) from error


def _converge(
    engine: RulesEngine, catalog: Catalog, facts: Facts, now: int, max_rounds: int
) -> tuple[dict[str, Any], dict[str, Any], list[dict[str, Any]], int]:
    given = {kind: value for kind, value in facts.items() if kind not in _REBUILT}
    earlier = dict(facts_of_type(facts, "timer"))
    outputs: dict[str, Any] = {}
    timers: dict[str, Any] = {}
    changing: list[str] = []
    for number in range(1, max_rounds + 1):
        result = _run(engine, _document(given, outputs, timers, None))
        new_outputs, new_timers = _collect(catalog, result.emits, earlier, now)
        if new_outputs == outputs and new_timers == timers:
            return outputs, timers, result.tasks, number
        changing = sorted(
            name
            for before, after in ((outputs, new_outputs), (timers, new_timers))
            for name in {*before, *after}
            if before.get(name) != after.get(name)
        )
        outputs, timers = new_outputs, new_timers
    msg = f"rule outputs did not converge after {max_rounds} rounds; still changing: {', '.join(changing)}"
    raise EvaluationError(msg)


def _run(engine: RulesEngine, facts: Facts) -> Evaluation:
    """One round, unless the pass has no time left for it."""
    _in_time()
    try:
        return engine.evaluate(facts)
    except EvaluationError:
        _in_time()  # it was cut short by the pass, which is what has to be reported
        raise


def _in_time() -> None:
    left = time_left()
    if left is not None and left <= 0:
        msg = "the pass ran out of time: the rules take too long for the facts of this session"
        raise EvaluationError(msg)


def _goal_value(catalog: Catalog, name: str, given: Any) -> dict[str, Any]:
    """The aspects a rule gives a goal, with its priority."""
    if not isinstance(given, dict):
        msg = f"the value of {name} must be an object with its attributes"
        raise EvaluationError(msg)
    return {**given, "priority": catalog.goals[name].priority}


def _collect(
    catalog: Catalog, emits: list[dict[str, Any]], earlier: dict[str, Any], now: int
) -> tuple[dict[str, Any], dict[str, Any]]:
    outputs: dict[str, Any] = {}
    timers: dict[str, Any] = {}
    for emit in sorted(emits, key=lambda e: json.dumps(e, sort_keys=True)):
        name, value, item = emit["name"], emit.get("value", True), emit.get("item")
        item = None if item is None else check_item_id(str(item))
        fact_type = name.split(".", 1)[0]
        declared = catalog.goals if fact_type == "goal" else catalog.facts
        if fact_type not in _REBUILT or name not in declared:
            msg = f"rules may not produce {name}"
            raise EvaluationError(msg)
        if fact_type == "goal":
            value = _goal_value(catalog, name, emit.get("value", {}))
        if fact_type == "timer":
            key = "session" if item is None else item
            old = earlier.get(name, {}).get(key)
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
        output = outputs.setdefault(name, {"value": {}, "rules": []})
        output["rules"] = sorted({emit["rule"], *output["rules"]})
        items = output["value"]
        if item in items and items[item] != value:
            msg = f"conflicting values for {name} item {item}"
            raise EvaluationError(msg)
        items[item] = value
    return outputs, timers


def _wanted(catalog: Catalog, tasks: list[dict[str, Any]]) -> dict[tuple[str, str], dict[str, Any]]:
    wanted: dict[tuple[str, str], dict[str, Any]] = {}
    for task in tasks:
        name, item = task["name"], str(task["item"])
        if name not in catalog.tasks:
            msg = f"undeclared task type: {name}"
            raise EvaluationError(msg)
        try:
            check_item_id(item)
        except InvalidFactError as error:
            raise EvaluationError(str(error)) from error
        entry = {"params": task.get("params", {}), "rule": task["rule"]}
        if wanted.setdefault((name, item), entry)["params"] != entry["params"]:
            msg = f"conflicting params for {name} item {item}"
            raise EvaluationError(msg)
    return wanted


def _pick_goal(catalog: Catalog, outputs: dict[str, Any]) -> None:
    """Of goals that hold at once the lowest priority number wins; the others are only remembered."""
    goals = sorted(
        (name for name in outputs if name.startswith("goal.")),
        key=lambda name: (catalog.goals[name].priority is None, catalog.goals[name].priority or 0, name),
    )
    if beaten := goals[1:]:
        outputs[goals[0]]["value"]["overrode"] = beaten
        for name in beaten:
            del outputs[name]


def _document(
    given: Facts,
    outputs: dict[str, Any],
    timers: dict[str, Any],
    wanted: dict[tuple[str, str], dict[str, Any]] | None,
) -> Facts:
    """Facts as rules read them; `wanted` replaces the task facts when given."""
    replaced = (*_REBUILT, "task") if wanted is not None else _REBUILT
    facts: Facts = {kind: {} for kind in DOCUMENT_TYPES}
    facts |= {kind: value for kind, value in given.items() if kind not in replaced}
    for name, output in outputs.items():
        put_fact(facts, name, output["value"])
    for name, items in timers.items():
        shown = {item: {k: v for k, v in timer.items() if v is not None} for item, timer in items.items()}
        put_fact(facts, name, shown)
    for (name, item), entry in sorted((wanted or {}).items()):
        kind, aggregate, short = name.split(".")
        facts[kind].setdefault(aggregate, {}).setdefault(short, {})[item] = entry
    return facts


def _flat(catalog: Catalog, facts: Facts) -> dict[str, Any]:
    """Everything rules conclude, one entry per fact or per item."""
    found: dict[str, Any] = {}
    for kind in RULE_WRITABLE:
        for name, value in facts_of_type(facts, kind):
            if kind not in ("task", "timer") and not (name in catalog.facts and catalog.facts[name].keyed):
                found[name] = value
                continue
            for item, part in value.items():
                found[f"{name}[{item}]"] = part.get("params", {}) if kind == "task" else part
    return found


def _changes(catalog: Catalog, before: Facts, after: Facts) -> tuple[list[str], list[str], list[str]]:
    old, new = _flat(catalog, before), _flat(catalog, after)
    updated = sorted(name for name in old.keys() & new.keys() if old[name] != new[name])
    return sorted(new.keys() - old.keys()), updated, sorted(old.keys() - new.keys())
