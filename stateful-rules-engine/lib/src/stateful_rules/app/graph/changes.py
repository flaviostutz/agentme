"""What changed since the ruleset recorded in the manifest, and what needs a decision first."""

import hashlib
import json
from typing import Any

from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.facts.naming import split_name

_MEANING = ("title", "description", "business", "customer")


def _structure(node: Any) -> Any:
    """A JSON schema without its texts; an attribute may itself be called `title` and is kept."""
    if isinstance(node, dict):
        return {k: _structure(v) for k, v in node.items() if not (k in _MEANING and isinstance(v, str))}
    return [_structure(child) for child in node] if isinstance(node, list) else node


def stored_shapes(catalog: Catalog) -> dict[str, str]:
    """Fingerprint of every kind of data a session stores: inputs, replies and the reached goal."""
    models = {name: fact.model for name, fact in catalog.facts.items() if split_name(name)[0] == "input"}
    models |= {f"reply.{split_name(name)[1]}": task.reply_model for name, task in catalog.tasks.items()}
    models |= {name: goal.model for name, goal in catalog.goals.items()}
    shapes = {name: _structure(model.model_json_schema()) if model else None for name, model in models.items()}
    return {
        name: hashlib.sha256(json.dumps(shape, sort_keys=True).encode()).hexdigest()[:16]
        for name, shape in sorted(shapes.items())
    }


def records(catalog: Catalog, docs: dict[str, Any]) -> dict[str, Any]:
    """What the manifest remembers to compare the next change with."""
    schema = {"version": catalog.schema_version, "shapes": stored_shapes(catalog)}
    return {"docs": docs, "tasks": sorted(catalog.tasks), "schema": schema}


def check_migrations(catalog: Catalog) -> list[str]:
    """Every version up to the current one has its step."""
    errors = [
        f"no migration from schema {version}: list it in an aggregate, empty when no data changes"
        for version in range(1, catalog.schema_version)
        if version not in catalog.migrations
    ]
    return errors + [
        f"migration of {name}: only input, reply and goal facts are stored"
        for steps in catalog.migrations.values()
        for name in steps
        if split_name(name)[0] not in ("input", "reply", "goal")
    ]


def _schema(before: dict[str, Any], catalog: Catalog) -> list[str]:
    """Stored data that changed shape needs a higher schema version and a migration."""
    old, new, shapes = before["version"], catalog.schema_version, stored_shapes(catalog)
    if new < old:
        return [f"schema_version went back from {old} to {new}"]
    changed = [
        name
        for name, shape in before["shapes"].items()
        # the reply of a removed task type is reported with the task type
        if shapes.get(name) != shape and (name in shapes or name.startswith("input."))
    ]
    if new == old:
        return [
            f"the stored shape of {name} changed: raise schema_version to {old + 1} and add a migration "
            f"from schema {old} for {name}"
            for name in changed
        ]
    migrated = {name for version in range(old, new) for name in catalog.migrations.get(version, {})}
    return [
        f"the stored shape of {name} changed and no migration from schema {old} handles it"
        for name in changed
        if name not in migrated
    ]


def check_changes(manifest: dict[str, Any], catalog: Catalog, docs: dict[str, Any], confirmed: list[str]) -> list[str]:
    """Changes that may break open sessions or leave a description untrue."""
    before = manifest.get("docs", {})
    errors = [
        f"{rule}: rule changed, description not reviewed; update it, or confirm it with --confirm {rule}"
        for rule, now in docs.items()
        if rule in before
        and before[rule]["logic"] != now["logic"]
        and before[rule]["text"] == now["text"]
        and rule not in confirmed
    ]
    errors += [
        f"{rule}: rule removed or renamed; open sessions lose what it asked for. Confirm with --confirm {rule}"
        for rule in before
        if rule not in docs and rule not in confirmed
    ]
    errors += [
        f"{task}: task type removed or renamed; open sessions that hold it stop. Confirm with --confirm {task}"
        for task in manifest.get("tasks", [])
        if task not in catalog.tasks and task not in confirmed
    ]
    return errors + (_schema(manifest["schema"], catalog) if "schema" in manifest else [])
