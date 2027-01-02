import dataclasses
import shutil
from pathlib import Path

from order_payment.models import MODELS

from temposaga import compat
from temposaga.adapters.cli.__main__ import main
from temposaga.app.facts.catalog import Catalog, Operation
from temposaga.app.graph.lint import session_errors

EXAMPLE = Path(__file__).parents[3] / "examples" / "order-payment" / "order_payment"


def test_every_library_file_is_classified_as_covered_or_not():
    found = {
        path.relative_to(compat.LIBRARY).as_posix()
        for pattern in ("*.py", "*.rego")
        for path in compat.LIBRARY.rglob(pattern)
    }
    listed = {*compat.SESSION_FILES, *compat.CONTROL_FILES, *compat.OTHER_FILES}

    assert found == listed
    assert not set(compat.SESSION_FILES) & set(compat.OTHER_FILES)


def _copy(tmp_path: Path) -> Path:
    return shutil.copytree(EXAMPLE, tmp_path / "order_payment", ignore=shutil.ignore_patterns("__pycache__"))


def _append(path: Path) -> None:
    path.write_text(path.read_text() + "\n# edited\n")


def test_rule_edit_changes_the_build_id_adapter_edit_does_not(tmp_path):
    app = _copy(tmp_path)
    before = compat.session_app_digest(app, {})

    _append(app / "payment" / "adapters" / "connectors" / "stripe.py")
    assert compat.session_app_digest(app, {}) == before

    _append(app / "payment" / "rules" / "collection.rego")
    assert compat.session_app_digest(app, {}) != before


def test_stray_editor_files_do_not_change_the_build_id(tmp_path):
    app = _copy(tmp_path)
    before = compat.session_app_digest(app, {})

    for name in (".DS_Store", "payment/.collection.rego.swp", "payment/tasks.py~", "payment/__pycache__/x.pyc"):
        (app / name).parent.mkdir(exist_ok=True)
        (app / name).write_text("junk")

    assert compat.session_app_digest(app, {}) == before


def test_build_id_command_matches_confirmed_example(tmp_path, capsys, monkeypatch):
    app = _copy(tmp_path)
    monkeypatch.chdir(EXAMPLE.parent)
    command = ["build-id", "--catalog", "order_payment.models:MODELS", "--rules", str(app)]

    assert main(command) == 0
    printed = capsys.readouterr().out
    assert [line.split('"')[1] for line in printed.splitlines()[1:-1]] == [
        "build",
        "app",
        "catalog",
        "library",
        "control",
    ]

    _append(app / "payment" / "rules" / "collection.rego")
    assert main(command) == 1
    assert "run `temposaga build`" in capsys.readouterr().err


def test_lint_refuses_a_mutating_task_without_late_window():
    tasks = [dataclasses.replace(task, late_window=None) for task in MODELS.tasks.values()]
    catalog = Catalog(list(MODELS.facts.values()), tasks, list(MODELS.goals.values()), MODELS.data_models)

    found = [error for error in session_errors([], catalog, EXAMPLE) if "late_window" in error]

    (error,) = found  # the approval task is read only and needs none
    assert error.startswith("task.payment.charge:")


TASK = 'TaskType("task.payment.charge", mode="async"%s)\n'
IMPORT = "from temposaga.app.facts.catalog import TaskType%s\n"


def test_scheduling_settings_keep_the_build_and_other_changes_do_not():
    def counted(settings: str = "", names: str = "") -> bytes:
        return compat.counted_source((IMPORT % names + TASK % settings).encode())

    plain = counted()
    settings = ', operations={"submit": Operation(start_to_close=30, retry=Retry(maximum_attempts=2))}'

    assert counted(settings, ", Operation, Retry") == plain
    assert counted(', task_queue="slow", resend_after=5, resend_backoff=2.0') == plain
    assert counted(", idempotent=True") != plain
    assert counted(", operations=make_operations()") != plain
    assert counted(', operations={"submit": Operation(start_to_close=LIMIT)}') != plain


def test_the_catalog_fingerprint_ignores_scheduling_settings():
    charge = MODELS.tasks["task.payment.charge"]

    def digest(**changes):
        tasks = [dataclasses.replace(charge, **changes)]
        return Catalog([], tasks, []).digest()

    assert digest(task_queue="slow", operations={"submit": Operation(start_to_close=1)}) == digest()
    assert digest(idempotent=True) != digest()


def test_a_change_of_the_rules_module_gives_a_new_build_id(monkeypatch):
    before = compat.library_digest.__wrapped__()

    monkeypatch.setattr(compat, "rules_digest", lambda: "another version of regosaga")

    assert compat.library_digest.__wrapped__() != before


def test_rerouting_with_a_queue_constant_keeps_the_build_id():
    plain = compat.counted_source(
        b'from temposaga.app.facts.catalog import TaskType\nTaskType("task.a", mode="sync")\n'
    )
    routed = compat.counted_source(
        b"from temposaga.app.facts.catalog import MEM_BOUND, Operation, TaskType\n"
        b'TaskType("task.a", mode="sync", task_queue=MEM_BOUND, operations={"poll": Operation(task_queue=MEM_BOUND)})\n'
    )
    assert routed == plain
