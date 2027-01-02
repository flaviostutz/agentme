"""Short texts that sessions are searched by. A pure function of the state.

The server refuses a search attribute over 2048 bytes and the workflow would retry forever, so labels
are bounded here: what operators act on comes first and business tags are cut first.
"""

import json
import re
from collections.abc import Collection
from typing import Any

from regosaga import INGEST_ISSUES, InvalidFactError, fact_of, split_name
from temposaga.app.evaluation.views import State, is_open, issues_of
from temposaga.app.facts.catalog import Catalog
from temposaga.app.saga.step import FAILED, HAPPENED, kinds

MAX_BYTES = 1900
MAX_TAGS = 10
TRUNCATED = "status:labels_truncated"
ANY_ISSUE = "status:issue"  # one search for every session that needs attention
_KEY = re.compile(r"[a-z][a-z0-9_]{0,31}")
_VALUE = re.compile(r"[A-Za-z0-9._:@/+\-]{1,64}")
# no quotes, spaces or backslashes: a label is put into a search query as it is
_LABEL = re.compile(r"[A-Za-z0-9._:@/+\-]{1,120}")


def check_tag(key: str, value: str) -> None:
    """Raise InvalidFactError for a tag that cannot be searched."""
    if not isinstance(key, str) or not _KEY.fullmatch(key):
        msg = "a tag key is lower case letters, digits and _, at most 32"
        raise InvalidFactError(msg)
    if not isinstance(value, str) or not _VALUE.fullmatch(value):
        msg = f"the value of tag {key} must be 1 to 64 letters, digits or . _ : @ / + -"
        raise InvalidFactError(msg)


def check_label(label: str) -> str:
    """A label that is safe to search for."""
    if not _LABEL.fullmatch(label):
        msg = "a label holds only letters, digits and . _ : @ / + -"
        raise InvalidFactError(msg)
    return label


def declared_tags(state: State, catalog: Catalog) -> dict[str, str]:
    """Tags that the catalog reads from facts; values that cannot be searched are left out."""
    found = {}
    for key, path in catalog.tags.items():
        parts = path.split(".")
        try:
            value: Any = state["facts"][fact_of(path)]["value"]
            for part in parts[3:]:
                value = value[part]
            check_tag(key, str(value))
        except (KeyError, TypeError, InvalidFactError):
            continue
        found[key] = str(value)
    return found


def tags_of(state: State, catalog: Catalog) -> dict[str, str]:
    """All tags of a session."""
    return {**state.get("tags", {}), **declared_tags(state, catalog)}


def overdue(state: State, catalog: Catalog, now: int) -> bool:
    """Tell whether a task or cleanup is older than its type allows."""
    for instance in state["instances"].values():
        task = catalog.tasks[instance["type"]]
        if instance["retired"]:
            if is_open(instance, catalog) and now - instance["retired_at"] > task.max_age:
                return True
        elif "completed" not in kinds(instance) and now - instance["created_at"] > task.max_age:
            return True
    return False


def waiting_tasks(state: State, catalog: Catalog) -> list[str]:
    """Task types a session waits for."""
    found = set()
    for instance in state["instances"].values():
        seen = kinds(instance)
        if instance["retired"]:
            if is_open(instance, catalog):
                found.add(instance["type"])
        elif "completed" not in seen and not seen & FAILED:
            found.add(instance["type"])
    return sorted(found)


def missing_inputs(state: State, inputs: Collection[str]) -> list[str]:
    """Inputs that rules read and the session does not have yet."""
    if state["sealed"]:
        return []
    return sorted(name for name in inputs if name not in state["facts"])


def problem_kinds(state: State, catalog: Catalog) -> tuple[list[str], list[str]]:
    """Kinds of problems, and the task types whose calls fail."""
    found, failing = set(), set()
    for name, items in issues_of(state, catalog).items():
        domain = split_name(name)[1]
        for item in items.values():
            kinds_found = {event.get("kind", "unknown") for event in item["events"]}
            found |= {"ingest"} if name == INGEST_ISSUES else kinds_found
            if kinds_found & {"call_failed", "outcome_unknown", "failed"}:
                failing.add(f"task.{domain}")
    return sorted(found), sorted(failing)


def _status(state: State, catalog: Catalog, now: int) -> list[str]:
    paused, held = bool(state.get("paused")), bool(state.get("blocked"))
    found = ["status:paused"] if paused else []
    found += ["status:held"] if held else []
    if state["completed"]:
        return [*found, "status:completed"]
    # a session that somebody holds on purpose is not late
    if not paused and not held and overdue(state, catalog, now):
        found.append("status:overdue")
    return found or ["status:running"]


def labels(
    state: State, catalog: Catalog, now: int, *, inputs: Collection[str] = (), build: str | None = None
) -> list[str]:
    """Labels of a session, most important first, within the size the server accepts."""
    problems, failing = problem_kinds(state, catalog)
    found = _status(state, catalog, now)
    found += [f"build:{build}"] if build else []
    found += [ANY_ISSUE] if problems else []
    found += [f"issue:{kind}" for kind in problems]
    found += sorted({f"held:{b['type']}:{b['op']}" for b in state.get("blocked", {}).values()})
    found += [f"failing:{name}" for name in failing]
    if claim := state.get("claim"):
        found.append(f"claimed:{claim['actor']}")
    found += [f"tag.{key}:{value}" for key, value in sorted(tags_of(state, catalog).items())]
    found += [f"waiting:{name}" for name in waiting_tasks(state, catalog)]
    found += [f"waiting:{name}" for name in missing_inputs(state, inputs)]
    found += state.get("rule_tags", [])  # last: cut first
    return fit(list(dict.fromkeys(label for label in found if _LABEL.fullmatch(label))))


def fit(found: list[str]) -> list[str]:
    """Leave out what does not fit, and say so."""
    if len(json.dumps(found)) <= MAX_BYTES:
        return found
    kept: list[str] = [TRUNCATED]
    for label in found:
        if len(json.dumps([*kept, label])) <= MAX_BYTES:
            kept.append(label)
    return kept


def happened(instance: dict[str, Any]) -> bool:
    """Tell whether the effect of a task exists."""
    return bool(kinds(instance) & HAPPENED)
