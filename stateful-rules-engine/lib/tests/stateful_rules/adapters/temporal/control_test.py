import asyncio
import uuid

from temporalio import activity
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

from stateful_rules.adapters.temporal.control import ControlWorkflow, Stops, control_id, control_queue


def test_release_tells_held_sessions_in_turn_and_then_drops_the_stop():
    signalled: list[str] = []
    held = ["a", "b", "c"]

    @activity.defn(name="list_sessions")
    async def list_sessions(label: str) -> list[str]:
        return [i for i in held if i not in signalled] if label.startswith("held:") else held

    @activity.defn(name="signal_sessions")
    async def signal_sessions(ids: list[str], event: dict, _interval: float) -> None:
        signalled.extend(f"{i}:{event['kind']}" if event["kind"] == "check" else i for i in ids)

    async def scenario():
        name = uuid.uuid4().hex
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            Worker(env.client, task_queue=control_queue(name), workflows=[ControlWorkflow],
                   activities=[list_sessions, signal_sessions]),
        ):  # fmt: skip
            stops = Stops(env.client, name, ttl=0)
            assert await stops.read() == {}, "no control workflow means no stop"
            handle = await env.client.start_workflow(
                ControlWorkflow.run, {}, id=control_id(name), task_queue=control_queue(name)
            )
            await handle.signal("command", {"kind": "stop", "stops": ["task.payment.charge:request"], "by": "ana"})
            found = await stops.read()
            assert list(found) == ["task.payment.charge:request"]
            await handle.signal("command", {"kind": "lift", "stops": ["task.payment.charge:request"], "rate": 2})
            await env.sleep(3600)
            assert signalled == ["a", "b", "c"]
            assert await stops.read() == {}
            await handle.signal("command", {"kind": "reindex", "rate": 100})
            await env.sleep(60)
            assert signalled[3:] == ["a:check", "b:check", "c:check"]
            assert await handle.query("reindexing") is None
            await handle.terminate()
            assert await stops.read() == {}, "a terminated control workflow blocks nothing"

    asyncio.run(scenario())
