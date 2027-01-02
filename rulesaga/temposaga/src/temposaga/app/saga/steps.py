"""The steps a task instance can be in; apart from `step.py`, which needs the catalog."""

from enum import StrEnum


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


STEPS = tuple(step.value for step in Step)
