"""Rules engine port: any engine that turns facts into outputs and wanted tasks."""

import time
from contextvars import ContextVar
from typing import Any, NamedTuple, Protocol

# when the running pass must have its rules evaluated, as `time.monotonic()`; None without a limit
DEADLINE: ContextVar[float | None] = ContextVar("pass_deadline", default=None)


def time_left() -> float | None:
    """Seconds the running pass still has to evaluate rules; None without a limit."""
    deadline = DEADLINE.get()
    return None if deadline is None else deadline - time.monotonic()


class EvaluationError(Exception):
    """The rules could not be evaluated; the pass must be discarded."""


class EngineBusyError(Exception):
    """The engine had no capacity in the time of the pass: nothing is known about the rules, try the pass again."""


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
