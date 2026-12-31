# Read helpers for item facts. Pass the fact itself so reads stay visible to the lint:
#   facts.has(input.facts.reply.payment.charge, order_id)
package lib.facts

import rego.v1

item(fact, id) := fact.value.items[id]

has(fact, id) if fact.value.items[id]
