"""The saga step function: what to do next with one task instance.

It reads the *set* of evidence kinds, plus the latest progress report of the attempt in course,
so duplicates and the arrival order of answers cannot change the result.
"""

from enum import StrEnum
from typing import Any

from stateful_rules.app.facts.catalog import TaskType


class Step(StrEnum):
    """Next step of an instance."""

    NOTHING = "nothing"
    INVOKE = "invoke"
    STATUS = "status"
    WAIT_APPROVAL = "wait_approval"
    SETTLED = "settled"
    KEEP = "keep"
    ESCALATE = "escalate"
    CANCEL = "cancel"
    COMPENSATE = "compensate"
    STATUS_UNDO = "status_undo"


ANSWERS = ("applied", "not_applied", "refused", "not_found")
# the effect exists; `applied_invalid` means its reply could not be read
HAPPENED = frozenset({"applied", "applied_invalid"})
FAILED = frozenset({"not_applied", "refused"})


def kinds(instance: dict[str, Any]) -> set[str]:
    """Evidence kinds recorded on an instance."""
    return {e["kind"] for e in instance["evidence"]}


def last_of(instance: dict[str, Any], options: tuple[str, ...]) -> str | None:
    """Latest evidence among the given kinds."""
    return next((e["kind"] for e in reversed(instance["evidence"]) if e["kind"] in options), None)


def doubt(instance: dict[str, Any], task: TaskType) -> str | None:
    """Why a party that says "not found" is not believed. Sending again then needs an operator.

    Either it confirmed the same call before, or it has denied it `max_sends` times.
    """
    if instance["retired"] and kinds(instance) & HAPPENED:
        sent, confirmed, count = "undo_invoked", "undo_accepted", instance.get("undo_attempts", 0)
    else:
        sent, confirmed, count = "invoked", "accepted", instance.get("attempts", 0)
    # "resend" is the operator's approval of one more call
    latest = last_of(instance, (sent, confirmed, "not_found", "unknown", "not_sent", "resend"))
    if latest == "not_found" and confirmed in kinds(instance):
        return "forgotten_by_party"
    # without a status query, an unknown outcome is answered by sending again, so it counts too
    lost = latest in ("not_found", "not_sent") or (latest == "unknown" and not task.supports_status)
    return "never_arrives" if lost and count >= task.max_sends else None


def _live_step(instance: dict[str, Any], task: TaskType, seen: set[str]) -> Step:
    if "applied" in seen or (seen & FAILED and "applied_invalid" not in seen):
        return Step.NOTHING
    if "applied_invalid" in seen:
        return Step.STATUS  # never send again; a corrected connector may read the reply
    if "invoked" not in seen:
        needs = task.effect == "irreversible" and task.on_change == "approval" and instance.get("repeats", False)
        return Step.WAIT_APPROVAL if needs and "approved" not in seen else Step.INVOKE
    latest = last_of(instance, ("invoked", "accepted", "not_found", "unknown", "not_sent", "resend"))
    # it is proven, or without a status query assumed, that the call did not arrive: send again, same key
    resend = latest in ("not_found", "not_sent", "resend") or (latest == "unknown" and not task.supports_status)
    if resend and not doubt(instance, task):
        return Step.INVOKE
    if task.supports_status:
        return Step.STATUS
    # nothing to ask: wait for an operator, or for the answer of the running call or the party
    return Step.WAIT_APPROVAL if doubt(instance, task) else Step.NOTHING


def _undo_step(instance: dict[str, Any], task: TaskType, seen: set[str]) -> Step:
    if task.effect != "mutating":
        return Step.SETTLED
    if seen & FAILED and "undo_invoked" not in seen:
        # reported as done and as failed: undoing what did not happen gives money away, so ask first
        fate = last_of(instance, ("confirmed", "denied"))
        if fate != "confirmed":
            return Step.SETTLED if fate == "denied" else Step.STATUS
    latest = last_of(instance, ("undo_invoked", "undo_accepted", "not_found", "unknown", "not_sent", "resend"))
    # a commit stops an undo that was not sent or did not happen, never the follow-up of a running one
    missing = latest in ("not_found", "not_sent")
    if "final" in seen and ("undo_invoked" not in seen or "undo_refused" in seen or missing):
        return Step.KEEP
    if "undo_refused" in seen or not task.supports_compensate:
        return Step.ESCALATE
    if "undo_invoked" not in seen:
        waits = task.compensation == "approval" and "approved" not in seen
        return Step.WAIT_APPROVAL if waits else Step.COMPENSATE
    again = latest in ("not_found", "not_sent", "resend") and not doubt(instance, task)
    return Step.COMPENSATE if again else Step.STATUS_UNDO


def _abandon_step(instance: dict[str, Any], task: TaskType, seen: set[str]) -> Step:
    """Retired without a known effect: make sure there is none."""
    never_happened = "invoked" not in seen or seen & FAILED
    latest = last_of(instance, ("invoked", "cancel_invoked", "not_sent", *ANSWERS))
    unsent = latest == "not_sent" and not seen & {"accepted", "unknown"}  # no worker ever took a call
    gone = latest == "not_found" and ("accepted" not in seen or "cancel_invoked" in seen)
    # a call that was confirmed and never cancelled does not just disappear
    if never_happened or unsent or gone:
        return Step.SETTLED
    # a cancel call that got lost is repeated once the request is known to be still pending
    lost = last_of(instance, ("cancel_invoked", "cancel_unknown")) == "cancel_unknown"
    pending = last_of(instance, ("cancel_unknown", "accepted")) == "accepted"
    if task.supports_cancel and ("cancel_invoked" not in seen or (lost and pending)):
        return Step.CANCEL
    return Step.SETTLED if task.effect == "read_only" else Step.STATUS


def next_step(instance: dict[str, Any], task: TaskType) -> Step:
    """Decide the next step of one instance."""
    seen = kinds(instance)
    # an undo reported both as done and as refused is not done
    undone = "undo_applied" in seen and "undo_refused" not in seen
    if "settled" in seen or (instance["retired"] and undone):
        return Step.SETTLED
    if not instance["retired"]:
        return _live_step(instance, task, seen)
    return _undo_step(instance, task, seen) if seen & HAPPENED else _abandon_step(instance, task, seen)


def step_of(instance: dict[str, Any], task: TaskType) -> Step:
    """Apply the task type's own step function when it declares one."""
    return (task.step or next_step)(instance, task)
