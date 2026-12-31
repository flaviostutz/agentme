"""The payment aggregate: collecting the money of a cleared order."""

from typing import Literal

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Aggregate, FactType, attribute


class PaymentResult(BaseModel):
    """Where the collection of one order stands."""

    status: Literal["pending", "paid"] = attribute(
        "Whether the business has collected the customer's money or is still waiting for it."
    )


AGGREGATE = Aggregate(
    "payment",
    facts=(
        FactType(
            "derived.payment.result",
            PaymentResult,
            keyed=True,
            published=True,
            description="For each order being charged, whether the money is still awaited or received.",
        ),
    ),
)
