"""Business cases: whole orders as they happen in real life."""

import dataclasses
from datetime import date

from scenarios import DAY, cancelled, delivered, ended, patient, scenario
from world import Order, World, held, shop_catalog


@scenario
def test_order_is_paid_and_delivered():
    return delivered(World().order(0))


@scenario
def test_two_hundred_lines_are_reserved_before_one_charge():
    lines = {f"l{n}": 1 for n in range(200)}
    world = World().order(0, lines=lines).input(9000, "delivery", {}).run()
    assert [op for _, op, key in world.calls][200] == "submit"
    assert ".charge." in world.calls[200][2]
    return ended(world, "completed", charges=1, reserves=200)


@scenario
def test_cancel_after_payment_refunds_before_releasing_stock():
    world = cancelled(World().order(0))
    undone = [key.split(".")[3] for _, op, key in world.calls if op == "compensate"]
    assert undone == ["charge", "reserve"]
    return world


@scenario
def test_lines_added_and_removed_keep_only_the_last_set():
    world = World().order(0, lines={"a": 1, "b": 1}).order(100, lines={"a": 1}).order(200, lines={"a": 1, "c": 2})
    world.input(5000, "delivery", {}).run()
    assert {key.split(".")[4] for key in world.standing("reserve")} == {"a", "c"}
    return ended(world, "completed", charges=1, reserves=2)


@scenario
def test_line_quantity_change_redoes_reservation_and_charge():
    world = delivered(World().order(0, lines={"a": 1}).order(100, lines={"a": 2}))
    assert world.ops("charge") == ["submit", "compensate", "submit"]
    return world


@scenario
def test_amount_changes_there_and_back_never_reuse_a_charge():
    return delivered(World().order(0, amount=1).order(500, amount=2).order(1000, amount=1))


@scenario
def test_refused_payment_is_asked_again_when_the_order_changes():
    return delivered(World().plan("charge", "submit", "refused").order(0).order(100, amount=50))


@scenario
def test_three_hundred_corrections_over_a_month():
    world = World()
    for n in range(300):
        world.order(n * 8000, amount=n)
    world.input(300 * 8000, "delivery", {}).run(400 * 8000)
    assert len(str(world.state)) < 1_000_000
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_customer_clicks_twice():
    world = World().order(0).order(1).order(1)
    delivered(world)
    assert world.ops("charge") == ["submit"]
    return world


@scenario
def test_one_line_is_out_of_stock_and_the_customer_removes_it():
    world = patient()
    world.plan("reserve", "submit", "ok", "refused: out of stock", "ok").order(0, lines={"a": 1, "b": 1, "c": 1})
    world.run(1000)
    assert world.effects.keys() == {k for k in world.effects if ".reserve." in k}  # nothing charged yet
    world.order(1000, lines={"a": 1, "c": 1}).input(3000, "delivery", {}).run()
    return ended(world, "completed", charges=1, reserves=2)


@scenario
def test_webhooks_of_an_outage_arrive_all_at_once_in_reverse():
    # the customer changed the amount three times while the provider was down
    world = patient().plan("charge", "submit", *["pending"] * 3).plan("charge", "cancel", *["lost"] * 9)
    world.always[("charge", "poll")] = "says unknown"
    for n in range(3):
        world.order(n * 200, amount=n)
    world.run(DAY)
    assert world.ops("charge").count("submit") == 1  # the later ones wait: the first may have been paid
    world.always.clear()
    world.webhook(DAY, "charge", "completed").webhook(DAY, "charge", "pending").run(DAY + 2000)
    world.webhook(DAY + 2000, "charge", "completed", gen=3).input(DAY + 3000, "delivery", {}).run(2 * DAY)
    (charge,) = world.standing("charge")
    assert world.state["instances"][charge]["params"] == {"amount": 2}
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_chargeback_forty_days_after_delivery():
    world = delivered(World().order(0))
    world.now = 40 * DAY
    world.fails(40 * DAY, "charge", "refused", detail="chargeback")
    assert held(world.late()) == [world.instance("charge")["id"]]
    assert world.ops("charge") == ["submit"]
    return ended(world, "completed", charges=0, reserves=1)


@scenario
def test_order_message_is_delivered_again_by_the_queue_two_days_later():
    first = {"id": "m1", "kind": "input", "name": "input.order.details", "value": {"status": "open", "amount": 1}}
    world = patient().at(0, first).order(100, amount=2).at(2 * DAY, first).run(3 * DAY)
    assert world.ops("charge") == ["submit", "compensate", "submit"]
    return ended(world.input(3 * DAY, "delivery", {}).run(4 * DAY), "completed", charges=1, reserves=1)


@scenario
def test_price_correction_after_payment_with_a_refund_that_needs_a_person():
    world = World(catalog=shop_catalog(charge={"compensation": "approval"})).order(0, amount=100).run(100)
    world.order(100, amount=80).run(1000)
    assert world.ops("charge") == ["submit"]  # not charged twice while the refund waits
    world.operator(1000, "approve", "charge")
    delivered(world)
    assert world.ops("charge") == ["submit", "compensate", "submit"]
    return world


@scenario
def test_customer_cancels_and_orders_again_under_the_same_number():
    world = World().order(0).order(100, "cancelled").order(130).operator(131, "reopen")
    delivered(world)
    assert world.ops("charge") == ["submit", "compensate", "submit"]
    return world


class DatedOrder(Order):
    due: date


@scenario
def test_order_with_a_date_is_taken():
    catalog = shop_catalog()
    catalog.facts["input.order.details"] = dataclasses.replace(catalog.facts["input.order.details"], model=DatedOrder)
    world = World(catalog=catalog).order(0, due="2026-01-31").run(1000)
    assert len(world.standing("charge")) == 1
    return delivered(world)
