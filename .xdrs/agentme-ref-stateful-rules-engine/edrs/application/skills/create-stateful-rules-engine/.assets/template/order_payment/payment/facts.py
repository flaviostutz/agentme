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
    glossary={
        "charge": "The request to the provider to collect money for one order.",
        "payment": "Money collected from the customer for one order.",
        "result": "The outcome so far of collecting a payment.",
        "id": "A stable reference to one thing, never reused for another.",
        "amount": "A quantity of money the customer is asked to pay.",
        "minor": "The smallest unit of the currency, such as a cent.",
        "status": "Where something currently stands, out of a closed list of values.",
    },
)
