"""Connector of the payment aggregate: an in-memory stand-in for Stripe; it calls nothing outside."""

import time
from typing import Any

from temposaga.app.saga.contract import Context, Effect, ExecutionResult, Status


class PaymentProvider:
    """Idempotent by key: the same key never charges or refunds twice."""

    def __init__(self) -> None:
        self.charges: dict[str, dict[str, Any]] = {}
        self.refunds: dict[str, str] = {}
        self.tokens: dict[str, str] = {}

    async def submit(self, ctx: Context) -> ExecutionResult:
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
        return ExecutionResult(Status.PENDING, external_id=charge["id"])

    async def poll(self, ctx: Context) -> ExecutionResult:
        if ctx.key.endswith(".undo"):
            external_id = self.refunds.get(ctx.key)
            return ExecutionResult(Status.COMPLETED, external_id=external_id) if external_id else ExecutionResult(Status.NOT_FOUND)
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
        external_id = self.refunds.setdefault(ctx.key, f"refund-{len(self.refunds) + 1}")
        return ExecutionResult(Status.COMPLETED, external_id=external_id)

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
