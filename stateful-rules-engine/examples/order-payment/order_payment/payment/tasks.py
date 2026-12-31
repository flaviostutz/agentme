"""The tasks of the payment aggregate: what it asks external parties to do."""

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import TaskType, attribute


class PaymentParams(BaseModel):
    """What the payment provider is asked to charge."""

    amount_minor: int = attribute(
        "Money the business expects to receive, in minor units, and what appears on the customer's statement."
    )


class PaymentReply(BaseModel):
    """Answer of the payment provider."""

    payment_id: str = attribute(
        "Provider's charge reference: the business's proof for refunds and disputes, and the customer's receipt number."
    )


TASKS = (
    TaskType(
        "task.payment.charge",
        description="The payment provider charges the customer for a cleared order.",
        effect="mutating",
        mode="async",
        key_facts=("derived.approval.payment_clearance.items.{item}.amount_minor",),
        params_model=PaymentParams,
        reply_model=PaymentReply,
        poll_every=60,
        late_window=60,
    ),
)
