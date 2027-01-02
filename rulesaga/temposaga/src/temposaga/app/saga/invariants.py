"""Invariants every step function and connector must keep."""

import dataclasses
from collections.abc import Callable
from itertools import combinations
from typing import Any

from temposaga.app.facts.catalog import TaskType
from temposaga.app.saga.contract import Context, Lister, Status
from temposaga.app.saga.step import HAPPENED, UNDO_FAILED, Step, step_of

EVIDENCE = (
    "submitted",
    "pending",
    "completed",
    "partial",
    "no_effect",
    "refused",
    "not_found",
    "completed_invalid",
    "unknown",
    "cancel_invoked",
    "cancel_unknown",
    "undo_submitted",
    "not_sent",
    "undo_pending",
    "undo_completed",
    "undo_refused",
    "undo_partial",
    "approved",
    "settled",
    "final",
    "resend",
    "confirmed",
    "denied",
)


def _violations(seen: tuple[str, ...], step: Step, *, retired: bool, mutating: bool) -> list[str]:
    found = []
    if step is Step.SUBMIT and (
        retired or {"completed", "partial", "completed_invalid", "refused", "settled"} & set(seen)
    ):
        found.append("invokes a task that is unwanted or already answered")
    if step is Step.COMPENSATE and (not HAPPENED & set(seen) or not retired):
        found.append("undoes an effect that is wanted or unconfirmed")
    if step is Step.CANCEL and not retired:
        found.append("cancels a wanted task")
    if "settled" in seen and step is not Step.SETTLED:
        found.append("ignores an operator settlement")
    stands = retired and mutating and HAPPENED & set(seen) and "settled" not in seen
    stands = stands and ("undo_completed" not in seen or UNDO_FAILED & set(seen)) and "denied" not in seen
    if stands and step in (Step.NOTHING, Step.SETTLED):
        found.append("forgets an effect that happened")
    return found


def check_step_function(task: TaskType, *, max_evidence: int = 5) -> list[str]:
    """Try every combination of up to `max_evidence` evidence kinds; return violations."""
    found = []
    for size in range(max_evidence + 1):
        for seen in combinations(EVIDENCE, size):
            for retired in (False, True):
                evidence = [{"kind": kind, "at": 0, "external_id": None} for kind in seen]
                instance = {"repeats": False, "retired": retired, "evidence": evidence}
                step = step_of(instance, task)
                found += [
                    f"{task.name} retired={retired} {seen}: {v}"
                    for v in _violations(seen, step, retired=retired, mutating=task.effect == "mutating")
                ]
    return found


async def check_connector(connector: Any, context: Context) -> list[str]:
    """Submit once against a sandbox of the external party; return violations.

    `context.key` must be unused. The connector is submitted twice with the same key. What the connector
    does not implement is not checked.
    """
    found = []
    status = getattr(connector, "poll", None)
    if status and (await status(context)).status is not Status.NOT_FOUND:
        found.append("status of an unknown key must be not_found")
    first = await connector.submit(context)
    second = await connector.submit(context)
    if first.external_id != second.external_id:
        found.append("the same key must not create a second effect")
    if status and (await status(context)).status not in (
        Status.PENDING,
        Status.COMPLETED,
        Status.PARTIAL,
        Status.REFUSED,
    ):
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
    sent = await connector.submit(kept)
    if happen is not None:
        happen(kept.key)
    if (await connector.poll(kept)).status not in (Status.COMPLETED, Status.PARTIAL):
        return [*found, "the effect did not happen, so its undo was not checked: pass `happen`"]
    undo = dataclasses.replace(kept, key=f"{kept.key}.undo", external_id=sent.external_id)
    if (await connector.poll(undo)).status is not Status.NOT_FOUND:
        found.append("status of an undo that was never sent must be not_found")
    first = await connector.compensate(undo)
    second = await connector.compensate(undo)
    if first.external_id != second.external_id:
        found.append("the same undo key must not undo twice")
    if (await connector.poll(undo)).status not in (Status.PENDING, Status.COMPLETED):
        found.append("status after an undo must report it")
    if isinstance(connector, Lister):
        listed = {effect.key: effect for effect in await connector.list_effects(0)}
        if kept.key not in listed or not listed[kept.key].undone or listed[kept.key].status is not Status.NO_EFFECT:
            found.append("the list must show an undone effect as undone and no_effect")
        if stopped.key in listed and listed[stopped.key].status is Status.COMPLETED:
            found.append("the list must not show a cancelled request as completed")
    return found


async def _check_cancel(connector: Any, context: Context) -> list[str]:
    await connector.submit(context)
    fate = (await connector.cancel(context)).status
    status = (await connector.poll(context)).status
    if fate is Status.NO_EFFECT and status not in (Status.NO_EFFECT, Status.NOT_FOUND):
        return ["a cancel that says no_effect must be confirmed by the status"]
    if fate in (Status.COMPLETED, Status.PARTIAL) and status is not fate:
        return ["a cancel that says completed must be confirmed by the status"]
    return []
