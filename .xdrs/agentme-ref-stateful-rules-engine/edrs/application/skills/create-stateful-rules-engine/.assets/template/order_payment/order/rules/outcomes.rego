# METADATA
# description: >-
#   Ends an order case as completed, cancelled, rejected or expired. Besides its own order, delivery
#   and deadline, it reads only the decision published by approval and the result published by
#   payment.
package rules.order.outcomes

import rego.v1

order := input.facts.input.order.details.value

free_postage_minor := 20000

# METADATA
# title: order.complete_delivered_order
# description: >-
#   Completes an order once a delivery matches it and its payment is paid. Payment and approval are
#   kept, and orders of 200.00 or more ship without postage.
# custom:
#   relevance: >-
#     Revenue is earned only when goods arrived and money was received.
#   risk: >-
#     A wrong delivery record keeps money for goods that never arrived.
#   policies: >-
#     none
emit contains {
	"name": "goal.order.completed",
	"value": {"free_postage": order.amount_minor >= free_postage_minor},
	"rule": "order.complete_delivered_order",
} if {
	input.facts.input.order.delivery.value.order_id == order.order_id
	input.facts.derived.payment.result.value.items[order.order_id].status == "paid"
}

# METADATA
# title: order.cancel_on_request
# description: >-
#   A cancelled order ends the case at once. Pending requests are cancelled and money already taken
#   is refunded.
# custom:
#   relevance: >-
#     Customers may cancel, and keeping their money invites complaints and disputes.
#   risk: >-
#     A refused refund keeps the case open with an issue.
#   policies: >-
#     none
emit contains {"name": "goal.order.cancelled", "rule": "order.cancel_on_request"} if {
	order.status == "cancelled"
}

# METADATA
# title: order.reject_on_refusal
# description: >-
#   An order whose published approval decision is rejected ends without a charge.
# custom:
#   relevance: >-
#     A refusal by the approver must be final, so suspicious amounts are never collected.
#   risk: >-
#     A wrong rejection loses the sale; the customer must order again.
#   policies: >-
#     none
emit contains {"name": "goal.order.rejected", "rule": "order.reject_on_refusal"} if {
	input.facts.derived.approval.decision.value.items[order.order_id].decision == "rejected"
}

# METADATA
# title: order.expire_unpaid_order
# description: >-
#   Expires an order still unpaid when its deadline fires. The pending charge is cancelled, and a
#   payment that arrives late is refunded.
# custom:
#   relevance: >-
#     Unpaid orders must not stay open holding stock and support attention.
#   risk: >-
#     A payment in flight at the deadline is charged and then refunded.
#   policies: >-
#     none
emit contains {"name": "goal.order.expired", "rule": "order.expire_unpaid_order"} if {
	input.facts.timer.order.payment_deadline.value.items[id].fired_at
	input.facts.derived.payment.result.value.items[id].status == "pending"
}

# METADATA
# title: order.expire_unapproved_order
# description: >-
#   Expires a large order that nobody decided before the deadline. The approval request is withdrawn
#   and nothing is charged.
# custom:
#   relevance: >-
#     A forgotten approval must not charge a customer much later.
#   risk: >-
#     Slow approvers lose sales; watch how often this happens.
#   policies: >-
#     none
emit contains {"name": "goal.order.expired", "rule": "order.expire_unapproved_order"} if {
	input.facts.timer.order.payment_deadline.value.items[id].fired_at
	input.facts.derived.approval.decision.value.items[id].decision == "pending"
}
