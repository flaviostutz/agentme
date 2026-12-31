"""Resources: memory, size limits, floods and history growth."""

import asyncio
import dataclasses
import json
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.client import WorkflowExecutionStatus
from temporalio.testing import WorkflowEnvironment

from rulesaga.adapters.connectors.rego import engine
from rulesaga.adapters.connectors.rego.engine import RegoEngine, write_manifest
from rulesaga.adapters.temporal.activities import Activities
from rulesaga.adapters.temporal.runtime import Sessions, worker
from rulesaga.app.evaluation.loop import BATCH_BYTES, SessionLoop
from rulesaga.app.evaluation.monitor import stuck
from rulesaga.app.evaluation.ports import Evaluation, EvaluationError
from rulesaga.app.evaluation.processor import MAX_SEEN, Processor
from rulesaga.app.facts.catalog import Catalog, FactType, Goal, TaskType
from rulesaga.app.facts.naming import InvalidFactError
from scenarios import DAY, delivered, delivered_at, ended, patient, patiently, reported, rules, scenario
from support import CATALOG, ENGINE, RULES, SECRET, Case, key, order, real_server, running
from world import World, shop


@scenario
def test_thousands_of_different_charges_for_one_request_stay_readable():
    world = World().order(0)
    for number in range(3000):
        world.webhook(100 + number // 100, "charge", "completed", external_id=f"charge-{number}")
    item = reported(world.run(1000), "duplicate_reply")
    assert len(item["events"]) <= 21
    assert world.instance("charge")["suppressed"] > 2900
    return delivered_at(world.operator(1000, "resolve", "charge"), 1001)


@scenario
def test_answers_that_change_for_ten_days_do_not_fill_the_session():
    world = patient(poll_every=300)
    world.plan("charge", "submit", "pending")
    world.plan("charge", "poll", *["ok", "says unknown", "says not_found"] * 1000)
    world.order(0).run(10 * DAY)
    assert world.passes > 2000  # each change is a fact the rules may use
    assert len(str(world.state)) < 50_000
    assert world.ops("charge") == ["submit"]
    world.plans.clear()
    world.pay(11 * DAY).input(12 * DAY, "delivery", {}).run(13 * DAY)
    return ended(world, "completed", charges=1, reserves=1)


@scenario
def test_progress_reports_with_changing_references_do_not_fill_the_session():
    world = patient().plan("charge", "submit", "pending").order(0)
    for number in range(2000):
        world.webhook(100 + number, "charge", "pending", external_id=f"r{number % 7}")
    world.run(5000)
    assert len(world.instance("charge")["evidence"]) < 100
    return delivered_at(world.pay(5000), 6000)


@scenario
def test_oversized_reply_is_not_stored():
    world = World().order(0)
    world.data = {"receipt": "x" * 2_000_000}
    world.run(500)
    reported(world, "invalid_reply", "reserve")
    assert len(str(world.state)) < 20_000
    return world


def test_long_polling_continues_as_new_and_keeps_the_session():
    # unchanged polls run no pass, but still grow the history that Temporal limits
    tasks = [dataclasses.replace(task, poll_every=1, poll_backoff=1, poll_max=None) for task in CATALOG.tasks.values()]
    catalog = Catalog(list(CATALOG.facts.values()), tasks, list(CATALOG.goals.values()))

    async def scenario():
        provider = PaymentProvider()
        async with running(provider, catalog) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            handle = env.client.get_workflow_handle("o1")
            first = (await handle.describe()).run_id
            for _ in range(20):  # one long skip outlasts the server's call timeout on a busy machine
                await env.sleep(60)
            assert (await handle.describe()).run_id != first
            provider.pay(key("o1", "open"))
            await env.sleep(5)
            await sessions.send_input("o1", "input.order.delivery", {"order_id": "o1"})
            await env.sleep(120)
            state = await sessions.state("o1")
            assert (state["completed"], state["goal"]) == (True, "goal.order.completed")
            assert (await handle.describe()).status is WorkflowExecutionStatus.COMPLETED
            assert len(provider.charges) == 1
            assert not provider.refunds

    asyncio.run(scenario())


def test_runaway_and_crashed_evaluations_are_errors_and_the_engine_recovers():
    case = Case()
    case.input(order())
    slow = engine.RegoEngine(RULES, processes=1, timeout=0)
    with pytest.raises(EvaluationError, match="needed more than"):
        slow.evaluate(case.facts)
    slow.timeout = 30
    assert slow.evaluate(case.facts) == ENGINE.evaluate(case.facts)
    child = slow._idle.queue[0]  # noqa: SLF001
    assert child is not None
    child.process.kill()
    assert slow.evaluate(case.facts) == ENGINE.evaluate(case.facts)


@pytest.mark.skipif(sys.platform != "linux", reason="reads /proc")
def test_evaluation_memory_stays_flat_next_to_the_temporal_sdk(tmp_path):
    # in-process this grows by about 90 MB per evaluation once temporalio is loaded
    (tmp_path / "a.rego").write_text(
        "package rules.a\nimport rego.v1\n"
        'emit contains {"name": "derived.app.a", "rule": "r", "item": id, "value": row} if {\n'
        "\trow := input.facts.input.app.rows.value.items[id]\n}\n"
    )
    engine.write_manifest(tmp_path, {"catalog": "", "depends_on": {}})
    rego = engine.RegoEngine(tmp_path, processes=1)
    facts = {"input": {"app": {"rows": {"value": {"items": {f"i{n}": {"qty": n} for n in range(300)}}}}}}

    def megabytes():
        child = rego._idle.queue[0]  # noqa: SLF001
        assert child is not None
        return int(Path(f"/proc/{child.process.pid}/statm").read_text().split()[1]) * 4096 // 2**20

    assert "temporalio" in sys.modules
    for _ in range(5):
        assert len(rego.evaluate(facts).emits) == 300
    before = megabytes()
    for _ in range(15):
        rego.evaluate(facts)
    assert megabytes() - before < 20


def test_rule_that_eats_memory_is_stopped(tmp_path):
    (tmp_path / "a.rego").write_text(
        "package rules.a\nimport rego.v1\n"
        'emit contains {"name": "derived.app.a", "rule": "r", "item": id, "value": row} if {\n'
        "\trow := input.facts.input.app.rows.value.items[id]\n}\n"
    )
    write_manifest(tmp_path, {"catalog": "", "depends_on": {}})
    facts = {"input": {"app": {"rows": {"value": {"items": {f"i{n}": {"text": "x" * 1000} for n in range(2000)}}}}}}
    greedy = RegoEngine(tmp_path, processes=1, max_mb=40, timeout=60)
    with pytest.raises(EvaluationError, match="needed more than 40 MB"):
        greedy.evaluate(facts)
    assert greedy.evaluate({}).emits == []  # the next one gets a new process


def test_rules_that_ask_for_too_much_change_nothing():
    def flood(facts):
        emits, tasks = shop(facts)
        if facts["input"].get("order", {}).get("details", {}).get("value", {}).get("amount") == 13:
            tasks = [{"name": "task.app.reserve", "item": f"i{n}", "params": {"qty": n}} for n in range(20_000)]
        return emits, tasks

    world = World(rules(flood)).order(0).run(100).order(100, amount=13).run(1000)
    (event,) = world.issues["issue.engine.rules"]["evaluation_failed"]["events"]
    assert "need more than" in event["detail"]
    assert len(world.effects) == 2
    delivered(world.order(1000, amount=14)).check()


def test_full_session_can_still_be_cancelled_and_refunded():
    lines = {f"line-{n:04}": n for n in range(1500)}
    world = World(max_state_bytes=900_000).order(0, lines=lines).run(400)
    assert world.issues["issue.engine.rules"]["state_size"]
    sent = len(world.effects)
    assert sent > 0
    world.input(400, "ship", {"to": "x" * 900_000}).run(500)
    (event,) = [e for item in world.issues["issue.engine.ingest"].values() for e in item["events"]]
    assert (event["kind"], event["name"]) == ("input_not_stored", "input.app.ship")
    world.order(500, "cancelled").run(DAY)
    assert world.standing("reserve") == world.standing("charge") == []
    assert len(world.effects) == sent
    world.check()


def test_waiting_events_travel_in_portions_and_in_order():
    loop = SessionLoop({})
    for number in range(40):
        loop.receive({"id": number, "value": "x" * 50_000})
    taken = []
    while loop.inbox:
        assert loop.ready(0)
        portion = loop.take()
        assert len(json.dumps(portion)) <= BATCH_BYTES + 1000
        taken += [event["id"] for event in portion]
        loop.absorb({"state": {"completed": False}, "wake_at": None, "polls": [], "commands": []}, 0)
    assert taken == list(range(40))
    single = {"id": "large", "value": "x" * 2 * BATCH_BYTES}
    loop.receive(single)
    assert loop.take() == [single]


def test_second_deliveries_are_recognised_without_keeping_every_id():
    world = World().order(0)
    for number in range(MAX_SEEN + 500):
        world.webhook(100, "charge", "pending", external_id=str(number))
    world.run(1000)
    assert len(world.state["seen"]) == MAX_SEEN
    assert world.effects.keys() == set(world.standing("charge") + world.standing("reserve"))


class Tiny:
    """Rules that want one payment, for sessions whose size is what matters."""

    version, digest = 1, "a"

    depends_on: dict = {}  # noqa: RUF012

    def evaluate(self, facts):
        wanted = [{"name": "task.payment.charge", "item": "o1", "params": {"amount_minor": 1000}, "rule": "r"}]
        return Evaluation([], wanted if "order" in facts["input"] else [])


@asynccontextmanager
async def roomy(provider, processor=None, **options):
    """A real server, because only that one enforces the size limits."""
    facts = [FactType("input.order.details"), *(FactType(f"input.app.{name}") for name in "abc")]
    catalog = Catalog(facts, [TaskType("task.payment.charge", mode="async")], [Goal("goal.app.x")])
    activities = Activities(processor or Processor(catalog, Tiny()), {"task.payment.charge": provider}, SECRET)
    async with real_server() as client, worker(client, activities, versioned=False):
        yield client, Sessions(client, **options)


@pytest.mark.real_server
def test_inputs_larger_than_the_server_accepts_do_not_hang_the_session():
    async def scenario():
        async with roomy(PaymentProvider()) as (_, sessions):
            await sessions.send_input("s", "input.order.details", {"n": 1}, event_id="open")
            for name in "abc":
                with pytest.raises(InvalidFactError):
                    await sessions.send_input("s", f"input.app.{name}", {"text": "x" * 900_000})
            for name in "abc":
                for _ in range(2):
                    big = {"text": "x" * 390_000}
                    await patiently(lambda name=name, big=big: sessions.send_input("s", f"input.app.{name}", big))
            reply = {
                "kind": "outcome",
                "op": "reply",
                "instance": key("s", "open"),
                "status": "completed",
                "external_id": "p",
            }
            await sessions.send("s", {**reply, "output": {"text": "x" * 3_000_000}})
            await patiently(lambda: sessions.send_input("s", "input.order.details", {"n": 2}, event_id="last"))
            for _ in range(200):
                state = await sessions.state("s")
                if "last" in state["seen"]:
                    break
                await asyncio.sleep(0.1)
            assert state["facts"]["input.order.details"]["value"] == {"n": 2}
            assert len(json.dumps(state)) < 1_400_000
            kinds = [e["kind"] for item in state["issues"]["issue.engine.ingest"].values() for e in item]
            assert set(kinds) == {"input_not_stored"}
            evidence = state["instances"][key("s", "open")]["evidence"]
            assert "completed_invalid" in [e["kind"] for e in evidence]

    asyncio.run(asyncio.wait_for(scenario(), 60))


@pytest.mark.real_server
def test_flood_of_events_during_a_slow_call_does_not_end_the_session():
    # every pass writes the state to the history twice; the server ends a session at 50 MB
    class Slow(PaymentProvider):
        async def submit(self, ctx):
            await asyncio.sleep(12)
            return await super().submit(ctx)

    async def scenario():
        provider = Slow()
        async with roomy(provider) as (_, sessions):
            for name in "abc":
                big = {"text": "x" * 300_000}
                await patiently(lambda name=name, big=big: sessions.send_input("s", f"input.app.{name}", big))
            await patiently(lambda: sessions.send_input("s", "input.order.details", {"n": 1}))
            for number in range(60):
                send = sessions.send_input
                await patiently(lambda n=number, send=send: send("s", "input.order.details", {"n": n}, sequence=n))
                await asyncio.sleep(0.15)
            for _ in range(200):
                state = await sessions.state("s")
                if state["facts"]["input.order.details"]["value"] == {"n": 59} and provider.charges:
                    break
                await asyncio.sleep(0.1)
            assert state["facts"]["input.order.details"]["value"] == {"n": 59}
            assert len(provider.charges) == 1

    asyncio.run(asyncio.wait_for(scenario(), 80))


def test_pass_that_always_fails_becomes_an_issue_and_keeps_its_events():
    class Doomed(Processor):
        doomed = True

        def process(self, state, events, now, **options):
            if self.doomed and state["facts"]:
                msg = "a bug that no test found"
                raise ZeroDivisionError(msg)
            return super().process(state, events, now, **options)

    async def scenario():
        provider = PaymentProvider()
        processor = Doomed(CATALOG, ENGINE)
        activities = Activities(
            processor, {"task.payment.charge": provider, "task.approval.review": ApprovalDesk()}, SECRET
        )
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            worker(env.client, activities, search_attributes=False, versioned=False),
        ):
            sessions = Sessions(env.client, search_attributes=False)
            await sessions.send_input("s", "input.order.details", order(), event_id="open")
            await env.sleep(5)
            await sessions.send_input("s", "input.order.details", order(status="cancelled"), event_id="stop")
            await env.sleep(200)
            state = await sessions.state("s")
            (reason,) = stuck(state, CATALOG, 0)
            assert reason == "issue issue.engine.rules pass_failed"
            assert state["issues"]["issue.engine.rules"]["pass_failed"][0]["detail"] == "ZeroDivisionError"
            processor.doomed = False  # the fixed release
            await env.sleep(900)
            state = await sessions.state("s")
            assert state["completed"]
            assert "stop" in state["seen"]
            assert not state["issues"]["issue.engine.rules"]
            assert not provider.refunds  # never paid, only cancelled

    asyncio.run(scenario())


@scenario
def test_event_that_crashes_the_engine_is_set_aside():
    class Fragile(Processor):
        def _record(self, state, event, now):
            if event.get("name") == "input.app.ship":
                msg = "unforeseen"
                raise RecursionError(msg)
            super()._record(state, event, now)

    world = World()
    world.processor = Fragile(world.catalog, world.processor.engine)
    world.order(0).input(100, "ship", {"to": "a"}).order(100, amount=7).run(1000)
    (item,) = world.issues["issue.engine.ingest"].values()
    assert (item["events"][0]["kind"], item["events"][0]["detail"]) == ("quarantined", "RecursionError")
    assert world.instance("charge", 2)["params"] == {"amount": 7}  # its neighbours were processed
    assert item["events"][0]["original"]["value"] == {"to": "a"}  # nothing is lost
    assert item["events"][0]["event"] not in world.state["seen"]  # the source may deliver it again after a fix
    return world


def test_engine_bug_outside_recording_fails_the_pass_instead_of_dropping_events():
    class Broken(Processor):
        def _advance(self, *args, **options):
            raise AttributeError

    world = World().order(0).run(50)
    state = json.loads(json.dumps(world.state))
    broken = Broken(world.catalog, world.processor.engine)
    with pytest.raises(AttributeError):
        broken.process(world.state, [{"id": "e", "kind": "input", "name": "input.order.details", "value": {}}], 100)
    assert world.state == state


class Charges:
    """Rules that want many payments with large params, and later end the case."""

    def __init__(self, count: int, *, cancelled: bool = False) -> None:
        self.depends_on: dict[str, list[str]] = {}
        self.count, self.cancelled = count, cancelled

    def evaluate(self, facts):
        if self.cancelled:
            return Evaluation([{"name": "goal.order.cancelled", "rule": "r"}], [])
        ids = [f"i{number:05d}" for number in range(self.count)]
        clearance = {"name": "derived.approval.payment_clearance", "value": {"amount_minor": 1000}, "rule": "r"}
        params = {"amount_minor": 1000, "description": "x" * 10_000}
        task = {"name": "task.payment.charge", "params": params, "rule": "r"}
        return Evaluation([{**clearance, "item": i} for i in ids], [{**task, "item": i} for i in ids])


def test_unwind_of_many_tasks_with_large_params_keeps_the_pass_result_under_2_mb():
    opened = {"id": "e1", "kind": "input", "name": "input.order.details", "value": order()}
    case = Processor(CATALOG, Charges(90))
    state = case.process(Case(session="big").state, [opened], 10)["state"]
    paid = {"kind": "outcome", "op": "reply", "status": "completed", "output": {"payment_id": "p", "note": "r" * 2800}}
    events = [{**paid, "id": f"p{n}", "instance": i, "external_id": f"p{n}"} for n, i in enumerate(state["instances"])]
    state = case.process(state, events, 20)["state"]
    cancel = {**opened, "id": "e2", "value": order(status="cancelled")}

    result = Processor(CATALOG, Charges(90, cancelled=True)).process(state, [cancel], 30)

    assert len(result["commands"]) == 90, "every payment is refunded"
    assert len(json.dumps(result, separators=(",", ":"))) < 2 * 1024 * 1024
