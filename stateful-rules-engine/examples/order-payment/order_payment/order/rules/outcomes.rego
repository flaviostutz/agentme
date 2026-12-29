# METADATA
# description: >-
#   Ends an order case as completed, cancelled, rejected or expired. Besides its own order, delivery
#   and deadline, it reads only the decision published by approval and the result published by
#   payment.
package rules.order.outcomes

import rego.v1

order := input.facts.input.order.value

free_postage_minor := 20000

# METADATA
# description: >-
#   An order is fulfilled once goods arrive and money was received. The payment is kept, protecting
#   earned revenue, and orders of 200.00 or more are marked as shipping without postage.
# custom:
#   when: >-
#     A delivery matches the order and its payment result is paid.
#   why: >-
#     Revenue is earned only when goods arrived and money was received.
#   what: >-
#     The case ends, payment and approval are kept, and free postage is noted.
#   risk: >-
#     A wrong delivery record keeps money for goods that never arrived.
#   policies: >-
#     none
emit contains {
	"name": "goal.order_completed",
	"value": {"free_postage": order.amount_minor >= free_postage_minor},
	"rule": "order.complete_delivered_order",
} if {
	input.facts.input.delivery.value.order_id == order.order_id
	input.facts.derived.payment_result.value.items[order.order_id].status == "paid"
}

# METADATA
# description: >-
#   A cancelled order ends the case at once, because the customer no longer wants the goods. Pending
#   requests are cancelled and money already taken is refunded, avoiding complaints and disputes.
# custom:
#   when: >-
#     The order status is cancelled.
#   why: >-
#     Customers may cancel, and keeping their money invites disputes.
#   what: >-
#     The case ends; pending requests are cancelled and payments refunded.
#   risk: >-
#     A refused refund keeps the case open with an issue.
#   policies: >-
#     none
emit contains {"name": "goal.order_cancelled", "rule": "order.cancel_on_request"} if {
	order.status == "cancelled"
}

# METADATA
# description: >-
#   An order that a person rejected ends without a charge. This honours the manual control on large
#   orders, so suspicious or mistaken amounts are never collected from the customer.
# custom:
#   when: >-
#     The published approval decision of the order is rejected.
#   why: >-
#     A refusal by the approver must be final for this order.
#   what: >-
#     The case ends and nothing is charged.
#   risk: >-
#     A wrong rejection loses the sale; the customer must order again.
#   policies: >-
#     none
emit contains {"name": "goal.order_rejected", "rule": "order.reject_on_refusal"} if {
	input.facts.derived.approval_decision.value.items[order.order_id].decision == "rejected"
}

# METADATA
# description: >-
#   An order still unpaid when its deadline fires expires, so it stops holding stock and support
#   attention. The pending charge is cancelled, and a payment that arrives late is refunded.
# custom:
#   when: >-
#     The deadline fired while the payment result is still pending.
#   why: >-
#     Unpaid orders must not stay open forever.
#   what: >-
#     The case ends and the pending charge is cancelled.
#   risk: >-
#     A payment in flight at the deadline is charged and then refunded.
#   policies: >-
#     none
emit contains {"name": "goal.order_expired", "rule": "order.expire_unpaid_order"} if {
	input.facts.timer.payment_deadline.value.items[id].fired_at
	input.facts.derived.payment_result.value.items[id].status == "pending"
}

# METADATA
# description: >-
#   A large order that nobody decided before the deadline expires instead of waiting forever. The
#   approval request is withdrawn and nothing is charged, so the customer is not billed days later.
# custom:
#   when: >-
#     The deadline fired while the approval decision is still pending.
#   why: >-
#     A forgotten approval must not charge a customer much later.
#   what: >-
#     The case ends and the approval request is withdrawn.
#   risk: >-
#     Slow approvers lose sales; watch how often this happens.
#   policies: >-
#     none
emit contains {"name": "goal.order_expired", "rule": "order.expire_unapproved_order"} if {
	input.facts.timer.payment_deadline.value.items[id].fired_at
	input.facts.derived.approval_decision.value.items[id].decision == "pending"
}
