"""The metrics of a session: every one of the engine and the counters of rules, with exact values."""

import json
import logging
import shutil
from pathlib import Path
from typing import Any

import pytest

from support import DATA, RULES, Case, order
from temposaga.adapters.cli.__main__ import main
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.app.evaluation.ledger import blank
from temposaga.app.evaluation.metrics import derive
from temposaga.app.evaluation.processor import new_state
from temposaga.app.evaluation.rules import _rule_metrics
from temposaga.app.evaluation.simulate import simulate
from temposaga.app.facts.metrics import ENGINE_METRICS, MAX_RULE_SERIES, METRIC_TASK, histogram_buckets

BUILD = ["build", "--catalog", "order_payment.models:MODELS"]
LINKS = ["--connectors", "order_payment.shared.adapters.cli.main:connectors"]
AMOUNT = "orders_amount_minor_total"
HEAD = """# METADATA
# description: Counts things about orders for tests.
package rules.order.extra

import rego.v1
"""


def metric_rule(name: str, params: str, body: str = "true", item: str = '"o"', head: str = "") -> str:
    return f"""
# METADATA
# title: order.{name}
# description: Counts orders when their case ends.
# custom:
#   relevance: >-
#     Used by dashboards.
#   risk: >-
#     none
#   policies: >-
#     none
task contains {{"name": "{METRIC_TASK}", "item": {item}, "params": {params}, "rule": "order.{name}"}} if {{
{head}\t{body}
}}
"""


def params(
    name: str = '"extra_total"', value: str = "1", attributes: str = '{"contract": "gold"}', text: str = "Items sold."
) -> str:
    return f'{{"name": {name}, "description": "{text}", "value": {value}, "attributes": {attributes}}}'


def application(tmp_path: Path, *rules: str) -> tuple[Path, int]:
    """A copy of the example with more metric rules, built as a team would; its folder and what build said."""
    folder = tmp_path / "rules"
    shutil.copytree(RULES, folder)
    (folder / "order" / "rules" / "extra.rego").write_text(HEAD + "".join(rules))
    return folder, main([*BUILD, "--rules", str(folder), *LINKS])


def counting(tmp_path: Path, *rules: str) -> Case:
    folder, built = application(tmp_path, *rules)
    assert built == 0
    return Case(engine=RegoEngine(folder, data=DATA, processes=1))


def cancel(case: Case, amount: int = 1000) -> None:
    case.input(order(amount, "cancelled"))


def test_a_paid_order_is_counted_once_at_its_goal_and_not_before():
    case = Case()
    case.input(order(4000))
    assert case.counted(AMOUNT) == []
    case.paid()
    assert case.counted(AMOUNT) == []
    case.input({"order_id": "o1"}, "input.order.delivery")
    assert case.state["goal"] == "goal.order.completed"
    assert [r for r in case.metrics if r[0] == AMOUNT] == [
        [AMOUNT, 4000, {"postage": "paid"}, "Amount of orders that reached a goal, in minor units."]
    ]
    case.input(order(9000))
    assert case.counted(AMOUNT) == [4000]
    assert case.state["rule_metrics"] == []


def test_a_corrected_value_replaces_the_earlier_one():
    case = Case()
    case.input(order(4000))
    case.input(order(5000))
    cancel(case, 5000)
    assert case.counted(AMOUNT) == [5000]


def test_a_removed_fact_drops_its_item_and_a_flapping_rule_counts_once(tmp_path):
    big = "input.order.details.amount_minor > 50000"
    case = counting(tmp_path, metric_rule("count_big", params(), big))
    case.input(order(90_000))
    case.input(order(100))
    assert case.state["rule_metrics"] == [["orders_amount_minor_total", _amount_text(), 100, {"postage": "paid"}]]
    case.input(order(90_000))
    case.input(order(100))
    case.input(order(90_000))
    cancel(case, 90_000)
    assert case.counted("extra_total") == [1]


def test_a_removed_fact_leaves_nothing_of_its_item(tmp_path):
    case = counting(tmp_path, metric_rule("count_big", params(), "input.order.details.amount_minor > 50000"))
    case.input(order(90_000))
    cancel(case, 100)
    assert case.counted("extra_total") == []


def _amount_text() -> str:
    return "Amount of orders that reached a goal, in minor units."


def test_a_goal_after_a_reopen_counts_nothing_again():
    case = Case()
    case.input(order(4000))
    cancel(case, 4000)
    case.run(case.event(kind="reopen", actor="ann"))
    cancel(case, 7000)
    assert case.state["goal"] == "goal.order.cancelled"
    assert case.counted(AMOUNT) == [4000]
    assert case.counted("workflow_goal_total") == [1]
    assert case.state["rule_metrics"] == []


def test_all_items_of_a_series_are_summed(tmp_path):
    many = metric_rule("count_lines", params(), item='sprintf("i%d", [n])', head="\tsome n in numbers.range(1, 300)\n")
    case = counting(tmp_path, many)
    case.input(order())
    cancel(case)
    assert case.counted("extra_total", contract="gold") == [300]


def _signal(rule: str, item: str, value: Any, name: str = "a_total", **attributes: str) -> dict[str, Any]:
    given = {"name": name, "description": "d", "value": value, "attributes": attributes}
    return {"name": METRIC_TASK, "rule": rule, "item": item, "params": given}


def test_the_last_rule_id_wins_for_one_item_and_items_add_up():
    signals = (_signal("b", "i1", 5), _signal("a", "i1", 2), _signal("a", "i2", 3))
    assert _rule_metrics(signals, "s") == [["a_total", "d", 8, {}]]


def test_series_over_the_limit_are_left_out_with_a_warning(caplog):
    signals = tuple(_signal("r", "i", 1, name=f"m{n:03}_total") for n in range(MAX_RULE_SERIES + 1))
    with caplog.at_level(logging.WARNING):
        assert len(_rule_metrics(signals, "s")) == MAX_RULE_SERIES
    assert "1 rule metric" not in caplog.text
    assert "101 metric series over the limit" in caplog.text


def test_a_value_that_is_no_count_is_skipped_and_the_evaluation_succeeds(tmp_path, caplog):
    bad = metric_rule("count_id", params(value="input.order.details.order_id"))
    case = counting(tmp_path, bad)
    with caplog.at_level(logging.WARNING):
        case.input(order())
    cancel(case)
    assert not case.state["eval_failed"]
    assert case.counted("extra_total") == []
    assert case.counted(AMOUNT) == [1000]
    assert "1 rule metric(s) skipped" in caplog.text


@pytest.mark.parametrize("value", [-1, 1.5, True, None, "3", 2**60])
def test_only_whole_numbers_that_are_not_negative_are_counted(value):
    assert _rule_metrics((_signal("r", "i", value),), "s") == []


@pytest.mark.parametrize(
    ("given", "problem"),
    [
        (params(attributes='{"contract": input.order.details.order_id}'), "must be a literal text"),
        (params(attributes='{"contract": concat(":", ["a", input.order.details.order_id])}'), "literal text"),
        (params(attributes="input.order.details"), "attributes must be an object"),
        (params(attributes='{input.order.details.order_id: "x"}'), "attribute keys must be literal"),
        (params(attributes='{"app": "x"}'), 'attribute "app" is added by the engine'),
        (params(name="input.order.details.order_id"), "name must be lower case"),
        (params(name='"task_total"'), '"task_total" is an engine metric name'),
        (params(name='"temporal_x_total"'), "belong to the Temporal SDK"),
        (params(value="-1"), "not negative"),
        ('{"name": "x_total", "description": "d"}', "value is required"),
        ('{"name": "x_total", "value": 1}', "description must be a literal text"),
        ('{"name": "x_total", "description": "d", "value": 1, "unit": "s"}', "unknown params"),
    ],
)
def test_lint_refuses_a_metric_it_cannot_bound(tmp_path, capsys, given, problem):
    _, built = application(tmp_path, metric_rule("bad", given))
    assert built == 1
    assert problem in capsys.readouterr().err


def test_lint_refuses_two_descriptions_of_one_name(tmp_path, capsys):
    rules = (metric_rule("one", params()), metric_rule("two", params(text="Sold items.")))
    _, built = application(tmp_path, *rules)
    assert built == 1
    assert '"extra_total" has two descriptions' in capsys.readouterr().err


def test_simulate_says_what_the_rules_counted():
    events = [{"kind": "input", "name": "input.order.details", "value": order(4000, "cancelled")}]
    found = simulate(Case().processor, events)
    assert found["rule_metrics"] == {"orders_amount_minor_total{postage=paid}": 4000}


def test_start_goal_and_goal_duration():
    case = Case()
    case.input(order(), at=100)
    case.input(order(), at=200)
    assert case.counted("workflow_start_total") == [1]
    assert case.counted("workflow_goal_total") == []
    case.input(order(status="cancelled"), at=460)
    assert case.counted("workflow_goal_total", goal="goal.order.cancelled") == [1]
    assert case.counted("workflow_goal_duration", goal="goal.order.cancelled") == [360]


def test_a_session_that_only_holds_late_events_counts_no_start():
    case = Case()
    case.state = {**new_state("ord-1"), "sealed": True}
    case.run(case.event(kind="outcome", op="reply", instance="x", status="completed"))
    assert case.counted("workflow_start_total") == []
    assert "started_at" not in case.state


def test_a_state_of_an_earlier_version_is_still_processed():
    case = Case()
    case.input(order())
    for key in ("rule_metrics", "started_at"):
        del case.state[key]
    case.input(order(status="cancelled"))
    assert case.state["goal"] == "goal.order.cancelled"
    assert case.counted("workflow_goal_total") == []


def test_figures_of_the_rules_and_the_state():
    case = Case()
    result = case.processor.process(
        case.state, [case.event(kind="input", name="input.order.details", value=order())], 1
    )
    found = {r[0]: r[1] for r in result["metrics"]}
    assert found["ruleset_facts_size"] == len(case.catalog.facts)
    assert found["ruleset_rules_size"] == getattr(case.processor.engine, "rule_count", None) == 16
    assert found["workflow_state_size"] == len(json.dumps(result["state"]))
    assert found["rule_eval_duration"] >= 0
    assert found["rule_eval_rounds_total"] >= 2


def test_facts_are_measured_by_type_and_change():
    case = Case()
    case.input(order())
    assert case.counted("rule_facts_active_size", type="input") == [1]
    assert case.counted("rule_facts_active_size", type="task") == [1]
    assert case.counted("rule_facts_active_size", type="reply") == [0]
    assert case.counted("rule_facts_changes_size", type="input", op="inserted") == [1]
    case.input(order(2000))
    assert case.counted("rule_facts_active_size", type="input") == [1, 1]
    assert case.counted("rule_facts_changes_size", type="input", op="updated") == [0, 1]
    assert case.counted("rule_facts_changes_size", type="input", op="inserted") == [1, 0]
    case.paid()
    cancel(case, 2000)
    for kind in ("input", "reply", "task", "lifecycle", "issue", "derived", "goal", "alarm", "timer"):
        active = case.counted("rule_facts_active_size", type=kind)
        inserted = case.counted("rule_facts_changes_size", type=kind, op="inserted")
        removed = case.counted("rule_facts_changes_size", type=kind, op="removed")
        before = [0, *active[:-1]]
        assert active == [a + i - r for a, i, r in zip(before, inserted, removed, strict=True)], kind


def _signals(case: Case) -> list[dict[str, str]]:
    return [r[2] for r in case.metrics if r[0] == "signals_received_total"]


def test_events_are_counted_once_with_words_of_the_engine_and_catalog():
    case = Case()
    first = case.event(kind="input", name="input.order.details", value=order())
    case.run(first, first)
    case.run(first, case.event(kind="check"))
    case.paid()
    case.run(case.event(kind="input", name="input.order.card_4111", value={}))
    case.run(case.event(kind="pause", actor="ann"))
    assert _signals(case) == [
        {"kind": "input", "name": "input.order.details", "status": "none", "channel": "none"},
        {"kind": "reply", "name": "reply.payment.charge", "status": "completed", "channel": "webhook"},
        {"kind": "input", "name": "unknown", "status": "none", "channel": "none"},
        {"kind": "operator", "name": "pause", "status": "none", "channel": "none"},
    ]


def test_task_transitions_and_the_time_to_done():
    case = Case()
    case.input(order(), at=10)
    case.paid(at=70)
    case.input(order(status="cancelled"), at=80)
    case.outcome("compensate", "completed", at=90, external_id="r1")
    charge = {"task_type": "task.payment.charge"}
    assert [r[2]["outcome"] for r in case.metrics if r[0] == "task_total"] == ["created", "done", "compensated"]
    assert case.counted("task_duration", **charge) == [60]


def test_a_task_dropped_before_it_happened_counts_as_cancelled():
    case = Case()
    case.input(order())
    case.input(order(status="cancelled"))
    case.outcome("cancel", "no_effect")
    assert [r[2]["outcome"] for r in case.metrics if r[0] == "task_total"] == ["created", "cancelled"]


def test_a_task_replaced_before_it_was_sent_counts_as_cancelled():
    case = Case()
    case.input(order())
    case.run(case.event(kind="pause", actor="ann"))
    case.input(order(2000))
    case.input(order(3000))
    outcomes = [r[2]["outcome"] for r in case.metrics if r[0] == "task_total"]
    assert outcomes.count("created") == 3
    assert outcomes.count("cancelled") == 3 - len(case.state["instances"])


def test_approval_time_and_operator_settlement():
    case = Case()
    base = {"id": "i", "type": "task.payment.charge", "item": "o1", "retired": False, "created_at": 5}
    waiting = {**new_state("s"), "instances": {"i": {**blank(), **base}}}
    approved = json.loads(json.dumps(waiting))
    approved["instances"]["i"]["evidence"] = [
        {"kind": "approved", "at": 45, "event": "e"},
        {"kind": "submitted", "at": 45, "event": "e"},
    ]
    found = derive(case.catalog, waiting, approved, [], 45)
    assert [r[1] for r in found if r[0] == "task_approval_duration"] == [40]
    settled = json.loads(json.dumps(approved))
    settled["instances"]["i"]["retired"] = True
    settled["instances"]["i"]["evidence"].append({"kind": "settled", "at": 45, "event": "e"})
    found = derive(case.catalog, approved, settled, [], 50)
    assert [r[2]["outcome"] for r in found if r[0] == "task_total"] == ["settled"]


def test_an_issue_is_counted_when_it_is_raised_and_not_while_it_stays():
    case = Case()
    case.input({"order_id": "o1"})
    case.input(order())
    assert [r[2] for r in case.metrics if r[0] == "issue_raised_total"] == [{"kind": "invalid_input"}]


def test_a_timer_that_fired_is_counted_once():
    case = Case()
    case.input(order(), at=1)
    case.run(at=3602)
    case.run(at=3700)
    assert case.counted("timer_fired_total", name="timer.order.payment_deadline") == [1]


def test_a_fault_while_measuring_does_not_fail_the_pass(monkeypatch, caplog):
    def broken(*_args: Any) -> None:
        raise KeyError

    monkeypatch.setattr("temposaga.app.evaluation.metrics.derive", broken)
    case = Case()
    case.input(order())
    assert case.commands
    assert "no metrics for ord-1: KeyError" in caplog.text


def test_every_engine_metric_has_a_short_description_and_fitting_buckets():
    assert len(ENGINE_METRICS) == 25
    for name, metric in ENGINE_METRICS.items():
        assert 0 < len(metric.description.split()) < 20, name
        assert bool(metric.buckets) == (metric.kind == "histogram"), name
        assert list(metric.buckets) == sorted(set(metric.buckets)), name
    assert 20 in histogram_buckets()["rule_eval_rounds_total"]


def test_the_time_a_provider_takes_is_measured_by_request_and_channel():
    case = Case()
    case.input(order(), at=10)
    case.outcome("submit", "pending", at=12, external_id="p1")
    case.paid(at=70)
    case.paid(at=75)
    case.input(order(status="cancelled"), at=80)
    case.outcome("poll_undo", "completed", at=95, external_id="r1")
    found = [(r[1], r[2]["op"], r[2]["channel"]) for r in case.metrics if r[0] == "task_reply_duration"]
    assert found == [(60, "submit", "webhook"), (15, "compensate", "poll_undo")]
