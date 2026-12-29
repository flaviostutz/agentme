"""Connector of the payment aggregate: an in-memory stand-in for Stripe; it calls nothing outside."""

import time
from typing import Any

from stateful_rules.app.saga.contract import Context, Effect, Outcome, Result


class PaymentProvider:
    """Idempotent by key: the same key never charges or refunds twice."""

    def __init__(self) -> None:
        self.charges: dict[str, dict[str, Any]] = {}
        self.refunds: dict[str, str] = {}
        self.tokens: dict[str, str] = {}

    async def request(self, ctx: Context) -> Outcome:
        charge = self.charges.setdefault(
            ctx.key,
            {
                "id": f"pay-{len(self.charges) + 1}",
                "amount": ctx.params["amount_minor"],
                "state": "pending",
                "at": time.time(),
            },
        )
        self.tokens[ctx.instance_id] = ctx.reply_token
        return Outcome(Result.ACCEPTED, ref=charge["id"])

    async def status(self, ctx: Context) -> Outcome:
        if ctx.key.endswith(".undo"):
            ref = self.refunds.get(ctx.key)
            return Outcome(Result.APPLIED, ref=ref) if ref else Outcome(Result.NOT_FOUND)
        charge = self.charges.get(ctx.key)
        if charge is None:
            return Outcome(Result.NOT_FOUND)
        if charge["state"] == "paid":
            return Outcome(Result.APPLIED, ref=charge["id"], data={"payment_id": charge["id"]})
        if charge["state"] == "cancelled":
            return Outcome(Result.NOT_APPLIED, ref=charge["id"])
        return Outcome(Result.ACCEPTED, ref=charge["id"])

    async def cancel(self, ctx: Context) -> Outcome:
        charge = self.charges.get(ctx.key)
        if charge is None:
            return Outcome(Result.NOT_FOUND)
        if charge["state"] == "paid":
            return Outcome(Result.APPLIED, ref=charge["id"], data={"payment_id": charge["id"]})
        charge["state"] = "cancelled"
        return Outcome(Result.NOT_APPLIED, ref=charge["id"])

    async def compensate(self, ctx: Context) -> Outcome:
        ref = self.refunds.setdefault(ctx.key, f"refund-{len(self.refunds) + 1}")
        return Outcome(Result.APPLIED, ref=ref)

    async def list_effects(self, since: int) -> list[Effect]:
        """The provider's own books, for `stateful-rules reconcile --connectors`."""
        found = []
        for key, charge in self.charges.items():
            if charge["at"] < since:
                continue
            undone = f"{key}.undo" in self.refunds
            standing = {"paid": Result.APPLIED, "pending": Result.ACCEPTED}.get(charge["state"], Result.NOT_APPLIED)
            data = {"payment_id": charge["id"]} if charge["state"] == "paid" else None
            result = Result.NOT_APPLIED if undone else standing
            found.append(Effect(key, result, charge["id"], data, undone=undone))
        return found

    def pay(self, key: str) -> None:
        """The payer completes the payment."""
        self.charges[key]["state"] = "paid"
