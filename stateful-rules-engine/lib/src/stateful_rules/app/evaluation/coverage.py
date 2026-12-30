"""What the business scenarios show: rules that never fire, and engines that disagree."""

import json
from collections.abc import Callable, Mapping
from typing import Any, Protocol

from stateful_rules.app.evaluation.ports import Evaluation, RulesEngine
from stateful_rules.app.evaluation.processor import Processor
from stateful_rules.app.evaluation.simulate import simulate
from stateful_rules.app.facts.catalog import Catalog

Load = Callable[[str], RulesEngine]


class Evaluator(Protocol):
    """Anything that evaluates rules; a reference needs no version."""

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        """Evaluate every rules package."""
        ...


def _outputs(evaluation: Evaluation) -> set[str]:
    return {json.dumps(output, sort_keys=True) for output in [*evaluation.emits, *evaluation.tasks]}


class _Recording:
    """A rules engine that notes what fired and where a second engine says otherwise."""

    def __init__(self, engine: RulesEngine, reference: Evaluator, fired: set[str], differences: set[str]) -> None:
        self.engine, self.reference = engine, reference
        self.fired, self.differences = fired, differences
        self.depends_on = engine.depends_on

    def evaluate(self, facts: dict[str, Any]) -> Evaluation:
        result = self.engine.evaluate(facts)
        self.fired.update(output["rule"] for output in [*result.emits, *result.tasks])
        try:
            expected = self.reference.evaluate(facts)
        except Exception as error:  # noqa: BLE001 - reported as a finding
            self.differences.add(f"opa fails where regopy does not: {error}")
            return result
        for output in _outputs(result) ^ _outputs(expected):
            engine = "regopy" if output in _outputs(result) else "opa"
            self.differences.add(f"{json.loads(output)['rule']}: only {engine} produces {output}")
        return result


def check_scenarios(
    catalog: Catalog,
    engines: tuple[Load, Callable[[str], Evaluator]],
    rules_dir: str,
    scenarios: dict[str, dict[str, Any]],
    rule_ids: Mapping[str, str],
) -> list[str]:
    """Scenarios that break the rules or show the engines apart, or else the rules that never fire.

    engines: loaders of a ruleset folder, the run-time engine first and the reference second.
    """
    run, reference = engines
    fired: set[str] = set()
    errors: list[str] = []

    def load(folder: str) -> RulesEngine:
        return _Recording(run(folder), reference(folder), fired, differences)

    for name, scenario in scenarios.items():
        differences: set[str] = set()
        try:
            result = simulate(Processor(catalog, load(rules_dir)), scenario["events"])
        except Exception as error:  # noqa: BLE001 - a broken scenario is one more finding
            errors.append(f"{name}: cannot run: {error}")
            continue
        errors += [f"{name}: {difference}" for difference in sorted(differences)]
        errors += [
            f"{name}: step {number}: rules failed: {step['failed']}"
            for number, step in enumerate(result["steps"], 1)
            if "failed" in step
        ]
    unfired = sorted(set(rule_ids) - fired)
    return errors or [f"{rule_ids[rule_id]}: fires in no scenario; add one that needs it" for rule_id in unfired]
