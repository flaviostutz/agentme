# METADATA
# description: >-
#   Says whether an order may be charged: large orders go to a person, and small or approved orders
#   get a payment clearance. It reads the published order, and the payment aggregate depends only on
#   the clearance.
package rules.approval.clearance

import rego.v1

order := input.order.details

limit_minor := data.approval.limits.limit_minor

# METADATA
# title: approval.request_large_order
# description: >-
#   A person is asked to approve an open order above the approval limit, and nothing is charged until someone
#   decides. A changed amount asks again.
# custom:
#   relevance: >-
#     Large orders carry most of the money lost to fraud and typing mistakes.
#   risk: >-
#     Mitigates fraud. An unanswered request holds the order until the payment deadline.
#   policies: >-
#     none
task contains {
	"name": "task.approval.review",
	"item": order.order_id,
	"params": {"amount_minor": order.amount_minor},
	"rule": "approval.request_large_order",
} if {
	order.status == "open"
	order.amount_minor > limit_minor
}

# METADATA
# title: approval.clear_small_order
# description: >-
#   An open order within the approval limit is cleared for payment at once, for its current amount.
#   Clearance is the single fact payment needs from approval.
# custom:
#   relevance: >-
#     Asking a person about small amounts costs more than it saves.
#   risk: >-
#     Fraud below the limit is not reviewed, including splitting into small orders.
#   policies: >-
#     none
emit contains {
	"name": "derived.approval.payment_clearance",
	"item": order.order_id,
	"value": {"amount_minor": order.amount_minor},
	"rule": "approval.clear_small_order",
} if {
	order.status == "open"
	order.amount_minor <= limit_minor
}

# METADATA
# title: approval.clear_approved_order
# description: >-
#   An open order above the approval limit is cleared once a person approved it. A changed amount retires the
#   approval, so the clearance disappears until approved again.
# custom:
#   relevance: >-
#     Only an explicit yes may release a large charge; silence must not.
#   risk: >-
#     A wrong approval charges the customer; a later cancellation refunds it.
#   policies: >-
#     none
emit contains {
	"name": "derived.approval.payment_clearance",
	"item": order.order_id,
	"value": {"amount_minor": order.amount_minor},
	"rule": "approval.clear_approved_order",
} if {
	order.status == "open"
	order.amount_minor > limit_minor
	input.reply.approval.review[order.order_id].decision == "approved"
}
