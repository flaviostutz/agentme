"""Tags that rules give a session with `task.system.tag`, from lint to the search labels."""

import shutil
from pathlib import Path

import pytest

from support import DATA, RULES, Case, order
from temposaga.adapters.cli.__main__ import main
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.app.operations.labels import labels

BUILD = ["build", "--catalog", "order_payment.models:MODELS"]
LINKS = ["--connectors", "order_payment.shared.adapters.cli.main:connectors"]
HEAD = """# METADATA
# description: Tags orders so that operators can find them.
package rules.order.tagging

import rego.v1
"""


def tag_rule(name: str, params: str, when: str = 'input.order.details.status == "open"', item: str = "t") -> str:
    return f"""
# METADATA
# title: order.{name}
# description: Tags an order so that operators can find it.
# custom:
#   relevance: >-
#     Operators look for these orders during incidents.
#   risk: >-
#     none
#   policies: >-
#     none
task contains {{"name": "task.system.tag", "item": "{item}", "params": {params}, "rule": "order.{name}"}} if {{
\t{when}
}}
"""


def application(tmp_path: Path, *rules: str) -> tuple[Path, int]:
    """A copy of the example with tag rules, built as a team would; returns its folder and what build said."""
    folder = tmp_path / "rules"
    shutil.copytree(RULES, folder)
    (folder / "order" / "rules" / "tagging.rego").write_text(HEAD + "".join(rules))
    return folder, main([*BUILD, "--rules", str(folder), *LINKS])


def tagged(folder: Path) -> Case:
    return Case(engine=RegoEngine(folder, data=DATA, processes=1))


def test_a_tag_is_there_while_a_rule_wants_it(tmp_path):
    folder, built = application(
        tmp_path,
        tag_rule("tag_large", '{"tag": "order:large"}', "input.order.details.amount_minor > 50000", "large"),
        tag_rule("tag_customer", '{"tag": concat(":", ["customer", lower(input.order.details.order_id)])}'),
    )
    assert built == 0
    case = tagged(folder)

    case.input({**order(90_000), "order_id": "Special"})
    assert case.state["rule_tags"] == ["customer:special", "order:large"]
    assert {"customer:special", "order:large"} <= set(labels(case.state, case.catalog, case.now))
    assert "system" not in str(case.state["instances"])  # nothing is run for a tag

    case.input({**order(100), "order_id": "Special"})
    assert case.state["rule_tags"] == ["customer:special"]


def test_a_tag_wanted_when_the_goal_is_reached_stays(tmp_path):
    folder, built = application(
        tmp_path, tag_rule("tag_gone", '{"tag": "order:cancelled"}', 'input.order.details.status == "cancelled"')
    )
    assert built == 0
    case = tagged(folder)

    case.input(order(status="cancelled"))

    assert case.state["sealed"]
    assert case.state["rule_tags"] == ["order:cancelled"]


def test_rules_with_one_item_keep_both_tags_and_one_tag_twice_is_one_label(tmp_path):
    folder, built = application(
        tmp_path,
        tag_rule("tag_new", '{"tag": "customer:new"}'),
        tag_rule("tag_special", '{"tag": "customer:special"}'),
        tag_rule("tag_again", '{"tag": "customer:new"}', item="other"),
    )
    assert built == 0
    case = tagged(folder)

    case.input(order())

    assert case.state["rule_tags"] == ["customer:new", "customer:special"]
    assert "rule_eval_failed" not in str(case.state["issues"])


def test_a_bad_value_from_a_fact_is_skipped_and_the_evaluation_succeeds(tmp_path, caplog):
    folder, built = application(
        tmp_path, tag_rule("tag_customer", '{"tag": concat(":", ["customer", input.order.details.order_id])}')
    )
    assert built == 0
    case = tagged(folder)

    case.input({**order(), "order_id": "Big_Spender"})

    assert case.state["rule_tags"] == []
    assert "rule_eval_failed" not in str(case.state["issues"])
    assert "skipped" in caplog.text
    assert "Big_Spender" not in caplog.text  # a value may be personal


def test_tags_past_the_tenth_are_left_out(tmp_path):
    rules = [tag_rule(f"tag_{n:02}", f'{{"tag": "batch:t{n:02}"}}', item=f"t{n}") for n in range(11)]
    folder, built = application(tmp_path, *rules)
    assert built == 0
    case = tagged(folder)

    case.input(order())

    assert case.state["rule_tags"] == [f"batch:t{n:02}" for n in range(10)]


@pytest.mark.parametrize(
    "params",
    [
        '{"tag": "Order:large"}',
        '{"tag": "order"}',
        '{"tag": "order:a:b"}',
        f'{{"tag": "order:{"x" * 45}"}}',
        '{"tag": input.order.details.order_id}',
        '{"tag": concat(":", [input.order.details.order_id, "large"])}',
        '{"tag": sprintf("order:%s", [input.order.details.order_id])}',
        '{"tag": concat("-", ["order", input.order.details.order_id])}',
        '{"name": "order:large"}',
    ],
)
def test_lint_refuses_a_tag_it_cannot_check(tmp_path, capsys, params):
    _, built = application(tmp_path, tag_rule("tag_bad", params))

    assert built == 1
    assert 'task.system.tag takes params {"tag": ...} only' in capsys.readouterr().err


def test_rules_cannot_read_the_tag_task(tmp_path, capsys):
    reads = tag_rule("tag_again", '{"tag": "order:seen"}', 'input.task.system.tag["t"]')

    _, built = application(tmp_path, tag_rule("tag_new", '{"tag": "customer:new"}'), reads)

    assert built == 1
    assert "task.system.tag" in capsys.readouterr().err
