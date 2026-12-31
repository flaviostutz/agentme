# Order fulfilment: totals and discounts of an order, what is in stock, how it is split in shipments.
package rules.t.c

import rego.v1

order := input.facts.input.fulfilment.order.value

stock := input.facts.input.fulfilment.stock.value

settings := object.union(
	{"free_shipping_minor": 20000, "discounts": {"gold": 10, "silver": 5}, "fragile_fee_minor": 700},
	object.get(input.facts.input.fulfilment, ["settings", "value"], {}),
)

line_total(line) := line.quantity * line.unit_price_minor

subtotal := sum([line_total(line) | some line in order.lines])

discount_percent := object.get(settings.discounts, order.customer.tier, 0)

discount := floor((subtotal * discount_percent) / 100)

payable := subtotal - discount

available(sku) := object.get(stock, [sku, "quantity"], 0)

wanted[sku] := quantity if {
	some line in order.lines
	sku := line.sku
	quantity := sum([other.quantity | some other in order.lines; other.sku == sku])
}

short contains sku if {
	some sku, quantity in wanted
	available(sku) < quantity
}

warehouses := {stock[sku].warehouse | some sku in object.keys(wanted); not sku in short}

parcel(warehouse) := sort([sku |
	some sku in object.keys(wanted)
	not sku in short
	stock[sku].warehouse == warehouse
])

weight(warehouse) := sum([(stock[sku].weight_g * wanted[sku]) | some sku in parcel(warehouse)])

carrier(grams) := "bike" if grams <= 2000

carrier(grams) := "van" if {
	grams > 2000
	grams <= 30000
}

carrier(grams) := "truck" if grams > 30000

fragile(warehouse) if {
	some sku in parcel(warehouse)
	"fragile" in stock[sku].tags
}

default shipping_fee := 0

shipping_fee := 1500 * count(warehouses) if payable < settings.free_shipping_minor

handling := settings.fragile_fee_minor * count([w | some w in warehouses; fragile(w)])

emit contains {"name": "derived.fulfilment.totals", "value": {"subtotal_minor": subtotal, "discount_minor": discount, "total_minor": (payable + shipping_fee) + handling}, "rule": "fulfilment.totals"}

emit contains {"name": "derived.fulfilment.line", "item": line.id, "value": {"total_minor": line_total(line), "description": trim_space(line.description)}, "rule": "fulfilment.lines"} if {
	some line in order.lines
}

emit contains {"name": "derived.fulfilment.shipment", "item": w, "value": {"skus": parcel(w), "weight_g": weight(w), "carrier": carrier(weight(w))}, "rule": "fulfilment.shipments"} if {
	some w in warehouses
}

emit contains {"name": "alarm.fulfilment.out_of_stock", "value": {"skus": sort([s | some s in short])}, "rule": "fulfilment.out_of_stock"} if {
	count(short) > 0
}

emit contains {"name": "goal.fulfilment.ready", "value": {"parcels": count(warehouses)}, "rule": "fulfilment.ready"} if {
	count(short) == 0
}

task contains {"name": "task.fulfilment.restock", "item": sku, "params": {"missing": wanted[sku] - available(sku)}, "rule": "fulfilment.restock"} if {
	some sku in short
}

task contains {"name": "task.fulfilment.pick", "item": w, "params": {"skus": parcel(w), "label": upper(concat(" / ", [order.customer.name, order.customer.city]))}, "rule": "fulfilment.pick"} if {
	some w in warehouses
}

task contains {"name": "task.fulfilment.check_address", "params": {"city": order.customer.city}, "rule": "fulfilment.address"} if {
	not regex.match(`^\p{Lu}[\p{L} .'-]+$`, order.customer.city)
}
