"""The tasks of the approval aggregate: what it asks external parties to do."""

from typing import Literal

from pydantic import BaseModel

from temposaga.app.facts.catalog import TaskType, attribute


class ApprovalParams(BaseModel):
    """What the person is asked to approve."""

    amount_minor: int = attribute(
        "Amount in minor units the business accepts as exposure when clearing the customer's charge."
    )


class ApprovalReply(BaseModel):
    """Answer of the person who approves large orders."""

    decision: Literal["approved", "rejected"] = attribute(
        "The business's manual fraud and error control, deciding whether the customer's large order goes ahead."
    )
    approver: str = attribute(
        "Who decided, as an identifier and never a name, so the business can answer audits and disputes."
    )


TASKS = (
    TaskType(
        "task.approval.review",
        description="A person decides whether a large order may be charged.",
        effect="read_only",
        mode="async",
        key_facts=("input.order.details.amount_minor",),
        params_model=ApprovalParams,
        reply_model=ApprovalReply,
        human=True,
        poll_every=600,
        poll_max=600,  # a lost webhook must not let an approved order pass its deadline
    ),
)
