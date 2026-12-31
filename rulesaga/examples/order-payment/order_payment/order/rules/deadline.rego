# METADATA
# description: >-
#   Gives every open order a limited time to be approved and paid. The outcome rules of this
#   aggregate use the timer to expire orders that are still waiting.
package rules.order.deadline

import rego.v1

order := input.facts.input.order.details.value

# METADATA
# title: order.start_payment_deadline
# description: >-
#   Every open order gets one hour to be approved and paid. The timer starts when the order is first
#   seen and feeds the two expiry rules.
# custom:
#   relevance: >-
#     Abandoned orders tie up stock and support time.
#   risk: >-
#     A slow payer may expire; a payment arriving later is refunded.
#   policies: >-
#     none
emit contains {
	"name": "timer.order.payment_deadline",
	"item": order.order_id,
	"value": {"seconds": 3600, "start_key": order.order_id},
	"rule": "order.start_payment_deadline",
} if {
	order.status == "open"
}
