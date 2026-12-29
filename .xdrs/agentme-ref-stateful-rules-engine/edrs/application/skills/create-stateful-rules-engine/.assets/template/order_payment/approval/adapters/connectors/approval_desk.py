"""Connector of the approval aggregate: an in-memory stand-in for a human task list."""

from typing import Any

from stateful_rules.app.saga.contract import Context, Outcome, Result


class ApprovalDesk:
    """A list of decisions to be taken by people. A pending task is `accepted`."""

    def __init__(self) -> None:
        self.tasks: dict[str, dict[str, Any] | None] = {}

    async def request(self, ctx: Context) -> Outcome:
        self.tasks.setdefault(ctx.key, None)
        return Outcome(Result.ACCEPTED, ref=ctx.key)

    async def status(self, ctx: Context) -> Outcome:
        if ctx.key not in self.tasks:
            return Outcome(Result.NOT_FOUND)
        decision = self.tasks[ctx.key]
        if decision is None:
            return Outcome(Result.ACCEPTED, ref=ctx.key)
        return Outcome(Result.APPLIED, ref=ctx.key, data=decision)

    async def cancel(self, ctx: Context) -> Outcome:
        self.tasks.pop(ctx.key, None)
        return Outcome(Result.NOT_APPLIED, ref=ctx.key)

    async def compensate(self, ctx: Context) -> Outcome:
        return Outcome(Result.APPLIED, ref=ctx.key)

    def decide(self, key: str, decision: str, approver: str) -> None:
        """A person approves or rejects."""
        self.tasks[key] = {"decision": decision, "approver": approver}
