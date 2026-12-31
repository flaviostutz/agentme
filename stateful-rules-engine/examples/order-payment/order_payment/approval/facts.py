"""The approval aggregate: whether an order may be charged."""

from typing import Literal

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Aggregate, FactType, attribute


class PaymentClearance(BaseModel):
    """Permission to charge one order."""

    amount_minor: int = attribute(
        "Exact amount cleared, in minor units: the business collects, and the customer pays, nothing above it."
    )


class ApprovalDecision(BaseModel):
    """Where the approval of one order stands."""

    decision: Literal["pending", "approved", "rejected"] = attribute(
        "Whether a sale waits on a person or is refused, explaining why the customer's order has not moved."
    )


AGGREGATE = Aggregate(
    "approval",
    facts=(
        FactType(
            "derived.approval.payment_clearance",
            PaymentClearance,
            keyed=True,
            published=True,
            description="Orders that may be charged, either small enough or approved by a person.",
        ),
        FactType(
            "derived.approval.decision",
            ApprovalDecision,
            keyed=True,
            published=True,
            description="For orders that need a person, whether the decision is pending or taken.",
        ),
    ),
)
