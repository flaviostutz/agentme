"""Connector of the payment aggregate: an in-memory stand-in for Stripe; it calls nothing outside.

One class for both directions: the calls to the party, and the route that takes its webhooks.
"""

import hashlib
import hmac
import json
import time
from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, Request, Response

from temposaga.adapters.http.router import read_body, webhook_router
from temposaga.adapters.temporal.inbound import Replies
from temposaga.app.saga.contract import Context, Effect, ExecutionResult, Status

# the name of the metadata field holding `ctx.reference`, so that it meets no field of another system
REFERENCE = "temposaga_reference"
KEY_LIMIT = 255  # of the Idempotency-Key header of Stripe
WINDOW_SECONDS = 300
_REFUND = {"succeeded": Status.COMPLETED, "failed": Status.REFUSED, "canceled": Status.NO_EFFECT}


class PaymentProvider:
    """Idempotent by key: the same key never charges or refunds twice."""

    def __init__(self, webhook_secrets: Sequence[str] = ()) -> None:
        """Give two webhook secrets while one replaces the other. Without any, no webhook is taken."""
        self.webhook_secrets = tuple(webhook_secrets)
        # by `ctx.key`, as a lookup by metadata finds them; the idempotency key is what Stripe dedupes on
        self.charges: dict[str, dict[str, Any]] = {}
        self.refunds: dict[str, str] = {}
        self.refund_requests: dict[str, dict[str, Any]] = {}  # what was sent with each refund
        # money taken back, by payment id and then refund or dispute id: Stripe's `charge.amount_refunded`
        self.returned: dict[str, dict[str, int]] = {}

    async def submit(self, ctx: Context) -> ExecutionResult:
        charge = self.charges.setdefault(
            ctx.key,
            {
                "id": f"pay-{len(self.charges) + 1}",
                "amount": ctx.params["amount_minor"],
                "state": "pending",
                "at": time.time(),
                "idempotency_key": ctx.idempotency_key(KEY_LIMIT),
                "metadata": {REFERENCE: ctx.reference},
            },
        )
        return ExecutionResult(Status.PENDING, external_id=charge["id"])

    async def poll(self, ctx: Context) -> ExecutionResult:
        if ctx.key.endswith(".undo"):
            external_id = self.refunds.get(ctx.key)
            return (
                ExecutionResult(Status.COMPLETED, external_id=external_id)
                if external_id
                else ExecutionResult(Status.NOT_FOUND)
            )
        charge = self.charges.get(ctx.key)
        if charge is None:
            return ExecutionResult(Status.NOT_FOUND)
        if charge["state"] == "paid":
            return ExecutionResult(Status.COMPLETED, external_id=charge["id"], output={"payment_id": charge["id"]})
        if charge["state"] == "cancelled":
            return ExecutionResult(Status.NO_EFFECT, external_id=charge["id"])
        return ExecutionResult(Status.PENDING, external_id=charge["id"])

    async def cancel(self, ctx: Context) -> ExecutionResult:
        charge = self.charges.get(ctx.key)
        if charge is None:
            return ExecutionResult(Status.NOT_FOUND)
        if charge["state"] == "paid":
            return ExecutionResult(Status.COMPLETED, external_id=charge["id"], output={"payment_id": charge["id"]})
        charge["state"] = "cancelled"
        return ExecutionResult(Status.NO_EFFECT, external_id=charge["id"])

    async def compensate(self, ctx: Context) -> ExecutionResult:
        sent = {"idempotency_key": ctx.idempotency_key(KEY_LIMIT), "metadata": {REFERENCE: ctx.reference}}
        self.refund_requests.setdefault(ctx.key, sent)
        external_id = self.refunds.setdefault(ctx.key, f"refund-{len(self.refunds) + 1}")
        return ExecutionResult(Status.COMPLETED, external_id=external_id)

    def router(self, replies: Replies) -> APIRouter:
        """`POST /webhooks/stripe`, to include in the HTTP application."""
        router = webhook_router()

        @router.post("/webhooks/stripe")
        async def stripe_webhook(request: Request) -> Response:
            body = await read_body(request)
            if not self._signed(request.headers.get("stripe-signature", ""), body):
                return Response(status_code=401)
            await self._report(replies, json.loads(body))
            return Response(status_code=200)  # only now: the workflow has it

        return router

    async def _report(self, replies: Replies, event: dict[str, Any]) -> None:
        """Signal the workflow that asked for the payment this Stripe event is about."""
        kind, found = event["type"], event["data"]["object"]
        reference = (found.get("metadata") or {}).get(REFERENCE)
        undo = False
        if kind.startswith("payment_intent."):
            result = self._payment(kind, found)
        elif kind.startswith("refund."):
            result = self._money_back(_REFUND.get(found["status"], Status.PENDING), found)
        elif kind == "charge.dispute.funds_withdrawn":
            result = self._money_back(Status.COMPLETED, found, detail="dispute")
        else:
            return
        if result is None:
            return
        if not reference and not kind.startswith("payment_intent."):
            # made in the dashboard or by the bank: the payment it belongs to knows the reference
            reference, undo = self._reference_of(found.get("payment_intent")), True
        await replies.signal("task.payment.charge", reference, event["id"], result, undo=undo)

    def _signed(self, header: str, body: bytes) -> bool:
        """Check `Stripe-Signature`: HMAC-SHA256 of `timestamp.body`, no older than five minutes."""
        parts = [part.partition("=") for part in header.split(",")]
        timestamp = next((value for name, _, value in parts if name == "t"), "")
        given = [value.encode() for name, _, value in parts if name == "v1"]
        if not timestamp.isdecimal() or abs(int(time.time()) - int(timestamp)) > WINDOW_SECONDS:
            return False
        signed = timestamp.encode() + b"." + body
        expected = [hmac.new(s.encode(), signed, hashlib.sha256).hexdigest().encode() for s in self.webhook_secrets]
        return any(hmac.compare_digest(one, other) for one in expected for other in given)

    def _payment(self, kind: str, intent: dict[str, Any]) -> ExecutionResult | None:
        """One reference per payment: always that of the PaymentIntent, never of a Checkout Session or charge."""
        if kind == "payment_intent.succeeded":
            return ExecutionResult(Status.COMPLETED, external_id=intent["id"], output={"payment_id": intent["id"]})
        if kind == "payment_intent.canceled":
            return ExecutionResult(Status.NO_EFFECT, external_id=intent["id"])
        if kind in ("payment_intent.processing", "payment_intent.payment_failed"):
            # a declined payment is not refused: the customer may try again and succeed
            return ExecutionResult(Status.PENDING, external_id=intent["id"])
        return None

    def _money_back(self, status: Status, item: dict[str, Any], detail: str | None = None) -> ExecutionResult:
        """A refund or dispute: `completed` only once the whole payment was returned, `partial` until then."""
        payment_id = item.get("payment_intent")
        returned = self.returned.setdefault(str(payment_id), {})
        if status in (Status.REFUSED, Status.NO_EFFECT):
            returned.pop(item["id"], None)
        elif status is Status.COMPLETED:
            returned[item["id"]] = item["amount"]
            charge = self._charge_of(payment_id)
            total = sum(returned.values())
            # a payment that cannot be read is not known to be returned in full
            if charge is None or total < charge["amount"]:
                status = Status.PARTIAL
                of = f" of {charge['amount']}" if charge else ""
                detail = f"{detail or 'refund'}: {total}{of} returned, in minor units"
        return ExecutionResult(status, external_id=item["id"], detail=detail)

    def _charge_of(self, payment_id: str | None) -> dict[str, Any] | None:
        """A payment, as reading the PaymentIntent from Stripe gives it."""
        return next((charge for charge in self.charges.values() if charge["id"] == payment_id), None)

    def _reference_of(self, payment_id: str | None) -> str | None:
        charge = self._charge_of(payment_id)
        return charge["metadata"][REFERENCE] if charge else None

    async def list_effects(self, since: int) -> list[Effect]:
        """The provider's own books, for `temposaga reconcile --connectors`."""
        found = []
        for key, charge in self.charges.items():
            if charge["at"] < since:
                continue
            undone = f"{key}.undo" in self.refunds
            standing = {"paid": Status.COMPLETED, "pending": Status.PENDING}.get(charge["state"], Status.NO_EFFECT)
            data = {"payment_id": charge["id"]} if charge["state"] == "paid" else None
            result = Status.NO_EFFECT if undone else standing
            found.append(Effect(key, result, charge["id"], data, undone=undone))
        return found

    def pay(self, key: str) -> None:
        """The payer completes the payment."""
        self.charges[key]["state"] = "paid"
