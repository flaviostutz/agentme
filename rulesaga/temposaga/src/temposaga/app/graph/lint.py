"""What temposaga checks on top of the rules lint: connectors, task and tag settings, and event scenarios."""

from collections.abc import Iterable, Mapping
from inspect import iscoroutinefunction
from pathlib import Path
from typing import Any, cast, get_args

from regosaga import Catalog as RulesCatalog
from regosaga import InvalidFactError, Rule, RulesEngine, fact_of, replay_evals
from temposaga.app.evaluation.processor import Processor
from temposaga.app.evaluation.simulate import simulate
from temposaga.app.facts.catalog import Catalog, TaskType
from temposaga.app.facts.metrics import METRIC_TASK
from temposaga.app.operations.labels import check_tag

_TAG_PARTS = 4  # input.<aggregate>.<name>.<attribute>


def _operations(task: TaskType) -> Iterable[str]:
    yield "submit"
    if task.supports_poll:
        yield "poll"
    if task.supports_cancel:
        yield "cancel"
    if task.supports_compensate and task.effect != "read_only":
        yield "compensate"


def _operation_errors(name: str, task: TaskType, connector: Any) -> list[str]:
    return [
        f"{name}: its connector has no async {operation}()"
        for operation in _operations(task)
        if not iscoroutinefunction(getattr(connector, operation, None))
    ]


def startup_errors(rules: list[Rule], catalog: Catalog, connectors: Mapping[str, Any]) -> list[str]:
    """Every task some rule asks for has a connector able to do what its contract promises."""
    asked = sorted({str(rule.writes) for rule in rules if rule.kind == "task" and rule.writes in catalog.tasks})
    errors = [f"{name}: no connector" for name in asked if name not in connectors]
    for name in asked:
        if name in connectors:
            errors += _operation_errors(name, catalog.tasks[name], connectors[name])
    return errors


def _connectors(
    rules: list[Rule], catalog: Catalog, rules_dir: Path, connectors: Mapping[str, Any] | None
) -> list[str]:
    """Every task has one connector able to do what its contract promises, and there are no spare ones."""
    if connectors is None:
        asked = any(rule.kind == "task" for rule in rules)
        return ["pass --connectors so lint can check the adapter of each task"] if asked else []
    errors = [
        f"{name}: connector of a task the models do not declare" for name in connectors if name not in catalog.tasks
    ]
    used: list[str] = []
    for name, task in catalog.tasks.items():
        connector = connectors.get(name)
        if connector is None:
            errors.append(f"{name}: no connector")
            continue
        module = f".{type(connector).__module__}."
        used.append(module)
        if f".{task.aggregate}.adapters.connectors." not in module:
            errors.append(f"{name}: its connector {module.strip('.')} is not in {task.aggregate}/adapters/connectors")
        errors += _operation_errors(name, task, connector)
    for path in sorted(rules_dir.glob("*/adapters/connectors/*")):
        aggregate, stem = path.relative_to(rules_dir).parts[0], path.stem
        if aggregate == "shared":  # technical connectors used by several aggregates, never a task's
            continue
        code = path.suffix == ".py" or (path.is_dir() and (path / "__init__.py").exists())
        if (
            code
            and not stem.startswith("_")
            and not any(f".{aggregate}.adapters.connectors.{stem}." in m for m in used)
        ):
            errors.append(f"{aggregate}/adapters/connectors/{path.name}: orphan adapter, no task uses it")
    return errors


def _type_of(model: Any, path: list[str]) -> Any:
    """Type of an attribute of a model, such as `["customer", "id"]`; None when there is none."""
    for name in path:
        fields = getattr(model, "model_fields", {})
        if name not in fields:
            return None
        model = fields[name].annotation
        if options := [option for option in get_args(model) if option is not type(None)]:
            model = options[0] if len(options) == 1 else model
    return model


def _metric_descriptions(rules: list[Rule]) -> list[str]:
    """One name has one description: two would be exported as two series with the same labels."""
    told: dict[str, set[str]] = {}
    for rule in rules:
        if rule.writes != METRIC_TASK:
            continue
        params: Any = rule.written.get("params", {})
        name, description = params.get("name"), params.get("description")
        if name and description and name[0] == description[0] == "string":
            told.setdefault(name[1], set()).add(description[1])
    return [f'{METRIC_TASK}: "{name}" has two descriptions' for name, found in sorted(told.items()) if len(found) > 1]


def _tags(catalog: Catalog) -> list[str]:
    """A tag reads a text or whole number from an input of the aggregate that declares it."""
    errors, taken = [], set()
    for aggregate, key, path in catalog.tag_owners:
        where = f"{aggregate}: tag {key}"
        try:
            check_tag(key, "x")
        except InvalidFactError as error:
            errors.append(f"{where}: {error}")
        if key in taken:
            errors.append(f"{where}: declared twice")
        taken.add(key)
        parts = path.split(".")
        fact = catalog.facts.get(fact_of(path))
        if parts[0] != "input" or len(parts) < _TAG_PARTS or fact is None or fact.aggregate != aggregate:
            errors.append(f"{where}: {path} must be an attribute of an input of the aggregate")
        elif _type_of(fact.model, parts[3:]) not in (str, int):
            errors.append(f"{where}: {path} must be a declared text or whole number attribute")
    return errors


def _late_windows(catalog: Catalog) -> list[str]:
    """A completed session is never opened again, so how long it waits for late news is a decision."""
    return [
        f"{name}: state late_window, the seconds its session stays open for late news (0 closes it at once)"
        for name, task in sorted(catalog.tasks.items())
        if task.effect == "mutating" and task.late_window is None
    ]


def session_errors(
    rules: list[Rule], catalog: Catalog, rules_dir: Path, connectors: Mapping[str, Any] | None = None
) -> list[str]:
    """Every breach of what a session application must hold beyond its rules."""
    errors = _late_windows(catalog) + _tags(catalog) + _metric_descriptions(rules)
    return errors + _connectors(rules, catalog, rules_dir, connectors)


def differences(catalog: Catalog, engine: RulesEngine, scenario: dict[str, Any]) -> list[str]:
    """What an event scenario did other than what it expects: the goal and the calls, as `<op> <task>`."""
    result = simulate(Processor(catalog, engine), scenario["events"])
    failed = [
        f"step {number}: rules failed: {step['failed']}"
        for number, step in enumerate(result["steps"], 1)
        if "failed" in step
    ]
    calls = [command.split(" ", 1) for step in result["steps"] for command in step["commands"]]
    found = {
        "goal": result["steps"][-1]["goal"],
        "commands": [f"{op} {'.'.join(key.split('.')[2:4])}" for op, key in calls],
    }
    expected = scenario.get("expect")
    if expected is None:
        return failed
    if "metrics" in expected:
        found["metrics"] = result["rule_metrics"]
    return failed + [
        f"{key}: expected {expected.get(key)}, got {found[key]}" for key in found if expected.get(key) != found[key]
    ]


def replay(catalog: RulesCatalog, engine: RulesEngine, scenario: dict[str, Any]) -> list[str]:
    """Run one scenario of either kind and compare it with what it expects."""
    if "evals" in scenario:
        return replay_evals(catalog, engine, scenario)
    return differences(cast("Catalog", catalog), engine, scenario)
