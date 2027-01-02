"""The approval aggregate: whether an order may be charged."""

from typing import Literal

from pydantic import BaseModel

from temposaga.app.facts.catalog import Aggregate, FactType, attribute


class PaymentClearance(BaseModel):
    """Permission to charge one order."""

    amount_minor: int = attribute(
        "Exact amount cleared, in minor units: the business collects, and the customer pays, nothing above it."
    )


class ApprovalLimits(BaseModel):
    """What the business may charge without asking a person."""

    limit_minor: int = attribute(
        "Largest amount charged without a person, in minor units: it trades fraud loss against waiting customers."
    )


class ApprovalData(BaseModel):
    """Values of the approval aggregate that are loaded with its rules."""

    limits: ApprovalLimits = attribute("Limits above which an order waits for the decision of a person.")


class ApprovalDecision(BaseModel):
    """Where the approval of one order stands."""

    decision: Literal["pending", "approved", "rejected"] = attribute(
        "Whether a sale waits on a person or is refused, explaining why the customer's order has not moved."
    )


AGGREGATE = Aggregate(
    "approval",
    data=ApprovalData,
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
