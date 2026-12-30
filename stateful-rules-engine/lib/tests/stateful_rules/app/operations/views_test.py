from stateful_rules.app.operations import views
from support import CATALOG, ENGINE, Case, order


def allowed(case: Case) -> dict[str, str]:
    return {a["action"]: a["why"] for a in views.actions(case.state, CATALOG) if not a["allowed"]}


def test_waiting_and_allowed_actions_follow_the_state():
    case = Case()
    case.input(order())
    why = [w.get("why") for w in views.waiting(case.state, CATALOG, tuple(ENGINE.inputs))]
    assert "the outcome is being asked for" in why or "a request is to be sent" in why
    assert allowed(case)["resume"] == "the session is not paused"
    case.run({"id": "p", "kind": "pause", "actor": "ana"})
    assert allowed(case)["pause"] == "the session is paused"
    assert views.waiting(case.state, CATALOG)[0]["paused_by"] == "ana"


def test_retry_with_nothing_scheduled_is_refused():
    case = Case()
    case.input(order(status="cancelled"))
    assert allowed(case)["retry"] == "nothing is scheduled"


def test_impact_sums_whole_number_parameters():
    cases = [Case(session=f"ord-{n}") for n in range(3)]
    for case in cases:
        case.input(order(500))
    found = views.sum_params([case.state for case in cases])
    assert found["task.payment.charge"] == {"tasks": 3, "applied": 0, "params": {"amount_minor": 1500}}
