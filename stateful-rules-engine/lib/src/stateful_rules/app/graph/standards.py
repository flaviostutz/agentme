"""Modelling standards: descriptions, aggregates, attribute use and file size."""

from collections.abc import Iterator
from pathlib import Path
from typing import Any, get_args

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import GOAL_FIELDS, Catalog
from stateful_rules.app.facts.naming import split_name
from stateful_rules.app.graph.changes import check_migrations
from stateful_rules.app.graph.consistency import check_consistency
from stateful_rules.app.graph.model import Rule, SourceFile, expand
from stateful_rules.app.graph.schema import Schema, facts_schema
from stateful_rules.app.graph.walk import check_access

SHARED = "shared"
RULE_FIELDS = ("when", "why", "what", "risk", "policies")
MAX_FIELD_WORDS = 19
DESCRIPTION_WORDS = (6, 49)
OVERVIEW_WORDS = (6, 150)
MAX_FILE_WORDS = 2000
_ENGINE_TYPES = ("reply", "task", "lifecycle", "issue")
_MEANINGS = ("business", "customer")
_ID_PARTS = 3  # <aggregate>.<verb>_<object>
_PACKAGE_PARTS = 3  # rules.<aggregate>.<topic>


def owner(name: str, catalog: Catalog) -> str:
    """Aggregate that owns a fact, task or goal."""
    kind, domain = split_name(name)
    if kind in _ENGINE_TYPES:
        found = catalog.tasks.get(f"task.{domain}")
    else:
        found = catalog.goals.get(name) if kind == "goal" else catalog.facts.get(name)
    return found.aggregate if found else ""


def is_published(name: str, catalog: Catalog) -> bool:
    """Whether rules of other aggregates may read the fact."""
    kind, domain = split_name(name)
    if kind in _ENGINE_TYPES:
        task = catalog.tasks.get(f"task.{domain}")
        return task is None or kind in task.published
    found = catalog.goals.get(name) if kind == "goal" else catalog.facts.get(name)
    return found is None or found.published


def _words(text: object, where: str, what: str, limits: tuple[int, int]) -> list[str]:
    if not text:
        return [f"{where}: no {what}"]
    count = len(" ".join(map(str, text)).split() if isinstance(text, list) else str(text).split())
    low, high = limits
    return [] if low <= count <= high else [f"{where}: {what} has {count} words, needs {low} to {high}"]


def _found(path: str, start: Path) -> bool:
    relative = path.lstrip("/").split("#", 1)[0]
    return any((folder / relative).is_file() for folder in (start.resolve(), *start.resolve().parents))


def _rule_docs(rule: Rule, rules_dir: Path) -> list[str]:
    where = f"{rule.package}:{rule.rule_id}"
    aggregate = rule.file.split("/")[0]
    prefix, _, intent = str(rule.rule_id).partition(".")
    named = prefix == aggregate and len(intent.split("_")) >= _ID_PARTS - 1
    errors = [] if named else [f"{where}: rule id must be {aggregate}.<verb>_<object>, saying what it intends"]
    errors += _words(rule.doc.get("description"), where, "description", DESCRIPTION_WORDS)
    custom: Any = rule.doc.get("custom") or {}
    for field in RULE_FIELDS:
        errors += _words(custom.get(field), where, field, (1, MAX_FIELD_WORDS))
    policies = custom.get("policies")
    for item in policies if isinstance(policies, list) else str(policies or "").split():
        reference = str(item).strip(",;()[]<>")
        is_file = ("/" in reference or reference.endswith(".md")) and not reference.startswith("http")
        if is_file and not _found(reference, rules_dir):
            errors.append(f"{where}: policy not found: {reference}")
    return errors


def _ownership(rules: list[Rule], files: list[SourceFile], catalog: Catalog) -> list[str]:
    errors: list[str] = []
    shared: dict[str, set[str]] = {}
    for source in files:
        parts = source.package.split(".")
        path = source.path.split("/")
        if len(parts) != _PACKAGE_PARTS or len(path) != _PACKAGE_PARTS or parts[1] != path[0] or path[1] != "rules":
            expected = "<aggregate>/rules/<topic>.rego with package rules.<aggregate>.<topic>"
            errors.append(f"{source.path}: must be {expected}")
        errors += _words(source.description, source.path, "file overview (package METADATA)", OVERVIEW_WORDS)
        if source.words > MAX_FILE_WORDS:
            errors.append(f"{source.path}: {source.words} words, at most {MAX_FILE_WORDS}; split it")
    for rule in rules:
        if rule.kind == "helper" or not rule.writes:
            continue
        aggregate, owned = rule.file.split("/")[0], owner(rule.writes, catalog)
        if aggregate == SHARED:
            shared.setdefault(rule.package, set()).add(owned)
        elif owned and owned != aggregate:
            errors.append(f"{rule.package}:{rule.rule_id}: writes {rule.writes} of aggregate {owned}, from {aggregate}")
    errors += [
        f"{package}: rules in shared must write facts of at least two aggregates; move them to {', '.join(owners)}"
        for package, owners in sorted(shared.items())
        if len(owners) < 2  # noqa: PLR2004
    ]
    return errors


def _reads(rules: list[Rule], catalog: Catalog) -> list[str]:
    """Aggregates read each other only through published facts."""
    errors = []
    for rule in expand(rules):
        aggregate = rule.file.split("/")[0]
        for name in sorted({read.fact for read in rule.reads}):
            owned = owner(name, catalog)
            if owned and owned != aggregate and not is_published(name, catalog):
                errors.append(f"{rule.package}:{rule.rule_id}: {name} of aggregate {owned} is not published")
    for name, task in catalog.tasks.items():
        for path in task.key_facts:
            fact = ".".join(path.split(".")[:2])
            owned = owner(fact, catalog)
            if owned and owned != task.aggregate and not is_published(fact, catalog):
                errors.append(f"{name}: key fact {fact} of aggregate {owned} is not published")
    return errors


def _models(model: type[BaseModel], seen: set[type]) -> Iterator[type[BaseModel]]:
    """A model and the models it holds."""
    if model in seen:
        return
    seen.add(model)
    yield model
    pending: list[Any] = [info.annotation for info in model.model_fields.values()]
    while pending:
        annotation = pending.pop()
        if isinstance(annotation, type) and issubclass(annotation, BaseModel):
            yield from _models(annotation, seen)
        else:
            pending += get_args(annotation)


def _meanings(model: type[BaseModel]) -> list[str]:
    errors: list[str] = []
    for attribute, info in model.model_fields.items():
        extra: Any = info.json_schema_extra or {}
        where = f"attribute {model.__name__}.{attribute}"
        for meaning in _MEANINGS:
            errors += _words(extra.get(meaning), where, f"{meaning} meaning", (1, MAX_FIELD_WORDS))
    return errors


def _glossary(catalog: Catalog) -> list[str]:
    """Names and attributes use terms their aggregate defines, and attributes say what they mean."""
    errors: list[str] = []
    named: dict[str, set[str]] = {}
    seen: set[type] = set()
    for name, entry in [*catalog.facts.items(), *catalog.tasks.items(), *catalog.goals.items()]:
        words = named.setdefault(entry.aggregate, set())
        words.add(split_name(name)[1])
        for kind in ("model", "params_model", "reply_model"):
            model = getattr(entry, kind, None)
            for found in _models(model, seen) if model else ():
                words.update(found.model_fields)
                errors += _meanings(found)
    for aggregate, words in sorted(named.items()):
        terms = catalog.glossary.get(aggregate, {})
        for term, definition in terms.items():
            errors += _words(definition, f"{aggregate} glossary term {term}", "definition", DESCRIPTION_WORDS)
        unknown = {part for word in words - set(terms) for part in word.split("_")} - set(terms)
        errors += [f"{aggregate}: {term!r} is not defined in its glossary" for term in sorted(unknown)]
    return errors


def _attributes(rules: list[Rule], root: Schema) -> list[str]:
    errors: list[str] = []
    types = root["properties"]["facts"]["properties"]
    for rule in rules:
        if rule.kind == "helper" or not rule.writes:
            continue
        found = [
            check_access(access, root)
            for access in rule.accesses
            if len(access.path) < 2 or access.path[1] in types.get(str(access.path[0]), {}).get("properties", {})  # noqa: PLR2004
        ]
        errors += [f"{rule.package}:{rule.rule_id}: {problem}" for problem in sorted(set(filter(None, found)))]
    return errors


def _undocumented(node: Schema, path: str) -> Iterator[str]:
    for name, child in node.get("properties", {}).items():
        if "description" not in child:
            yield f"{path}.{name}"
        yield from _undocumented(child, f"{path}.{name}")


def _catalog_docs(catalog: Catalog, root: Schema) -> list[str]:
    errors: list[str] = []
    for name, entry in [*catalog.facts.items(), *catalog.tasks.items(), *catalog.goals.items()]:
        errors += _words(entry.description, name, "description", DESCRIPTION_WORDS)
        if not entry.aggregate or entry.aggregate == SHARED:
            errors.append(f"{name}: needs the aggregate that owns it")
    for model, definition in root["$defs"].items():
        errors += [f"attribute without description: {path}" for path in _undocumented(definition, model)]
    return errors


def _priorities(catalog: Catalog) -> list[str]:
    """Goals that hold at once are told apart by their priority alone."""
    errors, taken = [], {}
    for name, goal in catalog.goals.items():
        if goal.priority is None:
            errors.append(f"{name}: needs a priority; the lowest number wins when several goals hold at once")
        elif goal.priority in taken:
            errors.append(f"{name}: has the priority {goal.priority} of {taken[goal.priority]}")
        else:
            taken[goal.priority] = name
        own = set(GOAL_FIELDS) & set(goal.model.model_fields if goal.model else ())
        errors += [f"{name}: the engine writes {field!r}; rename that attribute" for field in sorted(own)]
    return errors


def check_standards(
    rules: list[Rule],
    files: list[SourceFile],
    catalog: Catalog,
    rules_dir: Path,
    connectors: dict[str, Any] | None = None,
) -> list[str]:
    """Every breach of the modelling standards; empty when they hold."""
    root = facts_schema(catalog)
    errors = _catalog_docs(catalog, root) + _priorities(catalog)
    errors += _glossary(catalog) + check_migrations(catalog)
    errors += _ownership(rules, files, catalog) + _reads(rules, catalog)
    for rule in rules:
        if rule.kind != "helper" and rule.rule_id:
            errors += _rule_docs(rule, rules_dir)
    errors += _attributes(rules, root)
    errors += check_consistency(rules, catalog, root, rules_dir, connectors)
    return errors
