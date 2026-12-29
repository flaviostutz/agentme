# METADATA
# description: >-
#   Publishes where the collection of each order stands, pending or paid, so the order aggregate can
#   complete or expire it without reading the payment task or its answer.
package rules.payment.results

import rego.v1

# METADATA
# description: >-
#   While the money is still awaited, this publishes a pending result, so the order aggregate can
#   expire unpaid orders without reading the payment task.
# custom:
#   when: >-
#     The payment task of the order is still pending.
#   why: >-
#     Unpaid orders must be recognised outside payment.
#   what: >-
#     The result of the order is published as pending.
#   risk: >-
#     none
#   policies: >-
#     none
emit contains {"name": "derived.payment_result", "item": id, "value": {"status": "pending"}, "rule": "payment.report_pending_payment"} if {
	input.facts.task.payment.value.items[id].status == "pending"
}

# METADATA
# description: >-
#   Once the provider confirms the charge, this publishes a paid result, so the order aggregate can
#   complete the case without knowing how payment works.
# custom:
#   when: >-
#     The provider confirmed the charge of the order.
#   why: >-
#     Completion depends on money received, not on provider details.
#   what: >-
#     The result of the order is published as paid.
#   risk: >-
#     A wrong confirmation by the provider completes an unpaid order.
#   policies: >-
#     none
emit contains {"name": "derived.payment_result", "item": id, "value": {"status": "paid"}, "rule": "payment.report_paid_order"} if {
	input.facts.reply.payment.value.items[id]
}
