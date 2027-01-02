"""The catalog of the fixture shop: the example application with rules only, no runtime."""

from dataclasses import replace

from regosaga import Catalog
from shop.approval import facts as approval
from shop.approval import tasks as approval_tasks
from shop.order import facts as order
from shop.payment import facts as payment
from shop.payment import tasks as payment_tasks

MODELS = Catalog.from_aggregates(
    order.AGGREGATE,
    replace(approval.AGGREGATE, tasks=approval_tasks.TASKS),
    replace(payment.AGGREGATE, tasks=payment_tasks.TASKS),
)
