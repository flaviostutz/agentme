"""The saga step function: what to do next with one task instance.

It reads the *set* of evidence kinds, plus the latest progress report of the attempt in course,
so duplicates and the arrival order of answers cannot change the result.
"""

from enum import StrEnum
from typing import Any

from rulesaga.app.facts.catalog import TaskType


class Step(StrEnum):
    """Next step of an instance."""

    NOTHING = "nothing"
    SUBMIT = "submit"
    POLL = "poll"
    WAIT_APPROVAL = "wait_approval"
    SETTLED = "settled"
    KEEP = "keep"
    ESCALATE = "escalate"
    CANCEL = "cancel"
    COMPENSATE = "compensate"
    POLL_UNDO = "poll_undo"


ANSWERS = ("completed", "partial", "no_effect", "refused", "not_found")
# the effect exists; `applied_invalid` means its reply could not be read
HAPPENED = frozenset({"completed", "partial", "completed_invalid"})
# an undo that leaves the effect, or part of it, in place
UNDO_FAILED = frozenset({"undo_refused", "undo_partial"})
FAILED = frozenset({"no_effect", "refused"})


def kinds(instance: dict[str, Any]) -> set[str]:
    """Evidence kinds recorded on an instance."""
    return {e["kind"] for e in instance["evidence"]}


def last_of(instance: dict[str, Any], options: tuple[str, ...]) -> str | None:
    """Latest evidence among the given kinds."""
    return next((e["kind"] for e in reversed(instance["evidence"]) if e["kind"] in options), None)


def partial_wanted(instance: dict[str, Any]) -> bool:
    """A wanted task whose effect happened only in part, until an operator accepts or undoes it."""
    seen = kinds(instance)
    return not instance["retired"] and "partial" in seen and "completed" not in seen


def doubt(instance: dict[str, Any], task: TaskType) -> str | None:
    """Why a party that says "not found" is not believed. Sending again then needs an operator.

    Either it confirmed the same call before, or it has denied it `max_sends` times.
    """
    if instance["retired"] and kinds(instance) & HAPPENED:
        sent, confirmed, count = "undo_submitted", "undo_pending", instance.get("undo_attempts", 0)
    else:
        sent, confirmed, count = "submitted", "pending", instance.get("attempts", 0)
    # "resend" is the operator's approval of one more call
    latest = last_of(instance, (sent, confirmed, "not_found", "unknown", "not_sent", "resend"))
    if latest == "not_found" and confirmed in kinds(instance):
        return "forgotten_by_party"
    # without a poll, an unknown outcome is answered by sending again, so it counts too
    lost = latest in ("not_found", "not_sent") or (latest == "unknown" and not task.supports_poll)
    return "never_arrives" if lost and count >= task.max_sends else None


def _live_step(instance: dict[str, Any], task: TaskType, seen: set[str]) -> Step:
    if seen & {"completed", "partial"} or (seen & FAILED and "completed_invalid" not in seen):
        return Step.NOTHING
    if "completed_invalid" in seen:
        return Step.POLL  # never send again; a corrected connector may read the reply
    if "submitted" not in seen:
        needs = task.effect == "irreversible" and task.on_change == "approval" and instance.get("repeats", False)
        return Step.WAIT_APPROVAL if needs and "approved" not in seen else Step.SUBMIT
    latest = last_of(instance, ("submitted", "pending", "not_found", "unknown", "not_sent", "resend"))
    # it is proven, or without a poll assumed, that the call did not arrive: send again, same key
    resend = latest in ("not_found", "not_sent", "resend") or (latest == "unknown" and not task.supports_poll)
    if resend and not doubt(instance, task):
        return Step.SUBMIT
    if task.supports_poll:
        return Step.POLL
    # nothing to ask: wait for an operator, or for the answer of the running call or the party
    return Step.WAIT_APPROVAL if doubt(instance, task) else Step.NOTHING


def _undo_step(instance: dict[str, Any], task: TaskType, seen: set[str]) -> Step:
    if task.effect != "mutating":
        return Step.SETTLED
    if seen & FAILED and "undo_submitted" not in seen:
        # reported as done and as failed: undoing what did not happen gives money away, so ask first
        fate = last_of(instance, ("confirmed", "denied"))
        if fate != "confirmed":
            return Step.SETTLED if fate == "denied" else Step.POLL
    latest = last_of(instance, ("undo_submitted", "undo_pending", "not_found", "unknown", "not_sent", "resend"))
    # a commit stops an undo that was not sent or did not happen, never the follow-up of a running one
    missing = latest in ("not_found", "not_sent")
    if "final" in seen and ("undo_submitted" not in seen or seen & UNDO_FAILED or missing):
        return Step.KEEP
    if seen & UNDO_FAILED or not task.supports_compensate:
        return Step.ESCALATE
    if "undo_submitted" not in seen:
        waits = task.compensation == "approval" and "approved" not in seen
        return Step.WAIT_APPROVAL if waits else Step.COMPENSATE
    again = latest in ("not_found", "not_sent", "resend") and not doubt(instance, task)
    return Step.COMPENSATE if again else Step.POLL_UNDO


def _abandon_step(instance: dict[str, Any], task: TaskType, seen: set[str]) -> Step:
    """Retired without a known effect: make sure there is none."""
    never_happened = "submitted" not in seen or seen & FAILED
    latest = last_of(instance, ("submitted", "cancel_invoked", "not_sent", *ANSWERS))
    unsent = latest == "not_sent" and not seen & {"pending", "unknown"}  # no worker ever took a call
    gone = latest == "not_found" and ("pending" not in seen or "cancel_invoked" in seen)
    # a call that was confirmed and never cancelled does not just disappear
    if never_happened or unsent or gone:
        return Step.SETTLED
    # a cancel call that got lost is repeated once the request is known to be still pending
    lost = last_of(instance, ("cancel_invoked", "cancel_unknown")) == "cancel_unknown"
    pending = last_of(instance, ("cancel_unknown", "pending")) == "pending"
    if task.supports_cancel and ("cancel_invoked" not in seen or (lost and pending)):
        return Step.CANCEL
    return Step.SETTLED if task.effect == "read_only" else Step.POLL


def next_step(instance: dict[str, Any], task: TaskType) -> Step:
    """Decide the next step of one instance."""
    seen = kinds(instance)
    # an undo reported both as done and as refused is not done
    undone = "undo_completed" in seen and not seen & UNDO_FAILED
    if "settled" in seen or (instance["retired"] and undone):
        return Step.SETTLED
    if not instance["retired"]:
        return _live_step(instance, task, seen)
    return _undo_step(instance, task, seen) if seen & HAPPENED else _abandon_step(instance, task, seen)


def step_of(instance: dict[str, Any], task: TaskType) -> Step:
    """Apply the task type's own step function when it declares one."""
    return (task.step or next_step)(instance, task)
