"""Data of a session application: snapshots, versions that never go back, and what the history records."""

import asyncio
import json
import shutil

import pytest
from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temporalio.testing import WorkflowEnvironment

from regosaga import EvaluationError, load_data
from support import CATALOG, CONFIG, DATA, RULES, SECRET, UNBUILT, Case, order
from temposaga import tooling
from temposaga.adapters.cli.__main__ import main
from temposaga.adapters.connectors.rules import RegoEngine
from temposaga.adapters.temporal.activities import Activities
from temposaga.adapters.temporal.history import data_used
from temposaga.adapters.temporal.operations import Operations
from temposaga.adapters.temporal.runtime import Sessions, worker
from temposaga.app.evaluation import data as data_module
from temposaga.app.evaluation.processor import Processor

NAME = "data.approval.limits"


class Source:
    """A loader whose values and version the test changes."""

    def __init__(self, limit: int = 50_000, version: int = 1) -> None:
        self.limit, self.version, self.broken, self.calls = limit, version, False, 0

    def __call__(self):
        self.calls += 1
        if self.broken:
            msg = "secret-value"
            raise ConnectionError(msg)
        return {"approval": {"limits": {"limit_minor": self.limit}}}, self.version


def case_of(source: Source) -> Case:
    return Case(UNBUILT, data=source)


def recorded(case: Case, event: dict) -> list:
    return case.processor.process(case.state, [event], case.now + 1).get("record", [])


def test_the_limit_of_the_data_decides_whether_a_person_is_asked():
    assert case_of(Source(limit=500)).input(order()) == [("submit", "approval")]
    assert case_of(Source(limit=5_000)).input(order()) == [("submit", "payment")]


def test_state_keeps_version_and_digest_and_changed_data_is_recorded_once():
    source = Source()
    case = case_of(source)
    event = case.event(kind="input", name="input.order.details", value=order())

    first = case.processor.process(case.state, [event], 1)
    (fact,) = first["record"]
    assert (fact["name"], fact["version"], fact["pieces"]) == (NAME, 1, 1)
    assert first["state"]["data"] == {"version": 1, "facts": {NAME: fact["digest"]}}
    assert "record" not in case.processor.process(first["state"], [], 2)


def test_a_stale_worker_reloads_and_the_session_moves_forward():
    newer, older = Source(version=2), Source(version=1)
    case = case_of(newer)
    case.input(order())
    case.processor = case_of(older).processor
    older.version, older.limit = 2, 60_000

    case.input(order(2_000))

    assert older.calls == 2
    assert case.state["data"]["version"] == 2


def test_a_worker_that_stays_older_fails_the_pass_and_the_session_never_goes_back():
    case = case_of(Source(version=2))
    case.input(order())
    case.processor = case_of(Source(version=1)).processor

    with pytest.raises(EvaluationError, match="version 1, is older than version 2"):
        case.input(order(2_000))
    assert case.state["data"]["version"] == 2


def test_rolled_back_values_published_as_a_new_version_move_sessions_forward():
    source = Source()
    case = case_of(source)
    case.input(order())
    source.limit = 500
    case.processor = case_of(source).processor
    source.version = 2
    case.processor.data.at_least(2)

    case.input(order(1_000, "open"))
    assert case.state["data"]["version"] == 2


def test_a_loader_that_fails_at_start_refuses_the_worker():
    source = Source()
    source.broken = True
    with pytest.raises(ConnectionError):
        case_of(source)


def test_a_loader_that_fails_on_reload_fails_the_pass_without_quoting_it():
    case = case_of(Source(version=2))
    case.input(order())
    older = Source(version=1)
    case.processor = case_of(older).processor
    older.broken = True

    with pytest.raises(EvaluationError, match="ConnectionError") as error:
        case.input(order(2_000))
    assert "secret-value" not in str(error.value)


def test_data_that_does_not_match_its_model_refuses_the_worker():
    with pytest.raises(RuntimeError, match="limit_minor"):
        case_of(Source(limit="50000"))  # ty: ignore[invalid-argument-type]
    with pytest.raises(RuntimeError, match="limits"):
        Processor(CATALOG, RegoEngine(RULES, verify=False))


def test_a_large_fact_is_cut_into_pieces_and_an_unknown_one_is_refused(monkeypatch):
    monkeypatch.setattr(data_module, "PIECE_CHARS", 8)
    store = case_of(Source()).processor.data
    (fact,) = data_module.data_changes(None, store.current)

    pieces = [store.piece(NAME, fact["digest"], number) for number in range(fact["pieces"])]

    assert fact["pieces"] > 1
    assert json.loads("".join(piece["text"] for piece in pieces)) == {"limit_minor": 50_000}
    assert data_module.data_changes({"facts": {NAME: fact["digest"]}}, store.current) == []
    assert store.piece(NAME, "", 0) == {"text": "null", "pieces": 1}
    with pytest.raises(EvaluationError, match="does not have the recorded value"):
        store.piece(NAME, "unknown", 0)


def test_a_changed_data_file_gives_a_new_build_id(tmp_path):
    rules = shutil.copytree(RULES, tmp_path / "order_payment")
    before = tooling.manifest_of(rules, CATALOG)["build"]
    (rules / "approval" / "data" / "limits.json").write_text('{"limit_minor": 1}')
    assert tooling.manifest_of(rules, CATALOG)["build"] != before


def test_lint_reports_data_that_does_not_match():
    errors = tooling.lint(RULES, CATALOG, None, {"approval": {"limits": {}}})
    assert "data of approval: schema mismatch in fields ['limits.limit_minor']" in errors


def test_command_line_simulates_with_the_data_files(tmp_path, capsys, monkeypatch):
    monkeypatch.syspath_prepend(str(RULES.parent))
    events = tmp_path / "events.json"
    events.write_text(json.dumps([{"kind": "input", "name": "input.order.details", "value": order()}]))
    args = ["--catalog", "order_payment.models:MODELS", "--rules", str(RULES), "--events", str(events)]
    assert main(["simulate", *args]) == 0
    assert json.loads(capsys.readouterr().out)["steps"][0]["commands"][0].startswith("submit ")


def test_history_records_each_value_once_and_data_used_rebuilds_it(monkeypatch):
    monkeypatch.setattr(data_module, "PIECE_CHARS", 8)
    connectors = {"task.payment.charge": PaymentProvider(), "task.approval.review": ApprovalDesk()}
    activities = Activities(Processor(CATALOG, UNBUILT, data=Source()), connectors, SECRET)

    async def scenario():
        async with (
            await WorkflowEnvironment.start_time_skipping() as env,
            worker(env.client, activities, CONFIG, search_attributes=False, versioned=False),
        ):
            sessions = Sessions(env.client, CONFIG, search_attributes=False)
            await sessions.send_input("o1", "input.order.details", order())
            await env.sleep(5)
            await sessions.send_input("o1", "input.order.details", order(2_000))
            await env.sleep(5)

            (used,) = await data_used(env.client, "o1")
            assert (used["name"], used["version"], used["value"]) == (NAME, 1, DATA["approval"]["limits"])
            assert await Operations(env.client, CATALOG, CONFIG, inputs=()).data_used("o1") == [used]
            assert (await sessions.state("o1"))["data"]["version"] == 1

    asyncio.run(scenario())


def test_files_alone_are_version_zero():
    case = Case(UNBUILT, data=lambda: (load_data(RULES), 0))
    case.input(order())
    assert case.state["data"]["version"] == 0
