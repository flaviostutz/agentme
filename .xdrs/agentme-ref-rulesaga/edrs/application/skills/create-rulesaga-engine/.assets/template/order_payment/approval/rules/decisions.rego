# METADATA
# description: >-
#   Publishes where each approval stands, pending or decided, so the order aggregate can reject or
#   expire an order without reading the approval task or its answer.
package rules.approval.decisions

import rego.v1

# METADATA
# title: approval.report_pending_decision
# description: >-
#   While the approval task is still pending, publishes that the decision is pending, without
#   exposing the task itself.
# custom:
#   relevance: >-
#     Other aggregates need to know about waiting without depending on approval internals.
#   risk: >-
#     none
#   policies: >-
#     none
emit contains {"name": "derived.approval.decision", "item": id, "value": {"decision": "pending"}, "rule": "approval.report_pending_decision"} if {
	input.facts.task.approval.review.value.items[id].status == "pending"
}

# METADATA
# title: approval.report_decision
# description: >-
#   Once a person answered, publishes the verdict as approved or rejected, without exposing the
#   reply itself.
# custom:
#   relevance: >-
#     A refusal must end the case, and only its verdict matters outside approval.
#   risk: >-
#     none
#   policies: >-
#     none
emit contains {"name": "derived.approval.decision", "item": id, "value": {"decision": reply.decision}, "rule": "approval.report_decision"} if {
	reply := input.facts.reply.approval.review.value.items[id]
}
