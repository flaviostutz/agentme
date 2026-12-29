# METADATA
# description: >-
#   Says whether an order may be charged: large orders go to a person, and small or approved orders
#   get a payment clearance. It reads the published order, and the payment aggregate depends only on
#   the clearance.
package rules.approval.clearance

import rego.v1

order := input.facts.input.order.value

limit_minor := 50000

# METADATA
# description: >-
#   A large open order needs a person's approval before money moves, limiting losses from fraud or
#   mistyped amounts. This asks for that approval, and nothing is charged until someone decides.
# custom:
#   when: >-
#     The order is open and its amount is above 500.00.
#   why: >-
#     Large orders carry most of the money lost to fraud and typing mistakes.
#   what: >-
#     A person is asked to approve the amount; a changed amount asks again.
#   risk: >-
#     Mitigates fraud. An unanswered request holds the order until the payment deadline.
#   policies: >-
#     none
task contains {
	"name": "task.approval",
	"item": order.order_id,
	"params": {"amount_minor": order.amount_minor},
	"rule": "approval.request_large_order",
} if {
	order.status == "open"
	order.amount_minor > limit_minor
}

# METADATA
# description: >-
#   Small open orders are cleared for payment at once, so most customers pay without waiting.
#   Clearance covers the current amount only and is the single fact payment needs from approval.
# custom:
#   when: >-
#     The order is open and its amount is at most 500.00.
#   why: >-
#     Asking a person about small amounts costs more than it saves.
#   what: >-
#     The order may be charged without anyone looking at it.
#   risk: >-
#     Fraud below the limit is not reviewed, including splitting into small orders.
#   policies: >-
#     none
emit contains {
	"name": "derived.payment_clearance",
	"item": order.order_id,
	"value": {"amount_minor": order.amount_minor},
	"rule": "approval.clear_small_order",
} if {
	order.status == "open"
	order.amount_minor <= limit_minor
}

# METADATA
# description: >-
#   A large open order is cleared for payment once a person approved it, keeping human control over
#   big charges. A changed amount retires the old approval, so the clearance disappears until
#   approved again.
# custom:
#   when: >-
#     The order is open, above 500.00 and its approval says approved.
#   why: >-
#     Only an explicit yes may release a large charge; silence must not.
#   what: >-
#     The order may now be charged the approved amount.
#   risk: >-
#     A wrong approval charges the customer; a later cancellation refunds it.
#   policies: >-
#     none
emit contains {
	"name": "derived.payment_clearance",
	"item": order.order_id,
	"value": {"amount_minor": order.amount_minor},
	"rule": "approval.clear_approved_order",
} if {
	order.status == "open"
	order.amount_minor > limit_minor
	input.facts.reply.approval.value.items[order.order_id].decision == "approved"
}
