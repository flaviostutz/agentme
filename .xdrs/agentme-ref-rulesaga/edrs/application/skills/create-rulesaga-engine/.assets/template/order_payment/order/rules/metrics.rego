# METADATA
# description: >-
#   Counts the value of orders for the business dashboards. Nothing is run: the counters are added
#   once, when a case reaches its goal.
package rules.order.metrics

import rego.v1

order := input.order.details

free_postage_minor := 20000

# METADATA
# title: order.count_free_postage_amount
# description: >-
#   Adds the amount of an order that ships without postage to the order amount counter, when its
#   case ends.
# custom:
#   relevance: >-
#     Shows how much revenue gets free postage.
#   risk: >-
#     none
#   policies: >-
#     none
task contains {
	"name": "task.system.metric_add_counter",
	"item": order.order_id,
	"params": {
		"name": "orders_amount_minor_total",
		"description": "Amount of orders that reached a goal, in minor units.",
		"value": order.amount_minor,
		"attributes": {"postage": "free"},
	},
	"rule": "order.count_free_postage_amount",
} if {
	order.amount_minor >= free_postage_minor
}

# METADATA
# title: order.count_paid_postage_amount
# description: >-
#   Adds the amount of an order that pays postage to the order amount counter, when its case ends.
# custom:
#   relevance: >-
#     Shows how much revenue pays postage.
#   risk: >-
#     none
#   policies: >-
#     none
task contains {
	"name": "task.system.metric_add_counter",
	"item": order.order_id,
	"params": {
		"name": "orders_amount_minor_total",
		"description": "Amount of orders that reached a goal, in minor units.",
		"value": order.amount_minor,
		"attributes": {"postage": "paid"},
	},
	"rule": "order.count_paid_postage_amount",
} if {
	order.amount_minor < free_postage_minor
}
