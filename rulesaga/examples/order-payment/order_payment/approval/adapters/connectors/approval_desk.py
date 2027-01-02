"""Connector of the approval aggregate: an in-memory stand-in for a human task list."""

from typing import Any

from temposaga.app.saga.contract import Context, ExecutionResult, Status


class ApprovalDesk:
    """A list of decisions to be taken by people. A pending task is `accepted`."""

    def __init__(self) -> None:
        self.tasks: dict[str, dict[str, Any] | None] = {}

    async def submit(self, ctx: Context) -> ExecutionResult:
        self.tasks.setdefault(ctx.key, None)
        return ExecutionResult(Status.PENDING, external_id=ctx.key)

    async def poll(self, ctx: Context) -> ExecutionResult:
        if ctx.key not in self.tasks:
            return ExecutionResult(Status.NOT_FOUND)
        decision = self.tasks[ctx.key]
        if decision is None:
            return ExecutionResult(Status.PENDING, external_id=ctx.key)
        return ExecutionResult(Status.COMPLETED, external_id=ctx.key, output=decision)

    async def cancel(self, ctx: Context) -> ExecutionResult:
        self.tasks.pop(ctx.key, None)
        return ExecutionResult(Status.NO_EFFECT, external_id=ctx.key)

    async def compensate(self, ctx: Context) -> ExecutionResult:
        return ExecutionResult(Status.COMPLETED, external_id=ctx.key)

    def decide(self, key: str, decision: str, approver: str) -> None:
        """A person approves or rejects."""
        self.tasks[key] = {"decision": decision, "approver": approver}
