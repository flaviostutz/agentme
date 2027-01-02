"""The `data` fact type: values loaded with the rules, read only, and checked when the ruleset is created."""

import json

import pytest
from pydantic import BaseModel

from regosaga import (
    Aggregate,
    Catalog,
    EvaluationError,
    FactType,
    Goal,
    InvalidFactError,
    OpaReference,
    Ruleset,
    TaskContract,
    analyze,
    attribute,
    load_data,
)
from regosaga.adapters.cli.__main__ import main
from regosaga.app.graph.lint import lint as graph_errors
from regosaga.app.graph.standards import check_standards


class Limits(BaseModel):
    limit_minor: int = attribute("Largest amount that is charged without asking any person.")


class Prices(BaseModel):
    by_sku: dict[str, int] = attribute("Price of each article in minor units, by its code.")


class Promotions(BaseModel):
    codes: list[str] = attribute("Codes that a customer may enter to pay somewhat less.")


class OrderData(BaseModel):
    approval_limits: Limits = attribute("Limits above which an order waits for a person.")
    prices: Prices = attribute("What each article costs when it is ordered today.")
    promotions: Promotions | None = attribute("Promotions that run now, absent when none does.", default=None)


class Order(BaseModel):
    order_id: str
    sku: str
    quantity: int


CATALOG = Catalog.from_aggregates(
    Aggregate(
        "order",
        data=OrderData,
        facts=(
            FactType("input.order.details", Order),
            FactType("derived.order.total", keyed=True),
            FactType("derived.order.large", keyed=True),
            FactType("derived.order.full_price", keyed=True),
            FactType("timer.order.deadline"),
        ),
    )
)
RULES = """package rules.order.totals

import rego.v1

order := input.order.details

total := data.order.prices.by_sku[order.sku] * order.quantity

emit contains {"name": "derived.order.total", "item": order.order_id, "value": total, "rule": "order.sum_total"}

emit contains {"name": "derived.order.large", "item": order.order_id, "value": true,
	"rule": "order.flag_large",
} if {
	total > data.order.approval_limits.limit_minor
}

emit contains {"name": "derived.order.full_price", "item": order.order_id, "value": true,
	"rule": "order.flag_full",
} if {
	not data.order.promotions
}

emit contains {"name": "timer.order.deadline", "value": {"seconds": 60, "start_key": order.order_id},
	"rule": "order.start_clock",
}
"""
DATA = {"order": {"approval_limits": {"limit_minor": 50_000}, "prices": {"by_sku": {"lamp": 30_000}}}}


def order(quantity: int = 2, **more):
    return {"order": {"details": {"order_id": "o1", "sku": "lamp", "quantity": quantity, **more}}}


def app(tmp_path, rules: str = RULES, data=DATA):
    folder = tmp_path / "app" / "order"
    (folder / "rules").mkdir(parents=True)
    (folder / "data").mkdir()
    (folder / "rules" / "totals.rego").write_text(rules)
    for name, value in data["order"].items():
        (folder / "data" / f"{name}.json").write_text(json.dumps(value))
    return tmp_path / "app"


@pytest.fixture
def rules(tmp_path):
    return app(tmp_path)


def test_order_uses_the_limit_from_data_and_the_result_matches_confirmed_example_acceptance(rules):
    result = Ruleset(rules, CATALOG, processes=1, data=load_data(rules)).eval(order(), now=7)

    assert result.facts["derived"]["order"]["large"] == {"o1": True}
    assert result.sources["derived.order.large"] == {"rules": ["order.flag_large"]}
    assert result.facts["timer"]["order"]["deadline"]["session"]["started_at"] == 7


def test_eval_result_does_not_contain_data_security(rules):
    result = Ruleset(rules, CATALOG, processes=1, data=DATA).eval(order(), now=0)
    assert "data" not in result.facts
    assert "approval_limits" not in json.dumps(result._asdict())


def test_data_in_the_facts_is_refused(rules):
    with pytest.raises(EvaluationError, match="given when the Ruleset is created"):
        Ruleset(rules, CATALOG, processes=1, data=DATA).eval({**order(), "data": DATA}, now=0)


def test_load_data_plus_an_override_replaces_one_fact_whole(rules):
    data = load_data(rules, {"order": {"prices": {"by_sku": {"desk": 1}}}})
    assert data == {"order": {"approval_limits": {"limit_minor": 50_000}, "prices": {"by_sku": {"desk": 1}}}}


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        ({}, "approval_limits"),
        ({"order": {"prices": DATA["order"]["prices"]}}, "approval_limits"),
        ({"order": {**DATA["order"], "approval_limits": {"limit_minor": 50_000, "limt": 1}}}, "limt"),
        ({"order": {**DATA["order"], "approval_limits": {"limit_minor": "50000"}}}, "limit_minor"),
        ({"order": {**DATA["order"], "approval_limits": {"limit_minor": 1.5}}}, "float"),
        ({"order": {**DATA["order"], "prise": {}}}, "prise"),
        ({"order": {**DATA["order"], "promotions": None}}, "instead of null"),
        ({**DATA, "shop": {}}, "without a data model"),
    ],
)
def test_missing_unknown_or_wrongly_typed_data_is_refused_at_creation_adversarial(rules, data, expected):
    with pytest.raises(InvalidFactError, match=expected):
        Ruleset(rules, CATALOG, processes=1, data=data)


def test_negated_read_of_absent_optional_data_fires(rules):
    without = Ruleset(rules, CATALOG, processes=1, data=DATA).eval(order(), now=0)
    assert without.facts["derived"]["order"]["full_price"] == {"o1": True}

    promoted = {"order": {**DATA["order"], "promotions": {"codes": ["X"]}}}
    assert (
        "full_price"
        not in Ruleset(rules, CATALOG, processes=1, data=promoted).eval(order(), 0).facts["derived"]["order"]
    )


def test_a_second_eval_does_not_see_facts_of_the_first(rules):
    ruleset = Ruleset(rules, CATALOG, processes=1, data=DATA)
    assert ruleset.eval(order(), now=0).added
    assert ruleset.eval({}, now=0).facts["derived"] == {}


def test_a_failed_evaluation_reports_its_reason_and_the_next_one_works(tmp_path):
    rules = app(tmp_path, RULES.replace("* order.quantity", "/ order.quantity"))
    ruleset = Ruleset(rules, CATALOG, processes=1, data=DATA)
    with pytest.raises(EvaluationError, match="rule evaluation failed"):
        ruleset.eval(order(0), now=0)
    assert ruleset.eval(order(1), now=0).added


def test_timer_still_fires_with_now_and_no_clock_fact_exists_regression(rules):
    ruleset = Ruleset(rules, CATALOG, processes=1, data=DATA)
    first = ruleset.eval(order(), now=0).facts
    later = ruleset.eval(first, now=60).facts
    assert later["timer"]["order"]["deadline"]["session"]["fired_at"] == 60
    assert "system" not in later


def test_input_with_an_extra_field_is_refused_and_a_reply_with_one_is_accepted(rules):
    class Receipt(BaseModel):
        payment_id: str

    catalog = Catalog.from_aggregates(
        Aggregate(
            "order",
            data=OrderData,
            facts=CATALOG_FACTS,
            tasks=(TaskContract("task.order.pay", reply_model=Receipt),),
        )
    )
    ruleset = Ruleset(rules, catalog, processes=1, data=DATA)
    replied = {"reply": {"order": {"pay": {"o1": {"payment_id": "p", "new_field": 1}}}}}
    assert ruleset.eval({**order(), **replied}, now=0).added
    with pytest.raises(EvaluationError, match="colour"):
        ruleset.eval(order(colour="red"), now=0)


CATALOG_FACTS = tuple(f for name, f in CATALOG.facts.items() if not name.startswith("data."))


def test_rules_and_data_give_the_same_results_on_opa_integration(rules):
    ruleset = Ruleset(rules, CATALOG, processes=1, data=DATA)
    facts = order()
    ours = ruleset.engine.evaluate(facts)
    theirs = OpaReference(rules, ruleset.engine.packages, DATA).evaluate(facts)
    assert [sorted(map(json.dumps, part)) for part in ours] == [sorted(map(json.dumps, part)) for part in theirs]


def check(tmp_path, rules: str, catalog=CATALOG) -> str:
    found = analyze(app(tmp_path, rules))
    return "\n".join(graph_errors(found, catalog) + check_standards(found, [], catalog, tmp_path))


HEADER = "package rules.order.totals\n\nimport rego.v1\n\n"


def emits(condition: str, name: str = "derived.order.large") -> str:
    return HEADER + f'emit contains {{"name": "{name}", "item": "o", "value": true, "rule": "r"}} if {condition}\n'


@pytest.mark.parametrize(
    ("rules", "expected"),
    [
        (emits("input.order.details", "data.order.prices"), "read only; rules may not write data.order.prices"),
        (emits("input.order.details", "input.order.details"), "read only; rules may not write input.order.details"),
        (emits("input.facts.input.order.details.value"), "input.facts is gone"),
        (emits("input.system.now > 0"), "there is no clock in rules"),
        (emits("data.order.prices.by_sku[input.order.details.skew]"), "no attribute order.details.skew"),
        (emits("data.order.prices.by_name"), "no attribute data.order.prices.by_name"),
        (HEADER + "import data.order.prices\n\n" + emits("prices").removeprefix(HEADER), "import data.order.prices"),
        (emits("{\n\tx := input\n\tx\n}"), "literal paths"),
        (emits("data.order[input.order.details.sku]"), "literal paths"),
        (emits("data.order.prices"), "orphan fact, no rule reads it"),
    ],
)
def test_rules_that_misuse_data_or_old_paths_fail_lint(tmp_path, rules, expected):
    assert expected in check(tmp_path, rules)


def test_reading_unpublished_data_of_another_aggregate_fails_lint_security(tmp_path):
    rules = app(tmp_path, RULES)
    other = rules / "billing" / "rules"
    other.mkdir(parents=True)
    (other / "topic.rego").write_text(
        emits("data.order.prices.by_sku.lamp > 0").replace("rules.order.totals", "rules.billing.topic")
    )
    found = "\n".join(check_standards(analyze(rules), [], CATALOG, rules))
    assert "data.order.prices of aggregate order is not published" in found


def test_a_key_fact_cannot_be_data(tmp_path):
    catalog = Catalog.from_aggregates(
        Aggregate(
            "order",
            data=OrderData,
            tasks=(TaskContract("task.order.pay", key_facts=("data.order.prices",)),),
            goals=(Goal("goal.order.done", priority=1),),
        )
    )
    assert "data cannot be a key fact" in check(tmp_path, emits("true", "goal.order.done"), catalog)


def test_a_data_fact_needs_a_model_and_an_optional_one_defaults_to_none():
    class Free(BaseModel):
        limit: int = attribute("Largest amount that is charged without asking any person.")

    class Defaulted(BaseModel):
        limits: Limits = attribute("Limits above which an order waits for a person.", default=Limits(limit_minor=1))

    for model, expected in ((Free, "needs a model"), (Defaulted, "only default is None")):
        with pytest.raises(InvalidFactError, match=expected):
            Catalog.from_aggregates(Aggregate("order", data=model))


@pytest.mark.parametrize("name", ["data", "input", "system", "rules", "lib", "derived", "facts"])
def test_an_aggregate_with_a_reserved_name_is_refused(name):
    with pytest.raises(InvalidFactError, match="reserved"):
        Catalog.from_aggregates(Aggregate(name, facts=(FactType(f"input.{name}.x"),)))


def test_command_line_takes_data_over_the_files(rules, tmp_path, monkeypatch, capsys):
    (tmp_path / "given.py").write_text(
        "from app_catalog import CATALOG as MODELS\nDATA = {'order': {'approval_limits': {'limit_minor': 1}}}\n"
    )
    (tmp_path / "app_catalog.py").write_text(
        "from regosaga.app.facts.catalog import Aggregate, Catalog, FactType\n"
        "import data_test\nCATALOG = data_test.CATALOG\n"
    )
    monkeypatch.chdir(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.setitem(__import__("sys").modules, "data_test", __import__(__name__, fromlist=["CATALOG"]))
    facts = tmp_path / "facts.json"
    facts.write_text(json.dumps(order(1)))
    args = ["--catalog", "given:MODELS", "--rules", str(rules), "--facts", str(facts), "--now", "0"]

    assert main(["eval", *args]) == 0
    assert json.loads(capsys.readouterr().out)["facts"]["derived"]["order"].get("large") is None
    assert main(["eval", *args, "--data", "given:DATA"]) == 0
    assert json.loads(capsys.readouterr().out)["facts"]["derived"]["order"]["large"] == {"o1": True}
    (rules / "order" / "data" / "prices.json").write_text('{"by_sku": 1}')
    assert main(["eval", *args]) == 1
    assert "by_sku" in capsys.readouterr().err
