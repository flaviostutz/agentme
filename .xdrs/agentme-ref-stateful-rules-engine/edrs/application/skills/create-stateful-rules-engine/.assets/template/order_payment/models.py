"""The application's catalog: the facts and tasks of every aggregate. Add a new aggregate here."""

from dataclasses import replace

from order_payment.approval import facts as approval
from order_payment.approval import tasks as approval_tasks
from order_payment.order import facts as order
from order_payment.payment import facts as payment
from order_payment.payment import tasks as payment_tasks
from stateful_rules.app.facts.catalog import Catalog

MODELS = Catalog.from_aggregates(
    order.AGGREGATE,
    replace(approval.AGGREGATE, tasks=approval_tasks.TASKS),
    replace(payment.AGGREGATE, tasks=payment_tasks.TASKS),
)
