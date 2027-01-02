"""Keys and references that a party stores for a request."""

import re

import pytest

from temposaga.app.saga.contract import (
    Context,
    join_fields,
    make_reference,
    new_id,
    read_reference,
    split_fields,
)

SECRET = "s" * 32
KEY = "ord-1.e1.payment.charge.o1.1-146bbb94"


def context(key: str) -> Context:
    return Context("ord-1", KEY, key)


@pytest.mark.parametrize("limit", [22, 38, 64, 255])
def test_idempotency_key_fits_the_limit_and_has_only_letters_and_digits(limit):
    found = context(KEY).idempotency_key(limit)
    assert len(found) == min(limit, 32)
    assert re.fullmatch("[A-Za-z0-9]+", found)
    assert found == context(KEY).idempotency_key(limit)  # a resend carries the same one


def test_an_undo_has_its_own_idempotency_key_and_a_short_limit_is_refused():
    assert context(KEY).idempotency_key() != context(f"{KEY}.undo").idempotency_key()
    with pytest.raises(ValueError, match="at least 22"):
        context(KEY).idempotency_key(21)


def test_a_reference_is_read_back_only_as_it_was_made():
    for key in (KEY, f"{KEY}.undo"):
        assert read_reference(SECRET, make_reference(SECRET, key)) == key
    made = make_reference(SECRET, KEY)
    assert read_reference("x" * 32, made) is None
    for altered in (made.replace("ord-1", "ord-2"), made[:-1], KEY, "", "~"):
        assert read_reference(SECRET, altered) is None


def test_a_value_is_spread_over_fields_and_joined_again():
    value = "a" * 200
    fields = split_fields(value, 80)
    assert [len(v) for v in fields.values()] == [80, 80, 40]
    assert join_fields(fields) == value
    assert not join_fields({})


def test_new_ids_are_short_and_differ():
    assert len({new_id() for _ in range(100)}) == 100
    assert re.fullmatch("[A-Za-z0-9]{16}", new_id())
