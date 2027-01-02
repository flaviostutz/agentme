"""How long a failing rules pass is tried again before the session says so."""

import asyncio
from contextlib import asynccontextmanager

from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.testing import WorkflowEnvironment

from support import CATALOG, SECRET, UNBUILT, order
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import GENERAL, TempoConfig
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation.processor import Processor

WINDOW = TempoConfig(app="rulesaga", pass_retry=120)
# the test server does not skip time while an activity waits for a worker, so this one is waited for
SHORT = TempoConfig(app="rulesaga", pass_timeout=2, pass_retry=3)


class Failing(Processor):
    """A processor whose dependency is down until `down` is cleared."""

    down = True

    def process(self, *args, **kwargs):
        if self.down:
            msg = "data source down"
            raise ConnectionError(msg)
        return super().process(*args, **kwargs)


@asynccontextmanager
async def serving(processor: Processor, config: TempoConfig = WINDOW, queues: list[str] | None = None):
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
    activities = Activities(processor, connectors, SECRET)
    async with (
        await WorkflowEnvironment.start_time_skipping() as env,
        worker(env.client, activities, config, queues=queues, search_attributes=False, versioned=False),
    ):
        yield env, Sessions(env.client, config, search_attributes=False)


async def issues(sessions: Sessions) -> dict:
    state = await sessions._query("o1")  # noqa: SLF001
    return (state or {}).get("issues", {}).get("issue.engine.rules", {})


def test_a_pass_failing_for_less_than_the_window_records_no_issue():
    async def scenario():
        processor = Failing(CATALOG, UNBUILT)
        async with serving(processor) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order(), event_id="open")
            await env.sleep(60)
            processor.down = False
            await env.sleep(90)

            state = await sessions.state("o1")
            assert "open" in state["seen"]
            assert not state["issues"].get("issue.engine.rules")

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_a_pass_failing_past_the_window_records_the_error_kind():
    async def scenario():
        async with serving(Failing(CATALOG, UNBUILT)) as (env, sessions):
            await sessions.send_input("o1", "input.order.details", order())
            await env.sleep(200)

            (found,) = (await issues(sessions))["rule_activity_failed"]
            assert found["detail"] == "ConnectionError"

    asyncio.run(asyncio.wait_for(scenario(), 120))


def test_an_unserved_rules_queue_marks_the_session_as_unclaimed_after_the_window():
    async def scenario():
        async with serving(Processor(CATALOG, UNBUILT), SHORT, [GENERAL]) as (_, sessions):
            await sessions.send_input("o1", "input.order.details", order())
            await asyncio.sleep(6)

            (found,) = (await issues(sessions))["rule_activity_failed"]
            assert found["detail"] == "timeout: no rules worker took the pass within 3 seconds"

    asyncio.run(asyncio.wait_for(scenario(), 120))
