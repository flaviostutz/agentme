"""Modelling standards: descriptions, aggregates, task files, attribute use and file size."""

import ast
from collections.abc import Iterator
from pathlib import Path
from typing import Any, get_args

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import GOAL_FIELDS, Catalog
from stateful_rules.app.facts.naming import InvalidFactError, aggregate_of, fact_of, split_name
from stateful_rules.app.graph.consistency import check_consistency
from stateful_rules.app.graph.model import Rule, SourceFile, expand
from stateful_rules.app.graph.schema import Schema, facts_schema
from stateful_rules.app.graph.walk import check_access
from stateful_rules.app.operations.labels import check_tag

SHARED = "shared"
# `custom` fields of a rule and the most words of each
RULE_FIELDS = {"relevance": 29, "risk": 19, "policies": 19, "points_of_attention": 29}
OPTIONAL_FIELDS = ("points_of_attention",)
MAX_FIELD_WORDS = 19
DESCRIPTION_WORDS = (6, 49)
OVERVIEW_WORDS = (6, 150)
MAX_FILE_WORDS = 2000
_ENGINE_TYPES = ("reply", "task", "lifecycle", "issue")
_ID_PARTS = 3  # <aggregate>.<verb>_<object>
_PACKAGE_PARTS = 3  # rules.<aggregate>.<topic>
_TAG_PARTS = 4  # input.<aggregate>.<name>.<attribute>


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


def _title(rule: Rule) -> list[str]:
    title = rule.doc.get("title")
    if not title:
        return [f"{rule.where}: no title"]
    errors = [] if title == rule.rule_id else [f"{rule.where}: title {title} must equal the rule id"]
    return errors if rule.title_placed else [*errors, f"{rule.where}: title must be on the line before description"]


def _rule_docs(rule: Rule, rules_dir: Path) -> list[str]:
    where = rule.where
    aggregate = rule.file.split("/")[0]
    prefix, _, intent = str(rule.rule_id).partition(".")
    named = prefix == aggregate and len(intent.split("_")) >= _ID_PARTS - 1
    errors = [] if named else [f"{where}: rule id must be {aggregate}.<verb>_<object>, saying what it intends"]
    errors += _words(rule.doc.get("description"), where, "description", DESCRIPTION_WORDS)
    errors += _title(rule)
    custom: Any = rule.doc.get("custom") or {}
    for field, most in RULE_FIELDS.items():
        if field in custom or field not in OPTIONAL_FIELDS:
            errors += _words(custom.get(field), where, field, (1, most))
    errors += [f"{where}: unknown field {field!r}" for field in sorted(set(custom) - set(RULE_FIELDS))]
    policies = custom.get("policies")
    for item in policies if isinstance(policies, list) else str(policies or "").split():
        reference = str(item).strip(",;()[]<>")
        is_file = ("/" in reference or reference.endswith(".md")) and not reference.startswith("http")
        if is_file and not _found(reference, rules_dir):
            errors.append(f"{where}: policy not found: {reference}")
    return errors


def _ownership(rules: list[Rule], files: list[SourceFile], catalog: Catalog, rules_dir: Path) -> list[str]:
    errors: list[str] = []
    shared: dict[str, set[str]] = {}
    first: dict[str, str] = {}
    for source in files:
        at = f"{(rules_dir / source.path).as_posix()}:1"
        parts = source.package.split(".")
        path = source.path.split("/")
        if len(parts) != _PACKAGE_PARTS or len(path) != _PACKAGE_PARTS or parts[1] != path[0] or path[1] != "rules":
            expected = "<aggregate>/rules/<topic>.rego with package rules.<aggregate>.<topic>"
            errors.append(f"{at}: must be {expected}")
        errors += _words(source.description, at, "file overview (package METADATA)", OVERVIEW_WORDS)
        if source.words > MAX_FILE_WORDS:
            errors.append(f"{at}: {source.words} words, at most {MAX_FILE_WORDS}; split it")
    for rule in rules:
        if rule.kind == "helper" or not rule.writes:
            continue
        aggregate, owned = rule.file.split("/")[0], owner(rule.writes, catalog)
        if aggregate == SHARED:
            shared.setdefault(rule.package, set()).add(owned)
            first.setdefault(rule.package, rule.at or rule.package)
        elif owned and owned != aggregate:
            errors.append(f"{rule.where}: writes {rule.writes} of aggregate {owned}, from {aggregate}")
    errors += [
        f"{first[package]}: rules in shared must write facts of at least two aggregates; "
        f"move them to {', '.join(owners)}"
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
                errors.append(f"{rule.where}: {name} of aggregate {owned} is not published")
    for name, task in catalog.tasks.items():
        for path in task.key_facts:
            fact = fact_of(path)
            owned = owner(fact, catalog)
            if owned and owned != task.aggregate and not is_published(fact, catalog):
                errors.append(f"{name}: key fact {fact} of aggregate {owned} is not published")
    return errors


def _task_files(catalog: Catalog, rules_dir: Path) -> list[str]:
    """Task types are declared in `<aggregate>/tasks.py`, apart from the facts."""
    errors = []
    for facts in sorted(rules_dir.glob("*/facts.py")):
        aggregate = facts.parent.name
        if any(isinstance(node, ast.Name) and node.id == "TaskType" for node in ast.walk(ast.parse(facts.read_text()))):
            errors.append(f"{aggregate}/facts.py: declare task types in {aggregate}/tasks.py")
        file = facts.with_name("tasks.py")
        nodes = ast.walk(ast.parse(file.read_text())) if file.is_file() else ()
        declared = {node.value for node in nodes if isinstance(node, ast.Constant)}
        errors += [
            f"{name}: must be declared in {aggregate}/tasks.py"
            for name, task in sorted(catalog.tasks.items())
            if task.aggregate == aggregate and name not in declared
        ]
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
        errors += _words(info.description, f"attribute {model.__name__}.{attribute}", "description", DESCRIPTION_WORDS)
    return errors


def _glossary(catalog: Catalog) -> list[str]:
    """Names and attributes use terms their aggregate defines, and attributes say what they mean."""
    errors: list[str] = []
    named: dict[str, set[str]] = {}
    seen: set[type] = set()
    for name, entry in [*catalog.facts.items(), *catalog.tasks.items(), *catalog.goals.items()]:
        words = named.setdefault(entry.aggregate, set())
        words.add(split_name(name)[1].split(".")[1])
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
        errors += [f"{rule.where}: {problem}" for problem in sorted(set(filter(None, found)))]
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
        elif aggregate_of(name) != entry.aggregate:
            errors.append(f"{name}: must be named {split_name(name)[0]}.{entry.aggregate}.<name>")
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
    errors += _glossary(catalog) + _tags(catalog)
    errors += _ownership(rules, files, catalog, rules_dir) + _reads(rules, catalog) + _task_files(catalog, rules_dir)
    for rule in rules:
        if rule.kind != "helper" and rule.rule_id:
            errors += _rule_docs(rule, rules_dir)
    errors += _attributes(rules, root)
    errors += check_consistency(rules, catalog, root, rules_dir, connectors)
    return errors
