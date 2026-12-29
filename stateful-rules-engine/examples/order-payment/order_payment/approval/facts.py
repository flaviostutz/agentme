"""The approval aggregate: whether an order may be charged."""

from typing import Literal

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Aggregate, FactType, TaskType, attribute


class ApprovalParams(BaseModel):
    """What the person is asked to approve."""

    amount_minor: int = attribute(
        "Amount shown to the approver, in minor units.",
        business="The exposure the approver accepts.",
        customer="The charge being checked on their order.",
    )


class ApprovalReply(BaseModel):
    """Answer of the person who approves large orders."""

    decision: Literal["approved", "rejected"] = attribute(
        "The verdict; only approved releases the charge.",
        business="The manual fraud and error control.",
        customer="Whether their large order goes ahead.",
    )
    approver: str = attribute(
        "Identifier of the person who decided, never their name.",
        business="Accountability for audit and disputes.",
        customer="none",
    )


class PaymentClearance(BaseModel):
    """Permission to charge one order."""

    amount_minor: int = attribute(
        "Exact amount that may be charged, in minor units.",
        business="Nothing above what was checked may be collected.",
        customer="They are charged only what was cleared.",
    )


class ApprovalDecision(BaseModel):
    """Where the approval of one order stands."""

    decision: Literal["pending", "approved", "rejected"] = attribute(
        "Conclusion other aggregates read instead of the approval task.",
        business="Shows whether a sale waits on a person or is refused.",
        customer="Why their order has not moved yet.",
    )


AGGREGATE = Aggregate(
    "approval",
    facts=(
        FactType(
            "derived.payment_clearance",
            PaymentClearance,
            keyed=True,
            published=True,
            description="Orders that may be charged, either small enough or approved by a person.",
        ),
        FactType(
            "derived.approval_decision",
            ApprovalDecision,
            keyed=True,
            published=True,
            description="For orders that need a person, whether the decision is pending or taken.",
        ),
    ),
    tasks=(
        TaskType(
            "task.approval",
            description="A person decides whether a large order may be charged.",
            effect="read_only",
            key_facts=("input.order.amount_minor",),
            params_model=ApprovalParams,
            reply_model=ApprovalReply,
            sample_reply={"decision": "approved", "approver": "sample"},
            human=True,
            poll_every=600,
        ),
    ),
    glossary={
        "approval": "A person's check that an order is safe to charge.",
        "payment": "Money collected from the customer for one order.",
        "clearance": "Permission to charge a given amount for one order.",
        "decision": "The verdict on an approval, or that it is still awaited.",
        "approver": "The person allowed to approve or reject large orders.",
        "amount": "A quantity of money the customer is asked to pay.",
        "minor": "The smallest unit of the currency, such as a cent.",
    },
)
