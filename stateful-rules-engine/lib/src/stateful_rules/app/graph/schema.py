"""JSON Schema of the whole facts document, `input.facts`, built from the catalog.

It is built in memory from the pydantic models for lint to check rules against; no file is kept.
"""

import copy
import json
from typing import Any

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Catalog
from stateful_rules.app.facts.naming import split_name
from stateful_rules.app.saga.step import Step

Schema = dict[str, Any]


def _text(description: str, kind: str = "string", **more: Any) -> Schema:
    return {"type": kind, "description": description, **more}


def _object(properties: Schema, description: str = "") -> Schema:
    node = {"type": "object", "properties": properties, "additionalProperties": False}
    return {**node, "description": description} if description else node


def _items(item: Schema) -> Schema:
    entries = {"type": "object", "additionalProperties": item, "description": "Entries by item id."}
    return _object({"items": entries}, "Entries of this fact.")


def _closed(node: Any) -> None:
    """Refuse attributes a model does not declare."""
    if isinstance(node, dict):
        if "properties" in node:
            node.setdefault("additionalProperties", False)
        for child in node.values():
            _closed(child)
    elif isinstance(node, list):
        for child in node:
            _closed(child)


class _Builder:
    def __init__(self) -> None:
        self.defs: Schema = {}

    def model(self, model: type[BaseModel] | None, description: str) -> Schema:
        if model is None:
            return {"description": description}
        built = model.model_json_schema(ref_template="#/$defs/{model}")
        for name, definition in built.pop("$defs", {}).items():
            self._define(name, definition)
        self._define(model.__name__, built)
        return {"$ref": f"#/$defs/{model.__name__}", "description": description}

    def _define(self, name: str, definition: Schema) -> None:
        definition = copy.deepcopy(definition)
        _closed(definition)
        if self.defs.setdefault(name, definition) != definition:
            msg = f"two different models are named {name}"
            raise ValueError(msg)


def _task_facts(builder: _Builder, catalog: Catalog) -> dict[str, Schema]:
    found: dict[str, Schema] = {"reply": {}, "task": {}, "lifecycle": {}, "issue": {}}
    for name, task in catalog.tasks.items():
        domain = split_name(name)[1]
        invocation = _object(
            {
                "state": _text("Last known answer of the external party."),
                "ref": {"description": "Reference of the external party."},
                "attempts": {"description": "How often each call was made."},
            },
            "What was done with the external party.",
        )
        wanted = _object(
            {
                "id": _text("Idempotency key of this instance."),
                "status": _text("Whether the effect happened.", enum=["pending", "done"]),
                "params": builder.model(task.params_model, "Values the rules gave the task."),
                "rule": _text("Rule that asked for the task."),
                "invocation": invocation,
            },
            task.description,
        )
        reply = builder.model(task.reply_model, f"Answer of the party for {name}.")
        unwinding = _object(
            {
                "status": _text("Present while the effect is being undone.", enum=["pending"]),
                "reason": _text("Why the instance was retired."),
                "step": _text("Next step of the engine.", enum=[step.value for step in Step]),
                "old_task": wanted,
                "old_reply": {"description": "Answer the retired instance had."},
            }
        )
        issue = _object(
            {
                "events": {"type": "array", "items": {"type": "object"}, "description": "What went wrong."},
                "key": _text("Idempotency key to look up at the party."),
                "ref": {"description": "Reference of the external party."},
                "attempts": {"description": "How often each call was made."},
                "evidence": {"type": "array", "description": "Latest answers of the party."},
            }
        )
        meaning = {
            "reply": f"Answers of {name}, present once its effect happened.",
            "task": f"Wanted instances of {name}.",
            "lifecycle": f"Retired instances of {name} that are still being undone.",
            "issue": f"Problems of {name} that need attention.",
        }
        for kind, item in (("reply", reply), ("task", wanted), ("lifecycle", unwinding), ("issue", issue)):
            entry = {**_object({"value": _items(item)}), "description": meaning[kind], "x-aggregate": task.aggregate}
            aggregate, short = domain.split(".")
            found[kind].setdefault(aggregate, {})[short] = entry
    return found


def facts_schema(catalog: Catalog) -> Schema:
    """One schema for every fact a rule can read."""
    builder = _Builder()
    types: dict[str, Schema] = _task_facts(builder, catalog)
    meta = {
        "type": "object",
        "description": "Which rules produced the value; `as_of` names the goal that stopped them.",
    }
    for name, fact in catalog.facts.items():
        kind, domain = split_name(name)
        value = builder.model(fact.model, fact.description)
        if kind == "input":
            envelope = {
                "value": value,
                "version": _text("Times the value changed.", "integer"),
                "sequence": {"description": "Order number of the source, if it sends one."},
                "source": {"type": "object", "description": "Event that brought the value."},
            }
        elif kind == "timer":
            timer = _object(
                {
                    "seconds": _text("Length of the timer.", "integer"),
                    "start_key": _text("The timer restarts when this changes."),
                    "started_at": _text("Start time in epoch seconds.", "integer"),
                    "fired_at": _text("Time it fired, absent before.", "integer"),
                    "source": {"type": "object", "description": "`as_of`: the goal that stopped the timer."},
                }
            )
            envelope = {"value": _items(timer)}
        else:
            envelope = {"value": _items(value) if fact.keyed else value, "source": meta}
        entry = {**_object(envelope), "description": fact.description, "x-aggregate": fact.aggregate}
        aggregate, short = domain.split(".")
        types.setdefault(kind, {}).setdefault(aggregate, {})[short] = entry
    for name, goal in catalog.goals.items():
        given: Schema = {}
        if goal.model is not None:
            builder.model(goal.model, goal.description)
            given = builder.defs[goal.model.__name__]["properties"]
        value = _object(
            {
                **given,
                "priority": _text("Lowest wins when several goals hold at once.", "integer"),
                "overrode": {"type": "array", "items": {"type": "string"}, "description": "Goals this one beat."},
            },
            "The goal and its aspects, present once reached.",
        )
        entry = _object({"value": value, "source": meta})
        entry |= {"description": goal.description, "x-aggregate": goal.aggregate}
        aggregate, short = split_name(name)[1].split(".")
        types.setdefault("goal", {}).setdefault(aggregate, {})[short] = entry
    facts = _object(
        {
            kind: _object(
                {a: _object(names, f"Facts of type {kind} of {a}.") for a, names in sorted(aggregates.items())},
                f"Facts of type {kind}.",
            )
            for kind, aggregates in sorted(types.items())
        }
    )
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "Facts read by rules as input.facts",
        **_object({"facts": {**facts, "description": "Facts by type and name."}}),
        "$defs": dict(sorted(builder.defs.items())),
    }


def schema_text(catalog: Catalog) -> str:
    """The schema as the text `opa check` reads."""
    return json.dumps(facts_schema(catalog), indent=1) + "\n"
