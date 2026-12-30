"""Rules engine port: any engine that turns facts into outputs and wanted tasks."""

from typing import Any, NamedTuple, Protocol


class EvaluationError(Exception):
    """The rules could not be evaluated; the pass must be discarded."""


class Evaluation(NamedTuple):
    """Rule outputs: `emits` are facts, `tasks` are the external work needed now."""

    emits: list[dict[str, Any]]
    tasks: list[dict[str, Any]]


class RulesEngine(Protocol):
    """A loaded ruleset."""

    depends_on: dict[str, list[str]]  # task type -> task types that are undone only after it

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate all rules against the facts."""
        ...
