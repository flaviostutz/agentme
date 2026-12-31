# METADATA
# description: >-
#   Publishes where the collection of each order stands, pending or paid, so the order aggregate can
#   complete or expire it without reading the payment task or its answer.
package rules.payment.results

import rego.v1

# METADATA
# title: payment.report_pending_payment
# description: >-
#   While the payment task is still pending, publishes the result as pending, so unpaid orders can
#   expire without reading the task.
# custom:
#   relevance: >-
#     Unpaid orders must be recognised outside payment.
#   risk: >-
#     none
#   policies: >-
#     none
emit contains {"name": "derived.payment.result", "item": id, "value": {"status": "pending"}, "rule": "payment.report_pending_payment"} if {
	input.facts.task.payment.charge.value.items[id].status == "pending"
}

# METADATA
# title: payment.report_paid_order
# description: >-
#   Once the provider confirms the charge, publishes the result as paid, without exposing how
#   payment works.
# custom:
#   relevance: >-
#     Completion depends on money received, not on provider details.
#   risk: >-
#     A wrong confirmation by the provider completes an unpaid order.
#   policies: >-
#     none
emit contains {"name": "derived.payment.result", "item": id, "value": {"status": "paid"}, "rule": "payment.report_paid_order"} if {
	input.facts.reply.payment.charge.value.items[id]
}
