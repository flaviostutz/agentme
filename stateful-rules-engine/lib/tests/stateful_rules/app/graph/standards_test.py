import shutil
from dataclasses import replace

import pytest
from order_payment.adapters.cli.main import connectors
from order_payment.models import MODELS as CATALOG
from pydantic import BaseModel, Field

from stateful_rules.adapters.rego.analyze import analyze, sources
from stateful_rules.app.facts.catalog import Aggregate, Catalog, FactType
from stateful_rules.app.graph.export import roots
from stateful_rules.app.graph.lint import lint
from stateful_rules.app.graph.model import Read, Rule
from stateful_rules.app.graph.standards import MAX_FILE_WORDS, check_standards
from support import RULES

OUTCOMES, DEADLINE = "order/rules/outcomes.rego", "order/rules/deadline.rego"
CLEARANCE, COLLECTION = "approval/rules/clearance.rego", "payment/rules/collection.rego"
CANCELLED = 'order.status == "cancelled"'


def broken(tmp_path, file, old, new, extra=""):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    path = rules / file
    text = path.read_text()
    assert old in text
    path.write_text(text.replace(old, new, 1) + extra)
    return "\n".join(check_standards(analyze(rules), sources(rules), CATALOG, rules, connectors()))


def test_example_meets_the_standards():
    assert check_standards(analyze(RULES), sources(RULES), CATALOG, RULES, connectors()) == []


@pytest.mark.parametrize(
    ("file", "old", "new", "expected"),
    [
        (OUTCOMES, CANCELLED, 'order.status == "canceled"', "is never 'canceled'"),
        (OUTCOMES, CANCELLED, 'order.amount_minor == "5"', "is integer, compared with a string"),
        (OUTCOMES, CANCELLED, 'order.stat == "x"', "no attribute input.order.value.stat"),
        (OUTCOMES, '].decision == "rejected"', '].decison == "rejected"', "items[id].decison"),
        (OUTCOMES, '].status == "pending"', '].status == "pendng"', "is never 'pendng'"),
        (
            OUTCOMES,
            "derived.payment_result.value.items[order.order_id].status",
            "reply.payment.value.items[order.order_id]",
            "reply.payment of aggregate payment is not published",
        ),
        (COLLECTION, '{"amount_minor": clearance.amount_minor},', '{"amount": 1},', "params.amount is not in"),
        (DEADLINE, '"seconds": 3600, ', "", "a timer value is seconds and start_key"),
        (OUTCOMES, "goal.order_cancelled", "task.payment", "writes task.payment of aggregate payment, from order"),
        (COLLECTION, "#   risk: >-", "#   rsk: >-", "payment.charge_cleared_order: no risk"),
        (
            COLLECTION,
            "#   policies: >-\n#     none",
            "#   policies: >-\n#     .xdrs/_local/nope.md",
            "policy not found",
        ),
        (COLLECTION, "#   when: >-\n#     ", "#   when: >-\n#     " + "word " * 20, "when has"),
        (COLLECTION, "# METADATA\n# description: >-", "# METADATA\n# title: >-", "no file overview"),
        (
            COLLECTION,
            "package rules.payment.collection",
            "package rules.order.collection",
            "must be <aggregate>/rules/<topic>.rego",
        ),
        (COLLECTION, '"payment.charge_cleared_order"', '"charge_it"', "rule id must be payment.<verb>_<object>"),
    ],
)
def test_breach_is_reported(tmp_path, file, old, new, expected):
    assert expected in broken(tmp_path, file, old, new)


def test_wrong_attribute_inside_a_function_is_reported(tmp_path):
    found = broken(tmp_path, OUTCOMES, CANCELLED, "bad(order)", '\nbad(o) if o.stat == "x"\n')
    assert "no attribute input.order.value.stat" in found


def test_long_file_is_reported(tmp_path):
    assert "split it" in broken(tmp_path, COLLECTION, "import rego.v1", "import rego.v1\n" + "# w\n" * MAX_FILE_WORDS)


def test_rules_in_shared_must_span_aggregates(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    (rules / "shared" / "rules").mkdir(parents=True)
    text = (rules / CLEARANCE).read_text().replace("rules.approval.clearance", "rules.shared.clearance")
    (rules / "shared" / "rules" / "clearance.rego").write_text(text)
    (rules / CLEARANCE).unlink()
    found = "\n".join(check_standards(analyze(rules), sources(rules), CATALOG, rules))
    assert "at least two aggregates; move them to approval" in found


def test_connector_outside_its_aggregate_folder_is_reported():
    wrong = {**connectors(), "task.payment": connectors()["task.approval"]}
    found = check_standards(analyze(RULES), sources(RULES), CATALOG, RULES, wrong)
    assert found[1:] == ["payment/adapters/connectors/stripe.py: orphan adapter, no task uses it"]
    assert found[:1] == [
        (
            "task.payment: its connector order_payment.approval.adapters.connectors.approval_desk "
            "is not in payment/adapters/connectors"
        )
    ]


def test_catalog_entries_need_an_owner_and_a_description():
    catalog = Catalog([*CATALOG.facts.values(), FactType("input.extra")], [*CATALOG.tasks.values()], [])
    catalog.glossary = CATALOG.glossary
    found = check_standards([], [], catalog, RULES)
    assert found[:2] == ["input.extra: no description", "input.extra: needs the aggregate that owns it"]


def test_names_and_attributes_need_glossary_terms_and_meaning():
    class Parcel(BaseModel):
        weight: int = Field(description="Weight of the parcel in grams.")

    order = Aggregate(
        "order",
        facts=(FactType("input.parcel", Parcel, description="A parcel as the carrier sees it on arrival."),),
        glossary={"parcel": "A box holding the goods of an order."},
    )
    found = check_standards([], [], Catalog.from_aggregates(order), RULES)
    assert found == [
        "attribute Parcel.weight: no business meaning",
        "attribute Parcel.weight: no customer meaning",
        "order: 'weight' is not defined in its glossary",
    ]


@pytest.mark.parametrize(
    ("file", "old", "new", "expected"),
    [
        (COLLECTION, '"params": {', '"param": {', "unknown output key 'param'"),
        (COLLECTION, '"item": id,\n', "", 'task.payment needs an "item"'),
        (
            DEADLINE,
            '"rule": "order.start_payment_deadline",',
            '"rule": "order.start_payment_deadline", "params": {},',
            'takes "value"',
        ),
        (COLLECTION, '"params": {"amount_minor": clearance.amount_minor},\n', "", "params must be an object"),
        (
            COLLECTION,
            "clearance.amount_minor}",
            "input.facts.derived.payment_clearance.value.items[id]}",
            "params.amount_minor is number and gets object",
        ),
        ("approval/rules/decisions.rego", '{"decision": "pending"}', '{"decision": "waiting"}', "is never 'waiting'"),
        (CLEARANCE, 'order.status == "open"\n', 'order.status == "open"\n\textra\n', "no rule uses it"),
    ],
)
def test_inconsistency_is_reported(tmp_path, file, old, new, expected):
    extra = "\nextra := 1\n\nunused := 2\n" if "extra" in new else ""
    assert expected in broken(tmp_path, file, old, new, extra)


@pytest.mark.parametrize("fact", ["input.order", "reply.payment", "task.payment", "lifecycle.payment", "issue.payment"])
def test_a_fact_rules_must_not_write_is_reported(fact):
    found = lint(
        [Rule("rules.order.outcomes", "emit", "emit", fact, "order.write_a_fact", [Read("input.order")])], CATALOG
    )
    assert f"rules.order.outcomes:order.write_a_fact: emit may not write {fact}" in found


def test_a_task_rule_may_only_write_tasks():
    found = lint(
        [Rule("rules.order.outcomes", "task", "task", "goal.order_cancelled", "order.cancel_as_task")], CATALOG
    )
    assert "rules.order.outcomes:order.cancel_as_task: task may not write goal.order_cancelled" in found


def test_missing_and_orphan_adapters_are_reported(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    (rules / "payment" / "adapters" / "connectors" / "paypal.py").write_text("")
    wrong = {"task.payment": connectors()["task.payment"], "task.ghost": connectors()["task.payment"]}
    found = check_standards(analyze(rules), sources(rules), CATALOG, rules, wrong)
    assert "task.approval: no connector" in found
    assert "task.ghost: connector of a task the models do not declare" in found
    assert "payment/adapters/connectors/paypal.py: orphan adapter, no task uses it" in found
    assert "approval/adapters/connectors/approval_desk.py: orphan adapter, no task uses it" in found


def test_connector_must_support_what_its_task_promises():
    class OnlyAsks:
        async def request(self, ctx): ...

    OnlyAsks.__module__ = "order_payment.payment.adapters.connectors.stripe"
    found = check_standards(
        analyze(RULES), sources(RULES), CATALOG, RULES, {**connectors(), "task.payment": OnlyAsks()}
    )
    assert found == [
        f"task.payment: its connector has no async {name}()" for name in ("status", "cancel", "compensate")
    ]


def test_rules_with_tasks_need_the_connectors_to_be_checked():
    found = check_standards(analyze(RULES), sources(RULES), CATALOG, RULES)
    assert found == ["pass --connectors so lint can check the adapter of each task"]


def test_unused_declarations_are_reported():
    facts = [*CATALOG.facts.values(), FactType("derived.forgotten", aggregate="order", published=True)]
    catalog = Catalog(facts, [*CATALOG.tasks.values()], [*CATALOG.goals.values()])
    catalog.glossary = CATALOG.glossary
    found = check_standards(analyze(RULES), sources(RULES), catalog, RULES, connectors())
    assert "derived.forgotten: orphan fact, no rule produces it" in found
    assert "derived.forgotten: published, but no other aggregate reads it" in found


def test_roots_diagram_links_aggregates_only_by_published_facts():
    found = roots(analyze(RULES), CATALOG)
    assert "approval[approval] -->|derived.payment_clearance| payment" in found
    assert "payment[payment] -->|derived.payment_result| order" in found
    assert "reply." not in found


def test_goal_priorities_must_be_declared_and_distinct():
    def check(cancelled):
        goals = [
            replace(g, priority=cancelled) if g.name == "goal.order_cancelled" else g for g in CATALOG.goals.values()
        ]
        changed = Catalog(list(CATALOG.facts.values()), list(CATALOG.tasks.values()), goals)
        changed.glossary = CATALOG.glossary
        return check_standards(analyze(RULES), sources(RULES), changed, RULES, connectors())

    assert check(None) == [
        "goal.order_cancelled: needs a priority; the lowest number wins when several goals hold at once"
    ]
    assert check(30) == ["goal.order_cancelled: has the priority 30 of goal.order_completed"]


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        ('{"free_postage": order.amount_minor >= free_postage_minor}', '{"postage": 1}', "value.postage is not in"),
        (
            '"rule": "order.cancel_on_request"}',
            '"value": {"fee": 1}, "rule": "order.cancel_on_request"}',
            "declare a model for the attributes of goal.order_cancelled",
        ),
    ],
)
def test_goal_aspects_are_checked_like_any_value(tmp_path, old, new, expected):
    assert expected in broken(tmp_path, OUTCOMES, old, new)
