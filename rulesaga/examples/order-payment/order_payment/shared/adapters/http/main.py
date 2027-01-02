"""The HTTP application: it mounts the webhook route of every connector that has one.

Give `create_app` connectors built with their webhook secrets and a `Replies` on a connected Temporal
client, `Replies(Sessions(client, TEMPO), reply_secret)`, and serve the result with any ASGI server.
"""

from fastapi import FastAPI

from order_payment.approval.adapters.connectors.approval_desk import ApprovalDesk
from order_payment.payment.adapters.connectors.stripe import PaymentProvider
from temposaga.adapters.temporal.inbound import Replies


def create_app(replies: Replies, stripe: PaymentProvider, desk: ApprovalDesk) -> FastAPI:
    """Each connector brings its own route."""
    app = FastAPI()
    app.include_router(stripe.router(replies))
    app.include_router(desk.router(replies))
    return app
