"""The order aggregate: what was bought, whether it arrived, how long it has and how it ends."""

from typing import Literal

from pydantic import BaseModel

from stateful_rules.app.facts.catalog import Aggregate, FactType, Goal, attribute


class Order(BaseModel):
    """Order as known by the shop."""

    order_id: str = attribute(
        "Shop identifier of the order, used as the item id everywhere.",
        business="Ties charges, approvals and deliveries to one sale.",
        customer="The number they quote to support.",
    )
    amount_minor: int = attribute(
        "Total to collect, in minor units; other aggregates decide on it.",
        business="Revenue at stake, and what decides if a person approves.",
        customer="The price they agreed to pay.",
    )
    status: Literal["open", "cancelled"] = attribute(
        "Whether the order is still wanted; only open orders are approved or charged.",
        business="A cancelled order must not earn or keep money.",
        customer="Their way to stop the purchase.",
    )


class Delivery(BaseModel):
    """Proof that the order arrived."""

    order_id: str = attribute(
        "Order that was delivered, matched against the order to complete it.",
        business="Evidence that the revenue is earned.",
        customer="Confirms they received the goods.",
    )


class CompletionAspects(BaseModel):
    """How a completed order ended."""

    free_postage: bool = attribute(
        "Whether the order was large enough to ship without postage.",
        business="A promotion cost that finance follows.",
        customer="They pay nothing for shipping.",
    )


AGGREGATE = Aggregate(
    "order",
    facts=(
        FactType(
            "input.order",
            Order,
            published=True,
            description="The customer's order as the shop knows it, with amount and status.",
        ),
        FactType("input.delivery", Delivery, description="Proof from logistics that the goods of an order arrived."),
        FactType(
            "timer.payment_deadline",
            label="time left to pay",
            description="Time an open order has left to be approved and paid.",
        ),
    ),
    goals=(
        Goal(
            "goal.order_completed",
            keeps=("task.payment", "task.approval"),
            priority=30,
            model=CompletionAspects,
            description="The order was delivered and paid, so the payment stays.",
        ),
        Goal("goal.order_cancelled", priority=10, description="The customer cancelled, so any charge is undone."),
        Goal("goal.order_rejected", priority=20, description="A person refused the order, so nothing is charged."),
        Goal("goal.order_expired", priority=40, description="The order was not approved or paid in time."),
    ),
    glossary={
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
