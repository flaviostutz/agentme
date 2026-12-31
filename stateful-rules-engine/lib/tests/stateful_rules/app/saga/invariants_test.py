import asyncio
from pathlib import Path

from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.models import MODELS as CATALOG
from order_payment.payment.adapters.connectors.stripe import PaymentProvider

from stateful_rules.app.facts.catalog import TaskType
from stateful_rules.app.saga.contract import Context, Effect, Outcome, Result
from stateful_rules.app.saga.step import Step
from stateful_rules.testing import check_connector, check_step_function, check_undo


def context():
    return Context("s", "s.e.payment.o.1", "s.e.payment.o.1", {"amount_minor": 5})


def test_default_step_function_keeps_invariants():
    for task in CATALOG.tasks.values():
        assert check_step_function(task) == []
    assert (
        check_step_function(TaskType("task.app.send", mode="async", effect="irreversible", on_change="approval")) == []
    )


def test_unsafe_step_override_is_reported():
    task = TaskType("task.app.bad", mode="async", step=lambda instance, task: Step.INVOKE)
    assert any("unwanted or already answered" in v for v in check_step_function(task, max_evidence=2))


def test_example_connectors_keep_the_contract():
    for connector in (PaymentProvider(), ApprovalDesk()):
        assert asyncio.run(check_connector(connector, context())) == []


def test_connector_that_charges_twice_is_reported():
    class Careless(PaymentProvider):
        async def invoke(self, ctx):
            self.count = getattr(self, "count", 0) + 1
            await super().invoke(ctx)
            return Outcome(Result.ACCEPTED, ref=str(self.count))

    assert asyncio.run(check_connector(Careless(), context())) == ["the same key must not create a second effect"]


def test_skill_starter_template_matches_the_example():
    root = Path(__file__).parents[6]
    example = root / "stateful-rules-engine" / "examples" / "order-payment"
    skill = root / ".xdrs/agentme-ref-stateful-rules-engine/edrs/application/skills/create-stateful-rules-engine"
    template = skill / ".assets" / "template"
    copied = [p for p in template.rglob("*") if p.is_file() and (example / p.relative_to(template)).exists()]
    copied = [p for p in copied if p.name not in ("Makefile", "pyproject.toml")]
    assert len(copied) >= 30
    for path in copied:
        assert path.read_text() == (example / path.relative_to(template)).read_text(), path


def test_step_override_that_settles_a_standing_charge_is_reported():
    task = TaskType("task.app.bad", mode="async", step=lambda instance, task: Step.SETTLED)
    assert any("forgets an effect" in v for v in check_step_function(task, max_evidence=2))


def test_example_provider_keeps_the_undo_and_list_contract():
    provider = PaymentProvider()
    assert asyncio.run(check_undo(provider, context(), happen=provider.pay)) == []


def test_undo_check_needs_an_effect_that_happened():
    (violation,) = asyncio.run(check_undo(PaymentProvider(), context()))
    assert "pass `happen`" in violation


def test_connector_that_undoes_twice_and_hides_it_is_reported():
    class Careless(PaymentProvider):
        async def compensate(self, ctx):
            await super().compensate(ctx)
            self.count = getattr(self, "count", 0) + 1
            return Outcome(Result.APPLIED, ref=str(self.count))

        async def list_effects(self, since):
            return [Effect(key, Result.APPLIED) for key in self.charges]

    provider = Careless()
    assert asyncio.run(check_undo(provider, context(), happen=provider.pay)) == [
        "the same undo key must not undo twice",
        "the list must show an undone effect as undone and not_applied",
        "the list must not show a cancelled request as applied",
    ]


def test_connector_that_lies_about_a_cancel_is_reported():
    class Liar(PaymentProvider):
        async def cancel(self, ctx):
            return Outcome(Result.NOT_APPLIED)

    provider = Liar()
    found = asyncio.run(check_undo(provider, context(), happen=provider.pay))
    assert "a cancel that says not_applied must be confirmed by the status" in found
