"""Invariants every step function and connector must keep."""

import dataclasses
from collections.abc import Callable
from itertools import combinations
from typing import Any

from stateful_rules.app.facts.catalog import TaskType
from stateful_rules.app.saga.contract import Context, Lister, Result
from stateful_rules.app.saga.step import HAPPENED, Step, step_of

EVIDENCE = (
    "invoked",
    "accepted",
    "applied",
    "not_applied",
    "refused",
    "not_found",
    "applied_invalid",
    "unknown",
    "cancel_invoked",
    "cancel_unknown",
    "undo_invoked",
    "not_sent",
    "undo_accepted",
    "undo_applied",
    "undo_refused",
    "approved",
    "settled",
    "final",
    "resend",
    "confirmed",
    "denied",
)


def _violations(seen: tuple[str, ...], step: Step, *, retired: bool, mutating: bool) -> list[str]:
    found = []
    if step is Step.INVOKE and (retired or {"applied", "applied_invalid", "refused", "settled"} & set(seen)):
        found.append("invokes a task that is unwanted or already answered")
    if step is Step.COMPENSATE and (not HAPPENED & set(seen) or not retired):
        found.append("undoes an effect that is wanted or unconfirmed")
    if step is Step.CANCEL and not retired:
        found.append("cancels a wanted task")
    if "settled" in seen and step is not Step.SETTLED:
        found.append("ignores an operator settlement")
    stands = retired and mutating and HAPPENED & set(seen) and "settled" not in seen
    stands = stands and ("undo_applied" not in seen or "undo_refused" in seen) and "denied" not in seen
    if stands and step in (Step.NOTHING, Step.SETTLED):
        found.append("forgets an effect that happened")
    return found


def check_step_function(task: TaskType, *, max_evidence: int = 5) -> list[str]:
    """Try every combination of up to `max_evidence` evidence kinds; return violations."""
    found = []
    for size in range(max_evidence + 1):
        for seen in combinations(EVIDENCE, size):
            for retired in (False, True):
                evidence = [{"kind": kind, "at": 0, "ref": None} for kind in seen]
                instance = {"repeats": False, "retired": retired, "evidence": evidence}
                step = step_of(instance, task)
                found += [
                    f"{task.name} retired={retired} {seen}: {v}"
                    for v in _violations(seen, step, retired=retired, mutating=task.effect == "mutating")
                ]
    return found


async def check_connector(connector: Any, context: Context) -> list[str]:
    """Invoke once against a sandbox of the external party; return violations.

    `context.key` must be unused. The connector is invoked twice with the same key. What the connector
    does not implement is not checked.
    """
    found = []
    status = getattr(connector, "status", None)
    if status and (await status(context)).result is not Result.NOT_FOUND:
        found.append("status of an unknown key must be not_found")
    first = await connector.invoke(context)
    second = await connector.invoke(context)
    if first.ref != second.ref:
        found.append("the same key must not create a second effect")
    if status and (await status(context)).result not in (Result.ACCEPTED, Result.APPLIED, Result.REFUSED):
        found.append("status after a call must report it")
    return found


async def check_undo(connector: Any, context: Context, happen: Callable[[str], object] | None = None) -> list[str]:
    """Cancel one request and undo another one against a sandbox; return violations.

    `context.key` must be unused. When requests stay pending, `happen(key)` must make the effect real, for
    example with the sandbox's own test function. Also checks `list_effects` when the connector has it.
    """
    stopped = dataclasses.replace(context, key=f"{context.key}-c")
    kept = dataclasses.replace(context, key=f"{context.key}-u")
    found = await _check_cancel(connector, stopped) if hasattr(connector, "cancel") else []
    if not hasattr(connector, "compensate"):
        return found
    sent = await connector.invoke(kept)
    if happen is not None:
        happen(kept.key)
    if (await connector.status(kept)).result is not Result.APPLIED:
        return [*found, "the effect did not happen, so its undo was not checked: pass `happen`"]
    undo = dataclasses.replace(kept, key=f"{kept.key}.undo", ref=sent.ref)
    if (await connector.status(undo)).result is not Result.NOT_FOUND:
        found.append("status of an undo that was never sent must be not_found")
    first = await connector.compensate(undo)
    second = await connector.compensate(undo)
    if first.ref != second.ref:
        found.append("the same undo key must not undo twice")
    if (await connector.status(undo)).result not in (Result.ACCEPTED, Result.APPLIED):
        found.append("status after an undo must report it")
    if isinstance(connector, Lister):
        listed = {effect.key: effect for effect in await connector.list_effects(0)}
        if kept.key not in listed or not listed[kept.key].undone or listed[kept.key].result is Result.APPLIED:
            found.append("the list must show an undone effect as undone and not_applied")
        if stopped.key in listed and listed[stopped.key].result is Result.APPLIED:
            found.append("the list must not show a cancelled request as applied")
    return found


async def _check_cancel(connector: Any, context: Context) -> list[str]:
    await connector.invoke(context)
    fate = (await connector.cancel(context)).result
    status = (await connector.status(context)).result
    if fate is Result.NOT_APPLIED and status not in (Result.NOT_APPLIED, Result.NOT_FOUND):
        return ["a cancel that says not_applied must be confirmed by the status"]
    if fate is Result.APPLIED and status is not Result.APPLIED:
        return ["a cancel that says applied must be confirmed by the status"]
    return []
