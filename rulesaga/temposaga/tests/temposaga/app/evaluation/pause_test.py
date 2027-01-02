from support import Case, order

DEADLINE = "timer.order.payment_deadline"


def operator(case: Case, kind: str, at: int):
    return case.run(case.event(kind=kind, actor="ana"), at=at)


def test_paused_session_does_not_fire_timers_and_resumes_with_the_time_left():
    case = Case()
    case.input(order(), at=1000)
    operator(case, "pause", at=2000)

    case.input(order(), at=90_000)

    assert case.state["timers"][DEADLINE]["o1"]["fired_at"] is None
    assert case.state["goal"] is None

    operator(case, "resume", at=100_000)

    timer = case.state["timers"][DEADLINE]["o1"]
    assert timer["fired_at"] is None
    assert timer["started_at"] + timer["seconds"] - 100_000 == 1000 + 3600 - 2000
