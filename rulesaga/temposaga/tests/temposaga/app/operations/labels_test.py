import json

import pytest

from regosaga import InvalidFactError
from support import CATALOG, ENGINE, Case, order
from temposaga.app.operations.labels import MAX_BYTES, TRUNCATED, check_label, check_tag, fit, labels


def test_labels_say_what_a_session_waits_for_and_who_it_belongs_to():
    case = Case()
    case.input({**order(), "order_id": "o1"})
    found = labels(case.state, CATALOG, case.now, inputs=ENGINE.inputs)
    assert found[0] == "status:running"
    assert {
        "tag.order_id:o1",
        "waiting:task.payment.charge",
        "waiting:input.order.delivery",
    } <= set(found)
    late = labels(case.state, CATALOG, case.now + 10_000_000)
    assert late[0] == "status:overdue"


def test_any_issue_is_labelled_once_and_rule_tags_come_last_without_repeats():
    case = Case()
    case.input({**order(), "order_id": "o1"})
    assert "status:issue" not in labels(case.state, CATALOG, case.now, inputs=ENGINE.inputs)
    case.input({"order_id": "o1"})
    state = {**case.state, "rule_tags": ["order:large", "tag.order_id:o1"]}
    found = labels(state, CATALOG, case.now, inputs=ENGINE.inputs)
    assert {"status:issue", "issue:ingest"} <= set(found)
    assert found[-1] == "order:large"
    assert found.count("tag.order_id:o1") == 1


def test_labels_stay_within_what_the_server_accepts_and_keep_the_important_ones():
    found = fit(["status:held", *[f"tag.k{n}:{'v' * 60}" for n in range(60)]])
    assert len(json.dumps(found)) <= MAX_BYTES
    assert found[:2] == [TRUNCATED, "status:held"]


@pytest.mark.parametrize("value", ['a"b', "a b", "a'b", "a\\b", "", "v" * 65, 3])
def test_quote_in_a_tag_or_label_is_refused(value):
    with pytest.raises(InvalidFactError):
        check_tag("customer_id", value)


def test_tag_keys_and_labels_are_restricted():
    with pytest.raises(InvalidFactError):
        check_tag("Customer", "x")
    with pytest.raises(InvalidFactError):
        check_label('status:paused" OR 1=1')
    assert check_label("tag.customer_id:c-42") == "tag.customer_id:c-42"
