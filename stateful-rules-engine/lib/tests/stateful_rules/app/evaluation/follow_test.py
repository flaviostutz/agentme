"""The forecast of `preview --follow`: what a session would do under rules until it rests."""

from dataclasses import replace

from order_payment.models import MODELS as CATALOG

from stateful_rules.app.evaluation.follow import follow, outlook
from stateful_rules.app.facts.catalog import Catalog
from support import ENGINE, Case, order


def test_forecast_of_a_waiting_order_shows_both_ways_and_changes_nothing():
    case = Case()
    case.input(order(90_000))
    before = str(case.state)
    agreed = follow(case.processor, case.state, 10, accept=True)
    assert agreed["actions"] == {"request task.payment": 1}
    assert (agreed["goal"], agreed["completed"], agreed["problems"]) == (None, False, [])
    refused = follow(case.processor, case.state, 10, accept=False, hours=0.5)  # before the payment deadline
    assert refused["actions"] == {}
    assert refused["waiting"]
    assert str(case.state) == before


def test_forecast_follows_a_cancel_to_the_end():
    case = Case()
    case.input(order())
    case.paid()
    case.input(order(status="cancelled"))
    found = follow(case.processor, case.state, 10, accept=True)
    assert (found["completed"], found["problems"]) == (True, [])
    assert outlook([found]) == {"completed": 1, "need_operator": 0, "no_sample_reply": []}


def test_forecast_without_a_sample_reply_says_so():
    tasks = [replace(t, sample_reply=None) for t in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()))
    case = Case(catalog=catalog, engine=ENGINE)
    case.input(order(90_000))
    found = follow(case.processor, case.state, 10, accept=True, hours=1)
    assert found["no_sample_reply"] == ["task.approval"]
