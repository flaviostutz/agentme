"""The order aggregate: what was bought, whether it arrived, how long it has and how it ends."""

from typing import Literal

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Aggregate, FactType, Goal, attribute


class Order(BaseModel):
    """Order as known by the shop."""

    order_id: str = attribute(
        "Ties charges, approvals and deliveries to one sale, and is what the customer quotes to support."
    )
    amount_minor: int = attribute(
        "The price the customer agreed to pay, in minor units; large totals need a person's approval."
    )
    status: Literal["open", "cancelled"] = attribute(
        "Whether the customer still wants the order; a cancelled one must not earn or keep money."
    )


class Delivery(BaseModel):
    """Proof that the order arrived."""

    order_id: str = attribute(
        "Which order arrived: the business's evidence that revenue is earned, the customer's goods received."
    )


class CompletionAspects(BaseModel):
    """How a completed order ended."""

    free_postage: bool = attribute(
        "Whether the customer pays no shipping on a large order, a promotion cost the business follows."
    )


AGGREGATE = Aggregate(
    "order",
    tags={"order_id": "input.order.details.order_id"},  # sessions can be searched by it
    facts=(
        FactType(
            "input.order.details",
            Order,
            published=True,
            description="The customer's order as the shop knows it, with amount and status.",
        ),
        FactType("input.order.delivery", Delivery, description="Proof from logistics that the goods of an order arrived."),
        FactType(
            "timer.order.payment_deadline",
            label="time left to pay",
            description="Time an open order has left to be approved and paid.",
        ),
    ),
    goals=(
        Goal(
            "goal.order.completed",
            keeps=("task.payment.charge", "task.approval.review"),
            priority=30,
            model=CompletionAspects,
            description="The order was delivered and paid, so the payment stays.",
        ),
        Goal("goal.order.cancelled", priority=10, description="The customer cancelled, so any charge is undone."),
        Goal("goal.order.rejected", priority=20, description="A person refused the order, so nothing is charged."),
        Goal("goal.order.expired", priority=40, description="The order was not approved or paid in time."),
    ),
    glossary={
        "details": "What the customer asked to buy, with its amount and status.",
        "order": "A customer's wish to buy goods for a price, followed until it ends.",
        "free": "Given without a charge to the customer.",
        "postage": "The price of sending goods to the customer.",
        "delivery": "The handover of the goods of an order to the customer.",
        "payment": "Money collected from the customer for one order.",
        "deadline": "The latest moment by which something has to happen.",
        "completed": "Ended well, with goods delivered and money kept by the shop.",
        "cancelled": "Ended because the customer no longer wants the goods.",
        "rejected": "Ended because a person refused to let it be charged.",
        "expired": "Ended because nobody approved or paid before the deadline.",
        "id": "A stable reference to one thing, never reused for another.",
        "amount": "A quantity of money the customer is asked to pay.",
        "minor": "The smallest unit of the currency, such as a cent.",
        "status": "Where something currently stands, out of a closed list of values.",
    },
)
