"""Stand-ins for payment providers, each with the webhook route a project would write in its connector.

Every party also plays the provider: `deliver` builds the webhook it would send, signed as it documents.
The shapes follow the documentation of each provider; none was tried against a live account.
"""

import base64
import hashlib
import hmac
import json
import time
from typing import Any

from fastapi import APIRouter, Request, Response
from fastapi.responses import PlainTextResponse
from order_payment.payment.adapters.connectors.stripe import REFERENCE, PaymentProvider
from starlette.datastructures import Headers

from temposaga.adapters.http.router import read_body, webhook_router
from temposaga.adapters.temporal.inbound import Replies
from temposaga.app.saga.contract import Context, ExecutionResult, Status, join_fields, split_fields

TASK = "task.payment.charge"

SECRET_HOOK = "whsec_" + "s" * 40
ADYEN_KEY = "44782DEF547AAA06C910C43932B1EB0C71FC68D9D0C057550C48EC2ACF6BA056"
Delivery = tuple[dict[str, str], bytes]


def _hmac(secret: str, data: bytes) -> str:
    return hmac.new(secret.encode(), data, hashlib.sha256).hexdigest()


def _recent(timestamp: str) -> bool:
    return timestamp.isdecimal() and abs(int(time.time()) - int(timestamp)) <= 300


class Party(PaymentProvider):
    """A provider that answers refunds later, as most do. `ident` is its payment id."""

    key_limit = 255
    ack = ""

    def router(self, replies: Replies) -> APIRouter:
        """`POST /webhooks/<name of the provider>`."""
        router = webhook_router()

        @router.post(f"/webhooks/{type(self).__name__.lower()}")
        async def webhook(request: Request) -> Response:
            body = await read_body(request)
            if not self.signed(request.headers, body):
                return Response(status_code=401)
            await self.report(replies, body)
            return PlainTextResponse(self.ack) if self.ack else Response(status_code=200)

        return router

    def signed(self, headers: Headers, body: bytes) -> bool:
        raise NotImplementedError

    async def report(self, replies: Replies, body: bytes) -> None:
        raise NotImplementedError

    def __init__(self) -> None:
        super().__init__((SECRET_HOOK,))
        self.sent: dict[str, dict[str, Any]] = {}  # what each request carried to the provider

    async def submit(self, ctx: Context) -> ExecutionResult:
        answer = await super().submit(ctx)
        self.sent.setdefault(ctx.key, self.carried(ctx))
        return answer

    async def compensate(self, ctx: Context) -> ExecutionResult:
        self.sent.setdefault(ctx.key, self.carried(ctx))
        self.refunds[ctx.key] = f"re-{ctx.external_id}"
        return ExecutionResult(Status.PENDING, external_id=self.refunds[ctx.key])

    async def poll(self, ctx: Context) -> ExecutionResult:
        if ctx.key.endswith(".undo"):
            found = self.refunds.get(ctx.key)
            return ExecutionResult(Status.PENDING, external_id=found) if found else ExecutionResult(Status.NOT_FOUND)
        return await super().poll(ctx)

    def carried(self, ctx: Context) -> dict[str, Any]:
        return {"idempotency_key": ctx.idempotency_key(self.key_limit), "reference": ctx.reference}

    def ident(self, key: str) -> str:
        return self.charges[key.removesuffix(".undo")]["id"]

    def lookup(self, payment_id: str | None) -> str | None:
        """Reading the payment back from the provider gives its reference."""
        return next((self.sent[k]["reference"] for k, c in self.charges.items() if c["id"] == payment_id), None)

    def deliver(self, kind: str, key: str, number: int = 1) -> Delivery:
        """The webhook for `kind`: paid, declined, refunded, dashboard_refund or foreign."""
        raise NotImplementedError


class Stripe(Party):
    """The connector of the example, as it is: only the webhooks of Stripe are built here."""

    router = PaymentProvider.router  # its own route, not the one of the stand-ins

    def carried(self, ctx: Context) -> dict[str, Any]:
        return {"idempotency_key": ctx.idempotency_key(255), "reference": ctx.reference}

    def deliver(self, kind: str, key: str, number: int = 1) -> Delivery:
        meta = {REFERENCE: self.sent[key]["reference"]} if key in self.sent else {}
        payment = self.ident(key) if key in self.sent else "pi_unknown"
        amount = self.charges[key.removesuffix(".undo")].get("amount", 0) if key in self.sent else 0
        whole = {"status": "succeeded", "amount": amount, "payment_intent": payment}
        event, found = {
            "paid": ("payment_intent.succeeded", {"id": payment, "metadata": meta}),
            "declined": ("payment_intent.payment_failed", {"id": payment, "metadata": meta}),
            "refunded": ("refund.updated", {"id": f"re-{payment}", "metadata": meta, **whole}),
            "dashboard_refund": ("refund.updated", {"id": "re_dash", "metadata": {}, **whole}),
            "partial_refund": ("refund.updated", {"id": "re_part", "metadata": {}, **whole, "amount": amount // 2}),
            "foreign": ("payment_intent.succeeded", {"id": "pi_other", "metadata": {}}),
        }[kind]
        body = json.dumps({"id": f"evt_{kind}_{number}", "type": event, "data": {"object": found}}).encode()
        now = int(time.time())
        signature = _hmac(SECRET_HOOK, f"{now}.".encode() + body)
        return {"Stripe-Signature": f"t={now},v1={signature}"}, body


def adyen_signature(item: dict[str, Any]) -> str:
    """The HMAC of Adyen's standard webhooks, over eight fields of one item."""
    amount = item["amount"]
    fields = [
        item.get("pspReference", ""),
        item.get("originalReference", ""),
        item.get("merchantAccountCode", ""),
        item.get("merchantReference", ""),
        str(amount["value"]),
        amount["currency"],
        item.get("eventCode", ""),
        item.get("success", ""),
    ]
    mac = hmac.new(bytes.fromhex(ADYEN_KEY), ":".join(fields).encode(), hashlib.sha256)
    return base64.b64encode(mac.digest()).decode()


class Adyen(Party):
    """Keys up to 64 characters, metadata values up to 80. Signs no timestamp and wants `[accepted]`."""

    key_limit = 64
    ack = "[accepted]"

    def carried(self, ctx: Context) -> dict[str, Any]:
        return {**super().carried(ctx), "metadata": split_fields(ctx.reference, 80)}

    def signed(self, headers: Headers, body: bytes) -> bool:
        """Adyen signs each item of the body, not the request."""
        return all(
            hmac.compare_digest(adyen_signature(item), item.get("additionalData", {}).get("hmacSignature", ""))
            for item in (e["NotificationRequestItem"] for e in json.loads(body)["notificationItems"])
        )

    async def report(self, replies: Replies, body: bytes) -> None:
        for entry in json.loads(body)["notificationItems"]:
            item = entry["NotificationRequestItem"]
            extra = item["additionalData"]
            meta = {k.removeprefix("metadata."): v for k, v in extra.items() if k.startswith("metadata.")}
            reference, undo = join_fields(meta), False
            ok, refund = item["success"] == "true", item["eventCode"] == "REFUND"
            status = Status.COMPLETED if ok else Status.REFUSED if refund else Status.PENDING
            output = {"payment_id": item["pspReference"]} if ok and not refund else None
            result = ExecutionResult(status, external_id=item["pspReference"], output=output)
            if not reference and refund:
                reference, undo = self.lookup(item.get("originalReference")), True
            event = f"{item['eventCode']}:{item['pspReference']}:{item['success']}"
            await replies.signal(TASK, reference, event, result, undo=undo)

    def deliver(self, kind: str, key: str, number: int = 1) -> Delivery:
        payment = self.ident(key) if key in self.sent else "psp_other"
        refund = kind in ("refunded", "dashboard_refund")
        meta = self.sent[key]["metadata"] if key in self.sent and kind != "dashboard_refund" else {}
        item = {
            "pspReference": f"re-{payment}" if refund else payment,
            "originalReference": payment if refund else "",
            "merchantAccountCode": "shop",
            "merchantReference": "order",
            "amount": {"value": 1000, "currency": "EUR"},
            "eventCode": "REFUND" if refund else "AUTHORISATION",
            "success": "false" if kind == "declined" else "true",
        }
        signed = {"hmacSignature": adyen_signature(item), **{f"metadata.{k}": v for k, v in meta.items()}}
        body = {"live": "false", "notificationItems": [{"NotificationRequestItem": {**item, "additionalData": signed}}]}
        return {}, json.dumps(body).encode()


class PayPal(Party):
    """`PayPal-Request-Id` up to 38 characters. Verification is a call back to PayPal; events may lack `custom_id`."""

    key_limit = 38

    def verify(self, headers: Headers, body: bytes) -> str:
        """Stands in for POST /v1/notifications/verify-webhook-signature."""
        signed = headers.get("paypal-transmission-time", "").encode() + b"|" + body
        good = hmac.compare_digest(_hmac(SECRET_HOOK, signed), headers.get("paypal-transmission-sig", ""))
        return "SUCCESS" if good else "FAILURE"

    def signed(self, headers: Headers, body: bytes) -> bool:
        return self.verify(headers, body) == "SUCCESS"

    async def report(self, replies: Replies, body: bytes) -> None:
        event = json.loads(body)
        kind, resource = event["event_type"], event["resource"]
        refund = kind == "PAYMENT.CAPTURE.REFUNDED"
        status = Status.COMPLETED if kind != "PAYMENT.CAPTURE.DENIED" else Status.PENDING
        output = {"payment_id": resource["id"]} if status is Status.COMPLETED and not refund else None
        result = ExecutionResult(status, external_id=resource["id"], output=output)
        reference, undo = resource.get("custom_id"), False
        if not reference:
            order_id = resource.get("supplementary_data", {}).get("related_ids", {}).get("order_id")
            reference, undo = self.lookup(order_id), refund
        await replies.signal(TASK, reference, event["id"], result, undo=undo)

    def deliver(self, kind: str, key: str, number: int = 1) -> Delivery:
        payment = self.ident(key) if key in self.sent else "cap_other"
        refund = kind in ("refunded", "dashboard_refund")
        resource: dict[str, Any] = {"id": f"re-{payment}" if refund else payment}
        if kind != "foreign":
            resource["supplementary_data"] = {"related_ids": {"order_id": payment}}
        if key in self.sent and kind == "refunded":
            resource["custom_id"] = self.sent[key]["reference"]
        names = {"declined": "DENIED", "refunded": "REFUNDED", "dashboard_refund": "REFUNDED"}
        name = f"PAYMENT.CAPTURE.{names.get(kind, 'COMPLETED')}"
        body = json.dumps({"id": f"WH-{kind}-{number}", "event_type": name, "resource": resource}).encode()
        now = str(int(time.time()))
        headers = {"PAYPAL-TRANSMISSION-TIME": now}
        headers["PAYPAL-TRANSMISSION-SIG"] = _hmac(SECRET_HOOK, now.encode() + b"|" + body)
        return headers, body


class Paddle(Party):
    """`custom_data` on the transaction; `Paddle-Signature` is `ts` and the HMAC of `ts:body`."""

    def signed(self, headers: Headers, body: bytes) -> bool:
        parts = dict(p.split("=", 1) for p in headers.get("paddle-signature", "").split(";") if "=" in p)
        stamp = parts.get("ts", "")
        expected = _hmac(SECRET_HOOK, f"{stamp}:".encode() + body)
        return _recent(stamp) and hmac.compare_digest(expected, parts.get("h1", ""))

    async def report(self, replies: Replies, body: bytes) -> None:
        event = json.loads(body)
        kind, data = event["event_type"], event["data"]
        refund = kind.startswith("adjustment.")
        status = Status.PENDING if kind == "transaction.payment_failed" else Status.COMPLETED
        output = {"payment_id": data["id"]} if status is Status.COMPLETED and not refund else None
        result = ExecutionResult(status, external_id=data["id"], output=output)
        reference, undo = (data.get("custom_data") or {}).get("reference"), False
        if not reference:
            reference, undo = self.lookup(data.get("transaction_id")), refund
        await replies.signal(TASK, reference, event["event_id"], result, undo=undo)

    def deliver(self, kind: str, key: str, number: int = 1) -> Delivery:
        payment = self.ident(key) if key in self.sent else "txn_other"
        refund = kind in ("refunded", "dashboard_refund")
        data: dict[str, Any] = {"id": f"re-{payment}" if refund else payment}
        if refund:
            data["transaction_id"] = payment
        if key in self.sent and kind != "dashboard_refund":
            data["custom_data"] = {"reference": self.sent[key]["reference"]}
        name = "adjustment.updated" if refund else "transaction.completed"
        name = "transaction.payment_failed" if kind == "declined" else name
        body = json.dumps({"event_id": f"evt_{kind}_{number}", "event_type": name, "data": data}).encode()
        now = int(time.time())
        return {"Paddle-Signature": f"ts={now};h1={_hmac(SECRET_HOOK, f'{now}:'.encode() + body)}"}, body


class GitHub(Party):
    """Not a payment provider: a party that signs the body only, with no event id in it."""

    def signed(self, headers: Headers, body: bytes) -> bool:
        expected = "sha256=" + _hmac(SECRET_HOOK, body)
        return hmac.compare_digest(expected, headers.get("x-hub-signature-256", ""))

    async def report(self, replies: Replies, body: bytes) -> None:
        sent = json.loads(body)
        # the delivery header is not signed, so the signed body identifies the message
        event_id = hashlib.sha256(body).hexdigest()
        status = Status(sent["status"])
        done = status is Status.COMPLETED
        output = {"payment_id": sent["run"]} if done and not sent["run"].startswith("re-") else None
        result = ExecutionResult(status, external_id=sent["run"], output=output)
        reference, undo = sent.get("reference"), False
        if not reference:
            reference, undo = self.lookup(sent.get("undoes")), True
        await replies.signal(TASK, reference, event_id, result, undo=undo)

    def deliver(self, kind: str, key: str, number: int = 1) -> Delivery:
        payment = self.ident(key) if key in self.sent else "run_other"
        refund = kind in ("refunded", "dashboard_refund")
        sent: dict[str, Any] = {
            "run": f"re-{payment}" if refund else payment,
            "status": "pending" if kind == "declined" else "completed",
        }
        if key in self.sent and kind != "dashboard_refund":
            sent["reference"] = self.sent[key]["reference"]
        if kind == "dashboard_refund":
            sent["undoes"] = payment
        body = json.dumps(sent).encode()
        return {"X-Hub-Signature-256": "sha256=" + _hmac(SECRET_HOOK, body)}, body


PARTIES = (Stripe, Adyen, PayPal, Paddle, GitHub)
