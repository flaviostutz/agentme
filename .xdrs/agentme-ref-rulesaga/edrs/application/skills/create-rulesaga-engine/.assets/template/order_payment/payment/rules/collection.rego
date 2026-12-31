# METADATA
# description: >-
#   Charges a cleared order through the payment provider. It depends on approval only through the
#   published clearance, and its payment task is reported by the results rules.
package rules.payment.collection

import rego.v1

# METADATA
# title: payment.charge_cleared_order
# description: >-
#   A cleared order is charged once through the payment provider. It relies only on the clearance,
#   so approval limits stay in approval and nothing uncleared is charged.
# custom:
#   relevance: >-
#     The shop must collect payment before an order can be completed.
#   risk: >-
#     Double charging is prevented by the idempotency key of each instance.
#   points_of_attention: >-
#     Changing who grants clearance changes what gets charged; open cases may be refunded.
#   policies: >-
#     none
task contains {
	"name": "task.payment.charge",
	"item": id,
	"params": {"amount_minor": clearance.amount_minor},
	"rule": "payment.charge_cleared_order",
} if {
	clearance := input.facts.derived.approval.payment_clearance.value.items[id]
}
