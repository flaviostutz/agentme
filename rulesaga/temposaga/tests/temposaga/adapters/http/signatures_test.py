"""The signatures built by the stand-ins are the ones the official libraries of the providers accept."""

import json

import stripe
from Adyen.util import is_valid_hmac_notification
from paddle_billing.Notifications import Secret, Verifier

from providers import ADYEN_KEY, SECRET_HOOK, Adyen, Paddle, Stripe


def sent(party):
    party.charges["k"] = {"id": "p1"}
    party.sent["k"] = {"reference": "k~s", "metadata": {"reference0": "k~s"}}
    return party.deliver("paid", "k")


def test_stripe_library_accepts_the_signature():
    headers, body = sent(Stripe())
    event = stripe.Webhook.construct_event(body, headers["Stripe-Signature"], SECRET_HOOK)
    assert event["type"] == "payment_intent.succeeded"


def test_adyen_library_accepts_the_signature():
    _, body = sent(Adyen())
    assert is_valid_hmac_notification(json.loads(body), ADYEN_KEY)


def test_paddle_library_accepts_the_signature():
    headers, body = sent(Paddle())

    class Request:
        def __init__(self):
            self.headers, self.body = headers, body

    assert Verifier().verify(Request(), Secret(SECRET_HOOK))
