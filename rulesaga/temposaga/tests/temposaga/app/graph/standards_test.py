import shutil

from order_payment.models import MODELS as CATALOG
from order_payment.shared.adapters.cli.main import connectors

from regosaga import analyze
from support import RULES
from temposaga.app.graph.lint import session_errors


def check(rules_dir=RULES, links=None):
    return session_errors(analyze(rules_dir), CATALOG, rules_dir, links)


def test_connector_outside_its_aggregate_folder_is_reported():
    wrong = {**connectors(), "task.payment.charge": connectors()["task.approval.review"]}
    found = check(links=wrong)
    assert found[1:] == ["payment/adapters/connectors/stripe.py: orphan adapter, no task uses it"]
    assert found[:1] == [
        (
            "task.payment.charge: its connector order_payment.approval.adapters.connectors.approval_desk "
            "is not in payment/adapters/connectors"
        )
    ]


def test_missing_and_orphan_adapters_are_reported(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    (rules / "payment" / "adapters" / "connectors" / "paypal.py").write_text("")
    wrong = {
        "task.payment.charge": connectors()["task.payment.charge"],
        "task.app.ghost": connectors()["task.payment.charge"],
    }
    found = check(rules, wrong)
    assert "task.approval.review: no connector" in found
    assert "task.app.ghost: connector of a task the models do not declare" in found
    assert "payment/adapters/connectors/paypal.py: orphan adapter, no task uses it" in found
    assert "approval/adapters/connectors/approval_desk.py: orphan adapter, no task uses it" in found


def test_a_shared_connector_is_not_an_orphan(tmp_path):
    rules = tmp_path / "rules"
    shutil.copytree(RULES, rules)
    (rules / "shared" / "adapters" / "connectors").mkdir(parents=True)
    (rules / "shared" / "adapters" / "connectors" / "http_client.py").write_text("")
    found = check(rules, connectors())
    assert not [error for error in found if "orphan adapter" in error]


def test_connector_must_support_what_its_task_promises():
    class OnlyAsks:
        async def submit(self, ctx): ...

    OnlyAsks.__module__ = "order_payment.payment.adapters.connectors.stripe"
    found = check(links={**connectors(), "task.payment.charge": OnlyAsks()})
    assert found == [
        f"task.payment.charge: its connector has no async {name}()" for name in ("poll", "cancel", "compensate")
    ]


def test_rules_with_tasks_need_the_connectors_to_be_checked():
    found = check()
    assert found == ["pass --connectors so lint can check the adapter of each task"]
