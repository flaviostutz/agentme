import json
import shutil

import pytest
from order_payment.models import MODELS

from regosaga import Evaluation, OpaReference, RegoEngine, check_scenarios, load_errors, write_manifest
from support import RULES, SCENARIOS
from temposaga.adapters.cli.__main__ import main
from temposaga.app.graph.lint import replay

CATALOG_ARG = ["--catalog", "order_payment.models:MODELS"]


@pytest.fixture
def app(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    tests = tmp_path / "tests"
    shutil.copytree(SCENARIOS, tests)
    return rules, tests


def scenarios(app):
    return main(["scenarios", *CATALOG_ARG, "--rules", str(app[0]), "--tests", str(app[1])])


def test_a_rule_no_scenario_fires_is_reported(app, capsys):
    (app[1] / "order" / "unapproved_order_expired.json").unlink()
    assert scenarios(app) == 1
    assert "order.expire_unapproved_order: fires in no scenario" in capsys.readouterr().err


def test_what_only_fails_when_a_rule_is_reached_is_reported(app, capsys):
    cancelled = app[0] / "order" / "rules" / "outcomes.rego"
    old = 'order.status == "cancelled"'
    reached = f"{old}\n\tto_number(order.status) > 0"
    cancelled.write_text(cancelled.read_text().replace(old, reached))
    assert load_errors(app[0]) == []
    assert scenarios(app) == 1
    assert "rules failed" in capsys.readouterr().err


def test_a_file_the_engine_cannot_load_is_named(app):
    collection = app[0] / "payment" / "rules" / "collection.rego"
    clearance = "clearance := input.derived.approval.payment_clearance[id]"
    text = collection.read_text()
    assert clearance in text
    broken = f'{clearance}\n\tsemver.is_valid("1.0.0")'
    collection.write_text(text.replace(clearance, broken))
    found = load_errors(app[0])
    assert len(found) == 1
    assert found[0] == "payment/rules/collection.rego: regorus does not have the built-in semver.is_valid"


def test_a_difference_between_the_engines_is_seen(tmp_path):
    (tmp_path / "a.rego").write_text(
        "package rules.a\nimport rego.v1\nok(l) if { every v in l { v > 0 } }\n"
        'emit contains {"name": "derived.app.x", "rule": "a.b", "item": i} if { ok(input.app.x[i]) }\n'
    )
    write_manifest(tmp_path, {"catalog": "", "depends_on": {}})
    engine = RegoEngine(tmp_path, processes=1, verify=False, engine="regopy")  # it answers `every` wrongly here
    reference = OpaReference(tmp_path, engine.packages)
    facts = {"app": {"x": {"good": [1, 2], "bad": [1, -1], "none": []}}}
    assert len(reference.evaluate(facts).emits) == 2
    assert engine.evaluate(facts).emits == []  # why `every` is forbidden


def test_each_input_is_compared_once_and_differences_name_every_scenario(app):
    write_manifest(app[0], {"catalog": "", "depends_on": {}})
    asked: list[str] = []

    class Silent:
        """A second engine that never produces anything."""

        def evaluate(self, facts):
            asked.append(json.dumps(facts, sort_keys=True))
            return Evaluation([], [])

    scenario = json.loads((app[1] / "order" / "paid_and_delivered.json").read_text())
    found = check_scenarios(
        MODELS,
        (lambda folder: RegoEngine(folder, processes=1, verify=False), lambda _: Silent()),
        str(app[0]),
        {"first": scenario, "second": scenario},
        {},
        replay,
    )
    assert len(asked) == len(set(asked))
    names = [error.split(":")[0] for error in found]
    assert names == sorted(names)
    assert set(names) == {"first", "second"}
