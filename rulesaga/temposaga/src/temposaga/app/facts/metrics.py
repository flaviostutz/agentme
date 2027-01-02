"""The metrics of a session application: those the engine records and those rules add.

A record is `[name, value, labels]`, and `[name, value, labels, description]` for a metric of a rule. `app`,
`build_id` and `instance` are added where the record is emitted.
"""

import re
from collections.abc import Mapping
from typing import Any, NamedTuple

Record = list[Any]

# rules want this task to add to a counter when the session reaches its first goal: nothing runs
METRIC_TASK = "task.system.metric_add_counter"
MAX_RULE_SERIES = 100  # name and attributes, per session; items of one series are summed
MAX_ATTRIBUTES = 5
MAX_NAME_CHARS = 50  # of names, attribute keys and attribute values
MAX_DESCRIPTION_CHARS = 200
_MAX_VALUE = 2**53  # exact in every backend
_NAME = re.compile(r"[a-z][a-z0-9_]*")
RESERVED_LABELS = ("app", "build_id", "instance")

COUNTER, HISTOGRAM, GAUGE = "counter", "histogram", "gauge"
# histogram buckets by unit: the defaults of the SDK are made for latencies in milliseconds
_COUNTS = (0, 1, 2, 3, 5, 10, 15, 19, 20, 50, 100, 250, 500, 1000, 5000, 10_000)
_MILLISECONDS = (1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000, 60_000)
_SECONDS = (1, 10, 60, 300, 900, 3600, 14_400, 86_400, 259_200, 604_800, 1_209_600, 2_592_000)
_BYTES = (1000, 10_000, 50_000, 100_000, 250_000, 500_000, 750_000, 1_000_000, 1_200_000, 2_000_000)


class Metric(NamedTuple):
    """How one metric of the engine is recorded."""

    kind: str
    description: str
    unit: str = ""
    buckets: tuple[int, ...] = ()


ENGINE_METRICS: dict[str, Metric] = {
    "workflow_start_total": Metric(COUNTER, "Sessions started for the first time."),
    "workflow_goal_total": Metric(COUNTER, "Sessions that reached their first goal."),
    "workflow_completed_total": Metric(COUNTER, "Sessions completed with nothing left open."),
    "workflow_goal_duration": Metric(HISTOGRAM, "Time from session start to its first goal.", "s", _SECONDS),
    "workflow_state_size": Metric(HISTOGRAM, "Size of the session state after a pass.", "By", _BYTES),
    "rule_eval_duration": Metric(
        HISTOGRAM, "Time to evaluate rules and reconcile tasks until convergence.", "ms", _MILLISECONDS
    ),
    "rule_eval_rounds_total": Metric(HISTOGRAM, "Rule rounds needed to converge in a pass.", "", _COUNTS),
    "ruleset_facts_size": Metric(GAUGE, "Fact types declared in the catalog."),
    "ruleset_rules_size": Metric(GAUGE, "Rules that write an output."),
    "rule_facts_active_size": Metric(HISTOGRAM, "Facts active after a pass.", "", _COUNTS),
    "rule_facts_changes_size": Metric(HISTOGRAM, "Facts changed compared with the previous pass.", "", _COUNTS),
    "ruleset_load_duration": Metric(HISTOGRAM, "Time a worker takes to load rules or data.", "ms", _MILLISECONDS),
    "signals_received_total": Metric(COUNTER, "Events recorded by sessions."),
    "task_total": Metric(COUNTER, "Task transitions: created, done, cancelled, compensated, settled."),
    "task_duration": Metric(HISTOGRAM, "Time from task creation to done.", "s", _SECONDS),
    "task_approval_duration": Metric(
        HISTOGRAM, "Time a task waited for approval before its first send.", "s", _SECONDS
    ),
    "issue_raised_total": Metric(COUNTER, "Issues newly raised on sessions."),
    "timer_fired_total": Metric(COUNTER, "Timers that fired."),
    "task_call_total": Metric(COUNTER, "Connector call attempts by answer status."),
    "task_call_duration": Metric(HISTOGRAM, "Time the connector method took to answer.", "ms", _MILLISECONDS),
    "task_call_error_total": Metric(COUNTER, "Connector calls that raised an exception."),
    "task_call_retry_total": Metric(COUNTER, "Connector calls that were a second or later attempt."),
    "task_call_wait_duration": Metric(
        HISTOGRAM, "Time a call waited for a worker before starting.", "ms", _MILLISECONDS
    ),
    "task_call_skipped_total": Metric(COUNTER, "Calls answered without reaching the provider."),
    "task_reply_duration": Metric(HISTOGRAM, "Time from first send to the provider's final answer.", "s", _SECONDS),
}


def histogram_buckets() -> dict[str, list[int]]:
    """Bucket boundaries by metric name, for the telemetry of a worker."""
    return {name: list(metric.buckets) for name, metric in ENGINE_METRICS.items() if metric.buckets}


class RuleMetric(NamedTuple):
    """What one `task.system.metric_add_counter` asks for."""

    name: str
    description: str
    value: int
    attributes: tuple[tuple[str, str], ...]


def _name_problem(name: Any) -> str:
    if not isinstance(name, str) or len(name) > MAX_NAME_CHARS or not _NAME.fullmatch(name):
        return f"name must be lower case a-z 0-9 _, starting with a letter, at most {MAX_NAME_CHARS} characters"
    if name in ENGINE_METRICS:
        return f'"{name}" is an engine metric name'
    return '"temporal_" names belong to the Temporal SDK' if name.startswith("temporal_") else ""


def _attribute_problem(key: Any, value: Any) -> str:
    if not isinstance(key, str) or len(key) > MAX_NAME_CHARS or not _NAME.fullmatch(key):
        return "attribute keys must be literal lower case a-z 0-9 _, starting with a letter"
    if key in RESERVED_LABELS:
        return f'attribute "{key}" is added by the engine'
    if not isinstance(value, str) or not 0 < len(value) <= MAX_NAME_CHARS:
        return f'attribute "{key}" must be a literal text of at most {MAX_NAME_CHARS} characters, not a fact or concat'
    return ""


def _is_count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= _MAX_VALUE


def rule_metric(params: Any) -> RuleMetric | None:
    """The metric of the params a rule gave; None when they cannot be used."""
    if not isinstance(params, Mapping) or set(params) - {"name", "description", "value", "attributes"}:
        return None
    name, description, value = params.get("name"), params.get("description"), params.get("value")
    attributes = params.get("attributes", {})
    good = (
        not _name_problem(name)
        and isinstance(description, str)
        and 0 < len(description) <= MAX_DESCRIPTION_CHARS
        and _is_count(value)
        and isinstance(attributes, Mapping)
        and len(attributes) <= MAX_ATTRIBUTES
        and not any(_attribute_problem(key, text) for key, text in attributes.items())
    )
    if not good:
        return None
    return RuleMetric(str(name), str(description), int(value), tuple(sorted(attributes.items())))


def _literal(source: Any) -> Any:
    """The text a rule writes itself; None when it comes from elsewhere."""
    return source[1] if source and source[0] == "string" else None


def lint_metric(params: Mapping[str, Any]) -> list[str]:
    """Everything but `value` must be written by the rule itself, so that the series stay few.

    `params` says where each value comes from, as the analysis of the rules tells it.
    """
    problems = []
    if unknown := sorted(set(params) - {"name", "description", "value", "attributes"}):
        problems.append(f"unknown params {unknown}: name, description, value and attributes")
    if problem := _name_problem(_literal(params.get("name"))):
        problems.append(problem)
    description = _literal(params.get("description"))
    if not description or len(description) > MAX_DESCRIPTION_CHARS:
        problems.append(f"description must be a literal text of at most {MAX_DESCRIPTION_CHARS} characters")
    if "value" not in params:
        problems.append("value is required: a whole number that is not negative")
    elif (source := params["value"]) and source[0] not in ("path", "number"):
        problems.append("value must be a whole number")
    elif source and source[0] == "number" and not _is_count(source[1]):
        problems.append("value must be a whole number that is not negative")
    if "attributes" in params:
        source = params["attributes"]
        if not source or source[0] != "object":
            problems.append("attributes must be an object written by the rule, with literal texts")
        else:
            if len(source[1]) > MAX_ATTRIBUTES:
                problems.append(f"at most {MAX_ATTRIBUTES} attributes")
            found = (_attribute_problem(key, _literal(value)) for key, value in sorted(source[1].items()))
            problems += [problem for problem in found if problem]
    return [f"{METRIC_TASK}: {problem}" for problem in problems]


def series_label(name: str, attributes: Mapping[str, str]) -> str:
    """One series as text, such as `items_total{contract=gold}`."""
    inside = ",".join(f"{key}={value}" for key, value in sorted(attributes.items()))
    return f"{name}{{{inside}}}" if inside else name
