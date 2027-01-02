import asyncio
import dataclasses
import shutil

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.testing import WorkflowEnvironment

from regosaga import load_data
from support import BUILT, CATALOG, CONFIG, ENGINE, RULES, SECRET, UNBUILT, write_manifest
from temposaga.adapters.cli.__main__ import main
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.config import TempoConfig
from temposaga.adapters.temporal.runtime import worker
from temposaga.app.evaluation.processor import Processor
from temposaga.app.facts.catalog import Catalog


def activities(engine=ENGINE) -> Activities:
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
    return Activities(Processor(CATALOG, engine), connectors, SECRET)


@pytest.mark.parametrize("stage", ["prd", "acc", "prd-pr12", "production", "dev1", ""])
def test_worker_without_versioning_fails_outside_sbx_dev_and_tst(monkeypatch, stage):
    monkeypatch.setenv("STAGE", stage)

    with pytest.raises(RuntimeError, match="sbx, dev or tst"):
        worker(None, activities(), CONFIG, versioned=False)  # ty: ignore[invalid-argument-type]


def test_worker_without_versioning_fails_with_no_stage(monkeypatch):
    monkeypatch.delenv("STAGE", raising=False)

    with pytest.raises(RuntimeError, match="STAGE is ''"):
        worker(None, activities(), CONFIG, versioned=False)  # ty: ignore[invalid-argument-type]


@pytest.mark.parametrize("app", ["", "orders.v2", "orders:v2"])
def test_an_app_name_that_cannot_name_queues_and_a_deployment_is_refused(app):
    with pytest.raises(ValueError, match="without dots and colons"):
        TempoConfig(app=app)


def test_versioned_worker_needs_a_built_application():
    with pytest.raises(RuntimeError, match="temposaga build"):
        worker(None, activities(UNBUILT), CONFIG)  # ty: ignore[invalid-argument-type]


def test_worker_refuses_to_start_with_rules_that_lint_finds_unsafe(tmp_path):
    rules = shutil.copytree(RULES, tmp_path / "rules")
    collection = rules / "payment" / "rules" / "collection.rego"
    condition = "clearance := input.derived.approval.payment_clearance[id]"
    text = collection.read_text()
    assert condition in text
    collection.write_text(text.replace(condition, f"{condition}\n\tinput.system.now > 0"))
    write_manifest(rules, BUILT)

    with pytest.raises(RuntimeError, match=r"(?s)the rules cannot run.*there is no clock"):
        worker(None, activities(RegoEngine(rules, processes=1, data=load_data(rules))), CONFIG)  # ty: ignore[invalid-argument-type]


def test_worker_start_matches_confirmed_example(monkeypatch):
    monkeypatch.setenv("STAGE", "dev-pr12")

    async def scenario():
        async with await WorkflowEnvironment.start_time_skipping() as env:
            unversioned = worker(env.client, activities(), CONFIG, versioned=False, search_attributes=False)
            assert unversioned.config().get("deployment_config") is None
            served = worker(env.client, activities(), TempoConfig(app="orders"), search_attributes=False).config()
            version = served.get("deployment_config")
            assert version is not None
            version = version.version
            assert (version.deployment_name, version.build_id) == ("orders", ENGINE.build)

    asyncio.run(scenario())


CUSTOM_QUEUE = Catalog(
    list(CATALOG.facts.values()),
    [dataclasses.replace(task, task_queue="payments") for task in CATALOG.tasks.values()],
    list(CATALOG.goals.values()),
    CATALOG.data_models,
)


def test_lint_warns_about_a_queue_that_is_not_a_standard_one(capsys):
    main(["lint", "--catalog", f"{__name__}:CUSTOM_QUEUE", "--rules", str(RULES)])

    assert "warning: task queue 'payments' is not a standard one" in capsys.readouterr().err
