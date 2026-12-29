"""Checks that rules, models and connectors agree with each other and with how the engine runs them."""

from collections.abc import Iterable
from inspect import iscoroutinefunction
from pathlib import Path
from typing import Any

from stateful_rules.app.facts.catalog import Catalog, TaskType
from stateful_rules.app.facts.naming import split_name
from stateful_rules.app.graph.conflicts import check_conflicts
from stateful_rules.app.graph.model import Access, Rule, expand
from stateful_rules.app.graph.schema import Schema
from stateful_rules.app.graph.walk import check_access, nodes_at

_OUTPUT_KEYS = ("name", "rule", "item", "value", "params")
_ENGINE_TYPES = ("reply", "task", "lifecycle", "issue")


def _output_shape(rule: Rule, catalog: Catalog) -> list[str]:
    """The engine reads fixed keys of an output; a misspelled one would be ignored."""
    name = str(rule.writes)
    errors = [f"unknown output key {key!r}" for key in rule.keys if key not in _OUTPUT_KEYS]
    fact = catalog.facts.get(name)
    itemized = rule.kind == "task" or bool(fact and fact.keyed)
    if itemized and "item" not in rule.keys:
        errors.append(f'{name} needs an "item"')
    if not itemized and "item" in rule.keys and not name.startswith("timer."):
        errors.append(f'{name} has no items; remove "item" or declare the fact keyed')
    if rule.kind == "task" and "value" in rule.keys:
        errors.append('a task takes "params", not "value"')
    if rule.kind == "emit" and "params" in rule.keys:
        errors.append('a fact takes "value", not "params"')
    return errors


def _kinds_of(nodes: list[Schema]) -> tuple[set[str], set[str]]:
    """Types and allowed values of some schema branches; empty when open."""
    types = {n["type"] for n in nodes if "type" in n}
    values = {str(v) for n in nodes for v in n.get("enum", [n["const"]] if "const" in n else [])}
    closed = all("enum" in n or "const" in n for n in nodes)
    return ({"number" if t == "integer" else t for t in types} if types else set()), values if closed else set()


def _fits(source: tuple[str, Any], target: Schema, root: Schema) -> str:
    """Why a value taken from `source` cannot fill the `target` attribute; empty when it can."""
    probe = {"properties": {"facts": {"properties": {"_": target}}}, "$defs": root["$defs"]}
    wanted = nodes_at(("_",), probe)
    if source[0] != "path":
        return check_access(Access(("_",), source), probe).removeprefix("_ ")
    types, values = _kinds_of(nodes_at(source[1], root))
    want_types, want_values = _kinds_of(wanted)
    if types and want_types and not types & want_types:
        return f"is {', '.join(sorted(want_types))} and gets {', '.join(sorted(types))}"
    if values and want_values and not values <= want_values:
        return f"does not allow {', '.join(sorted(values - want_values))}"
    return ""


def _output_values(rule: Rule, catalog: Catalog, root: Schema) -> list[str]:
    """`params` and `value` of an output against the pydantic model that reads them."""
    name = str(rule.writes)
    task, fact = catalog.tasks.get(name), catalog.facts.get(name)
    if name.startswith("timer."):
        timer: Any = rule.written.get("value", {})
        if set(timer) != {"seconds", "start_key"}:
            return [f"a timer value is seconds and start_key: {name}"]
        seconds = timer["seconds"]
        return ["timer seconds must be a number"] if seconds and seconds[0] not in ("number", "path") else []
    if rule.kind == "task":
        field, model = "params", task.params_model if task else None
    elif name.startswith("goal."):
        goal = catalog.goals.get(name)
        field, model = "value", goal.model if goal else None
        if model is None and "value" in rule.keys:
            return [f"declare a model for the attributes of {name}"]
    else:
        field, model = "value", fact.model if fact else None
    values: Any = rule.written.get(field)
    if model is None:
        return [f"declare a params_model for {name}"] if field == "params" and field in rule.keys else []
    definition = root["$defs"][model.__name__]
    if values is None:
        missing = field in rule.keys or bool(definition.get("required"))
        return [f"{field} must be an object with the attributes of {model.__name__}"] if missing else []
    errors = [f"{field}.{key} is not in {model.__name__}" for key in values if key not in definition["properties"]]
    errors += [f"{field}.{key} is missing" for key in definition.get("required", []) if key not in values]
    for key, source in values.items():
        node = definition["properties"].get(key)
        if source and node and (problem := _fits(source, node, root)):
            errors.append(f"{field}.{key} {problem}")
    return errors


def _tasks(catalog: Catalog, root: Schema) -> list[str]:
    errors = []
    for name, task in catalog.tasks.items():
        for path in task.key_facts:
            parts: list[str | None] = [None if p == "{item}" else p for p in path.split(".")]
            if problem := check_access(Access((*parts[:2], "value", *parts[2:])), root):
                errors.append(f"{name}: key fact {path}: {problem}")
        if task.reply_model is not None and task.sample_reply is None:
            errors.append(f"{name}: needs a sample_reply, used to preview rule changes")
    return errors


def _operations(task: TaskType) -> Iterable[str]:
    yield from ("request", "status")
    if task.supports_cancel:
        yield "cancel"
    if task.supports_compensate and task.effect != "read_only":
        yield "compensate"


def _connectors(rules: list[Rule], catalog: Catalog, rules_dir: Path, connectors: dict[str, Any] | None) -> list[str]:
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
        errors += [
            f"{name}: its connector has no async {operation}()"
            for operation in _operations(task)
            if not iscoroutinefunction(getattr(connector, operation, None))
        ]
    for path in sorted(rules_dir.glob("*/adapters/connectors/*")):
        aggregate, stem = path.relative_to(rules_dir).parts[0], path.stem
        code = path.suffix == ".py" or (path.is_dir() and (path / "__init__.py").exists())
        if (
            code
            and not stem.startswith("_")
            and not any(f".{aggregate}.adapters.connectors.{stem}." in m for m in used)
        ):
            errors.append(f"{aggregate}/adapters/connectors/{path.name}: orphan adapter, no task uses it")
    return errors


def _unused_helpers(rules: list[Rule]) -> list[str]:
    """A rule that is neither an output nor used by one does nothing, often a misspelled `emit` or `task`."""
    called: dict[str, set[str]] = {}
    queue = [rule for rule in rules if rule.kind != "helper"]
    while queue:
        rule = queue.pop()
        for call in rule.calls:
            name = call.rstrip("!")
            if name not in called.setdefault(rule.package, set()):
                called[rule.package].add(name)
                queue += [h for h in rules if h.kind == "helper" and h.package == rule.package and h.name == name]
    return sorted(
        {
            f"{r.package}: {r.name!r} produces nothing and no rule uses it"
            for r in rules
            if r.kind == "helper" and r.name not in called.get(r.package, set())
        }
    )


def _orphans(rules: list[Rule], catalog: Catalog) -> list[str]:
    """Declared things no rule uses, and published facts nobody else reads."""
    expanded = expand(rules)
    written = {str(rule.writes) for rule in expanded if rule.writes}
    readers: dict[str, set[str]] = {}
    for rule in expanded:
        for read in rule.reads:
            readers.setdefault(read.fact, set()).add(rule.file.split("/")[0])
    for task in catalog.tasks.values():
        for path in task.key_facts:
            readers.setdefault(".".join(path.split(".")[:2]), set()).add(task.aggregate)

    errors = _orphan_facts(catalog, written, readers)
    errors += [f"{name}: orphan task, no rule asks for it" for name in catalog.tasks if name not in written]
    for name, task in catalog.tasks.items():
        for kind in task.published:
            fact_name = f"{kind}.{split_name(name)[1]}"
            if kind not in _ENGINE_TYPES or not readers.get(fact_name, set()) - {task.aggregate}:
                errors.append(f"{fact_name}: published, but no other aggregate reads it")
    return errors


def _orphan_facts(catalog: Catalog, written: set[str], readers: dict[str, set[str]]) -> list[str]:
    errors = []
    for name, fact in catalog.facts.items():
        kind = split_name(name)[0]
        if kind != "input" and name not in written:
            errors.append(f"{name}: orphan fact, no rule produces it")
        elif kind != "alarm" and name not in readers:  # alarms are for people and dashboards
            errors.append(f"{name}: orphan fact, no rule reads it")
        if fact.published and not readers.get(name, set()) - {fact.aggregate}:
            errors.append(f"{name}: published, but no other aggregate reads it")
    return errors


def check_consistency(
    rules: list[Rule], catalog: Catalog, root: Schema, rules_dir: Path, connectors: dict[str, Any] | None
) -> list[str]:
    """Every inconsistency between rules, models and connectors."""
    errors = _tasks(catalog, root)
    for rule in rules:
        if rule.kind != "helper" and rule.writes:
            found = _output_shape(rule, catalog) + _output_values(rule, catalog, root)
            errors += [f"{rule.package}:{rule.rule_id}: {problem}" for problem in found]
    errors += check_conflicts(rules) + _connectors(rules, catalog, rules_dir, connectors)
    return errors + (_unused_helpers(rules) + _orphans(rules, catalog) if rules else [])
