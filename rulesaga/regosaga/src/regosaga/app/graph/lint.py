"""Static checks of the facts and rules graph."""

from collections import Counter

from regosaga.app.facts.catalog import Catalog
from regosaga.app.facts.naming import split_name
from regosaga.app.graph.model import Rule, expand

MAX_OUTPUTS = 25  # per package: evaluation time grows with the square of it
_OUTPUT_TYPES = ("derived", "goal", "alarm", "timer")
_ENGINE_TYPES = ("reply", "task", "lifecycle", "issue")


def _domain(name: str) -> str:
    return name.split(".", 1)[-1]


def edges_of(rules: list[Rule], catalog: Catalog) -> list[tuple[str, str, str]]:
    """(from, to, rule) edges, including the engine's own task -> reply, lifecycle and issue edges."""
    edges = [
        (read.fact, rule.writes, rule.rule_id or "?") for rule in expand(rules) if rule.writes for read in rule.reads
    ]
    for task in catalog.tasks:
        edges += [(task, f"{kind}.{_domain(task)}", "engine") for kind in ("reply", "lifecycle", "issue")]
    return edges


def _parents(edges: list[tuple[str, str, str]]) -> dict[str, set[str]]:
    parents: dict[str, set[str]] = {}
    for source, target, _ in edges:
        parents.setdefault(target, set()).add(source)
    return parents


def _ancestors(starts: set[str], parents: dict[str, set[str]]) -> set[str]:
    found: set[str] = set()
    queue = list(starts)
    while queue:
        node = queue.pop()
        if node not in found:
            found.add(node)
            queue += parents.get(node, ())
    return found


def _replies_behind(name: str, parents: dict[str, set[str]]) -> set[str]:
    """The nearest replies a fact comes from; what led to asking for them does not matter."""
    found: set[str] = set()
    seen: set[str] = set()
    queue = [name]
    while queue:
        node = queue.pop()
        if node.startswith("reply."):
            found.add(node)
        elif node not in seen:
            seen.add(node)
            queue += parents.get(node, ())
    return found


def _declared(name: str, catalog: Catalog) -> bool:
    fact_type = name.split(".", 1)[0]
    if fact_type in _ENGINE_TYPES:
        return f"task.{_domain(name)}" in catalog.tasks
    return name in (catalog.goals if fact_type == "goal" else catalog.facts)


def _check_rule(rule: Rule, catalog: Catalog) -> list[str]:
    where = rule.where
    errors = [f"{where}: forbidden builtin {name}" for name in rule.builtins]  # `every` is listed with them
    errors += [f"{where}: {problem}" for problem in rule.bad_paths]
    if rule.dynamic:
        errors.append(f"{where}: facts must be read with literal paths such as input.<aggregate>.<name>")
    if rule.kind == "helper":
        return errors
    if rule.writes is None or rule.rule_id is None:
        return [*errors, f"{where}: output needs a literal name and rule id"]
    if rule.writes.split(".", 1)[0] in ("input", "data"):
        return [*errors, f"{where}: inputs and data are read only; rules may not write {rule.writes}"]
    allowed = ("task",) if rule.kind == "task" else _OUTPUT_TYPES
    if rule.writes.split(".", 1)[0] not in allowed:
        errors.append(f"{where}: {rule.kind} may not write {rule.writes}")
    signal = rule.kind == "task" and rule.writes in catalog.signals
    names = {read.fact for read in rule.reads} | (set() if signal else {rule.writes})
    for name in sorted(names):
        split_name(name)
        if not _declared(name, catalog):
            errors.append(f"{where}: fact not in the catalog: {name}")
    return errors


def _check_graph(rules: list[Rule], catalog: Catalog) -> list[str]:
    parents = _parents(edges_of(rules, catalog))
    errors: list[str] = []
    for rule in expand(rules):
        if not rule.writes:
            continue
        where = rule.where
        positive = {r.fact for r in rule.reads if not r.negated}
        upstream = _ancestors({r.fact for r in rule.reads}, parents)
        own = {f"{kind}.{_domain(rule.writes)}" for kind in _ENGINE_TYPES} if rule.kind == "task" else set()
        if rule.writes.startswith("timer."):
            own = {rule.writes}
        if upstream & own:
            errors.append(f"{where}: depends on its own reply, status or firing via {sorted(upstream & own)}")
        for read in rule.reads:
            replies = _replies_behind(read.fact, parents)
            if read.negated and not replies <= positive:
                errors.append(f"{where}: negation of {read.fact} must also read {sorted(replies - positive)}")
        if rule.kind == "task":
            errors += _check_task_rule(rule.writes, where, upstream, catalog)
    errors += [f"dependency cycle through {node}" for node in sorted(_cycles(parents))]
    return errors


def _tasks_replied(names: set[str]) -> set[str]:
    return {f"task.{_domain(name)}" for name in names if name.startswith("reply.")}


def depends_on(rules: list[Rule], catalog: Catalog) -> dict[str, list[str]]:
    """For each task type, the tasks whose replies lead to it; they are undone only after it is."""
    parents = _parents(edges_of(rules, catalog))
    found: dict[str, set[str]] = {}
    for rule in expand(rules):
        if rule.kind == "task" and rule.writes and rule.writes not in catalog.signals:
            upstream = _ancestors({read.fact for read in rule.reads}, parents)
            found.setdefault(rule.writes, set()).update(_tasks_replied(upstream) - {rule.writes})
    return {name: sorted(needed) for name, needed in sorted(found.items()) if needed}


def _check_task_rule(name: str, where: str, upstream: set[str], catalog: Catalog) -> list[str]:
    task = catalog.tasks.get(name)
    if task is None:
        return []
    errors = []
    for other in sorted(_tasks_replied(upstream)):
        source = catalog.tasks.get(other)
        if task.effect != "read_only" and source and source.llm and not set(source.gates) & upstream:
            errors.append(f"{where}: LLM result of {other} drives {name} without a gate {list(source.gates)}")
    return errors


def _cycles(parents: dict[str, set[str]]) -> set[str]:
    return {node for node, direct in parents.items() if node in _ancestors(set(direct), parents)}


def _check_reachability(rules: list[Rule], catalog: Catalog) -> list[str]:
    producible = {name for name in catalog.facts if name.startswith(("input.", "data."))}
    expanded = [r for r in expand(rules) if r.writes]
    changed = True
    while changed:
        before = len(producible)
        for rule in expanded:
            if all(read.fact in producible for read in rule.reads if not read.negated):
                producible.add(str(rule.writes))
                if rule.kind == "task":
                    producible |= {f"{kind}.{_domain(str(rule.writes))}" for kind in _ENGINE_TYPES}
        changed = len(producible) != before
    needed = {read.fact for rule in expanded for read in rule.reads}
    errors = [f"dead end: {name} is read but can never exist" for name in sorted(needed - producible)]
    errors += [f"unreachable goal: {name}" for name in sorted(set(catalog.goals) - producible)]
    return errors


def _first(rules: list[Rule], package: str) -> str:
    return next(rule.at or package for rule in rules if rule.package == package)


def _places(rules: list[Rule], rule_id: str) -> str:
    return ", ".join(rule.at or rule.package for rule in rules if rule.rule_id == rule_id)


def lint(rules: list[Rule], catalog: Catalog) -> list[str]:
    """Return every problem of a ruleset; empty when it passes."""
    errors = [error for rule in rules for error in _check_rule(rule, catalog)]
    ids = Counter((r.rule_id) for r in rules if r.rule_id)
    errors += [
        f"duplicate rule id: {rule_id} ({_places(rules, rule_id)})"
        for rule_id, count in sorted(ids.items())
        if count > 1
    ]
    sizes = Counter(r.package for r in rules if r.kind != "helper")
    errors += [
        f"{_first(rules, package)}: {count} emit and task rules slow every evaluation; "
        f"split it into packages of at most {MAX_OUTPUTS}"
        for package, count in sorted(sizes.items())
        if count > MAX_OUTPUTS
    ]
    errors += _check_graph(rules, catalog)
    return errors + _check_reachability(rules, catalog)
