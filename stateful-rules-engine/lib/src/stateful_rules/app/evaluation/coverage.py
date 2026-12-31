"""What the business scenarios show: rules that never fire, and engines that disagree."""

import json
import os
import threading
from collections.abc import Callable, Mapping
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any, Protocol

from stateful_rules.app.evaluation.ports import Evaluation, RulesEngine
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.evaluation.simulate import simulate
from stateful_rules.app.facts.catalog import Catalog

Load = Callable[[str], RulesEngine]

# each worker drives an evaluation process: a few, so that none starves and runs into its time limit
_WORKERS = min(os.cpu_count() or 1, 8)


class Evaluator(Protocol):
    """Anything that evaluates rules; a reference needs no version."""

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate every rules package."""
        ...


def _outputs(evaluation: Evaluation) -> set[str]:
    return {json.dumps(output, sort_keys=True) for output in [*evaluation.emits, *evaluation.tasks]}


class _References:
    """What the second engine says, asked once per distinct input and beside the replay."""

    def __init__(self, pool: ThreadPoolExecutor) -> None:
        self.pool = pool
        self.asked: dict[str, Future[set[str]]] = {}
        self.lock = threading.Lock()

    def ask(self, reference: Evaluator, facts: dict[str, Any]) -> Future[set[str]]:
        key = json.dumps(facts, sort_keys=True)  # also a copy: the replay goes on while this waits
        with self.lock:
            if key not in self.asked:
                self.asked[key] = self.pool.submit(lambda: _outputs(reference.evaluate(json.loads(key))))
            return self.asked[key]


class _Recording:
    """A rules engine that notes what fired, to be compared with a second engine afterwards."""

    def __init__(self, engine: RulesEngine, reference: Evaluator, references: _References, fired: set[str]) -> None:
        self.engine, self.reference, self.references = engine, reference, references
        self.fired = fired
        self.depends_on = engine.depends_on
        self.asked: list[tuple[set[str], Future[set[str]]]] = []

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        result = self.engine.evaluate(facts)
        self.fired.update(output["rule"] for output in [*result.emits, *result.tasks])
        self.asked.append((_outputs(result), self.references.ask(self.reference, facts)))
        return result

    def differences(self) -> list[str]:
        """Where the second engine says otherwise."""
        found: set[str] = set()
        for produced, expected in self.asked:
            if error := expected.exception():
                found.add(f"opa fails where regopy does not: {error}")
                continue
            for output in produced ^ expected.result():
                engine = "regopy" if output in produced else "opa"
                found.add(f"{json.loads(output)['rule']}: only {engine} produces {output}")
        return sorted(found)


def check_scenarios(
    catalog: Catalog,
    engines: tuple[Load, Callable[[str], Evaluator]],
    rules_dir: str,
    scenarios: dict[str, dict[str, Any]],
    rule_ids: Mapping[str, str],
) -> list[str]:
    """Scenarios that break the rules or show the engines apart, or else the rules that never fire.

    engines: loaders of a ruleset folder, the run-time engine first and the reference second.
    Scenarios are independent and run in parallel; findings keep the order of the scenarios.
    """
    run, reference = engines
    fired: set[str] = set()

    with ThreadPoolExecutor(_WORKERS) as comparisons, ThreadPoolExecutor(_WORKERS) as replays:
        references = _References(comparisons)

        def check(item: tuple[str, dict[str, Any]]) -> list[str]:
            name, scenario = item
            try:
                recording = _Recording(run(rules_dir), reference(rules_dir), references, fired)
                result = simulate(Processor(catalog, recording), scenario["events"])
            except Exception as error:  # noqa: BLE001 - a broken scenario is one more finding
                return [f"{name}: cannot run: {error}"]
            failed = [
                f"{name}: step {number}: rules failed: {step['failed']}"
                for number, step in enumerate(result["steps"], 1)
                if "failed" in step
            ]
            return [f"{name}: {difference}" for difference in recording.differences()] + failed

        errors = [error for found in replays.map(check, scenarios.items()) for error in found]
    unfired = sorted(set(rule_ids) - fired)
    return errors or [f"{rule_ids[rule_id]}: fires in no scenario; add one that needs it" for rule_id in unfired]
