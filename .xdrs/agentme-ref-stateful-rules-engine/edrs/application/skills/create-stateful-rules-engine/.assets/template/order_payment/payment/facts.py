"""The payment aggregate: collecting the money of a cleared order."""

from typing import Literal

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Aggregate, FactType, TaskType, attribute


class PaymentParams(BaseModel):
    """What the payment provider is asked to charge."""

    amount_minor: int = attribute(
        "Amount sent to the provider, taken from the clearance.",
        business="The money the shop expects to receive.",
        customer="What appears on their statement.",
    )


class PaymentReply(BaseModel):
    """Answer of the payment provider."""

    payment_id: str = attribute(
        "Provider's identifier of the charge, needed to refund it.",
        business="Proof of collection for finance and disputes.",
        customer="The reference on their receipt.",
    )


class PaymentResult(BaseModel):
    """Where the collection of one order stands."""

    status: Literal["pending", "paid"] = attribute(
        "Conclusion other aggregates read instead of the payment task.",
        business="Shows whether revenue is collected or still awaited.",
        customer="Whether the shop has their money.",
    )


AGGREGATE = Aggregate(
    "payment",
    facts=(
        FactType(
            "derived.payment_result",
            PaymentResult,
            keyed=True,
            published=True,
            description="For each order being charged, whether the money is still awaited or received.",
        ),
    ),
    tasks=(
        TaskType(
            "task.payment",
            description="The payment provider charges the customer for a cleared order.",
            effect="mutating",
            key_facts=("derived.payment_clearance.items.{item}.amount_minor",),
            params_model=PaymentParams,
            reply_model=PaymentReply,
            sample_reply={"payment_id": "sample"},
            depends_on=("task.approval",),
            poll_every=60,
            late_window=60,
        ),
    ),
    glossary={
        "payment": "Money collected from the customer for one order.",
        "result": "The outcome so far of collecting a payment.",
        "id": "A stable reference to one thing, never reused for another.",
        "amount": "A quantity of money the customer is asked to pay.",
        "minor": "The smallest unit of the currency, such as a cent.",
        "status": "Where something currently stands, out of a closed list of values.",
    },
)
