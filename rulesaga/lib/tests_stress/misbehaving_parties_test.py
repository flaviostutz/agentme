"""Misbehaving parties: lost, late, wrong, contradicting and lying answers."""

import asyncio
from datetime import UTC, datetime
from typing import Any

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from rulesaga.adapters.temporal.activities import Activities
from rulesaga.adapters.temporal.runtime import SessionClosedError, SessionNotFoundError
from rulesaga.app.evaluation.processor import Processor
from rulesaga.app.evaluation.views import issues_of
from rulesaga.app.facts.catalog import TaskType
from rulesaga.app.facts.naming import INGEST_ISSUES, InvalidFactError
from rulesaga.app.saga.contract import ExecutionResult, Status
from scenarios import DAY, cancelled, delivered, delivered_at, ended, patient, reported, scenario
from support import CATALOG, ENGINE, SECRET, key, order, running
from world import World, held


@scenario
def test_lost_request_is_sent_again_once():
    world = delivered(World().plan("charge", "submit", "lost").order(0))
    assert world.ops("charge") == ["submit", "submit"]
    return world


@scenario
def test_request_lost_five_times_still_charges_once():
    return delivered(World().plan("charge", "submit", *["lost"] * 5).order(0))


@scenario
def test_timed_out_request_is_not_sent_again():
    world = delivered(World().plan("charge", "submit", "timeout").order(0))
    assert world.ops("charge") == ["submit"]
    return world


@scenario
def test_provider_down_for_a_day_recovers_without_an_operator():
    world = World().plan("charge", "submit", "timeout").plan("charge", "poll", *["lost"] * 100).order(0)
    world.run(3000)
    assert "issue.app.charge" in world.issues
    return delivered(world, at=9000)


@scenario
def test_one_failed_status_call_does_not_leave_an_issue():
    world = World().plan("charge", "submit", "pending").plan("charge", "poll", "ok", "lost").order(0).run(1000)
    assert world.issues == {}
    return delivered(world.pay(1500))


@scenario
def test_lost_cancel_is_repeated():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "lost").order(0)
    return cancelled(world, at=100)


@scenario
def test_refused_cancel_then_late_payment_is_refunded():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "refused").order(0)
    return cancelled(world.pay(9000), at=100)


@scenario
def test_accepted_cancel_is_followed_until_it_happened():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "pending").order(0)

    def stop():
        world.effects[world.instance("charge")["id"]]["state"] = "cancelled"

    return cancelled(world.at(9000, stop), at=100)


@scenario
def test_cancel_of_a_lost_request_settles_by_status():
    world = World().plan("charge", "submit", "lost").order(0)
    return cancelled(world, at=1)


@scenario
def test_lost_refund_is_sent_again():
    world = cancelled(World().plan("charge", "compensate", "lost").order(0))
    assert world.ops("charge") == ["submit", "compensate", "compensate"]
    return world


@scenario
def test_timed_out_refund_is_not_sent_again():
    world = cancelled(World().plan("charge", "compensate", "timeout").order(0))
    assert world.ops("charge") == ["submit", "compensate"]
    return world


@scenario
def test_slow_refund_is_closed_by_its_webhook():
    world = World().plan("charge", "compensate", "pending").order(0)
    return cancelled(world.webhook(20_000, "charge", "completed", undo=True))


@scenario
def test_unreadable_reply_is_refunded_on_cancel():
    world = World().order(0)
    world.data = {"wrong": 1}
    world.order(1000, "cancelled").run(DAY)
    assert world.standing("reserve") == world.standing("charge") == []
    return ended(world.operator(DAY, "resolve", "reserve").run(2 * DAY), "cancelled")


@scenario
def test_unreadable_reply_is_replaced_by_a_corrected_one():
    world = World().order(0)
    world.data = {"wrong": 1}
    world.run(5000)
    assert len(world.instance("reserve")["anomalies"]) == 1

    def corrected():
        world.data = "valid"

    world.at(5000, corrected).operator(9000, "resolve", "reserve")
    return delivered(world, at=9001)


@scenario
def test_unreadable_answer_to_a_cancel_is_refunded():
    world = World().plan("charge", "submit", "pending").order(0).run(50)
    world.data = {"wrong": 1}
    world.pay(90).order(100, "cancelled").run(DAY)
    assert world.standing("charge") == []
    return ended(world.operator(DAY, "resolve", "charge").run(2 * DAY), "cancelled")


@scenario
def test_repeated_webhooks_count_once():
    world = World().plan("charge", "submit", "pending").order(0)
    for n in range(5):
        world.webhook(10 + n, "charge", "completed")
    return delivered(world)


@scenario
def test_second_charge_needs_an_operator():
    world = (
        World().order(0).webhook(10, "charge", "completed", external_id="other").input(100, "delivery", {}).run(5000)
    )
    assert not world.state["completed"]
    return ended(world.operator(5000, "resolve", "charge").run(), "completed", charges=1, reserves=1)


@scenario
def test_refund_made_outside_is_reported():
    world = World().order(0).webhook(100, "charge", "completed", undo=True).run(1000)
    assert "issue.app.charge" in world.issues
    return world


@scenario
def test_payment_after_an_operator_settled_it_is_reported():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "refused").order(0)
    world.order(100, "cancelled").operator(110, "settle", "charge").webhook(120, "charge", "completed").run(1000)
    assert "issue.app.charge" in world.issues
    assert not world.state["completed"]
    return world


@scenario
def test_second_payment_after_delivery_is_reported():
    world = delivered(World().order(0))
    world.webhook(world.now + 1, "charge", "completed", external_id="other")
    assert held(world.late()) == [world.instance("charge")["id"]]
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_payment_bounces_after_success():
    world = World().order(0).fails(100, "charge", detail="chargeback 4853").input(200, "delivery", {}).run(3000)
    item = reported(world, "contradictory_answers")
    assert "chargeback 4853" in [entry.get("detail") for entry in item["evidence"]]
    return world


@scenario
def test_bounced_payment_is_charged_again_when_an_operator_settles_it():
    world = World().order(0).fails(100, "charge").operator(200, "settle", "charge").run(1000)
    assert world.ops("charge") == ["submit", "submit"]
    return delivered_at(world, 1000)


@scenario
def test_bounce_that_overtakes_the_success_is_the_same_issue():
    world = World().plan("charge", "submit", "pending").order(0).webhook(50, "charge", "no_effect")
    world.webhook(60, "charge", "completed").run(500)
    reported(world, "contradictory_answers")
    return delivered_at(world.operator(500, "resolve", "charge"), 600)


@scenario
def test_refund_bounces_after_success():
    world = World().order(0).order(100, "cancelled").webhook(110, "charge", "refused", undo=True, detail="closed").run()
    item = reported(world, "compensation_failed")
    assert "closed" in [entry.get("detail") for entry in item["evidence"]]
    return ended(world.operator(world.now, "settle", "charge").run(world.now + DAY), "cancelled")


@scenario
def test_refund_bounces_long_after_completion():
    world = ended(World().order(0).order(100, "cancelled").run(), "cancelled")
    world.webhook(world.now + 1, "charge", "refused", undo=True)
    assert held(world.late()) == [world.instance("charge")["id"]]
    return world


@scenario
def test_reply_changes_its_content():
    world = World().order(0).webhook(100, "charge", "completed", output={"receipt": "another"}).run(1000)
    reported(world, "reply_changed")
    return delivered_at(world.operator(1000, "resolve", "charge"), 1001)


@scenario
def test_old_payment_is_returned_for_a_new_request():
    # the party matches on the order instead of the key: the "new" payment was already refunded
    world = World().order(0).run(50)
    first = world.instance("charge")["id"]
    world.plan("charge", "submit", "pending").order(100, amount=7).webhook(
        300, "charge", "completed", gen=2, external_id=first
    )
    reported(world.run(1000), "reference_reused", gen=2)
    second = world.instance("charge", 2)["id"]
    world.at(1000, lambda: world.effects[second].update(state="cancelled"))  # it never existed
    return delivered_at(world.operator(1000, "settle", "charge", gen=2), 2000)


@scenario
def test_accepted_payment_is_forgotten_and_not_sent_again():
    world = World().plan("charge", "submit", "pending").order(0).run(50)
    world.plan("charge", "poll", *["says not_found"] * 5).run(200)
    reported(world, "forgotten_by_party")
    assert world.ops("charge") == ["submit"]
    return delivered_at(world.pay(1000), 2000)  # it was there all the time


@scenario
def test_forgotten_payment_is_sent_again_when_an_operator_approves():
    world = patient().plan("charge", "submit", "says accepted").order(0).run(5000)
    reported(world, "forgotten_by_party")
    world.operator(5000, "approve", "charge").operator(5001, "approve", "charge").run(6000)
    assert world.ops("charge") == ["submit", "submit"]
    return delivered_at(world, 6000)


@scenario
def test_forgotten_payment_ends_when_the_order_is_cancelled():
    world = patient().plan("charge", "submit", "says accepted").order(0).run(5000)
    return ended(world.order(5000, "cancelled").run(), "cancelled")


@scenario
def test_forgotten_payment_that_cannot_be_cancelled_waits_for_an_operator():
    world = patient(supports_cancel=False).plan("charge", "submit", "says accepted").order(0)
    reported(world.order(1000, "cancelled").run(5000), "forgotten_by_party")
    return ended(world.operator(5000, "settle", "charge").run(), "cancelled")


@scenario
def test_accepted_refund_is_forgotten_and_not_sent_twice():
    world = World().plan("charge", "compensate", "does, says accepted")
    world.always[("charge", "poll_undo")] = "says not_found"
    world.order(0).order(100, "cancelled").run(DAY)
    reported(world, "forgotten_by_party")
    assert len(world.undos) == 1
    return ended(world.operator(DAY, "settle", "charge").run(2 * DAY), "cancelled")


@scenario
def test_payments_that_never_arrive_are_not_sent_forever():
    world = patient()
    world.always |= {("charge", "submit"): "lost", ("charge", "poll"): "says not_found"}
    world.order(0).run(5 * DAY)
    reported(world, "never_arrives")
    assert world.ops("charge").count("submit") == 10
    world.always.clear()
    world.operator(5 * DAY, "approve", "charge").input(6 * DAY, "delivery", {}).run(7 * DAY)
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_refunds_that_the_party_denies_are_not_repeated_forever():
    world = World()
    world.always |= {("charge", "compensate"): "does, says unknown", ("charge", "poll_undo"): "says not_found"}
    world.order(0).order(100, "cancelled").run(10 * DAY)
    reported(world, "never_arrives")
    assert len(world.undos) == 10
    return ended(world.operator(10 * DAY, "settle", "charge").run(11 * DAY), "cancelled")


@scenario
def test_refund_answered_with_no_such_payment_is_reported():
    world = World()
    world.always |= {("charge", "compensate"): "says not_found", ("charge", "poll_undo"): "says not_found"}
    world.order(0).order(100, "cancelled").run(10 * DAY)
    reported(world, "never_arrives")
    return world


@scenario
def test_payment_accepted_and_never_finished_is_reported():
    world = patient().plan("charge", "submit", "pending").order(0).run(3 * DAY)
    assert any(world.instance("charge")["id"] in reason for reason in world.stuck)
    return ended(world.order(3 * DAY, "cancelled").run(4 * DAY), "cancelled")


@scenario
def test_refund_accepted_and_never_finished_is_reported():
    world = World().plan("charge", "compensate", "pending").order(0).order(100, "cancelled").run(3 * DAY)
    assert any("overdue cleanup" in reason for reason in world.stuck)
    return ended(world.operator(3 * DAY, "settle", "charge").run(4 * DAY), "cancelled", charges=1)


@scenario
def test_every_call_times_out_but_works():
    world = World()
    world.latency = 120
    world.always |= {("charge", "submit"): "timeout", ("reserve", "submit"): "timeout"}
    return delivered_at(world.order(0), 5000)


@scenario
def test_party_down_for_good_is_reported_with_its_error():
    world = patient()
    world.always |= {("charge", op): "says unknown: ConnectTimeout" for op in ("submit", "poll")}
    item = reported(world.order(0).run(3 * DAY), "outcome_unknown")
    assert item["evidence"][-1]["detail"] == "ConnectTimeout"
    return world


@scenario
def test_refusal_keeps_the_reason():
    world = World().plan("charge", "submit", "refused: card_declined 51").order(0).run(1000)
    assert reported(world, "failed")["evidence"][-1]["detail"] == "card_declined 51"
    return world


@scenario
def test_cancel_confirmed_but_the_payment_goes_through():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "says not_applied").order(0)
    world.order(100, "cancelled").webhook(110, "charge", "completed").run()
    return ended(world, "cancelled")


@scenario
def test_cancel_says_too_late_but_there_is_nothing_to_refund():
    world = World().plan("charge", "submit", "pending").plan("charge", "cancel", "says applied")
    world.plan("charge", "compensate", "refused: no such capture").order(0).order(100, "cancelled").run(DAY)
    assert reported(world, "compensation_failed")["evidence"][-1]["detail"] == "no such capture"
    world.at(DAY, lambda: world.effects[world.instance("charge")["id"]].update(state="cancelled"))
    return ended(world.operator(DAY, "settle", "charge").run(2 * DAY), "cancelled")


@scenario
def test_commit_reported_while_the_refund_runs_does_not_hide_the_refund():
    world = World().plan("charge", "compensate", "pending").order(0).order(100, "cancelled")
    world.webhook(110, "charge", "completed", final=True).run(5000)
    assert any("poll_undo" in op for _, op, _ in world.calls[-3:])
    return ended(world.webhook(5000, "charge", "completed", undo=True).run(), "cancelled")


@scenario
def test_refund_uses_the_reference_of_the_payment_not_of_the_authorisation():
    world = (
        World().plan("charge", "submit", "pending").order(0).webhook(50, "charge", "completed", external_id="capture-1")
    )
    world.run(100)
    assert world.instance("charge")["external_id"] == "capture-1"
    return delivered_at(world, 200)


@scenario
def test_unknown_task_is_reported_with_what_the_party_said():
    reply = {"kind": "outcome", "op": "reply", "instance": "s.other.charge.o.9", "status": "completed"}
    world = World().order(0).at(50, {**reply, "external_id": "p9", "detail": "captured 10.00"}).run(500)
    (event,) = world.issues["issue.engine.ingest"]["s.other.charge.o.9"]["events"]
    assert (event["external_id"], event["detail"], event["at"]) == ("p9", "captured 10.00", 50)
    return world


def test_lies_that_nobody_contradicts_are_found_by_comparing_the_lists():
    # the sessions complete without an issue: only the party's own list shows the truth
    paid = World().plan("charge", "submit", "says applied").order(0).input(100, "delivery", {}).run()
    refund = World().plan("charge", "compensate", "says applied").order(0).order(100, "cancelled").run()
    stop = World().plan("charge", "submit", "pending").plan("charge", "cancel", "says not_applied").order(0)
    stop.order(100, "cancelled").pay(105).run()
    for world, charges in ((paid, 0), (refund, 1), (stop, 1)):
        assert (world.state["completed"], world.issues, len(world.standing("charge"))) == (True, {}, charges)
        world.now += 1000
        assert held(world.compare().late()), "the difference is kept for a person"
        assert world.state["completed"]


def test_comparison_of_an_honest_session_finds_nothing():
    for world in (
        World().order(0).run(5000),
        World().order(0).order(100, "cancelled").run(),
        World().plan("charge", "submit", "pending").order(0).run(5000),
        World().order(0, amount=1).order(100, amount=2).input(200, "delivery", {}).run(),
    ):
        world.now += 1000
        before = len(world.log)
        world.compare().run(world.now + 1)
        assert len(world.log) == before


def test_comparison_leaves_fresh_and_older_effects_alone():
    world = World().order(0).run(50)
    world.effects.clear()  # the party's list is a little behind
    world.now = 10
    assert not world.compare().queue
    world.now = 5000
    assert not world.compare(since=1000).queue  # requested before the list begins
    assert world.compare().queue


def test_limits_can_be_set_per_task_type():
    task = TaskType("task.app.x", mode="async", max_sends=1, max_reply_bytes=10)
    assert (task.max_sends, task.max_reply_bytes) == (1, 10)
    with pytest.raises(InvalidFactError):
        TaskType("task.app.x", mode="async", max_sends=0)


def test_effect_is_not_lost_when_its_reply_cannot_be_stored():
    class Odd(PaymentProvider):
        data: Any = None

        async def submit(self, ctx):
            await super().submit(ctx)
            return ExecutionResult(Status.COMPLETED, external_id=7, output=self.data, detail="d" * 999)  # ty: ignore[invalid-argument-type]

    async def scenario():
        provider = Odd()
        connectors = {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}
        activities = Activities(Processor(CATALOG, ENGINE), connectors, SECRET)
        command = {"type": "task.payment.charge", "op": "submit", "session_id": "s", "instance": "i", "key": "i"}
        circular: dict[str, Any] = {}
        circular["self"] = circular
        for data in (["a"], "paid", {"at": datetime.now(tz=UTC)}, {"n": float("nan")}, {"b": b"x"}, circular):
            provider.data = data
            answer = await activities.execute({**command, "params": {"amount_minor": 1}, "external_id": None})
            assert (answer["status"], answer["external_id"], answer["output"]) == ("completed", "7", None)
            assert answer["unreadable"].startswith("reply is not")
            assert len(answer["detail"]) == 300

        # larger than Temporal accepts: without the check the answer would be lost on its way to the session
        provider.data = {"payment_id": "x" * 5_000_000}
        async with running(provider) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(30)
            state = await sessions.state("o1")
            (item,) = issues_of(state, CATALOG)["issue.payment.charge"].values()
            assert [e["kind"] for e in item["events"]] == ["invalid_reply"]
            assert (item["key"], item["external_id"]) == (key("o1", "open"), "7")
            await sessions.send_input("o1", "input.order.details", order(status="cancelled"))
            await env.sleep(120)
            assert len(provider.refunds) == 1

    asyncio.run(scenario())


def test_payment_that_bounces_after_completion_is_kept_in_the_late_session():
    async def scenario():
        provider = PaymentProvider()
        async with running(provider) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            charge = key("o1", "open")
            provider.pay(charge)
            await env.sleep(120)
            await sessions.send_input("o1", "input.order.delivery", {"order_id": "o1"})
            await env.sleep(600)
            assert (await sessions.state("o1"))["completed"]
            reply = {"kind": "outcome", "op": "reply", "instance": charge, "external_id": "pay-1"}
            with pytest.raises(SessionClosedError):
                await sessions.send("o1", {**reply, "status": "pending"})
            await sessions.send("o1", {**reply, "status": "no_effect", "detail": "chargeback"})
            await env.sleep(600)
            assert (await sessions.state("o1"))["completed"], "a completed session is never opened again"
            kept = await sessions.state("o1.late")
            (event,) = kept["issues"][INGEST_ISSUES][charge]
            assert (event["kind"], event["status"], event["detail"]) == (
                "unknown_instance",
                "no_effect",
                "chargeback",
            )
            await sessions.send("o1.late", {"kind": "resolve", "instance": charge, "actor": "ops"})
            await env.sleep(600)
            assert (await sessions.state("o1.late"))["completed"]

    asyncio.run(scenario())


def test_failing_connector_is_queried_and_not_resubmitted():
    class Crashing(PaymentProvider):
        calls = 0

        async def submit(self, ctx):
            self.calls += 1
            await super().submit(ctx)
            msg = "connection lost after sending"
            raise ConnectionError(msg)

    async def scenario():
        provider = Crashing()
        async with running(provider) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(200)
            state = await sessions.state("o1")
            assert provider.calls == 1
            kinds = [e["kind"] for e in state["instances"][key("o1", "open")]["evidence"]]
            assert kinds == ["submitted", "unknown", "pending"]
            # unchanged status answers are not events
            seen = len(state["seen"])
            await env.sleep(600)
            assert len((await sessions.state("o1"))["seen"]) == seen
            with pytest.raises(SessionNotFoundError):
                await sessions.state("missing")

    asyncio.run(scenario())


@scenario
def test_provider_maintenance_answers_not_found_for_a_night():
    world = patient().plan("charge", "submit", "pending").order(0).run(100)
    world.always[("charge", "poll")] = "says not_found"
    reported(world.run(DAY // 3), "forgotten_by_party")
    world.always.clear()
    world.run(DAY // 3 + 600)  # unanswered polls are up to ten intervals apart by now
    assert world.issues == {}  # it recovered by itself
    return delivered(world.pay(DAY // 3 + 600), DAY // 3 + 1800)


@scenario
def test_payment_reported_to_the_wrong_task_of_the_same_session():
    world = World().order(0, amount=1).order(100, amount=2).run(300)
    first = world.instance("charge")["id"]
    world.at(300, {"kind": "outcome", "op": "reply", "instance": first, "status": "completed", "external_id": "second"})
    reported(world.run(5000), "duplicate_reply", gen=1)  # the refunded one received another payment
    return world


class LateReference(World):
    """A payment provider that names its own reference only from the second status answer on."""

    def _perform(self, command):
        told = super()._perform(command)
        asked = [op for _, op, key in self.calls if key == command["instance"] and op == "poll"]
        early = command["op"] == "submit" or len(asked) == 1
        return {**told, "external_id": None} if early and command["type"] == "task.app.charge" else told


@scenario
def test_reference_told_only_by_a_later_status_answer_is_kept():
    world = LateReference().plan("charge", "submit", "pending").order(0).run(1000)
    assert world.instance("charge")["external_id"] == world.instance("charge")["id"]
    return delivered(world.pay(1000))
