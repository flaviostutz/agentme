import pytest

from regosaga import Aggregate, Catalog, EvaluationError, FactType, Ruleset, TaskContract
from support import CATALOG, RULES, RULESET, order, record, reply, with_input


def new_order(amount: int = 10_000, status: str = "open"):
    return with_input({}, "order.details", order(amount, status))


def test_new_order_result_matches_confirmed_example_acceptance():
    result = RULESET.eval(new_order(), now=1000)

    cleared = result.facts["derived"]["approval"]["payment_clearance"]
    assert cleared == {"o1": {"amount_minor": 10_000}}
    assert result.sources["derived.approval.payment_clearance"] == {"rules": ["approval.clear_small_order"]}
    assert result.facts["timer"]["order"]["payment_deadline"]["o1"]["started_at"] == 1000
    assert result.facts["task"]["payment"]["charge"] == {
        "o1": {"params": {"amount_minor": 10_000}, "rule": "payment.charge_cleared_order"}
    }
    assert "system" not in result.facts
    assert result.added == [
        "derived.approval.payment_clearance[o1]",
        "task.payment.charge[o1]",
        "timer.order.payment_deadline[o1]",
    ]
    assert (result.updated, result.removed, result.rounds) == ([], [], 2)


def test_amount_change_result_matches_confirmed_example_acceptance():
    charging = record(RULESET.eval(new_order(), now=1000).facts, "payment.charge")
    charging = RULESET.eval(charging, now=1001).facts
    charging = record(charging, "payment.charge")

    changed = RULESET.eval(with_input(charging, "order.details", order(90_000)), now=1100)

    assert changed.added == ["task.approval.review[o1]"]
    assert changed.removed == ["derived.approval.payment_clearance[o1]", "task.payment.charge[o1]"]
    # the record of the charge is still there, so its result is too: retiring it is the runtime's part
    assert changed.facts["derived"]["payment"]["result"]["o1"] == {"status": "pending"}

    retired = {**changed.facts, "task": {}}
    settled = RULESET.eval(retired, now=1100)
    assert settled.removed == ["derived.payment.result[o1]"]

    again = RULESET.eval({**settled.facts, "task": {}}, now=1100)
    assert again.removed == []
    assert "derived.payment.result" not in str(again.facts["derived"])


def test_same_facts_and_now_give_the_same_result():
    assert RULESET.eval(new_order(), now=5) == RULESET.eval(new_order(), now=5)


def test_timer_keeps_started_at_and_fires_at_the_deadline_when_earlier_facts_are_passed():
    first = RULESET.eval(new_order(), now=1000).facts
    before = RULESET.eval({**first, "task": {}}, now=4599).facts
    assert "fired_at" not in before["timer"]["order"]["payment_deadline"]["o1"]

    due = RULESET.eval({**before, "task": {}}, now=4600)

    timer = due.facts["timer"]["order"]["payment_deadline"]["o1"]
    assert (timer["started_at"], timer["fired_at"]) == (1000, 4600)
    assert due.updated == ["timer.order.payment_deadline[o1]"]


def test_timer_starts_again_without_earlier_facts():
    result = RULESET.eval(new_order(), now=4600)
    assert result.facts["timer"]["order"]["payment_deadline"]["o1"]["started_at"] == 4600


def test_goal_keeps_the_tasks_the_rules_still_want():
    result = RULESET.eval(new_order(status="cancelled"), now=1)
    assert result.added == ["goal.order.cancelled"]


def test_an_answer_leads_to_further_conclusions():
    large = new_order(90_000)
    approved = reply(large, "approval.review", {"decision": "approved", "approver": "boss"})

    result = RULESET.eval(approved, now=1)

    assert "task.payment.charge[o1]" in result.added


@pytest.mark.parametrize(
    ("facts", "now", "max_rounds", "expected"),
    [
        (new_order(), -1, 20, "now must be"),
        (new_order(), 1.5, 20, "now must be"),
        (new_order(), True, 20, "now must be"),
        (new_order(), 0, 0, "max_rounds must be"),
        ({"inputs": {}}, 0, 20, "unknown fact types"),
        (with_input({}, "order.details", {**order(), "amount_minor": 1.5}), 0, 20, "input.order.details"),
        (with_input({}, "order.unknown", order()), 0, 20, "undeclared input fact"),
        (reply(new_order(), "payment.nothing", {}), 0, 20, "reply of an undeclared task"),
        (reply(new_order(), "payment.charge", {"payment_id": 7}), 0, 20, "payment_id"),
        (reply(new_order(), "approval.review", {}), 0, 20, "approver"),
    ],
)
def test_what_does_not_fit_the_catalog_is_rejected(facts, now, max_rounds, expected):
    with pytest.raises(EvaluationError, match=expected):
        RULESET.eval(facts, now=now, max_rounds=max_rounds)


def test_errors_never_quote_fact_values():
    with pytest.raises(EvaluationError) as error:
        RULESET.eval(with_input({}, "order.details", {**order(), "status": "secret-value"}), now=0)
    assert "secret-value" not in str(error.value)


HEADER = "package rules.app.topic\n\nimport rego.v1\n\n"


def emit(name: str, value: str, condition: str = "true", rule: str = "app.write_it") -> str:
    return f'emit contains {{"name": "{name}", "rule": "{rule}", "value": {value}}} if {condition}\n'


def small(tmp_path, body: str) -> Ruleset:
    (tmp_path / "topic.rego").write_text(HEADER + body)
    catalog = Catalog.from_aggregates(
        Aggregate(
            "app",
            facts=(FactType("derived.app.a"), FactType("derived.app.b"), FactType("timer.app.wait")),
            tasks=(TaskContract("task.app.send"),),
        )
    )
    return Ruleset(tmp_path, catalog, processes=1)


def test_rules_that_keep_changing_raise_after_max_rounds_naming_facts_not_values(tmp_path):
    flip = emit("derived.app.a", '"secret"', "not input.derived.app.a")
    with pytest.raises(EvaluationError, match=r"after 5 rounds; still changing: derived\.app\.a") as error:
        small(tmp_path, flip).eval({}, now=0, max_rounds=5)
    assert "secret" not in str(error.value)


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (emit("derived.app.a", "1") + emit("derived.app.a", "2"), "conflicting values for derived.app.a"),
        (emit("input.app.a", "1"), "may not produce input.app.a"),
        (
            (
                'task contains {"name": "task.app.send", "item": "x", "params": {"n": n}, "rule": "r"}'
                " if some n in [1, 2]\n"
            ),
            "conflicting params for task.app.send item x",
        ),
        ('task contains {"name": "task.app.other", "item": "x", "rule": "r"} if true\n', "undeclared task type"),
    ],
)
def test_conflicting_or_undeclared_outputs_raise(tmp_path, body, expected):
    with pytest.raises(EvaluationError, match=expected):
        small(tmp_path, body).eval({}, now=0)


def test_ruleset_needs_no_manifest_and_no_catalog_model_for_a_free_value(tmp_path):
    result = small(tmp_path, emit("derived.app.a", '{"k": [1]}')).eval({}, now=0)
    assert result.facts["derived"]["app"]["a"] == {"k": [1]}
    assert not (tmp_path / "manifest.json").exists()


def test_fixture_shop_uses_the_shop_catalog():
    assert Ruleset(RULES, CATALOG, processes=1).eval(new_order(), now=0).rounds == 2
