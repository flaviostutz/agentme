# METADATA
# description: >-
#   Publishes where each approval stands, pending or decided, so the order aggregate can reject or
#   expire an order without reading the approval task or its answer.
package rules.approval.decisions

import rego.v1

# METADATA
# description: >-
#   While a person has not decided, this publishes that the approval is pending, so the order
#   aggregate can expire the order without reading the approval task itself.
# custom:
#   when: >-
#     The approval task of the order is still pending.
#   why: >-
#     Other aggregates need to know about waiting without depending on approval internals.
#   what: >-
#     The decision of the order is published as pending.
#   risk: >-
#     none
#   policies: >-
#     none
emit contains {"name": "derived.approval_decision", "item": id, "value": {"decision": "pending"}, "rule": "approval.report_pending_decision"} if {
	input.facts.task.approval.value.items[id].status == "pending"
}

# METADATA
# description: >-
#   Once a person answered, this publishes the verdict, so the order aggregate can end a refused
#   order without reading the approval reply itself.
# custom:
#   when: >-
#     The approval of the order has an answer.
#   why: >-
#     A refusal must end the case, and only its verdict matters outside approval.
#   what: >-
#     The decision of the order is published as approved or rejected.
#   risk: >-
#     none
#   policies: >-
#     none
emit contains {"name": "derived.approval_decision", "item": id, "value": {"decision": reply.decision}, "rule": "approval.report_decision"} if {
	reply := input.facts.reply.approval.value.items[id]
}
