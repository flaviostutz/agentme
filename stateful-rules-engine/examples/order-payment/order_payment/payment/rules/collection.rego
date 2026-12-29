# METADATA
# description: >-
#   Charges a cleared order through the payment provider. It depends on approval only through the
#   published clearance, and its payment task is reported by the results rules.
package rules.payment.collection

import rego.v1

# METADATA
# description: >-
#   A cleared order is charged through the payment provider, which starts collecting revenue. It
#   relies only on the clearance, so approval limits stay in approval and nothing uncleared is
#   charged.
# custom:
#   when: >-
#     An order has a payment clearance.
#   why: >-
#     The shop must collect payment before the order can be completed.
#   what: >-
#     The provider is asked to charge once; losing the clearance undoes it.
#   risk: >-
#     Double charging is prevented by the idempotency key of each instance.
#   policies: >-
#     none
task contains {
	"name": "task.payment",
	"item": id,
	"params": {"amount_minor": clearance.amount_minor},
	"rule": "payment.charge_cleared_order",
} if {
	clearance := input.facts.derived.payment_clearance.value.items[id]
}
