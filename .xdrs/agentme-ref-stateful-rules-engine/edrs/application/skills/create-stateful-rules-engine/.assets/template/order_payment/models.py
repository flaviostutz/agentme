"""The application's catalog, assembled from the aggregates. Add a new aggregate here."""

from order_payment.approval import facts as approval
from order_payment.order import facts as order
from order_payment.payment import facts as payment
from stateful_rules.app.facts.catalog import Catalog

MODELS = Catalog.from_aggregates(order.AGGREGATE, approval.AGGREGATE, payment.AGGREGATE)
