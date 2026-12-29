"""The `_generated/` folder of an application: the queryable graph and Mermaid diagrams."""

import json
from typing import Any

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.facts.naming import split_name
from stateful_rules.app.graph.lint import edges_of
from stateful_rules.app.graph.model import Rule, SourceFile, expand
from stateful_rules.app.graph.schema import facts_schema
from stateful_rules.app.graph.standards import RULE_FIELDS, is_published, owner

GENERATED = "_generated"
NOTICE = "generated from the .rego files and pydantic models: do not edit"


def _all_edges(rules: list[Rule], catalog: Catalog) -> list[tuple[str, str, str]]:
    """Rule and engine edges, plus every goal towards the tasks it cancels or compensates."""
    unwinds = [
        (g.name, task, "unwinds") for g in catalog.goals.values() for task in catalog.tasks if task not in g.keeps
    ]
    return sorted({*edges_of(rules, catalog), *unwinds})


def _type_of(node: dict[str, Any]) -> str:
    if "enum" in node:
        return " | ".join(map(str, node["enum"]))
    if "anyOf" in node:
        return " | ".join(_type_of(option) for option in node["anyOf"])
    return str(node.get("type", "object"))


def _attributes(model: type[BaseModel] | None, prefix: str = "") -> dict[str, Any]:
    """Every attribute of a pydantic model with its type and meaning; nested ones as `parent.child`."""
    if model is None:
        return {}
    properties = model.model_json_schema().get("properties", {})
    found: dict[str, Any] = {}
    for name, info in model.model_fields.items():
        node = properties.get(info.alias or name, {})
        extra: Any = info.json_schema_extra or {}
        meaning = {"type": _type_of(node), "use": info.description or ""}
        found[f"{prefix}{name}"] = {**meaning, **{k: extra.get(k, "") for k in ("business", "customer")}}
        if isinstance(info.annotation, type) and issubclass(info.annotation, BaseModel):
            found.update(_attributes(info.annotation, f"{prefix}{name}."))
    return found


def _model_of(name: str, catalog: Catalog) -> type[BaseModel] | None:
    """The model that describes the values a fact carries."""
    kind, domain = split_name(name)
    task = catalog.tasks.get(f"task.{domain}")
    if kind in ("task", "reply"):
        return (task.params_model if kind == "task" else task.reply_model) if task else None
    fact = catalog.goals.get(name) if kind == "goal" else catalog.facts.get(name)
    return fact.model if fact else None


def _facts(rules: list[Rule], catalog: Catalog, edges: list[tuple[str, str, str]]) -> dict[str, Any]:
    types = facts_schema(catalog)["properties"]["facts"]["properties"]
    found = {}
    for kind, group in types.items():
        for domain, node in group["properties"].items():
            name = f"{kind}.{domain}"
            found[name] = {
                "aggregate": node["x-aggregate"],
                "description": node["description"],
                "written_by": sorted({r for _, target, r in edges if target == name and r != "unwinds"}),
                "read_by": sorted({rule.rule_id or "?" for rule in rules if name in {x.fact for x in rule.reads}}),
            }
    for name, task in catalog.tasks.items():
        found[name]["description"] = task.description
    for name, goal in catalog.goals.items():
        found[name]["priority"] = goal.priority
    for name, entry in found.items():
        entry["published"] = is_published(name, catalog)
        entry["attributes"] = _attributes(_model_of(name, catalog))
    return dict(sorted(found.items()))


def _dependencies(rules: list[Rule], catalog: Catalog) -> dict[str, dict[str, list[str]]]:
    """For each aggregate folder, the facts it reads from other aggregates."""
    found: dict[str, dict[str, set[str]]] = {}
    for rule in rules:
        reader = rule.file.split("/")[0]
        found.setdefault(reader, {})
        for read in rule.reads:
            source = owner(read.fact, catalog)
            if source and source != reader:
                found[reader].setdefault(source, set()).add(read.fact)
    return {k: {s: sorted(f) for s, f in sorted(v.items())} for k, v in sorted(found.items())}


def _custom(rule: Rule) -> dict[str, Any]:
    custom: Any = rule.doc.get("custom")
    return custom or {}


def to_json(rules: list[Rule], catalog: Catalog, files: list[SourceFile] | None = None) -> str:
    """Stable JSON: facts catalog, rules, files, aggregates, nodes and edges."""
    edges = _all_edges(rules, catalog)
    expanded = expand(rules)
    described = {
        str(rule.rule_id): {
            "file": rule.file,
            "writes": rule.writes,
            "reads": sorted({read.fact for read in rule.reads}),
            "description": rule.doc.get("description", ""),
            **{field: _custom(rule).get(field, "") for field in RULE_FIELDS},
        }
        for rule in expanded
        if rule.rule_id
    }
    writers = {str(rule.writes): rule.file for rule in expanded if rule.writes}
    groups = {}
    for source in files or []:
        own = [rule for rule in expanded if rule.file == source.path]
        read = {x.fact for rule in own for x in rule.reads}
        wrote = {rule.writes for rule in own}
        groups[source.path] = {
            "description": source.description,
            "reads_from": sorted({writers[f] for f in read if f in writers and writers[f] != source.path}),
            "feeds": sorted({r.file for r in expanded if r.file != source.path and wrote & {x.fact for x in r.reads}}),
        }
    data = {
        "generated": NOTICE,
        "facts": _facts(expanded, catalog, edges),
        "glossary": {name: dict(sorted(terms.items())) for name, terms in sorted(catalog.glossary.items())},
        "rules": dict(sorted(described.items())),
        "files": groups,
        "aggregates": _dependencies(expanded, catalog),
        "nodes": sorted({node for source, target, _ in edges for node in (source, target)}),
        "edges": [{"from": s, "to": t, "rule": r} for s, t, r in edges],
    }
    return json.dumps(data, indent=1) + "\n"


def _node(name: str) -> str:
    return f"{name.replace('.', '_')}[{name}]"


def _flowchart(edges: list[tuple[str, str, str]]) -> str:
    lines = [f"%% {NOTICE}", "flowchart LR"]
    return "\n".join([*lines, *(f"  {_node(s)} -->|{r}| {_node(t)}" for s, t, r in edges)]) + "\n"


def roots(rules: list[Rule], catalog: Catalog) -> str:
    """Mermaid flowchart of the aggregate roots and the facts that connect them."""
    lines = [f"%% {NOTICE}", "flowchart LR"]
    for reader, sources in _dependencies(expand(rules), catalog).items():
        if not sources:
            lines.append(f"  {reader}[{reader}]")
        lines += [f"  {source}[{source}] -->|{'<br/>'.join(facts)}| {reader}" for source, facts in sources.items()]
    return "\n".join(lines) + "\n"


def generated_files(rules: list[Rule], catalog: Catalog, files: list[SourceFile]) -> dict[str, str]:
    """The content of the `_generated/` folder, by file name. Nothing at run time reads it."""
    found = {
        "rules-all-graph.json": to_json(rules, catalog, files),
        "rules-roots.mmd": roots(rules, catalog),
    }
    for aggregate in sorted({source.path.split("/")[0] for source in files}):
        own = {(rule.writes, rule.rule_id) for rule in rules if rule.file.split("/")[0] == aggregate}
        found[f"rules-{aggregate}.mmd"] = _flowchart([e for e in _all_edges(rules, catalog) if (e[1], e[2]) in own])
    return found
