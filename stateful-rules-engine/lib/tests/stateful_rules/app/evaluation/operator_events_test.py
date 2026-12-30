from stateful_rules.app.evaluation.control import undo_problem
from support import CATALOG, Case, order


def operator(case: Case, kind: str, **given):
    return case.run(case.event(kind=kind, actor="ana", **given))


def test_paused_session_records_events_and_sends_nothing():
    case = Case()
    operator(case, "pause")
    assert case.input(order()) == []
    assert case.state["facts"]["input.order.details"]
    assert not case.state["completed"]
    assert operator(case, "resume") == [("request", "payment")]


def test_stopped_request_is_held_without_being_recorded_as_sent():
    case = Case()
    result = case.processor.process(case.state,
                                    [case.event(kind="input", name="input.order.details", value=order())], 1,
                                    stops={"task.payment.charge:request": 7})  # fmt: skip
    state = result["state"]
    assert result["commands"] == []
    assert [b["op"] for b in state["blocked"].values()] == ["request"]
    (instance,) = state["instances"].values()
    assert (instance["attempts"], instance["evidence"]) == (0, [])
    released = {"id": "r", "kind": "release_stop", "stop": "task.payment.charge:request", "epoch": 7}
    after = case.processor.process(state, [released], 2, stops={"task.payment.charge:request": 7})
    assert [c["op"] for c in after["commands"]] == ["request"]
    again = case.processor.process(state, [released], 2, stops={"task.payment.charge:request": 8})
    assert again["commands"] == [], "a later stop holds it again"


def test_claim_notes_and_tags():
    case = Case()
    case.input(order())
    operator(case, "claim")
    operator(case, "note", text="x" * 1000)
    operator(case, "tag", tags={"incident": "i-1"})
    assert case.state["claim"]["actor"] == "ana"
    assert len(case.state["notes"][0]["text"]) == 300
    assert case.state["tags"] == {"incident": "i-1"}
    operator(case, "untag", tags=["incident"])
    operator(case, "release")
    assert (case.state["tags"], case.state["claim"]) == ({}, None)


def test_tag_that_cannot_be_taken_is_reported_and_the_input_is_kept():
    case = Case()
    case.run(
        case.event(kind="input", name="input.order.details", value=order(), tags={"order_id": "x", "bad key": "y"})
    )
    assert case.state["facts"]["input.order.details"]
    assert case.state["tags"] == {}
    (problem,) = case.state["issues"]["issue.engine.ingest"].values()
    assert problem[0]["kind"] == "tag_rejected"
    assert CATALOG.tags == {"order_id": "input.order.details.order_id"}


def completed() -> Case:
    case = Case()
    case.input(order())
    case.paid()
    case.input({"order_id": "o1"}, name="input.order.delivery")
    case.run(at=1_000)
    assert case.state["completed"]
    return case


def test_undo_after_completion_compensates_one_task_and_keeps_the_goal():
    case = completed()
    task = case.instance()
    assert operator(case, "undo", instance=task) == [("compensate", "payment")]
    assert not case.state["completed"]
    assert operator(case, "undo", instance=task) == [], "asking twice sends nothing more"
    case.outcome("compensate", "applied", ref="u1")
    case.run(at=10_000)
    assert (case.state["completed"], case.state["goal"]) == (True, "goal.order.completed")
    assert not case.issues()


def test_undo_is_refused_before_a_goal_and_for_what_cannot_be_undone():
    case = Case()
    case.input(order())
    case.paid()
    assert "rules would ask for it again" in undo_problem(case.state, case.state["instances"][case.instance()], CATALOG)
    operator(case, "undo", instance=case.instance())
    assert [p[0]["kind"] for p in case.state["issues"]["issue.engine.ingest"].values()] == ["undo_rejected"]
