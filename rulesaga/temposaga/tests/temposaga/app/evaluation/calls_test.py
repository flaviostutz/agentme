import json
from typing import Any

from support import Case, key, order
from temposaga.app.evaluation.loop import SessionLoop


def started() -> tuple[Case, SessionLoop, dict[str, Any]]:
    """A case that just asked for its payment, with a loop that took that pass."""
    case = Case()
    opened = case.event(kind="input", name="input.order.details", value=order())
    result = case.processor.process(case.state, [opened], 1)
    case.state = result["state"]
    loop = SessionLoop({})
    (command,) = loop.absorb(result, 1)
    return case, loop, command


def accepted(case: Case, external_id: str | None = None) -> SessionLoop:
    """A loop whose session was told, by the request and by one status query, that the payment is pending."""
    case.input(order())
    case.outcome("submit", "pending")
    case.outcome("poll", "pending")
    if external_id:
        case.outcome("poll", "pending", external_id=external_id)
    loop = SessionLoop({})
    result = case.processor.process(case.state, [], case.now)
    loop.absorb(result, case.now)
    return loop


def test_the_pass_names_the_call_and_the_loop_fills_it_in():
    case, _, command = started()

    result = case.processor.process(Case().state, [case.event(kind="input", name="x", value={})], 1)
    assert result["commands"] == []
    assert command["key"] == command["instance"] == key("ord-1", "e1")
    assert command["params"] == {"amount_minor": 1000}
    assert (command["op"], command["item"], command["session_id"]) == ("submit", "o1", "ord-1")
    assert command["settings"]["attempts"] == 1
    assert command["seq"] == 1
    assert command["external_id"] is None


def test_polls_and_settings_survive_continue_as_new():
    loop = accepted(Case())

    renewed = SessionLoop(json.loads(json.dumps(loop.carried())))
    (query,) = renewed.start_polls(10_000)

    assert (query["op"], query["params"]) == ("poll", {"amount_minor": 1000})
    assert query["settings"]["attempts"] == 3


def test_action_preview_still_lists_params():
    case = Case()
    accepted(case)

    calls = case.processor.upcoming(case.state, case.now, events=[case.event(kind="retry", actor="ana")])

    assert [(c["op"], c["params"]) for c in calls] == [("poll", {"amount_minor": 1000})]


def test_status_answer_with_a_first_ref_is_recorded():
    loop = accepted(Case())
    (query,) = loop.start_polls(10_000)

    loop.finish(query, {"status": "pending", "external_id": "pay-1"}, 10_001)

    assert [event["external_id"] for event in loop.inbox] == ["pay-1"]


def test_status_answer_repeating_a_known_ref_is_unchanged():
    loop = accepted(Case(), external_id="pay-1")
    (query,) = loop.start_polls(10_000)

    loop.finish(query, {"status": "pending", "external_id": "pay-1"}, 10_001)

    assert loop.inbox == []
