import asyncio

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.testing import WorkflowEnvironment

from stateful_rules.adapters.temporal.activities import Activities
from stateful_rules.adapters.temporal.runtime import worker
from stateful_rules.app.evaluation.processor import Processor
from support import CATALOG, ENGINE, SECRET, UNBUILT


def activities(engine=ENGINE) -> Activities:
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
    return Activities(Processor(CATALOG, engine), connectors, SECRET)


@pytest.mark.parametrize("stage", ["prd", "acc", "prd-pr12", "production", "dev1", ""])
def test_worker_without_versioning_fails_outside_sbx_dev_and_tst(monkeypatch, stage):
    monkeypatch.setenv("STAGE", stage)

    with pytest.raises(RuntimeError, match="sbx, dev or tst"):
        worker(None, activities(), versioned=False)  # ty: ignore[invalid-argument-type]


def test_worker_without_versioning_fails_with_no_stage(monkeypatch):
    monkeypatch.delenv("STAGE", raising=False)

    with pytest.raises(RuntimeError, match="STAGE is ''"):
        worker(None, activities(), versioned=False)  # ty: ignore[invalid-argument-type]


def test_deployment_name_with_a_dot_is_refused():
    with pytest.raises(ValueError, match="cannot contain a dot"):
        worker(None, activities(), deployment="orders.v2")  # ty: ignore[invalid-argument-type]


def test_versioned_worker_needs_a_built_application():
    with pytest.raises(RuntimeError, match="stateful-rules build"):
        worker(None, activities(UNBUILT))  # ty: ignore[invalid-argument-type]


def test_worker_start_matches_confirmed_example(monkeypatch):
    monkeypatch.setenv("STAGE", "dev-pr12")

    async def scenario():
        async with await WorkflowEnvironment.start_time_skipping() as env:
            unversioned = worker(env.client, activities(), versioned=False, search_attributes=False)
            assert unversioned.config().get("deployment_config") is None
            served = worker(env.client, activities(), task_queue="orders", search_attributes=False).config()
            version = served.get("deployment_config")
            assert version is not None
            version = version.version
            assert (version.deployment_name, version.build_id) == ("orders", ENGINE.build)

    asyncio.run(scenario())
