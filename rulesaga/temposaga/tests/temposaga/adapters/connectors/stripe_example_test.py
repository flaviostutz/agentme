"""Money taken back from a payment, as the Stripe connector of the example reports it."""

import asyncio
from typing import Any

from order_payment.payment.adapters.connectors.stripe import REFERENCE, PaymentProvider

from temposaga.app.saga.contract import Status

AMOUNT = 1200


class Signals:
    """Stands in for `Replies`: keeps what would be signalled."""

    def __init__(self) -> None:
        self.sent: list[tuple[str | None, Status, str | None, bool]] = []

    async def signal(self, task_type, reference, event_id, result, *, undo=False):
        self.sent.append((reference, result.status, result.detail, undo))


def provider() -> PaymentProvider:
    party = PaymentProvider()
    party.charges["key"] = {"id": "pi_1", "amount": AMOUNT, "metadata": {REFERENCE: "ref"}}
    return party


def report(party: PaymentProvider, *events: tuple[str, dict[str, Any]]) -> list:
    signals: Any = Signals()
    for number, (kind, found) in enumerate(events):
        event = {"id": f"evt_{number}", "type": kind, "data": {"object": {"payment_intent": "pi_1", **found}}}
        asyncio.run(party._report(signals, event))  # noqa: SLF001 - past the signature, tested elsewhere
    return signals.sent


def refund(ident: str, amount: int, status: str = "succeeded", **more: Any) -> tuple[str, dict[str, Any]]:
    return "refund.updated", {"id": ident, "amount": amount, "status": status, **more}


def test_a_refund_of_part_of_the_payment_is_partial():
    assert report(provider(), refund("re_1", 500)) == [
        ("ref", Status.PARTIAL, "refund: 500 of 1200 returned, in minor units", True)
    ]


def test_refunds_that_add_up_to_the_payment_complete_the_undo():
    sent = report(provider(), refund("re_1", 500), refund("re_2", 700))
    assert [status for _, status, _, _ in sent] == [Status.PARTIAL, Status.COMPLETED]


def test_a_repeated_refund_counts_once():
    sent = report(provider(), refund("re_1", 600), refund("re_1", 600))
    assert [status for _, status, _, _ in sent] == [Status.PARTIAL, Status.PARTIAL]


def test_a_failed_refund_no_longer_counts():
    sent = report(provider(), refund("re_1", 500), refund("re_1", 500, "failed"), refund("re_2", 700))
    assert [status for _, status, _, _ in sent] == [Status.PARTIAL, Status.REFUSED, Status.PARTIAL]


def test_the_refund_of_the_rest_that_the_engine_asked_for_completes_the_undo():
    sent = report(provider(), refund("re_1", 500), refund("re_2", 700, metadata={REFERENCE: "ref.undo"}))
    assert sent[-1] == ("ref.undo", Status.COMPLETED, None, False)


def test_a_dispute_of_part_of_the_payment_is_partial():
    sent = report(provider(), ("charge.dispute.funds_withdrawn", {"id": "dp_1", "amount": 200}))
    assert sent == [("ref", Status.PARTIAL, "dispute: 200 of 1200 returned, in minor units", True)]


def test_a_refund_of_an_unknown_payment_is_not_taken_as_full():
    sent = report(PaymentProvider(), refund("re_1", AMOUNT))
    assert sent == [(None, Status.PARTIAL, "refund: 1200 returned, in minor units", True)]
